import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	lockHeld,
	oneUpdate,
	stillRuns,
	updateState,
	versionIn,
	type UpdateDeps,
	originFor,
	patchEnvText,
	pm2Release,
	releaseInUse,
	updateArgs,
	updateLogLines,
	mustBeReadable,
	releasesIn
} from './panel.ts';

const sample = `# ATC Server panel. Written by \`npm run setup\`.
NODE_ENV=production
PORT=3900
ORIGIN=http://10.0.0.5
DOMAIN=
SESSION_SECURE=false
APP_KEY=abc==
`;

describe('panel env file', () => {
	// regression: a host with a line end in it added keys of its own to the panel's settings
	it('patchEnvText refuses a value that is more than one line', () => {
		expect(() =>
			patchEnvText('ORIGIN=http://a\n', { ORIGIN: 'http://x\nDATABASE_URL=/tmp/db' })
		).toThrow('not a single line');
	});
	it('patchEnvText replaces values in place and keeps comments and other keys', () => {
		const out = patchEnvText(sample, {
			ORIGIN: 'https://panel.example.com',
			DOMAIN: 'panel.example.com',
			SESSION_SECURE: 'true'
		});
		expect(out).toBe(`# ATC Server panel. Written by \`npm run setup\`.
NODE_ENV=production
PORT=3900
ORIGIN=https://panel.example.com
DOMAIN=panel.example.com
SESSION_SECURE=true
APP_KEY=abc==
`);
	});

	it('patchEnvText appends a missing key', () => {
		expect(patchEnvText('A=1\n', { B: '2' })).toBe('A=1\nB=2\n');
	});

	it('the address without a domain, and with one', () => {
		expect(originFor('p.example.com', true, '1.2.3.4')).toBe('https://p.example.com');
		expect(originFor('p.example.com', false, '1.2.3.4')).toBe('http://p.example.com');
		// without a domain the server's address, over HTTPS too when asked (before: it
		// could only be plain http, where the session cookie reaches every port of the address)
		expect(originFor(null, false, '1.2.3.4')).toBe('http://1.2.3.4');
		expect(originFor(null, true, '1.2.3.4')).toBe('https://1.2.3.4');
	});
});

// regression: the panel could delete the old release the pm2 daemon still runs from,
// and pm2 could then start no app until it was restarted
// regression: one package.json cut short by a full disk made the whole list of releases fail
describe('the version a release names', () => {
	it('tells a file that cannot be read from one that names no version', () => {
		expect(versionIn('{"version":"1.2.3"}')).toBe('1.2.3');
		expect(versionIn('{"name":"x"}')).toBe('');
		expect(versionIn('{"version":7}')).toBe('');
		expect(versionIn('null')).toBe('');
		expect(versionIn('{"version":"1.2')).toBeNull();
		expect(versionIn('')).toBeNull();
	});

	it('lists such a release by its folder and never switches to it', async () => {
		const app = tempDir('atc-rel-');
		const release = (name: string, text: string): string => {
			const dir = join(app, 'releases', name);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, 'package.json'), text);
			return dir;
		};
		const whole = release('1.0.0-a', '{"version":"1.0.0"}');
		const cut = release('1.1.0-b', '{"version":"1.1');
		mkdirSync(join(app, 'releases/no-release'));
		const { releases } = await releasesIn(app);
		expect(releases).toHaveLength(2);
		expect(releases.find((r) => r.path === cut)).toMatchObject({
			version: '1.1.0-b',
			unreadable: true
		});
		expect(releases.find((r) => r.path === whole)).toMatchObject({ version: '1.0.0' });
		await expect(mustBeReadable(cut)).rejects.toThrow('cannot be read');
		await expect(mustBeReadable(join(app, 'releases/no-release'))).rejects.toThrow(
			'cannot be read'
		);
		await expect(mustBeReadable(whole)).resolves.toBeUndefined();
	});
});

describe('releases in use', () => {
	it('keeps the active release and the one pm2 runs from', async () => {
		const app = tempDir('atc-rel-');
		const rel = (v: string) => join(app, 'releases', v);
		for (const v of ['1.0.0', '1.1.0', '1.2.0']) mkdirSync(rel(v), { recursive: true });
		symlinkSync(rel('1.2.0'), join(app, 'current'));
		expect(await pm2Release(app)).toBeNull();
		writeFileSync(join(app, 'pm2-release'), `${rel('1.0.0')}\n`);
		expect(await releaseInUse(rel('1.2.0'), app)).toMatch(/active/);
		expect(await releaseInUse(rel('1.0.0'), app)).toMatch(/pm2/);
		expect(await releaseInUse(rel('1.1.0'), app)).toBeNull();
	});
});

describe('the log of an update', () => {
	it('is text without the colour codes of the installer, its last 80 lines', () => {
		expect(updateLogLines('\u001b[1;34m==>\u001b[0m Paketler\n\nok\n')).toEqual([
			'==> Paketler',
			'ok'
		]);
		expect(updateLogLines(Array.from({ length: 100 }, (_, i) => `l${i}`).join('\n'))).toHaveLength(
			80
		);
	});
});

