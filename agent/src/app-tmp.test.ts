import { mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { secureAppDir } from './app-dir.ts';
import { appTmp, tmpConf, tmpEnv } from './app-tmp.ts';
import { tempDir } from '#lib/shared/temp-dir-testing.js';

const me = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

it('finds the folder from any path of the app', () => {
	expect(appTmp('/srv/apps/blog/releases/1', '/srv/apps')).toBe('/srv/apps/blog/tmp');
	expect(appTmp('/srv/apps/blog', '/srv/apps')).toBe('/srv/apps/blog/tmp');
	for (const other of ['/srv/apps', '/srv/apps/', '/srv/apps/../x', '/srv/appsx/blog', '/home/a'])
		expect(appTmp(other, '/srv/apps')).toBeNull();
	expect(tmpConf('/srv/apps')).toContain('\ne /srv/apps/*/tmp - - - 10d\n');
});

it('is made with the folder of the app, closed to the others, and named to its programs', async () => {
	const root = tempDir('atc-app-tmp-');
	const dir = join(root, 'blog');
	mkdirSync(dir);
	expect(await tmpEnv(dir, me.uid, root)).toEqual({});
	await secureAppDir(dir, me);
	expect(statSync(join(dir, 'tmp')).mode & 0o7777).toBe(0o700);
	expect(await tmpEnv(join(dir, 'current'), me.uid, root)).toEqual({ TMPDIR: join(dir, 'tmp') });
	// of another account: not its own
	expect(await tmpEnv(dir, me.uid + 1, root)).toEqual({});
});

it('leaves alone what the app itself put under that name', async () => {
	const root = tempDir('atc-app-tmp-');
	for (const name of ['file', 'link']) mkdirSync(join(root, name));
	writeFileSync(join(root, 'file/tmp'), 'mine');
	symlinkSync('/tmp', join(root, 'link/tmp'));
	for (const name of ['file', 'link']) {
		await secureAppDir(join(root, name), me);
		expect(await tmpEnv(join(root, name), me.uid, root)).toEqual({});
	}
	expect(statSync('/tmp').mode & 0o077).not.toBe(0);
});
