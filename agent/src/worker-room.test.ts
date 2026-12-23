// A worker process asks the agent for the room of its work and writes nothing before the answer.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runInWorker } from './worker-process.ts';
import { transfer } from './ops/transfer.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

const base = mkdtempSync(join(tmpdir(), 'atc-room-'));
const entry = process.argv[1]!;
beforeAll(async () => {
	await build({
		stdin: {
			contents: `import './ops/transfer.ts';
				import { workerMain } from './worker-process.ts';
				process.exit(await workerMain(process.argv[3]));`,
			resolveDir: resolve('agent/src'),
			loader: 'ts'
		},
		bundle: true,
		platform: 'node',
		format: 'esm',
		outfile: join(base, 'worker.mjs'),
		banner: {
			js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
		}
	});
	process.argv[1] = join(base, 'worker.mjs');
	writeFileSync(join(base, 'from'), 'x'.repeat(1000));
});
afterAll(() => {
	process.argv[1] = entry;
	rmSync(base, { recursive: true, force: true });
});
const signal = new AbortController().signal;
const copy = (to: string, room: (bytes: number) => Promise<void>, move = false) =>
	runInWorker(
		'fs.transfer',
		{ from: join(base, move ? 'moved' : 'from'), to: join(base, to), move },
		{ emit: () => undefined, signal, room }
	);

it('waits for the room of a copy, and leaves nothing when it is refused', async () => {
	let written = true;
	const room = vi.fn(async () => {
		await new Promise((r) => setTimeout(r, 200));
		written = existsSync(join(base, 'to'));
	});
	expect(await copy('to', room)).toMatchObject({ bytes: 1000, files: 1 });
	expect(room).toHaveBeenCalledWith(1000);
	expect(written).toBe(false);

	const full = new AgentError('no_space', 'full', { disk: { path: '/x' } });
	await expect(copy('no', () => Promise.reject(full))).rejects.toMatchObject({
		code: 'no_space',
		detail: { disk: { path: '/x' } }
	});
	expect(existsSync(join(base, 'no'))).toBe(false);
});

it('a move on one disk does not ask', async () => {
	writeFileSync(join(base, 'moved'), 'x');
	const room = vi.fn(() => Promise.reject(new Error('asked')));
	expect(await copy('there', room, true)).toMatchObject({ bytes: 0 });
	expect(room).not.toHaveBeenCalled();
	// one that has to copy does
	const refused = transfer(join(base, 'there'), join(base, 'other'), true, {
		forceCopy: true,
		room
	});
	await expect(refused).rejects.toThrow('asked');
	expect(existsSync(join(base, 'there'))).toBe(true);
});
