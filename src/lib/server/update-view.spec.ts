import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { releaseNotes } from './update-view.js';

describe('releaseNotes', () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	it("reads the version's section from the release's own CHANGELOG.md", async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-release-'));
		dirs.push(dir);
		writeFileSync(join(dir, 'CHANGELOG.md'), '## [1.2.0] - x\n- two\n\n## [1.1.0] - y\n- one\n');
		expect(await releaseNotes(dir, '1.2.0')).toBe('- two');
		expect(await releaseNotes(dir, '1.0.0')).toBe('');
	});

	it('is empty when the release has no CHANGELOG.md', async () => {
		expect(await releaseNotes(join(tmpdir(), 'atc-no-such-release'), '1.2.0')).toBe('');
	});
});
