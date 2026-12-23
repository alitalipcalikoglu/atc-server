// audit 2026-12-23: the shell of an application's terminal was started by setpriv, a program of
// root, with the application's variables in its environment.
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

type Started = { file: string; args: string[]; opts: { env: Record<string, string>; cwd: string } };
const host = vi.hoisted(() => ({
	dir: '',
	started: [] as Started[],
	exits: [] as ((e: { exitCode: number }) => void)[],
	fails: false
}));
vi.mock('node-pty', () => ({
	spawn: (file: string, args: string[], opts: Started['opts']) => {
		if (host.fails) throw new Error('no pty left');
		host.started.push({ file, args, opts });
		return {
			onData: () => undefined,
			onExit: (fn: (e: { exitCode: number }) => void) => void host.exits.push(fn),
			kill: () => undefined
		};
	}
}));
vi.mock('../account-env.ts', async (actual) => {
	const real = await actual<typeof import('../account-env.ts')>();
	return {
		...real,
		// the account of the test is the one that runs it: a file of another needs root
		writeAccountEnv: (_uid: number, env: Record<string, string>) =>
			real.writeAccountEnv(process.geteuid!(), env, host.dir)
	};
});

import './terminal.ts';
import { callOp } from './op-call.ts';
import { ROOT_ENV } from '../account-env.ts';

const me = userInfo();
const open = (more: object = {}) =>
	callOp('terminal.open', { cols: 80, rows: 24, user: me.username, ...more });

beforeAll(async () => {
	host.dir = await mkdtemp(join(tmpdir(), 'atc-term-env-'));
});
afterAll(() => rm(host.dir, { recursive: true, force: true }));
afterEach(() => {
	vi.restoreAllMocks();
	host.started = [];
	host.exits = [];
	host.fails = false;
});

describe("the variables of an account's terminal", () => {
	it('are kept from setpriv and handed to the shell behind it', async () => {
		vi.spyOn(process, 'getuid').mockReturnValue(0);
		await open({ env: { LD_PRELOAD: '/srv/apps/shop/evil.so', APP_SECRET: 'hunter2' } });
		const [pty] = host.started;
		expect(pty!.file).toBe('/usr/bin/setpriv');
		// nothing of the application for the program of root, in its environment or its arguments
		expect(pty!.opts.env).toEqual(ROOT_ENV);
		expect(JSON.stringify(pty!.args)).not.toMatch(/hunter2|evil\.so/);
		const at = pty!.args.indexOf('--init-groups');
		expect(pty!.args.slice(at + 1, at + 4)).toEqual(['--', '/usr/bin/perl', '-e']);
		const [file, shell, ...rest] = pty!.args.slice(pty!.args.lastIndexOf('--') + 1);
		expect([shell, ...rest]).toEqual([me.shell || '/bin/bash', '-l']);
		const pairs = (await readFile(file!, 'utf8')).split('\0').filter(Boolean);
		expect(pairs).toEqual(
			expect.arrayContaining([
				'LD_PRELOAD=/srv/apps/shop/evil.so',
				'APP_SECRET=hunter2',
				`HOME=${me.homedir}`,
				`USER=${me.username}`,
				'TERM=xterm-256color',
				'ATC_TERMINAL=1'
			])
		);
		// the shell has read it by the time it ends
		host.exits[0]!({ exitCode: 0 });
		await vi.waitFor(async () => expect(await readdir(host.dir)).toEqual([]));
	});

	it('leave no file behind when the terminal cannot be started', async () => {
		vi.spyOn(process, 'getuid').mockReturnValue(0);
		host.fails = true;
		await expect(open({ env: { A: '1' } })).rejects.toThrow('no pty left');
		await vi.waitFor(async () => expect(await readdir(host.dir)).toEqual([]));
	});

	it('go straight to a shell that nothing of root starts', async () => {
		// an agent that is not root cannot change the account: the shell is its own
		await open({ env: { APP_SECRET: 'direct' } });
		const [pty] = host.started;
		expect(pty!.file).not.toBe('/usr/bin/setpriv');
		expect(pty!.opts.env).toMatchObject({ APP_SECRET: 'direct', USER: me.username });
		expect(await readdir(host.dir)).toEqual([]);
	});
});
