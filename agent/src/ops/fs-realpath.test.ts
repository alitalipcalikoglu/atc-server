// regression (49af): path claims compared paths as text, so a move through a symbolic link ran
// beside a delete of the same folder
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realPathOf } from '../protected-paths.ts';
import './fs.ts';
import { getOp } from './registry.ts';
import {
	claimRealPaths,
	resetPathClaims,
	type RealPaths
} from '../../../src/lib/server/apps/path-claims.ts';

let root: string;
beforeAll(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), 'atc-realpath-')));
	mkdirSync(join(root, 'data/site'), { recursive: true });
	writeFileSync(join(root, 'data/site/index.html'), 'x');
	symlinkSync(join(root, 'data'), join(root, 'link'));
	symlinkSync('data/site', join(root, 'rel-site'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => resetPathClaims());

const real: RealPaths = (paths) => Promise.all(paths.map(realPathOf));

describe('real paths', () => {
	it('follows links, doubled slashes and paths that do not exist yet', async () => {
		expect(await realPathOf(join(root, 'link/site'))).toBe(join(root, 'data/site'));
		expect(await realPathOf(`${root}//rel-site/`)).toBe(join(root, 'data/site'));
		expect(await realPathOf(join(root, 'link/site/new/deeper'))).toBe(
			join(root, 'data/site/new/deeper')
		);
		// a file is no folder: what follows it stays as written
		expect(await realPathOf(join(root, 'link/site/index.html/x'))).toBe(
			join(root, 'data/site/index.html/x')
		);
		const op = getOp('fs.realpath');
		expect(op).toBeDefined();
	});

	it('refuses an operation that reaches a claimed folder through a link', async () => {
		const first = await claimRealPaths([join(root, 'data/site')], real);
		expect('release' in first).toBe(true);
		for (const other of [
			join(root, 'link/site'),
			join(root, 'rel-site/index.html'),
			`${root}//link//site`,
			join(root, 'link')
		]) {
			const second = await claimRealPaths([other], real);
			expect(second, other).toHaveProperty('busy');
		}
		expect(await claimRealPaths([join(root, 'data/other')], real)).toHaveProperty('release');
		if ('release' in first) first.release();
		expect(await claimRealPaths([join(root, 'link/site')], real)).toHaveProperty('release');
	});

	it('still claims the written paths when they cannot be resolved', async () => {
		const down: RealPaths = () => Promise.reject(new Error('agent away'));
		expect(await claimRealPaths(['/srv/a'], down)).toHaveProperty('release');
		expect(await claimRealPaths(['/srv//a/b'], down)).toEqual({ busy: '/srv/a' });
	});
});
