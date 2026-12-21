import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import {
	addRegistryAccount,
	listRegistryAccounts,
	registryViews,
	removeRegistryAccount,
	syncRegistriesIfDue
} from './registry-accounts.js';
import { getSetting } from './settings.js';

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
});
const login = { host: 'ghcr.io', user: 'me', password: 'secret-word' };

describe('registry accounts', () => {
	it('checks the login, keeps the password encrypted and hands the list to the agent', async () => {
		const call = vi.fn().mockResolvedValue({ ok: true });
		await addRegistryAccount(login, db, { call });
		expect(call.mock.calls.map((c) => c[0] as string)).toEqual([
			'docker.registry.check',
			'docker.registries.set'
		]);
		expect(call.mock.calls[1]?.[1]).toEqual({ accounts: [login] });
		expect(JSON.stringify(listRegistryAccounts(db))).not.toContain('secret-word');
		expect(JSON.stringify(registryViews(db))).not.toContain('secret-word');
		// the same registry again replaces the account
		await addRegistryAccount({ ...login, user: 'other' }, db, { call });
		expect(registryViews(db).map((r) => r.user)).toEqual(['other']);
		await removeRegistryAccount('ghcr.io', db, { call });
		expect(call.mock.calls.at(-1)?.[1]).toEqual({ accounts: [] });
		expect(registryViews(db)).toEqual([]);
	});

	it('stores nothing when the registry refuses, and goes back when the agent cannot save', async () => {
		const refused = vi.fn().mockRejectedValue(new AgentError('forbidden', 'refused'));
		await expect(addRegistryAccount(login, db, { call: refused })).rejects.toThrow();
		expect(registryViews(db)).toEqual([]);

		const ok = vi.fn().mockResolvedValue({ ok: true });
		await addRegistryAccount(login, db, { call: ok });
		const full = vi.fn((op: string) =>
			op === 'docker.registries.set' ? Promise.reject(new Error('disk full')) : Promise.resolve({})
		);
		await expect(
			addRegistryAccount({ ...login, user: 'other' }, db, { call: full } as never)
		).rejects.toThrow('disk full');
		await expect(removeRegistryAccount('ghcr.io', db, { call: full } as never)).rejects.toThrow();
		expect(registryViews(db).map((r) => r.user)).toEqual(['me']);
	});

	// review: two changes at once handed their lists to the agent in either order; the agent could
	// keep the older list
	it('hands the lists over in the order the changes were made', async () => {
		const handed: string[][] = [];
		let first = true;
		const call = vi.fn(async (op: string, params: unknown) => {
			if (op !== 'docker.registries.set') return { ok: true };
			const hosts = (params as { accounts: { host: string }[] }).accounts.map((x) => x.host);
			// the first hand-over is slow: the second change must wait for it
			if (first) {
				first = false;
				await new Promise((r) => setTimeout(r, 20));
			}
			handed.push(hosts);
			return { ok: true };
		});
		await Promise.all([
			addRegistryAccount(login, db, { call } as never),
			addRegistryAccount({ ...login, host: 'quay.io' }, db, { call } as never)
		]);
		expect(handed).toEqual([['ghcr.io'], ['ghcr.io', 'quay.io']]);
	});

	// review: when the agent took the list but its answer was lost, the panel went back to the old
	// list and the agent kept the new one
	it('hands the list over again after a failed change, and keeps a mark when it cannot', async () => {
		await addRegistryAccount(login, db, { call: vi.fn().mockResolvedValue({ ok: true }) } as never);
		const handed: string[][] = [];
		let lost = 1;
		const call = vi.fn((op: string, params: unknown) => {
			if (op !== 'docker.registries.set') return Promise.resolve({ ok: true });
			handed.push((params as { accounts: { host: string }[] }).accounts.map((x) => x.host));
			return lost-- > 0 ? Promise.reject(new Error('answer lost')) : Promise.resolve({ ok: true });
		});
		await expect(
			addRegistryAccount({ ...login, host: 'quay.io' }, db, { call } as never)
		).rejects.toThrow('answer lost');
		// the new list went over, then the panel's own (old) list again
		expect(handed).toEqual([['ghcr.io', 'quay.io'], ['ghcr.io']]);
		expect(getSetting('registry_sync_due', db)).toBeUndefined();
		// the agent away: the mark stays until a later hand-over works
		const away = vi.fn().mockRejectedValue(new Error('agent away'));
		await expect(removeRegistryAccount('ghcr.io', db, { call: away } as never)).rejects.toThrow();
		expect(getSetting('registry_sync_due', db)).toBe(true);
		const back = vi.fn().mockResolvedValue({ ok: true });
		await syncRegistriesIfDue(db, { call: back } as never);
		expect(back).toHaveBeenCalledWith(
			'docker.registries.set',
			{ accounts: [expect.objectContaining({ host: 'ghcr.io' })] },
			expect.anything()
		);
		expect(getSetting('registry_sync_due', db)).toBeUndefined();
	});
});
