import { describe, expect, it, vi } from 'vitest';
import { Socket } from 'node:net';

// the resources of the op are worked out slowly: a cancel arrives in the meantime
let release: () => void = () => undefined;
vi.mock('./resource-lock.ts', async (orig) => {
	const actual = await orig<typeof import('./resource-lock.ts')>();
	return {
		...actual,
		resourcesOf: () => new Promise<[]>((go) => (release = () => go([])))
	};
});

// what the guards do before an op begins, as long as a test wants it to take
let guarding: Promise<void> | null = null;
vi.mock('./memory-guard.ts', async (orig) => ({
	...(await orig<typeof import('./memory-guard.ts')>()),
	guardMemory: () => guarding ?? Promise.resolve()
}));

const { endFollowers, handleLine } = await import('./server.ts');
const { defineOp } = await import('./ops/registry.ts');
let ran = false;
defineOp(
	'journal.follow' as never,
	(() => {
		ran = true;
		return Promise.resolve({ ended: true });
	}) as never
);

describe('agent.cancel before the resources are known', () => {
	// review: the op was registered only after its resources were resolved, so a cancel in between
	// found nothing and the op ran for nobody
	it('reaches the op, which then never starts', async () => {
		ran = false;
		const sock = new Socket();
		const written: string[] = [];
		sock.write = (chunk: string) => {
			written.push(String(chunk));
			return true;
		};
		Object.defineProperty(sock, 'writable', { value: true });
		const inflight = new Map<string, AbortController>();
		const run = handleLine(
			sock,
			JSON.stringify({ id: 'f1', op: 'journal.follow', params: {} }),
			inflight
		);
		await vi.waitFor(() => expect(inflight.has('f1')).toBe(true));
		await handleLine(
			sock,
			JSON.stringify({ id: 'c1', op: 'agent.cancel', params: { id: 'f1' } }),
			inflight
		);
		release();
		await run;
		expect(ran).toBe(false);
		// audit 2026-12-26: it stayed among those that follow something for as long as the agent ran
		expect(endFollowers()).toBe(0);
		expect(written.map((w) => JSON.parse(w) as object)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: 'c1', result: { cancelled: true } }),
				expect.objectContaining({
					id: 'f1',
					ok: false,
					error: expect.objectContaining({ code: 'cancelled' }) as unknown
				})
			])
		);
		expect(inflight.size).toBe(0);
	});
});

// quality review 2026-12-26: a cancel during the guards was told "cancelled" and the op began
describe('agent.cancel while the guards look', () => {
	it('reaches the op, which then never starts', async () => {
		ran = false;
		let pass: () => void = () => undefined;
		guarding = new Promise((go) => (pass = go));
		const sock = new Socket();
		const written: string[] = [];
		sock.write = (chunk: string) => {
			written.push(String(chunk));
			return true;
		};
		Object.defineProperty(sock, 'writable', { value: true });
		const inflight = new Map<string, AbortController>();
		const frame = JSON.stringify({ id: 'g1', op: 'journal.follow', params: {} });
		const run = handleLine(sock, frame, inflight);
		await vi.waitFor(() => expect(inflight.has('g1')).toBe(true));
		release();
		await new Promise((r) => setTimeout(r, 20));
		inflight.get('g1')!.abort();
		pass();
		await run;
		guarding = null;
		expect(ran).toBe(false);
		expect(written.map((w) => JSON.parse(w) as object)).toEqual([
			expect.objectContaining({
				id: 'g1',
				ok: false,
				error: expect.objectContaining({ code: 'cancelled' }) as unknown
			})
		]);
	});
});

// review (whole-project analysis): a second request under an id in use took over the first one's
// cancel handle; neither could be stopped, and the first one's end removed the second one's entry
describe('an id that is in use', () => {
	it('is refused, and the first operation keeps its handle', async () => {
		const sock = new Socket();
		const written: string[] = [];
		sock.write = (chunk: string) => {
			written.push(String(chunk));
			return true;
		};
		Object.defineProperty(sock, 'writable', { value: true });
		const inflight = new Map<string, AbortController>();
		const frame = JSON.stringify({ id: 'same', op: 'journal.follow', params: {} });
		const first = handleLine(sock, frame, inflight);
		await vi.waitFor(() => expect(inflight.has('same')).toBe(true));
		const handle = inflight.get('same');
		await handleLine(sock, frame, inflight);
		expect(inflight.get('same')).toBe(handle);
		expect(written.map((w) => JSON.parse(w) as object)).toEqual([
			expect.objectContaining({
				id: 'same',
				ok: false,
				error: expect.objectContaining({ code: 'conflict' }) as unknown
			})
		]);
		release();
		await first;
		expect(inflight.size).toBe(0);
	});
});
