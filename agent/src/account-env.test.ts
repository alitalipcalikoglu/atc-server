// audit 2026-12-23: the variables of an application were in the environment of the programs of root
// that start its steps and its terminal: `LD_PRELOAD` made root load a library of the account.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearAccountEnvs, ROOT_ENV, setAndRun, writeAccountEnv } from './account-env.ts';
import { workerCommand } from './worker.ts';

const uid = process.getuid!();
let dir = '';
beforeEach(async () => {
	dir = join(await mkdtemp(join(tmpdir(), 'atc-env-')), 'env');
});
afterEach(() => rm(join(dir, '..'), { recursive: true, force: true }));

/** Runs the line with the environment a program of root gets. */
function run(line: string[], env: Record<string, string> = { ...ROOT_ENV }) {
	return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
		const child = spawn(line[0]!, line.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'] });
		let out = '';
		let err = '';
		child.stdout.on('data', (d: Buffer) => (out += d.toString()));
		child.stderr.on('data', (d: Buffer) => (err += d.toString()));
		child.on('error', reject);
		child.on('close', (code) => resolve({ code, out, err }));
	});
}
const complaints = (text: string) =>
	text.split('\n').filter((l) => l.includes('LD_PRELOAD')).length;
const NO_LIBRARY = '/nonexistent/atc-test-library.so';

describe('the variables of a command that programs of root start', () => {
	it('wait in a file that only its account reads', async () => {
		const path = await writeAccountEnv(uid, { A: '1', EMPTY: '', B: 'two words' }, dir);
		expect(path.startsWith(`${dir}/`)).toBe(true);
		expect((await stat(path)).mode & 0o777).toBe(0o400);
		expect((await stat(path)).uid).toBe(uid);
		// others pass through to their own file and see no names
		expect((await stat(dir)).mode & 0o777).toBe(0o711);
		expect(await readFile(path, 'utf8')).toBe('A=1\0EMPTY=\0B=two words\0');
	});

	it('reach the command whole, and nothing else does', async () => {
		const env = {
			PATH: '/usr/bin:/bin',
			PLAIN: 'value',
			EMPTY: '',
			SPACED: '  two  words  ',
			LINES: 'one\ntwo',
			QUOTED: `"it's" $HOME \${x} \\ = a=b`,
			UNICODE: 'şifre ✓',
			LONG: 'x'.repeat(8192)
		};
		const path = await writeAccountEnv(uid, env, dir);
		const script =
			'import { readFileSync } from "node:fs"; process.stdout.write(readFileSync("/proc/self/environ"))';
		// what stood in the environment of the programs of root is gone as well
		const r = await run(setAndRun(path, process.execPath, ['--input-type=module', '-e', script]), {
			...ROOT_ENV,
			ONLY_FOR_ROOT: '1'
		});
		expect(r.err).toBe('');
		const got = Object.fromEntries(
			r.out
				.split('\0')
				.filter(Boolean)
				.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)])
		);
		expect(got).toEqual(env);
	});

	it('are no arguments of any step', async () => {
		const path = await writeAccountEnv(
			uid,
			{ PATH: '/usr/bin:/bin', SECRET: 'hunter2-secret' },
			dir
		);
		const line = setAndRun(path, 'sh', ['-c', 'echo "$SECRET"']);
		expect(line.join(' ')).not.toContain('hunter2-secret');
		expect((await run(line)).out).toBe('hunter2-secret\n');
		const worker = workerCommand('npm', ['ci'], {
			quiet: false,
			uid: 1001,
			gid: 1002,
			envFile: path
		});
		expect(worker.args.join(' ')).not.toContain('hunter2-secret');
		// behind the step that changes the account, in front of the command
		const at = worker.args.indexOf('--clear-groups');
		expect(worker.args.slice(at + 1, at + 4)).toEqual(['--', '/usr/bin/perl', '-e']);
		expect(worker.args.slice(-4)).toEqual(['--', path, 'npm', 'ci']);
	});

	it('are not obeyed by the programs in front of the command', async () => {
		const path = await writeAccountEnv(uid, { PATH: '/usr/bin:/bin', LD_PRELOAD: NO_LIBRARY }, dir);
		// `env` and `nice` stand in for the programs of root: each is linked like them
		const chain = ['nice', '-n', '0', 'env', '--', ...setAndRun(path, '/bin/true', [])];
		const r = await run(chain);
		expect(r.code).toBe(0);
		// the loader complains once in every program that gets the variable: the command alone
		expect(complaints(r.err)).toBe(1);
		// as it was: the whole chain had it
		const before = await run(['nice', '-n', '0', 'env', '--', '/bin/true'], {
			...ROOT_ENV,
			LD_PRELOAD: NO_LIBRARY
		});
		expect(complaints(before.err)).toBe(3);
	});

	it('find the command in the PATH they bring', async () => {
		await writeFile(join(dir, '..', 'atc-own-tool'), '#!/bin/sh\necho "own tool"\n', {
			mode: 0o755
		});
		const path = await writeAccountEnv(uid, { PATH: `${join(dir, '..')}:/usr/bin:/bin` }, dir);
		expect((await run(setAndRun(path, 'atc-own-tool', []))).out).toBe('own tool\n');
	});

	it('leave the signals of the command as a direct start does', async () => {
		const path = await writeAccountEnv(uid, { PATH: '/usr/bin:/bin' }, dir);
		const show = ['-c', 'grep -E "^Sig(Blk|Ign)" /proc/self/status'];
		const direct = await run(['sh', ...show]);
		expect((await run(setAndRun(path, 'sh', show))).out).toBe(direct.out);
		expect(direct.out).toMatch(/SigIgn:\s*0+\n/);
	});

	it('say so when the command or the file is not there', async () => {
		const path = await writeAccountEnv(uid, { PATH: '/usr/bin:/bin' }, dir);
		const missing = await run(setAndRun(path, 'atc-no-such-command', ['x']));
		expect(missing.code).toBe(127);
		expect(missing.err).toContain('atc-no-such-command: No such file or directory');
		const gone = await run(setAndRun(`${dir}/gone`, 'true', []));
		expect(gone.code).toBe(126);
		expect(gone.err).toContain('the variables of the command cannot be read');
	});

	it('pass arguments that look like options on as they are', async () => {
		const path = await writeAccountEnv(uid, { PATH: '/usr/bin:/bin' }, dir);
		const r = await run(setAndRun(path, 'printf', ['%s|', '-n', '--', '-e', 'a b', '']));
		expect(r.out).toBe('-n|--|-e|a b||');
	});

	it('refuse a name or a value that no environment can hold', async () => {
		const bad: Record<string, string>[] = [
			{ 'A=B': '1' },
			{ '': '1' },
			{ A: 'x\0Y=1' },
			{ 'A\0': '1' }
		];
		for (const env of bad)
			await expect(writeAccountEnv(uid, env, dir)).rejects.toMatchObject({ code: 'bad_request' });
		expect(await readdir(dir).catch(() => [])).toEqual([]);
	});

	it('are cleared away when an agent starts', async () => {
		await writeAccountEnv(uid, { A: '1' }, dir);
		await writeAccountEnv(uid, { B: '2' }, dir);
		await clearAccountEnvs(dir);
		expect(await readdir(dir)).toEqual([]);
		// no folder yet: nothing to clear
		await expect(clearAccountEnvs(`${dir}-none`)).resolves.toBeUndefined();
	});
});
