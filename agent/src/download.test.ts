import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadVerified } from './download.ts';
import { assetFor, RESTIC_SUMS, RESTIC_VERSION } from './ops/restic-install.ts';
import { RCLONE_SUMS, RCLONE_VERSION } from './ops/rclone.ts';

const ctx = { emit: () => undefined, signal: new AbortController().signal };
afterEach(() => vi.unstubAllGlobals());

// review (whole-project analysis): the sum came from the same place as the file, so whoever could
// change the file there could change the sum with it
describe('downloadVerified', () => {
	const serve = (files: Record<string, string>) => {
		const asked: string[] = [];
		vi.stubGlobal('fetch', (url: string) => {
			asked.push(url);
			const body = files[url];
			return Promise.resolve(
				body === undefined ? new Response('', { status: 404 }) : new Response(body)
			);
		});
		return asked;
	};
	const sum = (text: string) => createHash('sha256').update(text).digest('hex');

	it('checks a file against the sum written in the code and asks for no list', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'dl-'));
		try {
			const asked = serve({ 'https://x.test/tool.bz2': 'the tool' });
			await downloadVerified('https://x.test', 'tool.bz2', `${dir}/t`, ctx, {
				'tool.bz2': sum('the tool')
			});
			expect(await readFile(`${dir}/t`, 'utf8')).toBe('the tool');
			expect(asked).toEqual(['https://x.test/tool.bz2']);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('throws a changed file away, whatever the list beside it says', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'dl-'));
		try {
			serve({
				'https://x.test/tool.bz2': 'another tool',
				'https://x.test/SHA256SUMS': `${sum('another tool')}  tool.bz2\n`
			});
			await expect(
				downloadVerified('https://x.test', 'tool.bz2', `${dir}/t`, ctx, {
					'tool.bz2': sum('the tool')
				})
			).rejects.toThrow('checksum mismatch');
			await expect(stat(`${dir}/t`)).rejects.toThrow();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('has a sum for every file of the versions it installs', () => {
		for (const machine of ['x86_64', 'aarch64'])
			expect(RESTIC_SUMS[assetFor(machine)], `restic ${RESTIC_VERSION} ${machine}`).toMatch(
				/^[0-9a-f]{64}$/
			);
		for (const arch of ['amd64', 'arm64'])
			expect(
				RCLONE_SUMS[`rclone-v${RCLONE_VERSION}-linux-${arch}.zip`],
				`rclone ${RCLONE_VERSION} ${arch}`
			).toMatch(/^[0-9a-f]{64}$/);
	});
});
