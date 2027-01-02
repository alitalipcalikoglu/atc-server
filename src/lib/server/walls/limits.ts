// What the hosted apps may reach: where they connect to outside this server (`egress`) and which of
// its other services they use (`reach`). Both stand in the app's own record: they go with the app
// and come back with it. The agent gets all of them at once and keeps them in force
// (agent/src/ops/walls.ts).
import { eq, isNotNull, or } from 'drizzle-orm';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { containerNameFor, mentionedDatabases } from '#lib/server/databases/rows.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { app, stack } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { storedEnv } from '#lib/server/platform/stored-env.js';
import { storedList } from '#lib/server/platform/stored-list.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import {
	destinationText,
	parseDestination,
	type Destination,
	type WallKind
} from '#lib/shared/walls.js';
import type { ReachItem } from '#lib/walls.js';

type Target = OpParams<'walls.apply'>['targets'][number];
/** The first one installs a package. */
const APPLY_MS = 5 * 60_000;
const inTurn = oneAtATime();

export const destinations = (stored: string | null): Destination[] =>
	storedList(stored ?? '[]', () => []).flatMap((line) => parseDestination(line) ?? []);

const ITEM = /^(db|app|stack|port|container):(.+)$/;
export const reachItems = (stored: string | null): ReachItem[] =>
	storedList(stored ?? '[]', () => []).filter((x): x is ReachItem => ITEM.test(x));

/** The services behind the items, as the agent knows them; an app that is gone is left out. */
function nearOf(items: readonly ReachItem[], db: Db): NonNullable<Target['near']> {
	const near = { ports: [] as number[], containers: [] as string[], stacks: [] as string[] };
	for (const item of new Set(items)) {
		const [, kind, id = ''] = ITEM.exec(item) ?? [];
		if (kind === 'stack') near.stacks.push(id);
		if (kind === 'port') near.ports.push(Number(id));
		if (kind === 'container') near.containers.push(id);
		// by its name, there or not: one that is brought back is open at once
		if (kind === 'db') near.containers.push(containerNameFor(id));
		if (kind === 'app') {
			const row = db.select({ port: app.port }).from(app).where(eq(app.id, id)).get();
			if (row) near.ports.push(row.port);
		}
	}
	return near;
}

/** The databases the variables of an app name: what it is told to use, it may use. */
export const namedBy = (row: { envEnc: string }, db: Db) =>
	mentionedDatabases(Object.values(storedEnv(row.envEnc)), db);

/** The ports of this server they name: `localhost:6379`, `redis://127.0.0.1:6379/0`. */
export const portsNamedBy = (row: { envEnc: string }): number[] => [
	...new Set(
		Object.values(storedEnv(row.envEnc)).flatMap((v) =>
			[...v.matchAll(/(?:127\.0\.0\.1|\blocalhost|\[::1\]):(\d{1,5})(?!\d)/g)]
				.map((m) => Number(m[1]))
				.filter((n) => n > 0 && n < 65_536)
		)
	)
];
const namedItems = (row: { envEnc: string }, db: Db): ReachItem[] => [
	...namedBy(row, db).map((d) => `db:${d.id}` as const),
	...portsNamedBy(row).map((n) => `port:${n}` as const)
];

const allowOf = (egress: string | null) => (egress === null ? null : destinations(egress));

const targets = (db: Db): Target[] => [
	...db
		.select()
		.from(app)
		.where(or(isNotNull(app.egress), isNotNull(app.reach)))
		.all()
		.map((r) => ({
			kind: 'app' as const,
			target: r.user,
			allow: allowOf(r.egress),
			near: r.reach === null ? null : nearOf([...reachItems(r.reach), ...namedItems(r, db)], db)
		})),
	...db
		.select()
		.from(stack)
		.where(or(isNotNull(stack.egress), isNotNull(stack.reach)))
		.all()
		.map((r) => ({
			kind: 'stack' as const,
			target: r.name,
			allow: allowOf(r.egress),
			near: r.reach === null ? null : nearOf(reachItems(r.reach), db)
		}))
];

