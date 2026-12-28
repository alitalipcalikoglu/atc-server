// The server of the browser tests: its units, processes, journal, packages and settings in memory,
// behind the agent's own operations.
import { setTimeout as sleep } from 'node:timers/promises';
import { answering, following, type Handlers } from '#lib/server/agent/checked.js';
import { fakeDisks, fakeInfo } from '#lib/server/host/metrics-fake.js';
import { settingsHandlers } from '#lib/server/host/settings-fake.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { JournalEntry, OpParams, OpResult } from '#lib/shared/agent/ops.js';
import { sortProcesses } from '#lib/processes.js';

type FakeService = {
	name: string;
	description: string;
	load: string;
	active: string;
	sub: string;
	enabled: string;
};
type FakeProcess = {
	pid: number;
	ppid: number;
	user: string;
	cpuPct: number;
	memPct: number;
	rssBytes: number;
	elapsed: string;
	state: string;
	command: string;
	args: string;
};
type FakePackage = { name: string; current: string; candidate: string; security: boolean };

const svc = (name: string, description: string, over: Partial<FakeService> = {}): FakeService => ({
	name,
	description,
	load: 'loaded',
	active: 'active',
	sub: 'running',
	enabled: 'enabled',
	...over
});

const initialServices = (): FakeService[] => [
	svc('atc-agent.service', 'ATC Server root agent'),
	svc('atc-panel.service', 'ATC Server panel'),
	svc('caddy.service', 'Caddy web server'),
	svc('cron.service', 'Regular background program processing daemon'),
	svc('postfix.service', 'Postfix Mail Transport Agent'),
	svc('ssh.service', 'OpenBSD Secure Shell server'),
	svc('backup-nightly.service', 'Nightly backup job', {
		active: 'failed',
		sub: 'failed',
		enabled: 'disabled'
	}),
	svc('rsync.service', 'fast remote file copy program daemon', {
		active: 'inactive',
		sub: 'dead',
		enabled: 'disabled'
	}),
	// starts, then fails a moment later on its own: what the open page must follow without a reload
	svc('flaky.service', 'Starts and fails a moment later', {
		active: 'inactive',
		sub: 'dead',
		enabled: 'disabled'
	})
];

/** How long `flaky.service` runs before it fails (E2E). */
const FLAKY_MS = 1500;

const initialProcesses = (): FakeProcess[] => {
	const mk = (
		pid: number,
		user: string,
		cpuPct: number,
		memPct: number,
		rssMb: number,
		command: string,
		args: string
	): FakeProcess => ({
		pid,
		ppid: 1,
		user,
		cpuPct,
		memPct,
		rssBytes: rssMb * 1024 * 1024,
		elapsed: `${pid % 7}-0${pid % 9}:12:0${pid % 6}`,
		state: 'S',
		command,
		args
	});
	return [
		mk(1201, 'atc', 12.5, 2.1, 180, 'node', 'node build/index.js'),
		mk(1310, 'root', 3.2, 0.6, 52, 'atc-agent-worker', 'node /opt/atc/agent/index.js'),
		mk(980, 'caddy', 1.4, 1.1, 96, 'caddy', 'caddy run --config /etc/caddy/Caddyfile'),
		mk(2450, 'www', 22.8, 14.5, 1240, 'node', 'node /srv/apps/shop/server.js'),
		mk(2488, 'www', 0.8, 9.2, 790, 'postgres', 'postgres: shop shop idle'),
		mk(700, 'root', 0.1, 0.2, 17, 'sshd', 'sshd: /usr/sbin/sshd -D'),
		mk(655, 'root', 0.0, 0.1, 9, 'cron', '/usr/sbin/cron -f'),
		mk(3012, 'www', 41.0, 3.8, 330, 'ffmpeg', 'ffmpeg -i in.mp4 out.webm')
	];
};

