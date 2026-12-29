import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveList, savedCount } from './pm2-saved.ts';

let home = '';
beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), 'atc-pm2-'));
});
afterEach(() => rm(home, { recursive: true, force: true }));
const at = (name: string) => join(home, name);
const app = (name: string) => ({
	name,
	pm2_env: { name, pm_exec_path: `/srv/${name}.js`, pm_id: 3, instances: 1, _tree_pids: [1] }
});

describe('the list pm2 brings its apps back from', () => {
	it('is written whole, as pm2 writes it, and keeps the one before as the spare', async () => {
		await saveList(home, [app('shop'), { pm2_env: { name: 'rotate', pmx_module: true } }]);
		expect(JSON.parse(await readFile(at('dump.pm2'), 'utf8'))).toEqual([
			{ name: 'shop', pm_exec_path: '/srv/shop.js' }
		]);
		await saveList(home, [app('shop'), app('blog')]);
		expect(JSON.parse(await readFile(at('dump.pm2.bak'), 'utf8'))).toHaveLength(1);
		// nothing half written stays beside them; the environment of the apps is root's alone
		expect((await readdir(home)).sort()).toEqual(['dump.pm2', 'dump.pm2.bak']);
		expect((await stat(at('dump.pm2'))).mode & 0o777).toBe(0o600);
	});

	it('does not put a broken list over the spare', async () => {
		await writeFile(at('dump.pm2'), '[{"name":');
		await writeFile(at('dump.pm2.bak'), '[{"name":"shop"}]');
		await saveList(home, [app('blog')]);
		expect(await readFile(at('dump.pm2.bak'), 'utf8')).toBe('[{"name":"shop"}]');
	});
});

// regression: pm2 was put to rest while apps were saved for it; and a list cut off by a power cut
// counted as one without apps, so it was put to rest for good
describe('how many apps are saved', () => {
	it('counts them, none for no list and for an empty one', async () => {
		expect(await savedCount(home)).toBe(0);
		await writeFile(at('dump.pm2'), '[]');
		expect(await savedCount(home)).toBe(0);
		await writeFile(at('dump.pm2'), '[{"name":"shop"},{"name":"blog"}]');
		expect(await savedCount(home)).toBe(2);
	});
	it('takes a list that does not read for one with apps', async () => {
		for (const broken of ['', '[{"name":', '{"not":"a list"}']) {
			await writeFile(at('dump.pm2'), broken);
			expect(await savedCount(home)).toBe(1);
		}
		// the spare is what pm2 falls back to
		await writeFile(at('dump.pm2.bak'), '[{"name":"a"},{"name":"b"},{"name":"c"}]');
		expect(await savedCount(home)).toBe(3);
	});
});
