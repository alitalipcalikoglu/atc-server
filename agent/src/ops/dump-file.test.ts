// The file of a dump has its name only when it is whole: one cut short by a crash of the agent stood
// there like a finished one, and nothing could tell the two apart.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => ({ body: '', root: '' }));
vi.mock('node:child_process', async (actual) => {
	const real = await actual<typeof import('node:child_process')>();
	return {
		...real,
		// what restic says goes to the file its shell names; docker's to the pipe
		spawn: (_cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) =>
			real.spawn('sh', ['-c', `[ -z "$OUT" ] || exec > "$OUT"; ${run.body}`], {
				...opts,
				env: { ...process.env, OUT: opts.env?.OUT, ARGS: args.join(' ') }
			})
	};
});
// where restic keeps the password and its cache is root's
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	const at = (path: string) => (/^\/(run|var\/cache)\//.test(path) ? join(run.root, path) : path);
	return {
		...real,
		mkdir: (path: string, o?: object) => real.mkdir(at(path), o),
		writeFile: (path: string, data: string, o?: object) => real.writeFile(at(path), data, o),
		rm: (path: string, o?: object) => real.rm(at(path), o)
	};
});

const busy = vi.hoisted(() => ({ cpuUs: (): number => 0 }));
vi.mock('./container-busy.ts', async (actual) => {
	const real = await actual<typeof import('./container-busy.ts')>();
	const read = () => Promise.resolve({ cpuUs: busy.cpuUs(), ioBytes: 0 });
	return {
		...real,
		watchWork: (id: string, fed: () => number, onWork: () => void, everyMs: number) =>
			real.watchWork(id, fed, onWork, everyMs, read)
	};
});

await import('./docker-exec.ts');
await import('./restic.ts');
const { callOp } = await import('./op-call.ts');

let dir: string;
let file: string;
beforeEach(() => {
	run.root = mkdtempSync(join(tmpdir(), 'dump-root-'));
	dir = mkdtempSync(join(tmpdir(), 'dump-file-'));
	file = join(dir, 'a.dump');
});
afterEach(() => {
	for (const d of [dir, run.root]) rmSync(d, { recursive: true, force: true });
});
const seen = async (): Promise<string[]> => {
	await vi.waitUntil(() => readdirSync(dir).length > 0, { timeout: 5000 });
	return readdirSync(dir);
};
const ways = {
	'docker.exec': () =>
		callOp('docker.exec', { id: 'db', cmd: ['dump'], stdoutFile: file, timeoutMs: 20_000 }),
	'restic.dump': () =>
		callOp('restic.dump', {
			repo: { kind: 'local', path: dir, password: 'not-a-real-one' },
			snapshot: 'abcdef01',
			path: '/a.dump',
			outFile: file
		})
};

it.each(Object.keys(ways) as (keyof typeof ways)[])(
	'%s writes beside the name and takes it at the end',
	async (way) => {
		run.body = 'printf one; sleep 0.5; printf two';
		const going = ways[way]();
		expect(await seen()).toEqual(['a.dump.part']);
		expect(await going).toMatchObject({ ok: true, bytes: 6 });
		expect(readdirSync(dir)).toEqual(['a.dump']);
		expect(readFileSync(file, 'utf8')).toBe('onetwo');
	}
);

it('leaves no file of a command that failed', async () => {
	run.body = 'printf half; exit 3';
	expect(await ways['docker.exec']()).toMatchObject({ exitCode: 3 });
	await expect(ways['restic.dump']()).rejects.toThrow();
	expect(readdirSync(dir)).toEqual([]);
});

// regression: a database that hung in the middle of its dump held the backup for ever
it('ends a dump that brings nothing new, and not one that goes on slowly', async () => {
	const dump = (stallMs: number) =>
		callOp('docker.exec', {
			...{ id: 'db', cmd: ['dump'], stdoutFile: file, timeoutMs: 20_000 },
			stallMs
		});
	run.body = 'for i in 1 2 3 4 5 6; do printf x; sleep 0.2; done';
	expect(await dump(700)).toMatchObject({ bytes: 6 });
	run.body = 'printf one; exec sleep 20';
	await expect(dump(400)).rejects.toMatchObject({ code: 'timeout' });
	expect(readdirSync(dir)).toEqual(['a.dump']);
});
// regression: the load of a dump that waited for a lock nobody gave back held its restore for good
it('ends a load that takes nothing more while its container stands still', async () => {
	const input = join(dir, 'in.sql');
	writeFileSync(input, 'x'.repeat(100));
	const load = (stallMs: number) =>
		callOp('docker.exec', {
			...{ id: 'db', cmd: ['load'], stdinFile: input, timeoutMs: 20_000 },
			stallMs
		});
	run.body = 'exec sleep 20';
	busy.cpuUs = () => 0;
	await expect(load(400)).rejects.toMatchObject({ code: 'timeout' });
	// the file is read, and the database builds its indexes for longer than that
	let used = 0;
	busy.cpuUs = () => (used += 1_000_000);
	run.body = 'cat > /dev/null; sleep 1.2';
	expect(await load(400)).toMatchObject({ ok: true, exitCode: 0 });
});
it('ends a backup whose dump brings nothing new', async () => {
	const status = (n: number) => `echo '{"message_type":"status","bytes_done":${n}}'`;
	// (the locks an earlier run left are cleared first, by a restic of its own)
	const start = 'case "$ARGS" in *unlock*) exit 0;; esac; ';
	const save = (stallMs: number) =>
		callOp('restic.backup', {
			repo: { kind: 'local', path: dir, password: 'not-a-real-one' },
			...{ stdinCommand: ['docker', 'exec', 'db', 'dump'], stallMs }
		});
	run.body = `${start}${status(5)}; for i in 1 2 3 4 5 6 7 8; do sleep 0.1; ${status(5)}; done; exec sleep 20`;
	await expect(save(500)).rejects.toMatchObject({
		code: 'timeout',
		message: expect.stringContaining('nothing came') as string
	});
	// it goes on: no limit
	run.body = `${start}for i in 1 2 3 4 5 6; do ${'echo "{\\"message_type\\":\\"status\\",\\"bytes_done\\":$i}"'}; sleep 0.2; done`;
	await expect(save(700)).resolves.toMatchObject({ ok: true });
});
