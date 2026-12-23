import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appDirOf, secureAllApps, secureAppDir, unsecuredApps } from './app-dir.ts';

const me = { uid: process.getuid!(), gid: process.getgid!() };
const mode = (p: string) => lstatSync(p).mode & 0o7777;
const fresh = () => {
	const root = mkdtempSync(join(tmpdir(), 'app-dir-'));
	const dir = join(root, 'shop');
	mkdirSync(join(dir, 'logs'), { recursive: true });
	return { root, dir, victim: join(root, 'victim') };
};

describe('the folder of an app', () => {
	it('is closed to others, sticky, and holds what a deploy needs', async () => {
		const { dir } = fresh();
		await secureAppDir(dir, me);
		expect(mode(dir)).toBe(0o1770);
		expect(mode(join(dir, 'logs'))).toBe(0o750);
		for (const d of ['releases', 'shared', 'uploads']) expect(existsSync(join(dir, d))).toBe(true);
		await secureAppDir(dir, me);
		expect(mode(dir)).toBe(0o1770);
	});

	// regression (audit): pm2 opens the logs as root and followed whatever the app had put there
	it('takes links out of the log folder and keeps the logs', async () => {
		const { dir, victim } = fresh();
		writeFileSync(victim, 'safe');
		symlinkSync(victim, join(dir, 'logs/out.log'));
		linkSync(victim, join(dir, 'logs/err.log'));
		writeFileSync(join(dir, 'logs/worker.log'), 'line');
		await secureAppDir(dir, me);
		expect(existsSync(join(dir, 'logs/out.log'))).toBe(false);
		expect(existsSync(join(dir, 'logs/err.log'))).toBe(false);
		expect(readFileSync(join(dir, 'logs/worker.log'), 'utf8')).toBe('line');
		expect(readFileSync(victim, 'utf8')).toBe('safe');
	});

	it('replaces a log folder that is a link of the app itself', async () => {
		const { root } = fresh();
		const dir = join(root, 'other');
		mkdirSync(dir);
		mkdirSync(join(root, 'target'), { mode: 0o755 });
		symlinkSync(join(root, 'target'), join(dir, 'logs'));
		await secureAppDir(dir, me);
		expect(lstatSync(join(dir, 'logs')).isDirectory()).toBe(true);
		expect(mode(join(root, 'target'))).toBe(0o755);
	});

	it('refuses a link in place of the folder', async () => {
		const { root, dir } = fresh();
		symlinkSync(dir, join(root, 'link'));
		await expect(secureAppDir(join(root, 'link'), me)).rejects.toThrow(/not a directory/);
	});

	it('brings the folders of older versions over, and only those with an account', async () => {
		const { root, dir } = fresh();
		mkdirSync(join(root, 'foreign'), { mode: 0o755 });
		const passwd = join(root, 'passwd');
		writeFileSync(passwd, `app-shop:x:${me.uid}:${me.gid}::${dir}:/usr/sbin/nologin\n`);
		expect(await secureAllApps(root, passwd)).toBe(1);
		expect(mode(dir)).toBe(0o1770);
		expect(mode(join(root, 'foreign'))).toBe(0o755);
	});

	// audit 2026-12-23: a folder that could not be secured was a line in the agent's log and no more,
	// while the app went on running with a log folder of its own
	it('names the apps whose folder it could not secure, until it can or the app is gone', async () => {
		const { root, dir } = fresh();
		const passwd = join(root, 'passwd');
		// `logs` is a link of the owner of the protected parts, to something that is no folder
		writeFileSync(passwd, `app-shop:x:${me.uid + 1}:${me.gid}::${dir}:/usr/sbin/nologin\n`);
		rmSync(join(dir, 'logs'), { recursive: true });
		writeFileSync(join(root, 'file'), '');
		symlinkSync(join(root, 'file'), join(dir, 'logs'));
		expect(await secureAllApps(root, passwd)).toBe(0);
		expect(await unsecuredApps(root)).toEqual(['shop']);
		// put right, which a start of the app does as well: no longer named
		rmSync(join(dir, 'logs'));
		await secureAppDir(dir, me);
		expect(await unsecuredApps(root)).toEqual([]);
		// an app that is removed is not named for ever
		writeFileSync(join(root, 'blog'), '');
		await expect(secureAppDir(join(root, 'blog'), me)).rejects.toThrow(/not a directory/);
		expect(await unsecuredApps(root)).toEqual(['blog']);
		rmSync(join(root, 'blog'));
		expect(await unsecuredApps(root)).toEqual([]);
	});

	it('knows an app folder by its log folder', () => {
		expect(appDirOf('/srv/apps/shop/logs')).toBe('/srv/apps/shop');
		for (const other of ['/srv/apps/shop', '/srv/apps/shop/a/logs', '/etc/x/logs'])
			expect(appDirOf(other)).toBeNull();
	});
});
