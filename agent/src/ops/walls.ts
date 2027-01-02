// What the hosted apps may reach: the list the panel gives is kept here and made into rules
// (walls/ruleset.ts) with the addresses behind its names (walls/names.ts) and the places of the
// containers (walls/places.ts). The rules are set again whenever one of these changes, and looked
// at every minute: something else on the server may have emptied the tables of the kernel.
import { errMessage } from '../../../src/lib/shared/error-message.js';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { parseRange } from '../../../src/lib/shared/walls.ts';
import type { OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { writeDurable } from '../os/system-file.ts';
import { forgetStarts, putUnitFiles } from '../os/units.ts';
import { accountNamed } from '../passwd.ts';
import { watchNames, type NameWatch } from '../walls/names.ts';
import { placesOf, readDocker, type DockerView, type WallProblem } from '../walls/places.ts';
import { TABLE, wallScript, type Allowed, type Walls } from '../walls/ruleset.ts';
import { scopesWorkers, WORKER_SLICE } from '../worker.ts';
import { installed as dockerInstalled } from './docker.ts';
import { defineOp } from './registry.ts';
import { jobStep } from './stream.ts';
import { firstExisting, keepDockerGuards, systemctl, type GuardsNow } from './vpn-guards.ts';

type Target = OpParams<'walls.apply'>['targets'][number];
type Refused = OpResult<'walls.status'>['refused'][number];

const DIR = '/var/lib/atc-walls';
const STATE = `${DIR}/state.json`;
/** The rules as they were last set, for the unit that sets them before the apps start. */
const RULES = `${DIR}/rules.nft`;
const UNIT = 'atc-walls.service';
const UNIT_FILE = `/etc/systemd/system/${UNIT}`;
const LOOK_MS = 60_000;

/** The apps start with the server, maybe before the agent does: this stands before both. */
const UNIT_TEXT = `[Unit]
Description=ATC Server: where the hosted apps may connect to
Wants=${WORKER_SLICE}
After=${WORKER_SLICE} local-fs.target
Before=pm2-root.service docker.service atc-agent.service
ConditionPathExists=${RULES}

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=nft -f ${RULES}

[Install]
WantedBy=multi-user.target
`;

let targets: readonly Target[] = [];
let names: NameWatch | null = null;
let problems: WallProblem[] = [];
let failure: string | null = null;
/** The rules in force, as they were given. */
let current = '';
let freeGroup: string | null = null;
let timer: NodeJS.Timeout | null = null;
let docker: { stop: () => void } | null = null;
/** What was refused before the rules were last made anew: the kernel's list goes with them. */
let refusedBefore = new Map<string, { at: number; seen: Refused }>();

const DAY_MS = 24 * 3600_000;

const nft = (args: string[], okCodes: number[] = [0]) =>
	exec('nft', args, { timeoutMs: 30_000, okCodes });

/** From a file: nft does not open the socket Node gives a child as its standard input. */
async function load(script: string): Promise<void> {
	await mkdir(DIR, { recursive: true, mode: 0o700 });
	await writeDurable(`${DIR}/next.nft`, script, { mode: 0o600 });
	await nft(['-f', `${DIR}/next.nft`]);
}

const isName = (host: string): boolean => parseRange(host) === null;

/** The name servers of this server, and the ones Docker hands to containers. */
export function resolversIn(files: { resolv: readonly string[]; daemon: string }): string[] {
	const listed = files.resolv.flatMap((text) =>
		[...text.matchAll(/^\s*nameserver\s+([0-9a-fA-F.:]+)/gm)].map((m) => m[1]!)
	);
	let own: string[] = [];
	try {
		const dns = (JSON.parse(files.daemon) as { dns?: unknown }).dns;
		if (Array.isArray(dns)) own = dns.filter((d): d is string => typeof d === 'string');
	} catch {
		/* no file, or none of ours to judge */
	}
	const outside = [...new Set([...listed, ...own])].filter(
		(a) => parseRange(a) && !a.startsWith('127.') && a !== '::1'
	);
	// what Docker takes when the server names none but itself
	return outside.length
		? outside
		: ['8.8.8.8', '8.8.4.4', '2001:4860:4860::8888', '2001:4860:4860::8844'];
}

const readResolvers = async (): Promise<string[]> => {
	const text = (path: string) => readFile(path, 'utf8').catch(() => '');
	return resolversIn({
		resolv: await Promise.all([text('/etc/resolv.conf'), text('/run/systemd/resolve/resolv.conf')]),
		daemon: await text('/etc/docker/daemon.json')
	});
};

const allowedOf = (t: Target): Allowed[] =>
	t.allow.flatMap(({ host, port }) =>
		(isName(host) ? (names?.addresses(host) ?? []) : [host]).map((address) => ({ address, port }))
	);

const NO_DOCKER: DockerView = { containers: [], networks: [] };

async function makeWalls(): Promise<{ walls: Walls; problems: WallProblem[] }> {
	const needsDocker = targets.some((t) => t.kind !== 'app');
	// a list Docker did not give fails the rules of the containers: an empty one would free them
	const view = (await dockerInstalled())
		? await readDocker().catch((err: unknown) => {
				if (needsDocker) throw err;
				return NO_DOCKER;
			})
		: NO_DOCKER;
	const places = placesOf(view, targets);
	const accounts: Walls['accounts'][number][] = [];
	for (const [number, t] of targets.entries()) {
		const uid = t.kind === 'app' ? (await accountNamed(t.target))?.uid : undefined;
		if (uid) accounts.push({ uid, number });
	}
	return {
		walls: {
			apps: targets.map((t, number) => ({
				number,
				label: `${t.kind} ${t.target}`,
				allowed: allowedOf(t)
			})),
			accounts,
			bridges: places.bridges,
			allBridges: places.allBridges,
			resolvers: await readResolvers(),
			free: scopesWorkers() ? `system.slice/${WORKER_SLICE}` : null
		},
		problems: places.problems
	};
}

/** The group of background work, by number: the rule for it holds the number, not the name. */
const groupNow = (): Promise<string | null> =>
	exec('stat', ['-c', '%i', `/sys/fs/cgroup/system.slice/${WORKER_SLICE}`], {
		okCodes: [0, 1]
	}).then((r) => r.stdout.trim() || null);

type Set = { set?: { name?: string; elem?: { elem?: { val?: { concat?: unknown[] } } }[] } };

/** The blocked destinations in an answer of `nft -j list table`, newest rules only. */
export function refusedIn(text: string, of: readonly Pick<Target, 'kind' | 'target'>[]): Refused[] {
	const all = (JSON.parse(text) as { nftables?: Set[] }).nftables ?? [];
	return all.flatMap(({ set }) => {
		const number = /^seen[46]_(\d+)$/.exec(set?.name ?? '')?.[1];
		const t = number === undefined ? undefined : of[Number(number)];
		if (!t) return [];
		return (set?.elem ?? []).flatMap(({ elem }) => {
			const [address, proto, port] = elem?.val?.concat ?? [];
			return typeof address === 'string' &&
				typeof port === 'number' &&
				(proto === 'tcp' || proto === 'udp')
				? [{ kind: t.kind, target: t.target, address, port, proto }]
				: [];
		});
	});
}

/** Takes what the kernel has listed over, before a new table begins with an empty list. */
async function takeRefused(): Promise<Refused[]> {
	const now = Date.now();
	if (current) {
		const r = await nft(['-j', 'list', 'table', 'inet', TABLE], [0, 1]).catch(() => null);
		if (r?.code === 0)
			for (const seen of refusedIn(r.stdout, targets))
				refusedBefore.set(JSON.stringify(seen), { at: now, seen });
	}
	for (const [key, { at }] of refusedBefore) if (now - at > DAY_MS) refusedBefore.delete(key);
	return [...refusedBefore.values()].map((r) => r.seen);
}

/** Whether the table stands; a tool that emptied the kernel's tables took it along. */
const stands = async (): Promise<boolean> =>
	(await nft(['-t', 'list', 'table', 'inet', TABLE], [0, 1])).code === 0;

/** Makes the rules anew and sets them when they differ from those in force. */
async function setRules(): Promise<void> {
	if (scopesWorkers()) {
		await forgetStarts(WORKER_SLICE);
		await systemctl(['start', WORKER_SLICE]);
	}
	const made = await makeWalls();
	problems = made.problems;
	const script = wallScript(made.walls);
	const group = made.walls.free ? await groupNow() : null;
	if (script === current && group === freeGroup && (await stands())) return;
	await takeRefused();
	await load(script);
	current = script;
	freeGroup = group;
	// the addresses of containers are another app's after a start of the server: nobody on those
	// bridges passes until the agent has looked
	const atBoot = { ...made.walls, bridges: made.walls.bridges.map((b) => ({ ...b, members: [] })) };
	await writeDurable(RULES, wallScript(atBoot), { mode: 0o600 });
	await keepState();
}

const keepState = (): Promise<void> =>
	writeDurable(STATE, JSON.stringify({ targets, seen: names?.seen() ?? {} }), { mode: 0o600 });

let queued: Promise<GuardsNow> | null = null;
/** Sets the rules in turn; calls that wait for the same turn share it. */
function refresh(): Promise<GuardsNow> {
	queued ??= oneAtATime('walls', async () => {
		queued = null;
		if (!targets.length) return 'none';
		try {
			await setRules();
			failure = null;
			return 'set';
		} catch (err) {
			failure = errMessage(err);
			log.error({ err }, 'what the apps may reach could not be limited; trying again');
			return 'failed';
		}
	});
	return queued;
}

function watch(): void {
	timer ??= setInterval(() => void refresh(), LOOK_MS).unref();
	if (docker || !targets.some((t) => t.kind !== 'app')) return;
	docker = keepDockerGuards({
		apply: refresh,
		watch: {
			type: ['container', 'network'],
			event: ['start', 'die', 'rename', 'connect', 'disconnect']
		}
	});
}

function rest(): void {
	if (timer) clearInterval(timer);
	timer = null;
	docker?.stop();
	docker = null;
}

async function follow(seen?: Record<string, Record<string, number>>): Promise<void> {
	names ??= watchNames({ changed: () => void refresh(), before: seen });
	await names.follow(targets.flatMap((t) => t.allow.map((a) => a.host).filter(isName)));
}

/** Nobody is under rules any more: nothing of them stays on the server. */
async function takeAway(): Promise<void> {
	rest();
	await names?.follow([]);
	if (await hasProgram('nft')) await load(wallScript(NO_WALLS));
	await systemctl(['disable', UNIT], [0, 1, 5]).catch(() => undefined);
	await rm(UNIT_FILE, { force: true });
	await rm(DIR, { recursive: true, force: true });
	current = '';
	problems = [];
	failure = null;
	refusedBefore = new Map();
}
const NO_WALLS: Walls = {
	apps: [],
	accounts: [],
	bridges: [],
	allBridges: [],
	resolvers: [],
	free: null
};

/** An installed nftables flushes every table when its own service starts; that one stays as it is. */
async function makeReady(step: Parameters<ReturnType<typeof platform>['packages']['install']>[1]) {
	if (!(await hasProgram('nft'))) {
		const { packages, wallPackages } = platform();
		await packages.install(wallPackages, step);
	}
	await mkdir(DIR, { recursive: true, mode: 0o700 });
}

defineOp('walls.apply', async (p, ctx) => {
	if (p.targets.length) await makeReady(jobStep(ctx));
	const now = await oneAtATime('walls', async (): Promise<GuardsNow> => {
		// the list of the kernel names the apps by their place in the old one
		await takeRefused();
		const before = targets;
		targets = p.targets;
		if (!targets.length) {
			if (before.length || (await firstExisting([DIR]))) await takeAway();
			return 'none';
		}
		await keepState();
		await follow();
		try {
			await setRules();
			failure = null;
			return 'set';
		} catch (err) {
			failure = errMessage(err);
			throw err;
		} finally {
			watch();
		}
	});
	if (now === 'set') {
		await putUnitFiles({ [UNIT_FILE]: UNIT_TEXT });
		await systemctl(['enable', UNIT]);
	}
	return { ok: true as const };
});

defineOp('walls.status', async () => {
	if (!targets.length)
		return { state: 'off' as const, error: null, unknown: [], problems: [], refused: [] };
	const refused = await oneAtATime('walls', takeRefused);
	const held = (r: Refused) => targets.some((t) => t.kind === r.kind && t.target === r.target);
	return {
		state: failure === null ? ('on' as const) : ('failed' as const),
		error: failure,
		unknown: names?.unknown() ?? [],
		problems,
		refused: refused.filter(held)
	};
});

/** At the start of the agent: the rules of before, with the addresses known then. */
export async function restoreWalls(): Promise<void> {
	let kept: { targets: Target[]; seen: Record<string, Record<string, number>> };
	try {
		kept = JSON.parse(await readFile(STATE, 'utf8')) as typeof kept;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
		throw new AgentError('exec_failed', `${STATE} cannot be read: ${String(err)}`);
	}
	targets = kept.targets;
	if (!targets.length) return;
	// the names are asked beside it: their last addresses are enough to begin with
	const asked = follow(kept.seen);
	await refresh();
	watch();
	void asked.catch((err: unknown) => log.warn({ err }, 'the names the apps may reach not asked'));
}
