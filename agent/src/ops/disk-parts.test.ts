import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { diskParts } from './disk-parts.ts';

const MB = 1024 * 1024;
const base = mkdtempSync(join(tmpdir(), 'atc-parts-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const at = (...p: string[]) => join(base, ...p);
const file = (path: string, mb: number) => {
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, Buffer.alloc(mb * MB, 1));
};
const answer = { blocks: 1, bavail: 1, bfree: 1, bsize: 1 };

// review: folders on other disks and folders inside each other were added up to the main disk's use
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
	const r = await diskParts(
		{
			apps: [at('apps')],
			backups: [at('apps/backups'), at('usb')],
			docker: [at('docker'), at('none')],
			dumps: [at('none')],
			remote: [at('dead')]
		},
		{ ask }
	);
	const mb = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v && Math.round(v / MB)]));
	expect(mb).toMatchObject({ backups: 5, dumps: 0, remote: null });
	// the file with two names counts in one of the two
	expect(mb.apps! + mb.docker!).toBe(5);
});
