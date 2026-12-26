import { describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call } }));

import {
	contentDisposition,
	fileHeaders,
	mimeFor,
	runCompress,
	runExtract,
	uploadQuery
} from './files.js';

describe('file helpers', () => {
	it('builds a content-disposition with an ascii fallback and utf-8 name', () => {
		expect(contentDisposition('/srv/rapor ğü.pdf')).toBe(
			`attachment; filename="rapor __.pdf"; filename*=UTF-8''rapor%20%C4%9F%C3%BC.pdf`
		);
		expect(contentDisposition('/x/a"b.txt', true)).toContain('inline; filename="a_b.txt"');
	});
	it('guesses a mime type by extension', () => {
		expect(mimeFor('/a/b.JSON')).toBe('application/json');
		expect(mimeFor('/a/b.bin')).toBe('application/octet-stream');
	});
	// regression (audit): a page stored on the server ran as the panel when opened with inline=1
	it('never lets a file run on the address of the panel', () => {
		for (const name of ['a.html', 'a.svg', 'a.js', 'a.xml', 'a.pdf', 'a.txt']) {
			const h = fileHeaders(`/srv/${name}`, true);
			expect(h['content-disposition'], name).toMatch(/^attachment/);
			expect(h['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
		}
		expect(fileHeaders('/srv/a.html', true)['content-type']).toBe('application/octet-stream');
		// the preview draws both in an <img>, which needs the type
		expect(fileHeaders('/srv/a.svg', true)['content-type']).toBe('image/svg+xml');
		const png = fileHeaders('/srv/a.png', true);
		expect(png['content-type']).toBe('image/png');
		expect(png['content-disposition']).toMatch(/^inline/);
		expect(fileHeaders('/srv/a.png', false)['content-disposition']).toMatch(/^attachment/);
	});
	it('parses the upload query', () => {
		expect(uploadQuery.parse({ path: '/srv/x', overwrite: '1' })).toEqual({
			path: '/srv/x',
			overwrite: true
		});
		expect(uploadQuery.safeParse({ path: 'relative' }).success).toBe(false);
		// audit 2026-12-23: a parameter nobody knows was passed over in silence
		expect(uploadQuery.safeParse({ path: '/srv/x', mode: '777' }).success).toBe(false);
		// a page from before the update still names the size
		expect(uploadQuery.safeParse({ path: '/srv/x', size: '5' }).success).toBe(true);
		expect(uploadQuery.safeParse({ path: '/srv/x', size: '-5' }).success).toBe(false);
	});
});

describe('archive jobs', () => {
	it('forwards agent log lines and progress as job output', async () => {
		call.mockImplementationOnce(
			(_op: string, _p: unknown, o: { onEvent: (e: string, d: unknown) => void }) => {
				o.onEvent('log', { line: 'reading' });
				o.onEvent('progress', { entries: 2, total: 5 });
				o.onEvent('log', { line: 42 });
				return Promise.resolve({ ok: true, entries: 5, bytes: 9 });
			}
		);
		const lines: string[] = [];
		const params = { archive: '/a.zip', dest: '/a', stripTop: false };
		await expect(runExtract((l) => lines.push(l), params)).resolves.toMatchObject({ entries: 5 });
		expect(lines).toEqual(['/a.zip -> /a', 'reading', '2 / 5']);
		expect(call).toHaveBeenCalledWith('fs.extract', params, expect.any(Object));
	});
	it('lets a failing compress reject so the job ends failed', async () => {
		call.mockRejectedValueOnce(new Error('disk full'));
		await expect(
			runCompress(() => undefined, { paths: ['/a'], archive: '/a.zip', format: 'zip' })
		).rejects.toThrow('disk full');
	});
});

// review (whole-project analysis): the agent sent the whole file at once and it waited in the panel
describe('downloadStream', () => {
	const file = Buffer.alloc(3 * 1024 * 1024 + 500, 7);
	const fakeAgent = () => {
		const asked: { offset: number; length: number }[] = [];
		return {
			asked,
			call: ((
				_op: string,
				params: { offset: number; length: number },
				opts: { onEvent: (e: string, d: unknown) => void }
			) => {
				asked.push({ offset: params.offset, length: params.length });
				const part = file.subarray(params.offset, params.offset + params.length);
				for (let i = 0; i < part.length; i += 256 * 1024)
					opts.onEvent('log', { chunk: part.subarray(i, i + 256 * 1024).toString('base64') });
				return Promise.resolve({ size: part.length, sha256: '', total: file.length });
			}) as never
		};
	};

	it('asks for the next piece only when the reader has taken the last one', async () => {
		const { downloadStream, DOWNLOAD_PIECE } = await import('./files.js');
		const from = fakeAgent();
		const reader = downloadStream('/srv/big.bin', { from }).getReader();
		await new Promise((r) => setTimeout(r, 20));
		// nobody reads: one piece is here, the rest of the file is still on the disk
		expect(from.asked).toEqual([{ offset: 0, length: DOWNLOAD_PIECE }]);
		let got = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			got += value.length;
		}
		expect(got).toBe(file.length);
		expect(from.asked.map((a) => a.offset)).toEqual([0, 1, 2, 3].map((n) => n * DOWNLOAD_PIECE));
	});

	it('ends at the size the response was announced with', async () => {
		const { downloadStream } = await import('./files.js');
		const from = fakeAgent();
		const reader = downloadStream('/srv/big.bin', { from, size: 1_500_000 }).getReader();
		let got = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			got += value.length;
		}
		expect(got).toBe(1_500_000);
	});
});
