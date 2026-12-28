import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MONGO_DUMP } from './mongo-load.js';

let bin = '';
beforeEach(() => {
	bin = mkdtempSync(join(tmpdir(), 'atc-mongo-'));
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

const dump = (said: string[], code: number) => {
	const lines = said.map((l) => `printf '%s\\n' '2026-12-28T00:00:00.000+0000\t${l}' >&2`);
	writeFileSync(
		join(bin, 'mongodump'),
		`#!/bin/sh\nprintf archive\n${lines.join('\n')}\nexit ${code}\n`
	);
	chmodSync(join(bin, 'mongodump'), 0o755);
	const r = spawnSync('sh', ['-c', MONGO_DUMP, 'dump', 'app'], {
		env: { PATH: `${bin}:${process.env.PATH}`, PASSWORD: 'x' }
	});
	return { out: String(r.stdout), err: String(r.stderr), code: r.status };
};

// regression: every line of mongodump counted as a warning, so no backup of a server with a MongoDB
// was ever whole
describe('the dump of a MongoDB', () => {
	it('is quiet about what it does as usual', () => {
		expect(
			dump(
				[
					'writing shop.orders to archive on stdout',
					'[####....................]  shop.orders  10/40  (25.0%)',
					'done dumping shop.orders (40 documents)'
				],
				0
			)
		).toEqual({ out: 'archive', err: '', code: 0 });
	});
	it('says anything else, and fails with the reason', () => {
		const r = dump(['writing shop.orders to archive on stdout', 'Failed: no such user'], 1);
		expect(r.code).toBe(1);
		expect(r.err).toMatch(/^\S+\tFailed: no such user\n$/);
	});
});
