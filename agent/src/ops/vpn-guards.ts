// The guards that keep VPN-only ports closed to everything but the devices let in, in front of Docker too.
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { VPN_INTERFACE } from '../../../src/lib/shared/vpn.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { hasIpv6, hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { hasChain, rulesOnTheWay } from '../os/rule-path.ts';
import { writeDurable } from '../os/system-file.ts';
import { DOCKER_SOCKET, installed as dockerInstalled } from './docker.ts';
import { type GuardPath, guardState } from './vpn-guard-state.ts';

/** The ports to drop outside wg0 on Docker's path, kept so the agent sets them again after a reboot. */
const GUARD_STATE = '/var/lib/atc-server/vpn-guards.json';
/**
 * The same guards as the rules themselves (IPv4, IPv6), a line each: what install/uninstall.sh
 * leaves to a unit of its own when the panel is taken off the server and no agent is there to set
 * them after a reboot (install/vpn-guards.sh reads them).
 */
export const GUARD_RULES = [
	'/var/lib/atc-server/vpn-guards.v4',
	'/var/lib/atc-server/vpn-guards.v6'
];
/** The comment on every firewall rule the VPN owns. */
export const VPN_TAG = 'atc-vpn';

export type Guard = OpParams<'vpn.apply'>['guards'][number];

export const systemctl = (args: string[], okCodes: number[] = [0]) =>
	exec('systemctl', args, { timeoutMs: 60_000, okCodes });

/** The first of `paths` that exists (a link to a missing file does not). */
export async function firstExisting(paths: readonly string[]): Promise<string | null> {
	for (const path of paths)
		if (
			await access(path).then(
				() => true,
				() => false
			)
		)
			return path;
	return null;
}

/**
 * One entry a port: the devices of every guard on it (all of wg0 when one of them says so), and
 * `docker` when one of them is a container's own port.
 */
export function portGuards(guards: readonly Guard[]): Guard[] {
	const out = new Map<string, Guard>();
	for (const g of guards) {
		const key = `${g.port}/${g.proto}`;
		const had = out.get(key);
		out.set(key, {
			port: g.port,
			proto: g.proto,
			via: g.via === 'docker' || had?.via === 'docker' ? 'docker' : 'host',
			devices:
				g.devices === null || had?.devices === null
					? null
					: [...new Set([...(had?.devices ?? []), ...g.devices])].sort()
		});
	}
	return [...out.values()];
}

/**
 * What came for a port and was sent on to a container (`DNAT`): that is how a published port is
 * reached from outside. Without that word the rule also met what containers send out to the same
 * port number elsewhere, and dropped it.
 */
const match = (g: Guard): string[] => [
	'-p',
	g.proto,
	'-m',
	'conntrack',
	'--ctstate',
	'DNAT',
	'--ctorigdstport',
	String(g.port),
	'--ctdir',
	'ORIGINAL',
	'-m',
	'comment',
	'--comment',
	VPN_TAG
];

/**
 * The DOCKER-USER rules of one guarded port, in the order they are inserted at the
 * top (so the last comes first): the drop, then above it a return for each device let in. A port
 * for all of wg0 drops what does not come in on wg0. The VPN addresses are IPv4: over IPv6 nobody
 * is let in but wg0 as a whole.
 */
export function dockerGuardRules(g: Guard, v6: boolean): string[][] {
	if (g.devices === null) return [['!', '-i', VPN_INTERFACE, ...match(g), '-j', 'DROP']];
	return [
		[...match(g), '-j', 'DROP'],
		...(v6
			? []
			: g.devices.map((a) => ['-s', `${a}/32`, '-i', VPN_INTERFACE, ...match(g), '-j', 'RETURN']))
	];
}

/** The DOCKER-USER rules this agent added, from `iptables -S DOCKER-USER`, as deletions. */
export function taggedDockerRules(listing: string): string[][] {
	return listing
		.split('\n')
		.filter((l) => l.startsWith('-A DOCKER-USER') && l.includes(`--comment ${VPN_TAG}`))
		.map((l) => ['-D', ...l.split(/\s+/).slice(1)]);
}

/**
 * One `iptables-restore --noflush` input that takes the old rules out and puts the new ones in: it
 * is committed at once or not at all, so no packet ever sees the chain without its guards and a
 * failure halfway leaves the old rules standing. null when nothing changes.
 */
