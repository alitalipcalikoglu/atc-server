// What of this server is in no backup, and why. A backup stays on the file system of each folder it
// saves and takes only the volumes of the stacks; a disk mounted inside a folder, a folder of the
// server a container writes to, a container set up by hand: all of them were left out, and the
// backup was called a good one. This lists them. What the administrator may count on being saved
// (disks and folders of saved things) makes the nightly backup end with a warning until it is added
// to the plan or accepted as it is.
import { mapLimit } from '#lib/shared/limit.js';
import { BUILDS_DIR } from '#lib/server/sites/site-build.js';
import { readFile } from 'node:fs/promises';
import type { BackupGap } from '#lib/backups.js';
import { agent } from '#lib/server/agent/client.js';
import { listApps } from '#lib/server/apps/apps.js';
import type { DockerSource } from '#lib/server/backup/backup-docker.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import {
	filesSelection,
	scopeSelection,
	liveReleases
} from '#lib/server/backup/backup-selection.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-plan.js';
import { inspectAll, listDockerSources } from '#lib/server/backup/docker-sources.js';
import type { BackupPlan } from '#lib/server/backup/backup-types.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { listContainers, listVolumes } from '#lib/server/docker/docker.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { depotExcludes } from '#lib/server/depot/store.js';
import { log } from '#lib/server/log.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { DEPOT_STACK } from '#lib/shared/depot-stack.js';
import { isNetwork, mountAt, parseMounts, type Mount } from '#lib/shared/node/disk-ask.js';

/** Whether a path is the folder or lies in it. */
export const inside = (path: string, folder: string): boolean =>
	folder === '/' || path === folder || path.startsWith(`${folder}/`);