describe('self-update arguments', () => {
	const url = {
		kind: 'url' as const,
		url: 'https://api.github.com/repos/o/r/releases/assets/1',
		sha256: 'a'.repeat(64),
		version: '1.4.0'
	};
	it('passes the release the archive has to be', () => {
		expect(updateArgs('x1', url, '/run/atc-server/update-x1.token')).toEqual([
			'--id',
			'x1',
			'--url',
			url.url,
			'--sha256',
			url.sha256,
			'--version',
			'1.4.0',
			'--token-file',
			'/run/atc-server/update-x1.token'
		]);
	});
	// review (whole-project analysis): any folder could be given as the release to run as root
	it('switches to an installed release only, and installs from no folder', async () => {
		const { ops } = await import('../../../src/lib/shared/agent/ops.ts');
		const ok = (source: unknown) => ops['panel.update.start'].params.safeParse({ source }).success;
		expect(ok({ kind: 'release', path: '/opt/atc-server/releases/20261222-1.53.0' })).toBe(true);
		for (const path of [
			'/tmp/x',
			'/opt/atc-server/releases/../../tmp/x',
			'/opt/atc-server/releases/a/b',
			"/opt/atc-server/releases/a'b"
		])
			expect(ok({ kind: 'release', path })).toBe(false);
		expect(ok({ kind: 'dir', path: '/tmp/checkout' })).toBe(false);
	});
	it('never puts the token itself on the command line', () => {
		const args = updateArgs('x2', { ...url, token: 'ghp_secret' });
		expect(args.join(' ')).not.toContain('ghp_secret');
		expect(updateArgs('x3', { kind: 'release', path: '/opt/atc-server/releases/a' })).toEqual([
			'--id',
			'x3',
			'--switch',
			'/opt/atc-server/releases/a'
		]);
	});
});

// regression: a runner that was killed left "running" behind until the server was restarted
describe('the state of an update whose runner is gone', () => {
	const setup = (status: string, record: boolean) => {
		const dir = tempDir('atc-update-state-');
		writeFileSync(
			join(dir, 'update-u1.json'),
			JSON.stringify({ id: 'u1', status, phase: 'build', previous: '/p', error: null, at: 'then' })
		);
		if (record) writeFileSync(join(dir, 'state'), 'phase=switching\n');
		const calls = { recovered: 0 };
		const deps = (runs: boolean): UpdateDeps => ({
			locked: () => Promise.resolve(false),
			unitRuns: () => Promise.resolve(runs),
			recover: () => Promise.resolve(void calls.recovered++),
			runDir: dir,
			logDir: dir,
			record: join(dir, 'state')
		});
		const stored = () =>
			JSON.parse(readFileSync(join(dir, 'update-u1.json'), 'utf8')) as { status: string };
		return { dir, calls, deps, stored };
	};

	it('stays running while the unit runs, and is failed once it is gone', async () => {
		const t = setup('running', false);
		try {
			expect((await updateState('u1', t.deps(true)))?.status).toBe('running');
			const ended = await updateState('u1', t.deps(false));
			expect(ended).toMatchObject({ status: 'failed', phase: 'build' });
			expect(ended?.error).toContain('did not change');
			// written down: the next question needs no unit
			expect(t.stored().status).toBe('failed');
			expect(t.calls.recovered).toBe(0);
		} finally {
			rmSync(t.dir, { recursive: true, force: true });
		}
	});

	// atc-canli, 2026-12-26: an update stopped by hand was called failed while its runner was still
	// writing why, so the page showed the agent's words instead of the runner's
	it('waits for the last word of a runner that is being stopped', () => {
		expect(['active\n', 'activating\n', 'deactivating\n'].map(stillRuns)).toEqual([
			true,
			true,
			true
		]);
		expect(['inactive\n', 'failed\n', 'unknown\n', ''].map(stillRuns)).toEqual(
			Array(4).fill(false)
		);
	});

	it('starts the recovery when the switch was cut off, once', async () => {
		const t = setup('running', true);
		try {
			expect((await updateState('u1', t.deps(false)))?.error).toContain('goes back');
			expect(t.calls.recovered).toBe(1);
			await updateState('u1', t.deps(false));
			expect(t.calls.recovered).toBe(1);
		} finally {
			rmSync(t.dir, { recursive: true, force: true });
		}
	});

	it('leaves an update that said its last word as it is, and knows none without a state', async () => {
		const t = setup('done', true);
		try {
			expect((await updateState('u1', t.deps(false)))?.status).toBe('done');
			expect(await updateState('other', t.deps(false))).toBeNull();
			expect(t.calls.recovered).toBe(0);
		} finally {
			rmSync(t.dir, { recursive: true, force: true });
		}
	});
});

// regression: it asked for the exit code 1, which flock never gives here: a held lock was free
it('knows a lock somebody holds', async () => {
	const dir = tempDir('atc-lock-');
	const path = join(dir, 'lock');
	expect(await lockHeld(path)).toBe(false);
	const holder = spawn('flock', [path, 'sh', '-c', 'echo held; read x'], {
		stdio: ['pipe', 'pipe', 'ignore']
	});
	await new Promise((r) => holder.stdout.once('data', r));
	expect(await lockHeld(path)).toBe(true);
	const ended = new Promise((r) => holder.once('exit', r));
	holder.stdin.end();
	await ended;
	expect(await lockHeld(path)).toBe(false);
});

// regression: two requests passed the look at the lock before the first runner had taken it
it('starts one update of two asked for at once, and none while the last one runs', async () => {
	let runs = false;
	const start = oneUpdate({
		locked: () => Promise.resolve(false),
		unitRuns: () => Promise.resolve(runs)
	});
	const began: string[] = [];
	const begin = (id: string) => () => {
		began.push(id);
		runs = true;
		return Promise.resolve(id);
	};
	const both = await Promise.allSettled([start(begin('u1')), start(begin('u2'))]);
	expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
	expect(began).toEqual(['u1']);
	runs = false;
	expect(await start(begin('u3'))).toBe('u3');
});
