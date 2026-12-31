// A command inside a container, its input and output to files (dumps and restores).
import { ROOT_PATH } from '../account-env.ts';
import { endable } from '../endable.ts';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { type Duplex, type Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { LINE_READ, Lines } from '../lines.ts';
import { endMarked, EXEC_MARK } from '../marked.ts';
import { holdBack } from '../output-flow.ts';
import { watchWork } from './container-busy.ts';
import { DOCKER_BIN } from './docker-engine.ts';
import { partOf, putInPlace } from '../part-file.ts';
import { stalledFor, stallWatch } from '../stall.ts';
import { defineOp } from './registry.ts';

/** The file into `to`, unpacked `layers` times on the way. */
const feed = (file: string, layers: number, to: Writable, signal?: AbortSignal): Promise<void> =>
	pipeline(
		[createReadStream(file), ...Array.from({ length: layers }, () => createGunzip()), to] as [
			Readable,
			...Duplex[],
			Writable
		],
		{ signal }
	);
const MAX_GZIP_LAYERS = 3;

/** How many times a file is gzipped (0 = not at all); read to its end, so a cut-off one is refused. */
export async function gzipLayers(file: string, signal?: AbortSignal): Promise<number> {
	// the whole file is read here, before the command: of a dump of gigabytes that took minutes
	// nobody could stop and no time limit counted
	const stopped = (): AgentError | null =>
		signal?.aborted
			? signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
				? new AgentError('timeout', 'reading the compressed file timed out')
				: new AgentError('cancelled', 'docker exec cancelled')
			: null;
	let layers = 0;
	for (; layers < MAX_GZIP_LAYERS; layers++) {
		let head = Buffer.alloc(0);
		const first = new Writable({
			write(chunk: Buffer, _enc, done) {
				head = Buffer.concat([head, chunk]).subarray(0, 2);
				done(head.length === 2 ? new Error('enough') : null);
			}
		});
		await feed(file, layers, first, signal).catch((e: Error) => {
			if (e.message !== 'enough') throw stopped() ?? damaged(e);
		});
		if (head[0] !== 0x1f || head[1] !== 0x8b) break;
	}
	if (layers > 0)
		await feed(file, layers, new Writable({ write: (_chunk, _enc, done) => done() }), signal).catch(
			(e: Error) => {
				throw stopped() ?? damaged(e);
			}
		);
	return layers;
}
const damaged = (e: Error) =>
	new AgentError('bad_request', `the compressed file is damaged: ${e.message}`);

/**
 * Writes `from` to `out` and resolves when every byte of it is in the file and the file is on the
 * disk: the stream has finished, the file is synced and is as long as what was read.
 */
export async function savedWhole(
	from: Readable,
	out: Writable,
	file: string,
	read: () => number
): Promise<void> {
	await pipeline(from, out);
	const handle = await open(file, 'r');
	try {
		await handle.sync();
		const { size } = await handle.stat();
		if (size !== read())
			throw new Error(`${size} bytes are in the file, ${read()} were written to it`);
	} finally {
		await handle.close();
	}
}

/** Names the docker client reads itself: such a value is given as an argument. */
const CLIENTS_OWN = /^(?:PATH|HOME|DOCKER_.*|LD_.*|GO[A-Z]+|HTTPS?_PROXY|NO_PROXY)$/i;

/**
 * The environment of a command in a container: its names as arguments, its values in the
 * environment of the docker client. Every account of the server reads the arguments of a process,
 * and the passwords of the databases stood there.
 */
export function execEnv(env: readonly string[]): { args: string[]; own: Record<string, string> } {
	const args: string[] = [];
	const own: Record<string, string> = {};
	for (const e of env) {
		const cut = e.indexOf('=');
		const name = cut < 0 ? e : e.slice(0, cut);
		if (cut < 0 || CLIENTS_OWN.test(name)) args.push('-e', e);
		else {
			args.push('-e', name);
			own[name] = e.slice(cut + 1);
		}
	}
	return { args, own };
}

/** Between two looks whether a load goes on. */
const LOOK_MS = 60_000;

defineOp('docker.exec', async (params, ctx) => {
	const { id, cmd, env, stdoutFile, stdoutMax, stdinFile, stdin, raw, gunzip, timeoutMs, stallMs } =
		params;
	const layers =
		stdinFile && gunzip
			? await gzipLayers(
					stdinFile,
					// a limit past what a timer can count is no limit
					timeoutMs < 2 ** 31
						? AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
						: ctx.signal
				)
			: 0;
	if (ctx.signal.aborted) throw new AgentError('cancelled', 'docker exec cancelled');
	// the command carries a mark of its own: ending the docker client does not end what runs inside
	// the container, and by the mark it is found from here (marked.ts)
	const mark = randomUUID();
	const given = execEnv(env);
	const args = ['exec', '-i', '-e', `${EXEC_MARK}=${mark}`, ...given.args, id, ...cmd];
	return new Promise((resolve, reject) => {
		const child = spawn(DOCKER_BIN, args, {
			env: {
				...given.own,
				PATH: ROOT_PATH,
				HOME: '/root'
			},
			stdio: [stdinFile || stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
			detached: true
		});
		const stdout = child.stdout!;
		const stderr = child.stderr!;
		let bytes = 0;
		const part = stdoutFile && partOf(stdoutFile);
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			client.over();
			stall.over();
			unwatch();
			// gone already when it was put in its place
			if (part)
				void rm(part, { force: true })
					.catch(() => undefined)
					.then(fn);
			else fn();
		};
		// over only once the command inside the container is: the next dump or restore of this
		// container must not start beside it. The client's end settles it (below); should that never
		// come, this does
		let ending: AgentError | null = null;
		let inside: Promise<void> = Promise.resolve();
		const client = endable(child, {
			signal: ctx.signal,
			timeoutMs,
			onEnding: (why) => {
				ending ??=
					why === 'timeout'
						? new AgentError('timeout', 'docker exec timed out')
						: new AgentError('cancelled', 'docker exec cancelled');
				inside = endMarked(EXEC_MARK, mark).then(
					() => undefined,
					() => undefined
				);
			},
			onLetGo: () => void inside.then(() => finish(() => reject(ending!)))
		});
		const end = (why: AgentError): void => {
			if (settled) return;
			ending ??= why;
			client.end();
		};
		const stall = stallWatch(part || stdinFile ? stallMs : undefined, () =>
			end(new AgentError('timeout', `docker exec: ${stalledFor(stallMs!)}`))
		);
		// what is loaded brings nothing back: it goes on while more of the file is taken or the
		// container works
		const fed = child.stdin as Socket | null;
		let looks = 0;
		const unwatch =
			!part && stdinFile && stallMs !== undefined
				? watchWork(
						id,
						() => fed?.bytesWritten ?? 0,
						() => stall.seen(++looks),
						Math.min(LOOK_MS, stallMs / 5)
					)
				: () => undefined;
		// a command that ends before it has read everything tells why itself
		child.stdin?.on('error', () => undefined);
		if (stdin !== undefined) child.stdin?.end(stdin);
		else if (stdinFile && child.stdin) {
			feed(stdinFile, layers, child.stdin).catch((e: NodeJS.ErrnoException) => {
				if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE')
					finish(() => reject(new AgentError('exec_failed', `stdin: ${e.message}`)));
			});
		}
		/** The file is whole and on the disk; rejects with what stands in the way of that. */
		let written: Promise<void> = Promise.resolve();
		if (part) {
			const out = createWriteStream(part, { mode: 0o600 });
			stdout.on('data', (c: Buffer) => {
				bytes += c.length;
				stall.seen(bytes);
				if (stdoutMax === undefined || bytes <= stdoutMax || ending) return;
				end(new AgentError('exec_failed', `more than ${stdoutMax} bytes`, { full: true }));
				stdout.destroy();
			});
			// A dump counted as taken when the command had ended, with its last pieces still on
			// their way to the disk: one that failed there (a full or broken disk) left a dump cut
			// short that was trusted, and one that failed earlier left the command waiting in its
			// write for good, with its transaction open in the database.
			written = savedWhole(stdout, out, part, () => bytes);
			// nobody reads the command any more: it is ended, in the container too
			written.catch((e: Error) => end(new AgentError('exec_failed', `stdout: ${e.message}`)));
		} else if (raw) {
			const wait = holdBack(ctx, stdout);
			stdout.on('data', (c: Buffer) => {
				bytes += c.length;
				ctx.emit('log', { chunk: c.toString('base64') });
				wait();
			});
		} else {
			// What waits for its line end has a bound (lines.ts): a command may never write one. The
			// panel reads these lines (a list of databases), so every one goes on, and the command
			// waits in its write while the panel has not read them (output-flow.ts).
			const out = new Lines((line) => ctx.emit('log', { stream: 'out', line }), {
				max: LINE_READ
			});
			const wait = holdBack(ctx, stdout);
			stdout.on('data', (c: Buffer) => {
				bytes += c.length;
				out.pushBytes(c);
				wait();
			});
			stdout.on('end', () => out.end());
		}
		const err = new Lines((line) => line && ctx.emit('log', { stream: 'err', line }));
		const waitErr = holdBack(ctx, stderr);
		stderr.on('data', (c: Buffer) => {
			err.pushBytes(c);
			waitErr();
		});
		stderr.on('end', () => err.end());
		child.on('error', (e) =>
			finish(() => reject(new AgentError('exec_failed', `docker exec: ${e.message}`)))
		);
		child.on('close', (code) => {
			// it was ended: the docker client says 0 when it is told to go, which is no success
			if (ending) {
				const why = ending;
				return void inside.then(() => finish(() => reject(why)));
			}
			void written
				// what a command that failed wrote is no result: it never gets the name of one
				.then(() => (part && code === 0 ? putInPlace(part, stdoutFile) : undefined))
				.then(
					() => finish(() => resolve({ ok: true as const, exitCode: code ?? -1, bytes })),
					(e: Error) => finish(() => reject(new AgentError('exec_failed', `stdout: ${e.message}`)))
				);
		});
	});
});
