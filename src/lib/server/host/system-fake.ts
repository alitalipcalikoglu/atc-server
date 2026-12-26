// Deterministic stand-ins for the services/system agent ops, used only under ATC_E2E_FAKE_STATS=1.
// State lives in memory so E2E tests can assert that actions flip it.
import { publishUnit } from '#lib/server/platform/live.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { JournalEntry } from '#lib/shared/agent/ops.js';
import { sortProcesses, type ProcessSort, type SortOrder } from '#lib/processes.js';

export type FakeService = {
	name: string;
	description: string;
	load: string;
	active: string;
	sub: string;
	enabled: string;
};
export type FakeProcess = {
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
export type FakePackage = { name: string; current: string; candidate: string; security: boolean };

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
export const FLAKY_MS = 1500;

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
const restarts = new Map<string, number>();

/** Test hook: back to the initial state. */
export function resetFakeSystem(): void {
	services = initialServices();
	processes = initialProcesses();
	upgrades = 0;
	restarts.clear();
}
export const fakeUpgradeCount = (): number => upgrades;

export const fakeListServices = (): FakeService[] => services.map((s) => ({ ...s }));

function find(name: string): FakeService {
	const s = services.find((x) => x.name === name);
	if (!s) throw new AgentError('not_found', `unit ${name} not found`);
	return s;
}

export function fakeGetService(name: string) {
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

export function fakeServiceAction(
	name: string,
	action: string
): { active: string; enabled: string } {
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
				publishUnit({ name, active: s.active, sub: s.sub, enabled: s.enabled });
			}, FLAKY_MS);
		if (action === 'restart') restarts.set(name, (restarts.get(name) ?? 0) + 1);
	} else if (action === 'stop') {
		s.active = 'inactive';
		s.sub = 'dead';
	} else if (action === 'reload') {
		if (s.active !== 'active') throw new AgentError('conflict', `${name} is not running`);
	} else if (action === 'enable') s.enabled = 'enabled';
	else if (action === 'disable') s.enabled = 'disabled';
	return { active: s.active, enabled: s.enabled };
}

export function fakeProcesses(sort: ProcessSort, order: SortOrder, limit: number): FakeProcess[] {
	return sortProcesses(processes, sort, order).slice(0, limit);
}

export function fakeKill(pid: number): void {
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

export type FakeJournalFilter = {
	unit?: string;
	priority?: number;
	grep?: string;
	lines: number;
};
const matches = (e: JournalEntry, f: Omit<FakeJournalFilter, 'lines'>): boolean =>
	(f.unit === undefined || e.unit === f.unit) &&
	(f.priority === undefined || e.priority <= f.priority) &&
	(f.grep === undefined || e.message.toLowerCase().includes(f.grep.toLowerCase()));

export function fakeJournal(f: FakeJournalFilter): {
	entries: JournalEntry[];
	cursor: string | null;
} {
	const entries = ALL_ENTRIES.filter((e) => matches(e, f)).slice(-f.lines);
	return { entries, cursor: entries.at(-1)?.cursor ?? null };
}

export const FAKE_FOLLOW_INTERVAL_MS = 1000;
/** One new entry per second until the returned stop function is called. */
export function fakeFollow(
	f: { unit?: string; priority?: number },
	onEntry: (e: JournalEntry) => void
): () => void {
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
		if (matches(e, f)) onEntry(e);
	}, FAKE_FOLLOW_INTERVAL_MS);
	return () => clearInterval(timer);
}

// ---- apt ---------------------------------------------------------------------------------------
export const fakePackages = (): FakePackage[] => initialPackages();
export const FAKE_CHECKED_AT = '2026-12-14T05:30:00.000Z';

export async function fakeUpgrade(
	emit: (line: string) => void,
	stepMs = 120
): Promise<{ ok: true; upgraded: number; rebootRequired: boolean }> {
	const pkgs = initialPackages();
	emit('Reading package lists...');
	for (const p of pkgs) {
		await new Promise((r) => setTimeout(r, stepMs));
		emit(`Setting up ${p.name} (${p.candidate}) ...`);
	}
	upgrades++;
	return { ok: true, upgraded: pkgs.length, rebootRequired: true };
}