export function dockerGuardScript(
	listing: string,
	guards: readonly Guard[],
	v6: boolean
): string | null {
	const lines = [
		...taggedDockerRules(listing).map((a) => a.join(' ')),
		...guardInserts(guards, v6)
	];
	return lines.length ? ['*filter', ...lines, 'COMMIT', ''].join('\n') : null;
}

/** The guards as the lines that put them at the top of DOCKER-USER, in the order they are given. */
export const guardInserts = (guards: readonly Guard[], v6: boolean): string[] =>
	guards.flatMap((g) => dockerGuardRules(g, v6).map((a) => ['-I', 'DOCKER-USER', ...a].join(' ')));

/** The stored guards; ones written before devices were known let in all of wg0. */
function parseGuards(text: string): Guard[] {
	const v = JSON.parse(text) as unknown;
	if (!Array.isArray(v)) return [];
	return (v as (Omit<Guard, 'devices'> & { devices?: string[] | null })[]).map((g) => ({
		...g,
		devices: g.devices ?? null
	}));
}

/**
 * One guard change at a time. The first guard also starts the watch on Docker, which applies the
 * stored ones: side by side both read the chain before either wrote, so every rule stood twice, and
 * two changes taking out the same old rule would have made the second one fail.
 */
export const inGuardTurn = <T>(work: () => Promise<T>): Promise<T> =>
	oneAtATime('vpn-guards', work);

/**
 * Sets the guards on Docker's path, in IPv4 and, where Docker filters IPv6 too, IPv6: for every
 * guarded port, not only a container's own. What a container publishes passes the host's firewall
 * by, so a port closed by its number, or the port behind a site, stayed open to everyone when a
 * container published it; one that starts to publish it later is closed too.
 * Container ports to guard without Docker's DOCKER-USER chain fail: they could not be closed. Any
 * other port has nothing to pass it by while the chain is missing.
 */
export const applyDockerGuards = (guards: readonly Guard[]): Promise<void> =>
	inGuardTurn(() => writeDockerGuards(guards));

async function writeDockerGuards(guards: readonly Guard[]): Promise<void> {
	const all = portGuards(guards);
	await mkdir('/var/lib/atc-server', { recursive: true });
	await writeDurable(GUARD_STATE, JSON.stringify(all));
	for (const [i, file] of GUARD_RULES.entries())
		await writeFile(
			file,
			guardInserts(all, i === 1)
				.map((line) => `${line}\n`)
				.join(''),
			{
				mode: 0o600
			}
		);
	if (all.length && (await dockerInstalled())) keepDockerGuards();
	let noChain = false;
	for (const [cmd, v6] of [
		['iptables', false],
		['ip6tables', true]
	] as const) {
		if (v6 && !(await hasIpv6())) continue;
		const list = (await hasProgram(cmd))
			? await exec(cmd, ['-w', '10', '-S', 'DOCKER-USER'], { okCodes: [0, 1] })
			: null;
		if (!list || list.code !== 0) {
			// said after IPv6 had its turn: what can be closed there is
			noChain ||= !v6;
			continue;
		}
		const script = dockerGuardScript(list.stdout, all, v6);
		if (script)
			await exec(`${cmd}-restore`, ['-w', '10', '--noflush'], { input: script, timeoutMs: 30_000 });
	}
	if (noChain && all.some((g) => g.via === 'docker'))
		throw new AgentError(
			'conflict',
			"Docker's DOCKER-USER chain is missing: published container ports cannot be closed to the VPN"
		);
}

/**
 * The stored guards, or why there are none to give: `null` when none were ever stored, `'unknown'`
 * when the record is there and cannot be read. That is not "no guards": taking it for that left
 * the ports open and stopped the watch.
 */
async function storedGuards(): Promise<Guard[] | null | 'unknown'> {
	try {
		return parseGuards(await readFile(GUARD_STATE, 'utf8'));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		log.warn({ err }, 'the record of the VPN port guards cannot be read');
		return 'unknown';
	}
}

/** `none`: nothing to guard; `set`: the guards are in the chain; `failed`: they are wanted and are not. */
export type GuardsNow = 'none' | 'set' | 'failed';

/** The stored guards applied again; a failure is logged and tried again by whoever asked. */
const reapplyDockerGuards = (): Promise<GuardsNow> => inGuardTurn(rewriteDockerGuards);

