// audit 2026-12-23: a folder measured in part, or not at all, was reported as a plain figure: `du`
// ending with 1 counted as done, and no output at all as "0 bytes"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { duSize } from './fs-du.ts';
import { callOp } from './op-call.ts';
import { enabledState } from './remote-disk-units.ts';
import { freed } from './logs.ts';

const base = mkdtempSync(join(tmpdir(), 'atc-du-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('the size of a folder', () => {
	it('is what du says, and marked when du could not read all of it', () => {
		expect(duSize({ code: 0, stdout: '4096\t/srv/a\n', stderr: '' }, '/srv/a')).toEqual({
			bytes: 4096
		});
		expect(
			duSize(
				{ code: 1, stdout: '4096\t/srv/a\n', stderr: "du: cannot read directory '/srv/a/x'" },
				'/srv/a'
			)
		).toEqual({ bytes: 4096, incomplete: true });
	});

	it('is an error, not 0 bytes, when du gave no figure', () => {
		expect(() =>
			duSize({ code: 1, stdout: '', stderr: 'du: cannot access: Input/output error\n' }, '/srv/a')
		).toThrow('/srv/a: its size could not be measured: du: cannot access: Input/output error');
	});

	it('is measured for a folder that is there, and refused for a path that is not', async () => {
		const dir = join(base, 'app');
		mkdirSync(dir);
		writeFileSync(join(dir, 'a.txt'), 'x'.repeat(1000));
		const r = await callOp('fs.du', { path: dir });
		expect(r.files).toBe(1);
		expect(r.bytes).toBeGreaterThanOrEqual(1000);
		expect(r.incomplete).toBeUndefined();
		await expect(callOp('fs.du', { path: join(base, 'nope') })).rejects.toMatchObject({
			code: 'not_found'
		});
	});
});

// audit 2026-12-23: answers that were read as success although they said nothing of the kind
describe('what counts as done', () => {
	it('is a unit systemd has enabled, not one it says anything else of', () => {
		expect(enabledState('enabled\n')).toBe(true);
		expect(enabledState('enabled-runtime')).toBe(true);
		for (const out of ['disabled\n', 'static', 'masked', 'not-found', ''])
			expect(enabledState(out)).toBe(false);
	});

	it('is a freed size only when both sizes were read', () => {
		expect(freed(5000, 1000)).toBe(4000);
		expect(freed(1000, 5000)).toBe(0);
		expect(freed(null, 1000)).toBeNull();
		expect(freed(5000, null)).toBeNull();
	});
});