/** A pattern of restic as an expression for one whole path: `*` and `?` stay in a folder. */
function patternOf(pattern: string): RegExp {
	const body = pattern
		.split('/')
		.map((part) =>
			part === '**'
				? '**'
				: part
						.replace(/[.+^${}()|\\]/g, '\\$&')
						.replace(/\*/g, '[^/]*')
						.replace(/\?/g, '[^/]')
		)
		.join('/')
		.replace(/\*\*\//g, '(?:.*/)?')
		.replace(/\*\*/g, '.*');
	return new RegExp(pattern.startsWith('/') ? `^${body}$` : `^(?:.*/)?${body}$`);
}
/** Whether the patterns leave a path out, or a folder it lies in; the last match counts. */
export function leftOut(path: string, patterns: readonly string[]): boolean {
	const rules = patterns.flatMap((p) => {
		const back = p.startsWith('!');
		try {
			return [{ out: !back, at: patternOf(back ? p.slice(1) : p) }];
		} catch {
			// an unfinished bracket: restic refuses it as well
			return [];
		}
	});
	const parts = path.split('/').filter(Boolean);
	return parts.some((_, i) => {
		const at = `/${parts.slice(0, i + 1).join('/')}`;
		return rules.findLast((r) => r.at.test(at))?.out ?? false;
	});
}

/** File systems without files of their own. */
const NO_FILES =
	/^(proc|sysfs|tmpfs|ramfs|devtmpfs|devpts|overlay|squashfs|autofs|nsfs|cgroup2?|mqueue|hugetlbfs|debugfs|tracefs|securityfs|configfs|bpf|pstore|efivarfs|binfmt_misc|fusectl|rpc_pipefs)$/;
/** Of the system or made again by it: containers look at these, they keep nothing there. */
const SYSTEM = [
	...['/proc', '/sys', '/dev', '/run', '/var/run', '/tmp', '/boot', '/usr', '/lib', '/lib64'],
	...['/bin', '/sbin', '/etc', '/snap', '/var/lib/docker', '/var/lib/containerd', '/var/log'],
	...['/var/cache', '/var/lib/snapd', '/opt/atc-server', '/opt/containerd', '/lost+found'],
	// caches of the builds of sites, filled again by the next one
	BUILDS_DIR
];
/** Nothing of a user's own: the system's places, and sockets. */
const ofSystem = (path: string): boolean =>
	path === '/' || path.endsWith('.sock') || SYSTEM.some((dir) => inside(path, dir));

/** What Docker calls a volume nobody gave a name. */
const NAMELESS = /^[0-9a-f]{64}$/;

export type GapFacts = {
	plan: BackupPlan;
	/** What the file part saves (filesSelection). */
	selection: { paths: string[]; exclude: string[] };
	/** Where those of its folders that are links lead: what lies there is saved as well. */
	linked: readonly string[];
	mounts: readonly Mount[];
	/** The stacks and containers of the panel; none when Docker is left out of the plan. */
	sources: readonly DockerSource[];
	/** Every container with the folders and volumes it uses; `own`: the panel made it. */
	containers: readonly {
		name: string;
		/** The stack or compose project it belongs to. */
		project: string | null;
		own: boolean;
		mounts: readonly { type: string; source: string; destination: string }[];
	}[];
	volumes: readonly { name: string; path: string }[];
	/** The nameless volumes that hold something. */
	nameless: ReadonlySet<string>;
	/** Folders outside the panel that hold something. */
	folders: readonly string[];
	/** Of each switched-off part of the plan, what is there that it would save. */
	off: readonly { flag: string; names: string[] }[];
};

/** The gaps, the ones that weigh most first; pure, so that each rule has its test. */
export function findGaps(f: GapFacts): BackupGap[] {
	const roots = [
		...f.selection.paths,
		...f.linked,
		...f.sources.flatMap((s) => s.volumes.map((v) => v.path))
	];
	const deeper = (from: string, to: string) => {
		const base = mountAt(f.mounts, from);
		return f.mounts.filter(
			(m) =>
				m.point !== from &&
				inside(m.point, from) &&
				inside(to, m.point) &&
				// the same file system once more (a bind mount) is walked through; the parts of a btrfs
				// carry one number here and different ones in the files
				(m.id !== base?.id || m.type === 'btrfs')
		);
	};
	const saved = (path: string): boolean => {
		// what counts for restic is the nearest folder it was given
		const root = roots
			.filter((r) => inside(path, r))
			.reduce<string | null>((a, b) => (a === null || b.length > a.length ? b : a), null);
		return root !== null && deeper(root, path).length === 0;
	};
	const refused = (path: string) => leftOut(path, f.selection.exclude);
	const accepted = new Set(f.plan.accepted);
	const found = new Map<string, BackupGap>();
	const add = (kind: BackupGap['kind'], name: string, paths: string[], owners: string[] = []) => {
		const id = `${kind}:${name}`;
		const before = found.get(id);
		if (before) before.owners = [...new Set([...before.owners, ...owners])];
		else found.set(id, { id, kind, name, paths, owners, accepted: accepted.has(id) });
	};

	for (const root of roots)
		for (const m of f.mounts)
			if (
				m.point !== root &&
				inside(m.point, root) &&
				!NO_FILES.test(m.type) &&
				!saved(m.point) &&
				!refused(m.point)
			)
				add('disk', m.point, [m.point]);

	const dumped = new Set(f.sources.flatMap((s) => s.databases.flatMap((d) => d.folders ?? [])));
	const dumpedVolumes = new Set(f.sources.flatMap((s) => s.databases.flatMap((d) => d.volumes)));
	const sourceOf = (c: GapFacts['containers'][number]) =>
		f.sources.find((s) =>
			s.kind === 'stack' ? s.name === c.project : !c.project && s.name === c.name
		);
	const volumePath = new Map(f.volumes.map((v) => [v.name, v.path]));
	/** Data in a volume without a name that no dump holds. */
	const lostWith = ({ type, source: v }: { type: string; source: string }): boolean => {
		const path = type === 'volume' ? volumePath.get(v) : undefined;
		if (!path || !f.nameless.has(v) || dumpedVolumes.has(v)) return false;
		return !saved(path) && !refused(path);
	};
	const used = new Set<string>();
	const strangers = new Map<string, Set<string>>();
	for (const c of f.containers) {
		const folders = c.mounts
			.filter((x) => x.type === 'bind' && !ofSystem(x.source))
			.map((x) => x.source);
		const named = c.mounts.filter((x) => x.type === 'volume').map((x) => x.source);
		for (const v of named) used.add(v);
		const source = sourceOf(c);
		if (source) {
			for (const path of folders)
				if (!dumped.has(path) && !saved(path) && !refused(path))
					add('bind', path, [path], [source.name]);
			// a volume the image asks for and the file does not name goes with its container: what an
			// app keeps there was in no backup, and nothing said so
			for (const v of c.mounts.filter((x) => lostWith(x)))
				// by the container and its folder: the volume is another one after every update
				add('nameless', `${c.name}:${v.destination}`, [], [source.name]);
		} else if (!c.own) {
			const paths = [...folders, ...named.flatMap((v) => volumePath.get(v) ?? [])];
			const open = paths.filter((p) => !saved(p) && !refused(p));
			const key = c.project ?? c.name;
			if (open.length > 0) strangers.set(key, new Set([...(strangers.get(key) ?? []), ...open]));
		}
	}
	// saved, but a database in there would be copied while it writes
	const dark = f.sources.flatMap((s) => (s.unseen ?? []).map((path) => ({ path, of: s.name })));
	for (const { path, of } of dark.filter((x) => saved(x.path) && !refused(x.path)))
		add('unseen', path, [], [of]);
	for (const [name, paths] of strangers) add('container', name, [...paths]);

	// nameless volumes are the leftovers of containers that are gone
	for (const v of f.volumes)
		if (!used.has(v.name) && !NAMELESS.test(v.name) && !saved(v.path) && !refused(v.path))
			add('volume', v.name, [v.path]);

	const told = [...found.values()].flatMap((g) => g.paths);
	for (const path of f.folders)
		if (
			!ofSystem(path) &&
			!saved(path) &&
			!refused(path) &&
			!told.some((p) => inside(path, p) || inside(p, path)) &&
			// the folder that holds the saved ones (`/srv`) is no gap by itself
			!roots.some((r) => inside(r, path))
		)
			add('folder', path, [path]);

	for (const { flag, names } of f.off) if (names.length > 0) add('off', flag, [], names);

	const order: BackupGap['kind'][] = [
		'disk',
		'bind',
		'nameless',
		'unseen',
		'off',
		'container',
		'volume',
		'folder'
	];
	return [...found.values()].sort(
		(a, b) =>
			Number(a.accepted) - Number(b.accepted) ||
			order.indexOf(a.kind) - order.indexOf(b.kind) ||
			a.name.localeCompare(b.name)
	);
}

export const mountTable = (): Promise<Mount[]> =>
	readFile('/proc/self/mountinfo', 'utf8').then(parseMounts, (e: NodeJS.ErrnoException) => {
		// no such table outside Linux
		if (e.code === 'ENOENT') return [];
		throw e;
	});

/** The disks mounted inside these folders: restic takes one only when it is named itself. */
export const disksInside = (folders: readonly string[], mounts: readonly Mount[]): string[] =>
	mounts
		.filter(
			(x) => !NO_FILES.test(x.type) && folders.some((f) => x.point !== f && inside(x.point, f))
		)
		.map((x) => x.point);

/** On a disk that holds only these there is nothing of this server to save. */
const NOTHING_OWN = new Set([DEPOT_STACK, 'lost+found']);
/** Folders people keep things in: those of `parents` and `/root`, when they are not empty. */
async function filledFolders(mounts: readonly Mount[]): Promise<string[]> {
	const list = (path: string, limit: number) =>
		agent
			.call('fs.list', { path, hidden: false, limit }, { timeoutMs: 10_000 })
			.catch(() => ({ total: 0, entries: [] }));
	const children = await Promise.all(
		['/home', '/opt', '/srv', '/var/www'].map(async (parent) =>
			(await list(parent, 100)).entries
				.filter((e) => e.type === 'dir')
				.map((e) => `${parent}/${e.name}`)
		)
	);
	const disks = mounts
		.filter((m) => m.point !== '/' && !NO_FILES.test(m.type) && !isNetwork(m))
		.map((m) => m.point);
	const candidates = [...new Set([...children.flat(), '/root', ...disks])].filter(
		(path) => !ofSystem(path)
	);
	const filled: string[] = [];
	for (const path of candidates.slice(0, 200))
		if ((await list(path, 3)).entries.some((e) => !NOTHING_OWN.has(e.name))) filled.push(path);
	return filled;
}

/** Whether a volume has anything in it; one that cannot be read counts as if it had. */
const holdsAnything = (path: string): Promise<boolean> =>
	agent.call('fs.list', { path, hidden: true, limit: 1 }, { timeoutMs: 10_000 }).then(
		(r) => r.total > 0,
		() => true
	);

/** Where the folders really are: containers and mounts are known by that path. */
async function realPaths(paths: readonly string[]): Promise<Map<string, string>> {
	const asked = [...new Set(paths)].slice(0, 200);
	if (asked.length === 0) return new Map();
	const { paths: real } = await agent
		.call('fs.realpath', { paths: asked }, { timeoutMs: 20_000 })
		.catch(() => ({ paths: asked }));
	return new Map(asked.map((p, i) => [p, real[i] ?? p]));
}

/** What is there that a switched-off part of the plan would save. */
function switchedOff(plan: BackupPlan, db: Db): GapFacts['off'] {
	const parts = [
		{ flag: 'includeApps', names: () => listApps(db).map((a) => a.name) },
		{ flag: 'includeSites', names: () => listSites(db).map((s) => s.name) },
		{ flag: 'includeDatabases', names: () => listDatabases(db).map((d) => d.name) },
		{ flag: 'includeDocker', names: () => listStacks(db).map((s) => s.name) }
	] as const;
	return parts.filter((p) => !plan[p.flag]).map((p) => ({ flag: p.flag, names: p.names() }));
}

/** Reads the server and compares it with the plan. `sources`: as a running backup found them. */
export async function readGaps(
	db: Db = getDb(),
	sources?: readonly DockerSource[],
	/** Of a backup of these folders and `sources` alone, whatever the plan saves at other times. */
	folders?: readonly string[]
): Promise<BackupGap[]> {
	const plan = getPlan(db);
	const mounts = await mountTable();
	const docker = async () => {
		const containers = await listContainers(true, sources === undefined && plan.includeDocker);
		const read = {
			containers,
			details: await inspectAll(containers),
			volumes: await listVolumes()
		};
		return {
			...read,
			sources:
				sources ??
				(plan.includeDocker ? await listDockerSources(db, undefined, undefined, read) : [])
		};
	};
	// a server without Docker, or with one that does not answer, still has its disks and folders
	const none: Awaited<ReturnType<typeof docker>> = {
		containers: [],
		details: new Map(),
		volumes: [],
		sources: []
	};
	const d = await docker().catch((err: unknown) => {
		// it had just told what there is: a list without it would say that nothing is missing
		if (sources?.length) throw err;
		log.warn({ err }, 'the gaps of the backup are looked for without Docker');
		return none;
	});
	const stacks = new Set(listStacks(db).map((s) => s.name));
	const real = await realPaths(
		[...d.details.values()].flatMap((x) =>
			x.mounts.filter((y) => y.type === 'bind').map((y) => y.source)
		)
	);
	const at = (path: string) => real.get(path) ?? path;
	// only of what has a container: the leftovers of the others are no gap (findGaps)
	const mounted = new Set([...d.details.values()].flatMap((x) => x.mounts.map((y) => y.source)));
	const filled = await mapLimit(
		d.volumes.filter((v) => NAMELESS.test(v.name) && mounted.has(v.name)),
		8,
		async (v) => ((await holdsAnything(v.mountpoint)) ? [v.name] : [])
	);
	const nameless = new Set(filled.flat());
	const selection = folders
		? scopeSelection(folders, listRepos(db), liveReleases(db))
		: filesSelection(plan, listRepos(db), liveReleases(db), depotExcludes(db));
	const leads = await realPaths(selection.paths);
	return findGaps({
		plan,
		selection,
		linked: [...leads].flatMap(([path, to]) => (to === path ? [] : [to])),
		mounts,
		sources: d.sources.map((s) => ({
			...s,
			// (a volume by the path the engine names, as a backup knows it)
			unseen: s.unseen?.map((p) => (s.volumes.some((v) => v.path === p) ? p : at(p))),
			databases: s.databases.map((x) => ({ ...x, folders: x.folders?.map(at) }))
		})),
		containers: d.containers.map((c) => ({
			name: c.name,
			project: c.composeProject,
			own: c.managed || c.labels['atc.kind'] !== undefined || stacks.has(c.composeProject ?? ''),
			mounts: (d.details.get(c.name)?.mounts ?? []).map((x) => ({
				type: x.type,
				source: x.type === 'bind' ? at(x.source) : x.source,
				destination: x.destination
			}))
		})),
		// what the backup service keeps for other servers is no part of this one
		volumes: d.volumes
			.filter((v) => !v.name.startsWith(`${DEPOT_STACK}_`))
			.map((v) => ({ name: v.name, path: v.mountpoint })),
		nameless,
		folders: await filledFolders(mounts),
		off: switchedOff(plan, db)
	});
}

/** Puts a gap into the plan: its folders are saved from the next backup on. */
export function closeGap(gap: BackupGap, db: Db = getDb()): void {
	const plan = getPlan(db);
	const accepted = plan.accepted.filter((id) => id !== gap.id);
	if (gap.kind === 'off') setPlan({ ...plan, accepted, [gap.name]: true }, db);
	else
		setPlan(
			{ ...plan, accepted, extraPaths: [...new Set([...plan.extraPaths, ...gap.paths])] },
			db
		);
}
/** The administrator says it may stay out of the backups, or no longer. */
export function acceptGap(id: string, value: boolean, db: Db = getDb()): void {
	const plan = getPlan(db);
	const others = plan.accepted.filter((x) => x !== id);
	setPlan({ ...plan, accepted: value ? [...others, id].slice(-500) : others }, db);
}