const initialPackages = (): FakePackage[] => [
	{ name: 'openssl', current: '3.0.13-0ubuntu3.4', candidate: '3.0.13-0ubuntu3.5', security: true },
	{ name: 'curl', current: '8.5.0-2ubuntu10.5', candidate: '8.5.0-2ubuntu10.6', security: false },
	{ name: 'tzdata', current: '2024a-0ubuntu1', candidate: '2024b-0ubuntu1', security: false },
	{ name: 'vim-tiny', current: '2:9.1.0016-1', candidate: '2:9.1.0017-1', security: false }
];

let services = initialServices();
let processes = initialProcesses();
let upgrades = 0;
let upgrading = false;
const restarts = new Map<string, number>();

/** Test hook: back to the initial state. */
export function resetFakeSystem(): void {
	services = initialServices();
	processes = initialProcesses();
	upgrades = 0;
	restarts.clear();
}
export const fakeUpgradeCount = (): number => upgrades;

/** Who follows what changes on the server by itself. */
const followers = new Set<(data: unknown) => void>();

function find(name: string): FakeService {
	const s = services.find((x) => x.name === name);
	if (!s) throw new AgentError('not_found', `unit ${name} not found`);
	return s;
}

function detail(name: string): OpResult<'service.get'> {
	const s = find(name);
	const running = s.active === 'active';
	return {
		...s,
		mainPid: running ? 1000 + name.length : 0,
		startedAt: running ? '2026-12-10T08:00:00.000Z' : null,
		memoryBytes: running ? 48 * 1024 * 1024 : null,
		cpuMs: running ? 1_250 : null,
		restarts: restarts.get(name) ?? 0,
		fragmentPath: `/etc/systemd/system/${name}`,
		result: s.active === 'failed' ? 'exit-code' : 'success'
	};
}

function act({ name, action }: OpParams<'service.action'>): OpResult<'service.action'> {
	const s = find(name);
	if ((action === 'stop' || action === 'disable') && name === 'atc-agent.service') {
		throw new AgentError('forbidden', `${name} is protected`);
	}
	if (action === 'start' || action === 'restart') {
		s.active = 'active';
		s.sub = 'running';
		if (name === 'flaky.service')
			setTimeout(() => {
				s.active = 'failed';
				s.sub = 'failed';
				const { active, sub, enabled } = s;
				for (const say of followers) say({ type: 'unit', name, active, sub, enabled });
			}, FLAKY_MS);
		if (action === 'restart') restarts.set(name, (restarts.get(name) ?? 0) + 1);
	} else if (action === 'stop') {
		s.active = 'inactive';
		s.sub = 'dead';
	} else if (action === 'reload') {
		if (s.active !== 'active') throw new AgentError('conflict', `${name} is not running`);
	} else if (action === 'enable') s.enabled = 'enabled';
	else if (action === 'disable') s.enabled = 'disabled';
	return { ok: true, active: s.active, enabled: s.enabled };
}

function kill(pid: number): void {
	if (!processes.some((p) => p.pid === pid)) throw new AgentError('not_found', `no process ${pid}`);
	processes = processes.filter((p) => p.pid !== pid);
}

// ---- journal -----------------------------------------------------------------------------------
const JOURNAL_UNITS = ['atc-panel.service', 'caddy.service', 'ssh.service', 'cron.service'];
const BASE_MS = Date.parse('2026-12-14T06:00:00.000Z');
const entry = (i: number): JournalEntry => {
	const unit = JOURNAL_UNITS[i % JOURNAL_UNITS.length];
	const priority = i % 23 === 0 ? 3 : i % 11 === 0 ? 4 : i % 5 === 0 ? 7 : 6;
	return {
		cursor: `fake-${String(i).padStart(6, '0')}`,
		at: new Date(BASE_MS + i * 15_000).toISOString(),
		priority,
		unit,
		identifier: unit.replace('.service', ''),
		pid: 1000 + (i % 9),
		message:
			priority <= 3
				? `fatal problem number ${i}`
				: priority === 4
					? `warning number ${i}`
					: `message number ${i}`
	};
};
const ALL_ENTRIES = Array.from({ length: 300 }, (_, i) => entry(i));

