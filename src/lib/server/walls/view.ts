// The limits of an app or a stack as its page shows them.
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, stack } from '#lib/server/db/schema.js';
import * as m from '#lib/paraglide/messages.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { destinationText, type WallKind } from '#lib/shared/walls.js';
import type { EgressView, ReachItem, ReachView, WallsView } from '#lib/walls.js';
import { destinationLines, destinations, namedBy, portsNamedBy, reachItems } from './limits.js';

type Status = OpResult<'walls.status'>;
/** `target`: the account of an app, the name of a stack. */
type Row = { id: string; target: string; egress: string | null; reach: string | null };

const NOTHING: Status = {
	state: 'off',
	error: null,
	held: [],
	unknown: [],
	problems: [],
	refused: []
};

/** What the agent says of the rules; `failed` with the reason when it does not answer. */
export const wallsStatus = (a: AgentLike = agent): Promise<Status> =>
	a.call('walls.status', {}, { timeoutMs: 20_000 }).catch((err: unknown) => ({
		...NOTHING,
		state: 'failed' as const,
		error: errMessage(err)
	}));

/** The services an app may be given, of everything this server has. */
type Services = {
	databases: { id: string; name: string; containerName: string; port: number | null }[];
	apps: { id: string; name: string; port: number }[];
	stacks: string[];
};
const servicesOf = (db: Db): Services => ({
	databases: listDatabases(db),
	apps: db.select({ id: app.id, name: app.name, port: app.port }).from(app).all(),
	stacks: db
		.select({ name: stack.name })
		.from(stack)
		.all()
		.map((s) => s.name)
});

const common = (kind: WallKind, row: Row, limited: boolean, status: Status) => {
	const own = (x: { kind: WallKind; target: string }) => x.kind === kind && x.target === row.target;
	const inForce = status.state === 'on' && status.held.some(own);
	return {
		own,
		view: {
			id: row.id,
			limited,
			error: limited && !inForce ? (status.error ?? m.egress_error_not_held()) : null,
			open: status.problems.filter(own).map(({ container, reason }) => ({ container, reason }))
		}
	};
};

export function egressView(kind: WallKind, row: Row, status: Status): EgressView {
	const allow = destinations(row.egress);
	const { own, view } = common(kind, row, row.egress !== null, status);
	return {
		...view,
		allow: destinationLines(allow).join('\n'),
		unknown: allow.map((d) => d.host).filter((h) => status.unknown.includes(h)),
		refused: view.limited
			? // one place refused to two containers, or over TCP and UDP, is one line
				[
					...new Set(
						status.refused
							.filter((r) => own(r) && !r.near)
							.map((r) => destinationText({ host: r.address, port: r.port }))
					)
				]
			: []
	};
}

/** Which service somebody knocked at, by the address it was refused on. */
function serviceAt(
	{ container, port }: Pick<Status['refused'][number], 'container' | 'port'>,
	{ databases, apps, stacks }: Services
): ReachItem {
	const db = databases.find((d) =>
		container === null ? d.port === port : d.containerName === container
	);
	if (db) return `db:${db.id}`;
	if (container !== null) {
		const project = stacks
			.filter((s) => container.startsWith(`${s}-`))
			.sort((a, b) => b.length - a.length)[0];
		return project ? `stack:${project}` : `container:${container}`;
	}
	const other = apps.find((x) => x.port === port);
	return other ? `app:${other.id}` : `port:${port}`;
}

export function reachView(
	kind: WallKind,
	row: Row,
	status: Status,
	services: Services,
	/** What its variables name. */
	named: readonly { id: string; name: string; port: number | null }[],
	namedPorts: readonly number[] = []
): ReachView {
	const { own, view } = common(kind, row, row.reach !== null, status);
	const items = reachItems(row.reach);
	const namedApps = services.apps.filter((x) => namedPorts.includes(x.port));
	const open = new Set<string>([
		...named.map((d) => `db:${d.id}`),
		...namedPorts.map((n) => `port:${n}`),
		...namedApps.map((x) => `app:${x.id}`)
	]);
	const otherPorts = namedPorts.filter(
		(n) => ![...named, ...services.apps].some((x) => x.port === n)
	);
	const refused = new Set(
		view.limited
			? status.refused.filter((r) => own(r) && r.near).map((r) => serviceAt(r, services))
			: []
	);
	const options = [
		...services.databases.map((d) => ({
			value: `db:${d.id}` as const,
			label: m.reach_option_db({ name: d.name })
		})),
		// the port of an app is on the server itself, where a container does not come
		...(kind === 'app' ? services.apps : [])
			.filter((x) => x.id !== row.id)
			.map((x) => ({ value: `app:${x.id}` as const, label: m.reach_option_app({ name: x.name }) })),
		...services.stacks
			.filter((s) => kind === 'app' || s !== row.id)
			.map((s) => ({ value: `stack:${s}` as const, label: m.reach_option_stack({ name: s }) })),
		// the panel keeps no list of these: the ones that were picked or knocked at
		...[...new Set([...items, ...refused])]
			.filter((v) => v.startsWith('container:'))
			.map((value) => ({
				value,
				label: m.reach_option_container({ name: value.slice('container:'.length) })
			}))
	].filter((o) => !open.has(o.value));
	const labelOf = (value: ReachItem): string =>
		options.find((o) => o.value === value)?.label ??
		m.reach_option_port({ port: value.slice(value.indexOf(':') + 1) });
	return {
		...view,
		kind,
		options,
		given: items.filter((i) => options.some((o) => o.value === i)),
		ports: items.flatMap((i) => (i.startsWith('port:') ? i.slice(5) : [])).join(', '),
		named: [
			...[...named, ...namedApps.filter((x) => x.id !== row.id)].map((x) => x.name),
			...otherPorts.map((port) => m.reach_option_port({ port }))
		],
		refused: [...refused]
			.filter((v) => !items.includes(v) && !open.has(v))
			// a stack has no field for a port, which is what a container that is gone by now looks like
			.filter((v) => kind === 'app' || options.some((o) => o.value === v))
			.map((value) => ({ value, label: labelOf(value) }))
	};
}

const limited = (r: { egress: string | null; reach: string | null }) =>
	r.egress !== null || r.reach !== null;

/** The stacks of the list, by name; nothing is asked of the agent while none is limited. */
export async function stackWalls(
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<Record<string, WallsView>> {
	const rows = db.select().from(stack).all();
	const status = rows.some(limited) ? await wallsStatus(a) : NOTHING;
	const services = servicesOf(db);
	return Object.fromEntries(
		rows.map((r) => {
			const row = { ...r, id: r.name, target: r.name };
			return [
				r.name,
				{
					egress: egressView('stack', row, status),
					reach: reachView('stack', row, status, services, [])
				}
			];
		})
	);
}

export async function appWalls(
	row: typeof app.$inferSelect,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<WallsView> {
	const status = limited(row) ? await wallsStatus(a) : NOTHING;
	const own = { ...row, target: row.user };
	return {
		egress: egressView('app', own, status),
		reach: reachView('app', own, status, servicesOf(db), namedBy(row, db), portsNamedBy(row))
	};
}
