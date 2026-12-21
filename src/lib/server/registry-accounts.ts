// Accounts of private image registries: one per registry, the password encrypted at rest. The agent
// gets the whole list after every change and when the panel starts; it signs in with it for pulls,
// stacks and the checks for new versions.
import { oneAtATime } from '#lib/server/one-at-a-time.js';
import { asc, eq } from 'drizzle-orm';
import { agent } from '#lib/server/agent/client.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { registryAccount } from '#lib/server/db/schema.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import type { RegistryAccountView } from '#lib/docker.js';

export type RegistryAccountRow = typeof registryAccount.$inferSelect;
type AgentLike = Pick<typeof agent, 'call'>;

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

export const listRegistryAccounts = (db: Db = getDb()): RegistryAccountRow[] =>
	db.select().from(registryAccount).orderBy(asc(registryAccount.host)).all();

export const registryViews = (db: Db = getDb()): RegistryAccountView[] =>
	listRegistryAccounts(db).map((r) => ({ host: r.host, user: r.user, checkedAt: r.checkedAt }));

/**
 * Every change of the accounts, with its hand-over to the agent, one at a time: two changes at once
 * could hand over their lists in the other order, and the agent would keep an older one.
 */
const accountsTurn = oneAtATime();

/** Hands every account to the agent, which replaces the ones it has. */
export function syncRegistries(db: Db = getDb(), a: AgentLike = agent): Promise<void> {
	return accountsTurn(() => handOver(db, a));
}

async function handOver(db: Db, a: AgentLike): Promise<void> {
	if (fake()) return;
	const accounts = listRegistryAccounts(db).map((r) => ({
		host: r.host,
		user: r.user,
		password: decryptSecret(r.passwordEnc)
	}));
	await a.call('docker.registries.set', { accounts }, { timeoutMs: 20_000 });
	if (getSetting('registry_sync_due', db)) deleteSetting('registry_sync_due', db);
}

/**
 * After a hand-over that failed: the agent may have taken the list all the same (only its answer
 * was lost). The list as the panel has it again goes over once more; when that fails too, a mark
 * stays and the start and the nightly maintenance hand it over (syncRegistriesIfDue).
 */
async function reconcile(db: Db, a: AgentLike): Promise<void> {
	await handOver(db, a).catch(() => setSetting('registry_sync_due', true, db));
}

/** The nightly maintenance: the hand-over a failed change left due. */
export async function syncRegistriesIfDue(db: Db = getDb(), a: AgentLike = agent): Promise<void> {
	if (getSetting('registry_sync_due', db)) await syncRegistries(db, a);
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
	await accountsTurn(() => storeAccount(input, db, a));
}

async function storeAccount(
	input: { host: string; user: string; password: string },
	db: Db,
	a: AgentLike
): Promise<void> {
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
		await handOver(db, a);
	} catch (e) {
		// the list on the page is the list the server uses
		db.delete(registryAccount).where(eq(registryAccount.host, input.host)).run();
		if (before) db.insert(registryAccount).values(before).run();
		await reconcile(db, a);
		throw e;
	}
}

export function removeRegistryAccount(
	host: string,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	return accountsTurn(() => dropAccount(host, db, a));
}

async function dropAccount(host: string, db: Db, a: AgentLike): Promise<void> {
	const before = db.select().from(registryAccount).where(eq(registryAccount.host, host)).get();
	if (!before) return;
	db.delete(registryAccount).where(eq(registryAccount.host, host)).run();
	try {
		await handOver(db, a);
	} catch (e) {
		db.insert(registryAccount).values(before).run();
		await reconcile(db, a);
		throw e;
	}
}
