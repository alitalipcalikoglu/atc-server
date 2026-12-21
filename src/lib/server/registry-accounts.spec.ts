import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import {
	addRegistryAccount,
	listRegistryAccounts,
	registryViews,
	removeRegistryAccount
} from './registry-accounts.js';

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
});
