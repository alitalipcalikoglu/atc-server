// Accounts of private image registries: one per registry, the password encrypted at rest. The agent
// gets the whole list after every change and when the panel starts; it signs in with it for pulls,
// stacks and the checks for new versions.
import { asc, eq } from 'drizzle-orm';
import { agent } from '#lib/server/agent/client.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { registryAccount } from '#lib/server/db/schema.js';
import type { RegistryAccountView } from '#lib/docker.js';

export type RegistryAccountRow = typeof registryAccount.$inferSelect;
type AgentLike = Pick<typeof agent, 'call'>;

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

export const listRegistryAccounts = (db: Db = getDb()): RegistryAccountRow[] =>
	db.select().from(registryAccount).orderBy(asc(registryAccount.host)).all();

export const registryViews = (db: Db = getDb()): RegistryAccountView[] =>
	listRegistryAccounts(db).map((r) => ({ host: r.host, user: r.user, checkedAt: r.checkedAt }));

/** Hands every account to the agent, which replaces the ones it has. */
export async function syncRegistries(db: Db = getDb(), a: AgentLike = agent): Promise<void> {
	if (fake()) return;
	const accounts = listRegistryAccounts(db).map((r) => ({
		host: r.host,
		user: r.user,
		password: decryptSecret(r.passwordEnc)
	}));
	await a.call('docker.registries.set', { accounts }, { timeoutMs: 20_000 });
}

/** Signs in first: a login the registry refuses is never stored. */
export async function addRegistryAccount(
	input: { host: string; user: string; password: string },
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	if (fake()) {
		if (input.password === 'wrong-password') throw new Error('the registry refused the login');
	} else await a.call('docker.registry.check', input, { timeoutMs: 60_000 });
	const now = new Date().toISOString();
	const before = db
		.select()
		.from(registryAccount)
		.where(eq(registryAccount.host, input.host))
		.get();
	const values = {
		user: input.user,
		passwordEnc: encryptSecret(input.password),
		checkedAt: now,
		updatedAt: now
	};
	db.insert(registryAccount)
		.values({ host: input.host, createdAt: now, ...values })
		.onConflictDoUpdate({ target: registryAccount.host, set: values })
		.run();
	try {
		await syncRegistries(db, a);
	} catch (e) {
		// the list on the page is the list the server uses
		db.delete(registryAccount).where(eq(registryAccount.host, input.host)).run();
		if (before) db.insert(registryAccount).values(before).run();
		throw e;
	}
}

export async function removeRegistryAccount(
	host: string,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	const before = db.select().from(registryAccount).where(eq(registryAccount.host, host)).get();
	if (!before) return;
	db.delete(registryAccount).where(eq(registryAccount.host, host)).run();
	try {
		await syncRegistries(db, a);
	} catch (e) {
		db.insert(registryAccount).values(before).run();
		throw e;
	}
}
