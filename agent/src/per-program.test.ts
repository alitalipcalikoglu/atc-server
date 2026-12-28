// regression: every load of a page started caddy, restic and rclone only to read their version
import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { perProgram } from './per-program.ts';

const dir = mkdtempSync(join(tmpdir(), 'per-program-'));
afterAll(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe('what a program says of itself', () => {
	it('is asked once, and again when its file is another one', async () => {
		vi.stubEnv('PATH', `/nowhere:${dir}`);
		const ask = vi.fn((bin: string) => Promise.resolve(`${bin} ${ask.mock.calls.length}`));
		const version = perProgram(ask);
		await writeFile(join(dir, 'tool'), 'one');
		expect(await version('tool')).toBe('tool 1');
		expect(await version('tool')).toBe('tool 1');
		await writeFile(join(dir, 'tool'), 'another');
		expect(await version('tool')).toBe('tool 2');
		// by its path it is a program of its own
		expect(await version(join(dir, 'tool'))).toMatch(/ 3$/);
		expect(ask).toHaveBeenCalledTimes(3);
	});

	it('keeps no failure, and nothing of a program that is not there', async () => {
		await writeFile(join(dir, 'late'), 'x');
		const ask = vi
			.fn<(bin: string) => Promise<string>>()
			.mockRejectedValueOnce(new Error('busy'))
			.mockResolvedValue('1.0');
		const version = perProgram(ask);
		await expect(version(join(dir, 'late'))).rejects.toThrow('busy');
		expect(await version(join(dir, 'late'))).toBe('1.0');
		await version(join(dir, 'none'));
		await version(join(dir, 'none'));
		expect(ask).toHaveBeenCalledTimes(4);
	});
});
