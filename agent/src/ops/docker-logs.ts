// The output of a container: its last lines, and the new ones as they come.
import http from 'node:http';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { cutLine, newestThatFit } from '../answer-fit.ts';
import { type LogRecord, tailJsonLog } from '../json-log.ts';
import type { Names } from '../memory-watch.ts';
import { caughtUp, type Flow, gapLine, LineMeter } from '../output-flow.ts';
import { inspect } from './docker-containers.ts';
import {
	api,
	dockerMessage,
	json,
	LineSplitter,
	parseMultiplexed,
	q,
	type RawContainer,
	rawRequest,
	readAll,
	version
} from './docker-engine.ts';
import { defineOp } from './registry.ts';

async function logStream(id: string, query: Record<string, string | number | boolean | undefined>) {
	const [v, ins] = await Promise.all([version(), inspect(id)]);
	const res = await rawRequest(
		'GET',
		`/v${v}/containers/${encodeURIComponent(id)}/logs?${q({ stdout: true, stderr: true, ...query })}`,
		{ timeoutMs: 0 }
	);
	if ((res.statusCode ?? 0) >= 400)
		throw new AgentError('exec_failed', dockerMessage(await readAll(res)) ?? 'logs failed');
	return { res, tty: Boolean(ins.Config.Tty) };
}

/** Feeds a log response into onLine, handling both framings. */
async function consumeLogs(
	res: http.IncomingMessage,
	tty: boolean,
	onLine: (stream: 'out' | 'err', line: string) => void,
	/** Whom the lines go to: the engine is not read while they have not read what waits. */
	flow?: Flow
): Promise<void> {
	const splitter = new LineSplitter();
	let rest: Buffer = Buffer.alloc(0);
	for await (const chunk of res) {
		const b = chunk as Buffer;
		if (tty) splitter.push({ stream: 'out', data: b }, onLine);
		else {
			const parsed = parseMultiplexed(Buffer.concat([rest, b]));
			rest = Buffer.from(parsed.rest);
			for (const f of parsed.frames) splitter.push(f, onLine);
		}
		if (flow) await caughtUp(flow);
	}
	splitter.flush(onLine);
}

/** The last lines straight from the log file; null for a log driver that keeps none. The engine's own
 * `tail` never answers for a log that was truncated (see json-log.ts). */
async function fileTail(id: string, count: number): Promise<LogRecord[] | null> {
	const c = await inspect(id);
	return c.LogPath && c.HostConfig.LogConfig?.Type === 'json-file'
		? tailJsonLog(c.LogPath, count)
		: null;
}

/** The names of the running containers by their full id, for the memory watch: asked in the
 * background, at most once in five seconds. */
export function containerNames(): Names {
	const names = new Map<string, { name: string; image: string }>();
	let asked = 0;
	return {
		of: (id) => names.get(id),
		ask: () => {
			if (Date.now() - asked < 5_000) return;
			asked = Date.now();
			void api('GET', '/containers/json', undefined, 10_000).then(
				(r) => {
					names.clear();
					for (const c of json<RawContainer[]>(r))
						names.set(c.Id, {
							name: (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, ''),
							image: c.Image
						});
				},
				() => undefined
			);
		}
	};
}

defineOp('docker.logs', async ({ id, tail, since }) => {
	const own = await fileTail(id, tail);
	if (own) {
		const from = (since ?? 0) * 1000;
		return {
			lines: newestThatFit(
				own
					.filter((r) => !from || Date.parse(r.time) >= from)
					.map(({ stream, line }) => ({ stream, line: cutLine(line) }))
			)
		};
	}
	const { res, tty } = await logStream(id, { tail, since });
	const lines: { stream: 'out' | 'err'; line: string }[] = [];
	await consumeLogs(res, tty, (stream, line) => {
		if (lines.length < 5000) lines.push({ stream, line: cutLine(line) });
	});
	return { lines: newestThatFit(lines) };
});

defineOp('docker.logs.follow', async ({ id, tail }, ctx) => {
	// the engine only follows; the lines before that moment come from the file
	const own = await fileTail(id, 1);
	const { res, tty } = await logStream(id, { follow: true, tail: own ? 0 : tail });
	const opened = Date.now();
	const abort = () => res.destroy();
	ctx.signal.addEventListener('abort', abort, { once: true });
	// a container may write as fast as it likes: what goes to the reader is measured
	const meter = new LineMeter<{ stream: 'out' | 'err'; line: string; at: string }>(
		(l) => ctx.emit('log', l),
		(n) => ({ stream: 'err', line: gapLine(n), at: new Date().toISOString() })
	);
	try {
		for (const r of (own && (await fileTail(id, tail))) ?? [])
			if (!(Date.parse(r.time) > opened))
				ctx.emit('log', { stream: r.stream, line: r.line, at: r.time });
		await consumeLogs(
			res,
			tty,
			(stream, line) => meter.push({ stream, line, at: new Date().toISOString() }),
			ctx
		);
	} catch (e) {
		if (!ctx.signal.aborted) throw e;
	} finally {
		meter.flush();
		ctx.signal.removeEventListener('abort', abort);
	}
	return { ended: true as const };
});