async function apply(db: Db, a: AgentLike): Promise<void> {
	const list = targets(db);
	if (!list.length && (await a.call('walls.status', {}, { timeoutMs: 20_000 })).state === 'off')
		return;
	await a.call('walls.apply', { targets: list }, { timeoutMs: APPLY_MS });
}

/** Gives the server what the panel holds. Each call reads the records when its turn comes. */
export const applyWalls = (db: Db = getDb(), a: AgentLike = agent): Promise<void> =>
	inTurn(() => apply(db, a));

/** After an app was removed or brought back: its rules follow, and nobody waits for them. */
export const followWalls = (db: Db = getDb(), a: AgentLike = agent): void =>
	void applyWalls(db, a).catch((err: unknown) =>
		log.warn({ err }, 'what the apps may reach was not brought up to date')
	);

/**
 * Before an app starts or a step of it runs: its rules, when it has any. Neither a deploy nor a
 * restore fails over them, but both say that the app runs without.
 */
export async function wallsFirst(
	row: { egress?: string | null; reach?: string | null },
	emit: (line: string) => void,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	if (row.egress != null || row.reach != null)
		await applyWalls(db, a).catch((err: unknown) =>
			emit(`!! what the app may reach is not limited yet: ${errMessage(err)}`)
		);
}

/** The two lists of an app that is brought back: a limit of today is not taken off by an old copy. */
export const keepLimits = <T extends { egress?: string | null; reach?: string | null }>(
	saved: T,
	current: { egress?: string | null; reach?: string | null } | undefined
): T => ({
	...saved,
	egress: saved.egress ?? current?.egress ?? null,
	reach: saved.reach ?? current?.reach ?? null
});

/**
 * The databases a stack's files name are opened for it when they are saved: what the administrator
 * writes there is the wish to use them. One that is not limited stays so.
 */
export function noteReach(name: string, texts: readonly string[], db: DbOrTx = getDb()): void {
	const row = stored.stack.read(db, name);
	if (row?.reach == null) return;
	const found = mentionedDatabases(texts, db).map((d) => `db:${d.id}`);
	const next = [...new Set([...reachItems(row.reach), ...found])];
	stored.stack.write(db, name, { reach: JSON.stringify(next) });
}

type Limits = { egress: string | null; reach: string | null };
const stored = {
	app: {
		read: (db: DbOrTx, id: string): Limits | undefined =>
			db.select({ egress: app.egress, reach: app.reach }).from(app).where(eq(app.id, id)).get(),
		write: (db: DbOrTx, id: string, v: Partial<Limits>) =>
			void db.update(app).set(v).where(eq(app.id, id)).run()
	},
	stack: {
		read: (db: DbOrTx, id: string): Limits | undefined =>
			db
				.select({ egress: stack.egress, reach: stack.reach })
				.from(stack)
				.where(eq(stack.name, id))
				.get(),
		write: (db: DbOrTx, id: string, v: Partial<Limits>) =>
			void db.update(stack).set(v).where(eq(stack.name, id)).run()
	}
};

export const hasRecord = (kind: WallKind, id: string, db: Db = getDb()): boolean =>
	stored[kind].read(db, id) !== undefined;

/**
 * Saves one of the two lists (`null`: no limit) and sets the rules. Rules the server did not take
 * are not kept: the page would show a limit that is not there.
 */
export const saveLimit = (
	kind: WallKind,
	id: string,
	what: keyof Limits,
	list: readonly string[] | null,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> =>
	inTurn(async () => {
		const before = stored[kind].read(db, id)?.[what] ?? null;
		stored[kind].write(db, id, { [what]: list && JSON.stringify(list) });
		try {
			await apply(db, a);
		} catch (err) {
			stored[kind].write(db, id, { [what]: before });
			await apply(db, a).catch((e: unknown) => log.warn({ err: e }, 'the rules of before not set'));
			throw err;
		}
	});

/** The list as it is stored. */
export const destinationLines = (allow: readonly Destination[]): string[] =>
	allow.map(destinationText);
