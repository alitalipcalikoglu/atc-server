// The file of a dump has its name only when it is whole: one cut short by a crash of the agent stood
// there like a finished one, and nothing could tell the two apart.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => ({ body: '', root: '' }));
vi.mock('node:child_process', async (actual) => {
	const real = await actual<typeof import('node:child_process')>();
	return {
		...real,
		// what restic says goes to the file its shell names; docker's to the pipe
		spawn: (_cmd: string, _args: string[], opts: { env?: NodeJS.ProcessEnv }) =>
			real.spawn('sh', ['-c', `[ -z "$OUT" ] || exec > "$OUT"; ${run.body}`], {
				...opts,
				env: { ...process.env, OUT: opts.env?.OUT }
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