async function rewriteDockerGuards(): Promise<GuardsNow> {
	const guards = await storedGuards();
	if (guards === 'unknown') return 'failed';
	if (!guards?.length) return 'none';
	try {
		await writeDockerGuards(guards);
		return 'set';
	} catch (err) {
		log.warn({ err }, 'VPN port guards not set on the path of Docker; trying again');
		return 'failed';
	}
}

export let keeper: { stop: () => void } | null = null;

/**
 * While ports are guarded: a connection to Docker's event stream, which ends when the daemon stops.
 * Each time it opens (the agent started, Docker started or restarted) the guards are set again, so a
 * Docker or server restart never leaves a port open until the next VPN change. Guards that could not
 * be set are tried again with a growing wait until they are (before: one failure, a held
 * iptables lock, left them out until Docker's next start). Nothing is polled while Docker runs and
 * the guards stand; while it is down a reconnect is tried with backoff.
 */
export function keepDockerGuards(
	o: {
		socketPath?: string;
		apply?: () => Promise<GuardsNow>;
		backoffMs?: [number, number];
		/** What of Docker is watched. With `event`, each such event applies again as well. */
		watch?: { type: string[]; event?: string[] };
	} = {}
): { stop: () => void } {
	if (keeper && !o.apply) return keeper;
	const socketPath = o.socketPath ?? DOCKER_SOCKET;
	const apply = o.apply ?? reapplyDockerGuards;
	const watch = o.watch ?? { type: ['daemon'] };
	const [first, max] = o.backoffMs ?? [1000, 30_000];
	let wait = first;
	let retryWait = first;
	let stopped = false;
	let timer: NodeJS.Timeout | null = null;
	let retry: NodeJS.Timeout | null = null;
	let req: http.ClientRequest | null = null;
	const again = () => {
		req = null;
		if (stopped || timer) return;
		timer = setTimeout(() => {
			timer = null;
			connect();
		}, wait);
		timer.unref();
		wait = Math.min(wait * 2, max);
	};
	const settle = () => {
		void apply()
			.catch((): GuardsNow => 'failed')
			.then((now) => {
				if (stopped) return;
				if (now === 'none') return stop();
				if (now === 'set') {
					wait = first;
					retryWait = first;
					return;
				}
				// Docker need not start again for another try
				if (retry) return;
				retry = setTimeout(() => {
					retry = null;
					// between two connections the next one that opens does it
					if (req) settle();
				}, retryWait);
				retry.unref();
				retryWait = Math.min(retryWait * 2, max);
			});
	};
	const connect = () => {
		const filters = encodeURIComponent(JSON.stringify(watch));
		req = http.request({ socketPath, path: `/events?filters=${filters}`, method: 'GET' }, (res) => {
			if (res.statusCode !== 200) {
				res.resume();
				res.on('end', again);
				return;
			}
			res.on('data', () => watch.event && settle());
			res.on('close', again);
			settle();
		});
		req.on('error', again);
		req.end();
	};
	const stop = () => {
		stopped = true;
		if (timer) clearTimeout(timer);
		if (retry) clearTimeout(retry);
		req?.destroy();
		if (handle === keeper) keeper = null;
	};
	const handle = { stop };
	if (!o.apply) keeper = handle;
	connect();
	return handle;
}

/** What install/uninstall.sh leaves to keep the guards while no agent is there. */
const GUARD_UNIT = 'atc-vpn-guards.service';
const GUARD_UNIT_FILE = `/etc/systemd/system/${GUARD_UNIT}`;
const GUARD_UNIT_DIR = '/etc/atc-vpn-guards';

/**
 * The agent is back on a server the panel was taken off: it keeps the guards itself again. The unit
 * that kept them meanwhile goes, or it would set the rules of that day at every start, beside or
 * against the ones of today.
 */
async function retireGuardUnit(): Promise<boolean> {
	if (!(await firstExisting([GUARD_UNIT_FILE]))) return false;
	await systemctl(['disable', '--now', GUARD_UNIT], [0, 1, 5]).catch(() => undefined);
	await rm(GUARD_UNIT_FILE, { force: true });
	await rm(GUARD_UNIT_DIR, { recursive: true, force: true });
	await systemctl(['daemon-reload']).catch(() => undefined);
	log.info('the VPN port guards are kept by the agent again');
	return true;
}

/**
 * At agent start, and when Docker has just been installed: the guards again, once Docker answers
 * (iptables rules do not survive a reboot). A record that cannot be read keeps the watch too.
 */
