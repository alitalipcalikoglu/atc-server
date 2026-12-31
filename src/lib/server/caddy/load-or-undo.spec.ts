import { beforeEach, describe, expect, it, vi } from 'vitest';

const caddy = vi.hoisted(() => ({
	applyCaddy: vi.fn<() => Promise<unknown>>(),
	caddyAfterUndo: vi.fn()
}));
vi.mock('#lib/server/caddy/load.js', () => caddy);
const { caddyOrUndo, loadOrUndo, refusedByCaddy } = await import('./load-or-undo.js');
const { standbyDefaults } = await import('#lib/server/apps/deploy-standby.js');
const { standbyPort } = await import('#lib/server/apps/standby.js');

beforeEach(() => {
	caddy.applyCaddy.mockReset().mockResolvedValue(undefined);
	caddy.caddyAfterUndo.mockReset();
});

describe('a change that is saved and then loaded', () => {
	it('stays when Caddy takes it', async () => {
		const undo = vi.fn();
		await expect(loadOrUndo(undo, () => Promise.resolve('in force'))).resolves.toBe('in force');
		await caddyOrUndo(undo);
		expect(undo).not.toHaveBeenCalled();
		expect(caddy.caddyAfterUndo).not.toHaveBeenCalled();
	});

	it('is taken back before the records are loaded again, by the load it was given', async () => {
		const order: string[] = [];
		const lost = new Error('no answer');
		const apply = () => Promise.resolve();
		caddy.caddyAfterUndo.mockImplementation(() => order.push('again'));
		await expect(
			loadOrUndo(
				() => order.push('undo'),
				() => Promise.reject(lost),
				apply
			)
		).rejects.toBe(lost);
		expect(order).toEqual(['undo', 'again']);
		expect(caddy.caddyAfterUndo).toHaveBeenCalledWith(lost, apply);
		// for the person in their language, for the audit log as it happened
		let said: unknown;
		try {
			refusedByCaddy(lost);
		} catch (e) {
			said = e;
		}
		expect(said).toMatchObject({ cause: lost });
		expect((said as Error).message).toContain('no answer');
	});

	// regression: the answer was lost after Caddy had taken the port of the stand-in; the stand-in was
	// removed and nothing loaded Caddy again, so the visitors stayed with a port nobody listens on
	it('is tried again where the visitors of an app were sent to its stand-in', async () => {
		const lost = new Error('no answer');
		caddy.applyCaddy.mockRejectedValue(lost);
		await expect(standbyDefaults.route('shop', 4100)).rejects.toBe(lost);
		expect(standbyPort('shop')).toBeUndefined();
		expect(caddy.caddyAfterUndo).toHaveBeenCalledWith(lost, expect.any(Function));
	});
});
