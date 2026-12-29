// The image of an app out of its backup: brought when it is missing, and no end of the restore
// when it does not come.
import { describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { loadSaved } from './image-saved.js';

const tag = 'localhost/atc-build/blog:20261228-101500';
const compose = JSON.stringify({ services: { blog: { image: tag } } });

const other = 'e'.repeat(64);
const same = 'a'.repeat(64);

describe('the image of an app, saved with its data', () => {
	/** `here`: what the image of the name on this server is, none without it. `loads`: as the agent. */
	const run = async (
		here: string | null,
		o: { content?: string | null; loads?: (as?: string) => string } = {}
	) => {
		const { content = same, loads = () => tag } = o;
		const ops: string[] = [];
		const lines: string[] = [];
		const asked: Record<string, unknown>[] = [];
		const answer = (op: string, params: Record<string, unknown>): unknown => {
			if (op === 'docker.images') return { images: here ? [{ tags: [tag] }] : [] };
			if (op === 'docker.image.config') return { content: here };
			if (op !== 'docker.image.load') return { ok: true };
			asked.push(params);
			return { ok: true, image: loads(params.as as string | undefined) };
		};
		const agent = {
			call: (op: string, params: Record<string, unknown>) => {
				ops.push(op);
				return Promise.resolve().then(() => answer(op, params));
			}
		} as unknown as AgentLike;
		const dump = vi.fn(() => Promise.resolve());
		const emit = (l: string) => lines.push(l);
		const file = '/w/image.tar';
		const next = await loadSaved('blog', compose, { agent, emit, file, content, dump });
		return { ops, dump, asked, next, said: lines.join('\n') };
	};

	it('comes out of the backup when it is not on the server, held to what was saved', async () => {
		const { ops, dump, asked, next } = await run(null);
		expect(dump).toHaveBeenCalledOnce();
		expect(ops).toEqual(['docker.images', 'docker.image.load', 'fs.delete']);
		expect(asked).toEqual([{ path: '/w/image.tar', tag, content: same }]);
		expect(next).toBeNull();
	});
	it('is left alone when the very same one is there', async () => {
		const { ops, dump } = await run(same);
		expect(dump).not.toHaveBeenCalled();
		expect(ops).toEqual(['docker.images', 'docker.image.config']);
	});
	// regression: any image of that name passed for the one of the backup
	it('comes under another name where another image has its own', async () => {
		const { asked, next, said } = await run(other, { loads: (as) => as! });
		const as = asked[0]?.as as string;
		expect(as).toMatch(/^localhost\/atc-build\/blog:\d{8}-\d{6}$/);
		expect(as > tag).toBe(true);
		expect(JSON.parse(next!)).toEqual({ services: { blog: { image: as } } });
		expect(said).toContain('another image here');
	});
	it('has the agent compare them when the backup does not say what it was', async () => {
		const { dump, asked, next } = await run(same, { content: null });
		expect(dump).toHaveBeenCalledOnce();
		expect(asked[0]).toMatchObject({ tag, as: expect.any(String) as string });
		expect(asked[0]).not.toHaveProperty('content');
		expect(next).toBeNull();
	});
	it('says so when it does not come, and leaves nothing behind', async () => {
		const loads = () => {
			throw new Error('cut short');
		};
		const { ops, said, next } = await run(null, { loads });
		expect(said).toContain('cut short');
		expect(ops.at(-1)).toBe('fs.delete');
		expect(next).toBeNull();
	});
});
