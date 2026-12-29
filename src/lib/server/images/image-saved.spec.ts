// The image of an app out of its backup: brought when it is missing, and no end of the restore
// when it does not come.
import { describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { loadSaved } from './image-saved.js';

const tag = 'localhost/atc-build/blog:20261228-101500';
const compose = JSON.stringify({ services: { blog: { image: tag } } });

describe('the image of an app, saved with its data', () => {
	const run = async (here: string[], fails = false) => {
		const ops: string[] = [];
		const lines: string[] = [];
		const agent = {
			call: (op: string) => {
				ops.push(op);
				if (op === 'docker.images') return Promise.resolve({ images: [{ tags: here }] });
				if (op === 'docker.image.load' && fails) return Promise.reject(new Error('cut short'));
				return Promise.resolve({ ok: true });
			}
		} as unknown as AgentLike;
		const dump = vi.fn(() => Promise.resolve());
		const emit = (l: string) => lines.push(l);
		await loadSaved('blog', compose, { agent, emit, file: '/w/image.tar', dump });
		return { ops, dump, said: lines.join('\n') };
	};

	it('comes out of the backup when it is not on the server', async () => {
		const { ops, dump } = await run([]);
		expect(dump).toHaveBeenCalledOnce();
		expect(ops).toEqual(['docker.images', 'docker.image.load', 'fs.delete']);
	});
	it('is left alone when it is there', async () => {
		const { ops, dump } = await run([tag]);
		expect(dump).not.toHaveBeenCalled();
		expect(ops).toEqual(['docker.images']);
	});
	it('says so when it does not come, and leaves nothing behind', async () => {
		const { ops, said } = await run([], true);
		expect(said).toContain('cut short');
		expect(ops.at(-1)).toBe('fs.delete');
	});
});
