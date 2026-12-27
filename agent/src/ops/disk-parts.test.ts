import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { diskParts, notWhole } from './disk-parts.ts';

const MB = 1024 * 1024;
const base = mkdtempSync(join(tmpdir(), 'atc-parts-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const at = (...p: string[]) => join(base, ...p);
const file = (path: string, mb: number) => {
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, Buffer.alloc(mb * MB, 1));
};
const answer = { blocks: 1, bavail: 1, bfree: 1, bsize: 1 };

// regression: folders on other disks and folders inside each other were added up to the main disk's use
it('counts what lies on the main disk, once, where it really is', async () => {
	file(at('apps/one/data'), 3);
	file(at('apps/backups/pack'), 5);
	file(at('moved/docker/layer'), 2);
	linkSync(at('moved/docker/layer'), at('apps/one/same-file'));
	symlinkSync(at('moved/docker'), at('docker'));
	file(at('usb/big'), 4);
	mkdirSync(at('dead'));
	const ask = (path: string) => {
		if (path.includes('/dead')) return Promise.resolve(null);
		if (path.includes('/none'))
			return Promise.reject(Object.assign(new Error('no'), { code: 'ENOENT' }));
		return Promise.resolve({ ...answer, disk: path.includes('/usb') ? '8:17' : '8:1' });
	};
	const { parts, incomplete } = await diskParts(
		{
			apps: [at('apps')],
			backups: [at('apps/backups'), at('usb')],
			docker: [at('docker'), at('none')],
			dumps: [at('none')],
			remote: [at('dead')]
		},
		{ ask }
	);
	const mb = Object.fromEntries(
		Object.entries(parts).map(([k, v]) => [k, v && Math.round(v / MB)])
	);
	expect(mb).toMatchObject({ backups: 5, dumps: 0, remote: null });
	expect(incomplete).toEqual([]);
	// the file with two names counts in one of the two
	expect(mb.apps! + mb.docker!).toBe(5);
});

// regression: `du` ends with 1 for a file that went away and for one it could not read alike
it('says which part is not whole when something in it could not be read', async () => {
	const paths = ['/srv/apps/backups', '/srv/apps', '/var/log'];
	const said = (stderr: string, code = 1) => notWhole({ code, stderr }, paths);
	expect(said('', 0)).toEqual([]);
	expect(said("du: cannot access '/srv/apps/x': No such file or directory\n")).toEqual([]);
	expect(said("du: cannot read directory '/srv/apps/x': Input/output error\n")).toEqual([
		'/srv/apps'
	]);
	expect(said("du: cannot access '/srv/apps/backups/x': Permission denied\n")).toEqual([
		'/srv/apps/backups'
	]);
	expect(said("du: cannot access '/var/log': Input/output error")).toEqual(['/var/log']);
	// nobody can tell which
	expect(said('du: fts_read failed: Input/output error')).toEqual(paths);
	expect(said('')).toEqual(paths);

	file(at('sick/a'), 1);
	const r = await diskParts(
		{ logs: [at('sick')], sites: [at('apps')] },
		{
			ask: () => Promise.resolve({ ...answer, disk: '8:1' }),
			run: () =>
				Promise.resolve({
					code: 1,
					stdout: `4096\t${at('sick')}\0${8 * MB}\t${at('apps')}\0`,
					stderr: `du: cannot read directory '${at('sick/b')}': Input/output error\n`
				})
		}
	);
	expect(r).toEqual({ parts: { logs: 4096, sites: 8 * MB }, incomplete: ['logs'] });
});
