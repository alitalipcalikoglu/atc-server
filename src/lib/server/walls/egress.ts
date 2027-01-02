// Where the hosted apps may connect to. The list of an app stands in its own record (`app.egress`,
// `stack.egress`): it goes with the app and comes back with it. The agent gets all of them at once
// and keeps them in force (agent/src/ops/walls.ts).
import { eq, isNotNull } from 'drizzle-orm';
import type { EgressView } from '#lib/egress.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, stack } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { storedList } from '#lib/server/platform/stored-list.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';
import {
	destinationText,
	parseDestination,
	type Destination,
	type WallKind
} from '#lib/shared/walls.js';

type Targets = OpParams<'walls.apply'>['targets'];
type Status = OpResult<'walls.status'>;
/** The first one installs a package. */
const APPLY_MS = 5 * 60_000;
const inTurn = oneAtATime();

const destinations = (stored: string): Destination[] =>
	storedList(stored, () => []).flatMap((line) => parseDestination(line) ?? []);

const targets = (db: Db): Targets => [
	...db
		.select({ target: app.user, egress: app.egress })
		.from(app)
		.where(isNotNull(app.egress))
		.all()
		.map((r) => ({ kind: 'app' as const, target: r.target, allow: destinations(r.egress ?? '') })),
	...db
		.select({ target: stack.name, egress: stack.egress })
		.from(stack)
		.where(isNotNull(stack.egress))
		.all()
		.map((r) => ({ kind: 'stack' as const, target: r.target, allow: destinations(r.egress ?? '') }))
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
 * Before a restored app starts: its rules, when it has any (`egress`). A restore does not fail over
 * them, but it says that the app runs without.
 */
export async function wallsFirst(
	egress: string | null,
	emit: (line: string) => void,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	if (egress !== null)
		await applyWalls(db, a).catch((err: unknown) =>
			emit(`!! outgoing traffic is not limited yet: ${errMessage(err)}`)
		);
}

const stored = {
	app: {
		read: (db: Db, id: string) =>
			db.select({ egress: app.egress }).from(app).where(eq(app.id, id)).get(),
		write: (db: Db, id: string, egress: string | null) =>
			void db.update(app).set({ egress }).where(eq(app.id, id)).run()
	},
	stack: {
		read: (db: Db, id: string) =>
			db.select({ egress: stack.egress }).from(stack).where(eq(stack.name, id)).get(),
		write: (db: Db, id: string, egress: string | null) =>
			void db.update(stack).set({ egress }).where(eq(stack.name, id)).run()
	}
};

export const hasRecord = (kind: WallKind, id: string, db: Db = getDb()): boolean =>
	stored[kind].read(db, id) !== undefined;

/**
 * Saves where an app may go (`null`: anywhere) and sets the rules. Rules the server did not take
 * are not kept: the page would show a limit that is not there.
 */
export const saveEgress = (
	kind: WallKind,
	id: string,
	allow: readonly Destination[] | null,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> =>
	inTurn(async () => {
		const before = stored[kind].read(db, id)?.egress ?? null;
		stored[kind].write(db, id, allow && JSON.stringify(allow.map(destinationText)));
		try {
			await apply(db, a);
		} catch (err) {
			stored[kind].write(db, id, before);
			await apply(db, a).catch((e: unknown) => log.warn({ err: e }, 'the rules of before not set'));
			throw err;
		}
	});

/** What the agent says of the rules; `failed` with the reason when it does not answer. */
export const wallsStatus = (a: AgentLike = agent): Promise<Status> =>
	a.call('walls.status', {}, { timeoutMs: 20_000 }).catch((err: unknown) => ({
		state: 'failed' as const,
		error: errMessage(err),
		unknown: [],
		problems: [],
		refused: []
	}));

/** `target`: the account of an app, the name of a stack. */
export function egressView(
	kind: WallKind,
	row: { id: string; target: string; egress: string | null },
	status: Status
): EgressView {
	const allow = destinations(row.egress ?? '');
	const own = (x: { kind: WallKind; target: string }) => x.kind === kind && x.target === row.target;
	const limited = row.egress !== null;
	return {
		id: row.id,
		limited,
		allow: allow.map(destinationText).join('\n'),
		failed: limited && status.state !== 'on' ? (status.error ?? '') : null,
		unknown: allow.map((d) => d.host).filter((h) => status.unknown.includes(h)),
		open: status.problems.filter(own).map(({ container, reason }) => ({ container, reason })),
		refused: limited
			? status.refused.filter(own).map((r) => destinationText({ host: r.address, port: r.port }))
			: []
	};
}

/** The stacks of the list, by name; nothing is asked of the agent while none is limited. */
export async function stackEgress(
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<Record<string, EgressView>> {
	const rows = db.select({ name: stack.name, egress: stack.egress }).from(stack).all();
	const status = rows.some((r) => r.egress !== null) ? await wallsStatus(a) : NOTHING;
	return Object.fromEntries(
		rows.map((r) => [r.name, egressView('stack', { ...r, id: r.name, target: r.name }, status)])
	);
}
const NOTHING: Status = { state: 'off', error: null, unknown: [], problems: [], refused: [] };

export const appEgress = async (
	row: { id: string; user: string; egress: string | null },
	a: AgentLike = agent
): Promise<EgressView> =>
	egressView(
		'app',
		{ ...row, target: row.user },
		row.egress === null ? NOTHING : await wallsStatus(a)
	);