export async function restoreDockerGuards(): Promise<void> {
	const retired = await retireGuardUnit();
	const guards = await storedGuards();
	if ((guards === 'unknown' || guards?.length) && (await dockerInstalled())) keepDockerGuards();
	// nothing to guard any more: what that unit had set goes with it
	else if (retired && guards !== 'unknown')
		await applyDockerGuards([]).catch((err: unknown) =>
			log.warn({ err }, 'the rules the removed guard unit had set could not be taken out')
		);
}

type Faults = { open: Guard[]; shut: Guard[] };
/** What the chains say of the guards; one that is open in any of them is open. */
function faultsIn(
	guards: readonly Guard[],
	path: GuardPath,
	chains: readonly { listing: string; v6: boolean }[]
): Faults {
	const states = guards.map((g) => chains.map((c) => guardState(c.listing, g, path, c.v6)));
	return {
		open: guards.filter((_, i) => states[i]!.includes('open')),
		shut: guards.filter((_, i) => !states[i]!.includes('open') && states[i]!.includes('shut'))
	};
}

/**
 * The guards on Docker's path as they are in force, over IPv4 and IPv6, each by itself. `known` is
 * false when one of them could not be read; what the other says still counts. Without Docker's chain
 * nothing passes the host's firewall by, but for the ports a container publishes.
 */
async function dockerFaults(guards: readonly Guard[]): Promise<Faults & { known: boolean }> {
	/** The filter table; '' without the program, null when it cannot be read. */
	const read = async (cmd: string): Promise<string | null> =>
		(await hasProgram(cmd))
			? exec(cmd, ['-w', '5', '-S'], { timeoutMs: 10_000 }).then(
					(r) => r.stdout,
					() => null
				)
			: '';
	// Only a kernel without IPv6 has no such path; one that has it and no program to ask is not known
	// to be closed, like a table that could not be read
	const readV6 = async () =>
		!(await hasIpv6()) ? '' : (await hasProgram('ip6tables')) ? read('ip6tables') : null;
	const [v4, v6] = await Promise.all([read('iptables'), readV6()]);
	const chain = (table: string | null, six: boolean) =>
		table !== null && hasChain(table, 'DOCKER-USER')
			? [{ listing: rulesOnTheWay(table, 'FORWARD', 'DOCKER-USER'), v6: six }]
			: [];
	const said = faultsIn(guards, 'docker', [...chain(v4, false), ...chain(v6, true)]);
	const noChain = v4 !== null && !hasChain(v4, 'DOCKER-USER');
	const open = guards.filter((g) => said.open.includes(g) || (noChain && g.via === 'docker'));
	return {
		open,
		shut: said.shut.filter((g) => !open.includes(g)),
		known: v4 !== null && v6 !== null
	};
}

/**
 * The same in the host's own firewall. While it is off every guarded port is open there. `own`: by
 * its own rules alone, not by what stands before them.
 */
export async function hostFaults(
	guards: readonly Guard[],
	own = false
): Promise<(Faults & { off: boolean }) | null> {
	const rules = await platform()
		.firewall.inputRules(own)
		.catch(() => null);
	if (!rules) return null;
	if (!rules.active) return { open: [...guards], shut: [], off: true };
	return {
		...faultsIn(guards, 'host', [
			{ listing: rules.v4, v6: false },
			...(rules.v6 === null ? [] : [{ listing: rules.v6, v6: true }])
		]),
		off: false
	};
}

/**
 * The guarded ports that are not closed as they should be right now, on either path. `known` is
 * false when the record or a table cannot be read: there may be more. Nothing is asked where none is
 * guarded.
 */
export async function guardFaults(): Promise<Faults & { off: boolean; known: boolean }> {
	const guards = await storedGuards();
	if (guards === 'unknown') return { open: [], shut: [], off: false, known: false };
	if (!guards?.length) return { open: [], shut: [], off: false, known: true };
	const [docker, host] = await Promise.all([dockerFaults(guards), hostFaults(guards)]);
	const open = guards.filter((g) => docker.open.includes(g) || host?.open.includes(g));
	return {
		open,
		shut: guards.filter(
			(g) => !open.includes(g) && (docker.shut.includes(g) || host?.shut.includes(g))
		),
		off: host?.off ?? false,
		known: docker.known && host !== null
	};
}
