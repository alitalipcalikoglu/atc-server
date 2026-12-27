import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { handleFs } from '../../../e2e/fake-fs.ts';
import type { OpName } from '../../../src/lib/shared/agent/ops.ts';
import { callOp } from './op-call.ts';
import './fs.ts';
import './fs-du.ts';
import './fs-search.ts';
import './fs-upload.ts';
import './fs-write.ts';

// review (whole-project analysis): the browser tests run on a stand-in for the file operations, and
// nothing said when it answered differently from the agent. The same steps go to both: what is
// refused, with which code, and what an accepted step answers have to be the same.
const real = mkdtempSync(join(tmpdir(), 'fs-contract-'));
const fake = '/srv/contract';
handleFs('fs.mkdir', { path: fake }, () => undefined);
afterAll(() => rmSync(real, { recursive: true, force: true }));

type Step = [op: OpName, params: Record<string, unknown>, show?: string[]];
const b64 = (s: string) => Buffer.from(s).toString('base64');
const steps: Step[] = [
	['fs.mkdir', { path: '@/a' }, ['ok']],
	['fs.mkdir', { path: '@/a' }, ['ok']],
	['fs.write', { path: '@/a/one.txt', content: 'one' }, ['ok', 'size']],
	['fs.write', { path: '@/a/one.txt', content: 'x', createOnly: true }],
	['fs.write', { path: '@/a/one.txt', content: 'x', expectedVersion: '1:1:1' }],
	['fs.write', { path: '@/none/one.txt', content: 'x' }],
	['fs.write', { path: '@/a', content: 'x' }],
	['fs.mkdir', { path: '@/a/one.txt/sub' }],
	['fs.stat', { path: '@/a/one.txt' }, ['name', 'type', 'size', 'mode', 'target']],
	['fs.stat', { path: '@/none' }],
	['fs.sync', { paths: ['@/a', '@/none'] }, ['ok']],
	['fs.read', { path: '@/a/one.txt' }, ['size', 'content', 'encoding', 'truncated', 'binary']],
	['fs.read', { path: '@/a/one.txt', maxBytes: 2 }, ['size', 'content', 'truncated']],
	['fs.read', { path: '@/a' }],
	['fs.read', { path: '@/none' }],
	['fs.list', { path: '@/a' }, ['total']],
	['fs.list', { path: '@/a/one.txt' }],
	['fs.list', { path: '@/none' }],
	['fs.rename', { from: '@/a/one.txt', to: '@/a/two.txt' }, ['ok']],
	['fs.rename', { from: '@/a/one.txt', to: '@/a/three.txt' }],
	['fs.rename', { from: '@/a/two.txt', to: '@/none/two.txt' }],
	['fs.write', { path: '@/a/one.txt', content: 'again' }, ['ok', 'size']],
	['fs.rename', { from: '@/a/two.txt', to: '@/a/one.txt' }],
	['fs.chmod', { path: '@/a/one.txt', mode: 0o600 }, ['ok']],
	['fs.stat', { path: '@/a/one.txt' }, ['mode']],
	['fs.chmod', { path: '@/none', mode: 0o600 }],
	['fs.download', { path: '@/a/one.txt', offset: 1, length: 3 }, ['size', 'sha256', 'total']],
	['fs.download', { path: '@/a' }],
	['fs.uploadBegin', { path: '@/a/one.txt', size: 1 }],
	['fs.uploadBegin', { path: '@/none/x', size: 1 }],
	['fs.uploadChunk', { uploadId: 'none', data: b64('x') }],
	['fs.uploadEnd', { uploadId: 'none' }],
	['fs.search', { path: '@/a', query: 'ONE' }, ['truncated']],
	['fs.delete', { paths: ['@/a'], recursive: false }],
	['fs.write', { path: '@/a/two.txt', content: 'x' }, ['ok']],
	['fs.delete', { paths: ['@/a/two.txt', '@/a'], recursive: false }],
	['fs.stat', { path: '@/a/two.txt' }, ['type']],
	['fs.delete', { paths: ['@/a/none', '@/a/two.txt'], recursive: false }],
	['fs.stat', { path: '@/a/two.txt' }, ['type']],
	['fs.delete', { paths: ['@/a'], recursive: true }, ['ok', 'deleted']],
	['fs.delete', { paths: ['@/a'], recursive: true }]
];

const at = (root: string, v: unknown): unknown =>
	typeof v === 'string' ? v.replace(/^@/, root) : Array.isArray(v) ? v.map((x) => at(root, x)) : v;
const paramsAt = (root: string, p: Record<string, unknown>) =>
	Object.fromEntries(Object.entries(p).map(([k, v]) => [k, at(root, v)]));

async function answer(run: () => unknown, show: string[] = []): Promise<unknown> {
	try {
		const r = (await run()) as Record<string, unknown>;
		return Object.fromEntries(show.map((k) => [k, r[k]]));
	} catch (e) {
		return `refused: ${String((e as { code?: unknown }).code)}`;
	}
}

describe('the stand-in for the file operations', () => {
	it('answers every step as the agent does', async () => {
		const got: string[] = [];
		const want: string[] = [];
		for (const [i, [op, params, show]] of steps.entries()) {
			const line = (a: unknown) =>
				`${i + 1} ${op} ${JSON.stringify(params)} → ${JSON.stringify(a)}`;
			want.push(line(await answer(() => callOp(op, paramsAt(real, params) as never), show)));
			got.push(
				line(await answer(() => handleFs(op, paramsAt(fake, params), () => undefined), show))
			);
		}
		expect(got).toEqual(want);
	});
});