type Filter = Pick<OpParams<'journal.query'>, 'unit' | 'priority' | 'grep'>;
const matches = (e: JournalEntry, f: Filter): boolean =>
	(f.unit === undefined || e.unit === f.unit) &&
	(f.priority === undefined || e.priority <= f.priority) &&
	(f.grep === undefined || e.message.toLowerCase().includes(f.grep.toLowerCase()));

const FOLLOW_INTERVAL_MS = 1000;
/** One new entry per second until the returned stop function is called. */
function liveEntries(f: Filter, say: (event: string, data: unknown) => void): () => void {
	let n = 0;
	const timer = setInterval(() => {
		n++;
		const e: JournalEntry = {
			cursor: `live-${Date.now()}-${n}`,
			at: new Date().toISOString(),
			priority: 6,
			unit: f.unit ?? 'atc-panel.service',
			identifier: 'live',
			pid: 4242,
			message: `live entry ${n}`
		};
		if (matches(e, f)) say('log', e);
	}, FOLLOW_INTERVAL_MS);
	return () => clearInterval(timer);
}

// ---- packages ----------------------------------------------------------------------------------
const CHECKED_AT = '2026-12-14T05:30:00.000Z';
const STEP_MS = 120;

/** What an upgrade of single packages brought up to date. */
export const upgradedPackages = new Set<string>();

async function upgrade(names: readonly string[], say: (event: string, data: unknown) => void) {
	for (const n of names) upgradedPackages.add(n);
	const pkgs = initialPackages();
	upgrading = true;
	say('log', { line: 'Reading package lists...' });
	for (const p of pkgs) {
		await sleep(STEP_MS);
		say('log', { line: `Setting up ${p.name} (${p.candidate}) ...` });
	}
	upgrades++;
	upgrading = false;
	return { ok: true, upgraded: pkgs.length, rebootRequired: true } as const;
}

// ---- the panel's own footprint -----------------------------------------------------------------
const MB = 1024 * 1024;
const OWN_UNITS: Record<string, [number, number]> = {
	'atc-panel.service': [62 * MB, 0.4],
	'atc-agent.service': [58 * MB, 0.1],
	'caddy.service': [24 * MB, 0]
};
const ownFolder = (path: string): number =>
	path.startsWith('/opt/') ? 1_622_052_744 : path.startsWith('/var/log/') ? 82_881 : 5_816_897;

const handlers: Handlers = {
	...settingsHandlers,
	'system.info': () => fakeInfo,
	'system.disks': () => ({ disks: fakeDisks }),
	'system.reboot': () => ({ ok: true }),
	'system.selfUsage': ({ units, paths }) => ({
		units: units.map((unit) => {
			const [memoryBytes, cpuPct] = OWN_UNITS[unit] ?? [0, 0];
			return { unit, running: memoryBytes > 0, memoryBytes, cpuPct };
		}),
		paths: paths.map((path) => ({ path, bytes: ownFolder(path) }))
	}),
	'service.list': () => ({ services: services.map((s) => ({ ...s })) }),
	'service.get': ({ name }) => detail(name),
	'service.action': act,
	'system.processes': ({ sort, order, limit }) => ({
		processes: sortProcesses(processes, sort, order).slice(0, limit)
	}),
	'process.kill': ({ pid }) => {
		kill(pid);
		return { ok: true };
	},
	'journal.query': (f) => {
		const entries = ALL_ENTRIES.filter((e) => matches(e, f)).slice(-f.lines);
		return { entries, cursor: entries.at(-1)?.cursor ?? null };
	},
	'journal.follow': (f, say, signal) => following(signal, () => liveEntries(f, say)),
	'events.follow': (_p, say, signal) =>
		following(signal, () => {
			const tell = (data: unknown): void => say('log', data);
			followers.add(tell);
			return () => followers.delete(tell);
		}),
	'packages.updates': () => ({
		packages: initialPackages(),
		checkedAt: CHECKED_AT,
		rebootRequired: true
	}),
	'packages.upgrade': ({ packages = [] }, say) => upgrade(packages, say),
	'packages.upgrading': () => ({ running: upgrading })
};

export const fakeAgent = answering(handlers);
