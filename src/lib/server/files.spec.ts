import { describe, expect, it, vi } from 'vitest';

const call = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call } }));

import { contentDisposition, mimeFor, runCompress, runExtract, uploadQuery } from './files.js';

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
	it('parses the upload query', () => {
		expect(uploadQuery.parse({ path: '/srv/x', overwrite: '1' })).toEqual({
			path: '/srv/x',
			overwrite: true
		});
		expect(uploadQuery.safeParse({ path: 'relative' }).success).toBe(false);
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
