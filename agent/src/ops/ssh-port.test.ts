import { beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({
	kept: null as ((state: { port: number }) => Promise<void>) | null,
	ports: [2222],
	rules: [] as { num: number; to: string; comment: string | null }[],
	removed: [] as number[]
}));
vi.mock('../undo.ts', async (actual) => ({
	...(await actual<typeof import('../undo.ts')>()),
	onUndo: (area: string, _back: unknown, kept: typeof seen.kept) => {
		if (area === 'ssh') seen.kept = kept;
	}
}));
vi.mock('../sshd-settings.ts', async (actual) => ({
	...(await actual<typeof import('../sshd-settings.ts')>()),
	sshdConfig: () => Promise.resolve({ port: seen.ports[0], ports: seen.ports })
}));
vi.mock('../os/index.ts', async (actual) => ({
	...(await actual<typeof import('../os/index.ts')>()),
	platform: () => ({
		firewall: {
			status: () => Promise.resolve({ active: true, rules: seen.rules }),
			remove: (num: number) => Promise.resolve(void seen.removed.push(num))
		}
	})
}));
await import('./ssh.ts');

// regression: the port SSH had left stayed open to everybody
describe('the port SSH moved away from', () => {
	beforeEach(() => {
		seen.removed = [];
		seen.ports = [2222];
		seen.rules = [
			{ num: 1, to: '2222/tcp', comment: 'ssh (atc)' },
			{ num: 2, to: '22/tcp', comment: 'ssh (atc)' }
		];
	});

	it('is closed once the change is kept', async () => {
		await seen.kept!({ port: 22 });
		expect(seen.removed).toEqual([2]);
	});

	it('stays open while SSH listens there, or by a rule somebody else made', async () => {
		seen.ports = [2222, 22];
		await seen.kept!({ port: 22 });
		seen.ports = [2222];
		seen.rules[1]!.comment = 'my own';
		await seen.kept!({ port: 22 });
		expect(seen.removed).toEqual([]);
	});
});
