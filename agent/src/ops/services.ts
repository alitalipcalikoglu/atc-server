// systemd services, processes, journal, package updates and reboot. Everything through execFile with argv arrays.
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { cutLine, newestThatFit } from '../answer-fit.ts';
import { readFile } from 'node:fs/promises';
import { uptime } from 'node:os';
import { defineOp, type OpContext } from './registry.ts';
import { endable } from '../endable.ts';
import { exec } from '../exec.ts';
import { watchdogEnds, withWatchdog } from '../watchdog-units.ts';
import { platform } from '../os/index.ts';
import type { KeptBack, PackageManager, PackageUpdate } from '../os/types.ts';
import { forgetStarts } from '../os/units.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { JournalEntry } from '../../../src/lib/shared/agent/ops.ts';
import { journalEntry } from '../../../src/lib/shared/agent/ops/schemas.ts';
import { LINE_PARSED, Lines } from '../lines.ts';
import { holdBack } from '../output-flow.ts';
import { jobLines } from './stream.ts';

const SYSTEMCTL_ENV = { SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' };

type ListedUnit = { unit: string; load: string; active: string; sub: string; description: string };
type UnitFile = { unit_file: string; state: string };

export function parseJsonArray<T>(text: string): T[] {
	const v: unknown = JSON.parse(text || '[]');
	return Array.isArray(v) ? (v as T[]) : [];
}

/**
 * Instances of a template (`wg-quick@wg0`, `postgresql@16-main`) are services like any other; left
 * out are the ones the system itself starts by the dozen (logins, consoles, file system checks).
 * One of those that failed is shown all the same.
 */
const SYSTEM_INSTANCE =
	/^(user|user-runtime-dir|getty|serial-getty|console-getty|container-getty|autovt|modprobe|lvm2-pvscan|ifup|systemd-[a-z-]+|dbus-[^@]*)@/;
const isListed = (u: ListedUnit): boolean =>
	u.unit.endsWith('.service') &&
	(!SYSTEM_INSTANCE.test(u.unit) || u.active === 'failed' || u.sub === 'failed');

export function mergeServices(units: ListedUnit[], files: UnitFile[]) {
	const enabled = new Map(files.map((f) => [f.unit_file, f.state]));
	return units
		.filter(isListed)
		.map((u) => ({
			name: u.unit,
			description: u.description,
			load: u.load,
			active: u.active,
			sub: u.sub,
			enabled:
				enabled.get(u.unit) ?? enabled.get(u.unit.replace(/@.*(?=\.service$)/, '@')) ?? 'unknown'
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}

defineOp('service.list', async ({ enabled }) => {
	const [units, files] = await Promise.all([
		exec(
			'systemctl',
			['list-units', '--type=service', '--all', '--output=json', '--no-pager', '--plain'],
			{ env: SYSTEMCTL_ENV }
		),
		// who reads the state alone (the alert rule) is not told what starts with the server
		enabled === false
			? { stdout: '[]' }
			: exec('systemctl', ['list-unit-files', '--type=service', '--output=json', '--no-pager'], {
					env: SYSTEMCTL_ENV
				})
	]);
	return {
		services: mergeServices(
			parseJsonArray<ListedUnit>(units.stdout),
			parseJsonArray<UnitFile>(files.stdout)
		)
	};
});

export function parseShow(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split('\n')) {
		const i = line.indexOf('=');
		if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
	}
	return out;
}

const SHOW_PROPS =
	'Id,Description,LoadState,ActiveState,SubState,UnitFileState,MainPID,ExecMainStartTimestamp,ExecMainStartTimestampMonotonic,MemoryCurrent,CPUUsageNSec,NRestarts,FragmentPath,Result';
/**
 * A counter of systemd as a number, null when it has none. "None" is also written as the largest
 * 64-bit number, and a real counter can pass what a JavaScript number holds exactly: both are null
 * here, never a number the check of the answer refuses (the page of the service then did not open).
 */
export function numOrNull(v: string | undefined): number | null {
	if (v === undefined || !/^\d+$/.test(v)) return null;
	const n = Number(v);
	return Number.isSafeInteger(n) ? n : null;
}
/**
 * Processor time in milliseconds from systemd's nanoseconds. As nanoseconds it passed what a number
 * holds exactly after 104 days of processor time, on a database server a matter of months;
 * divided as a whole number first, it lasts longer than any server.
 */
export function cpuMsOf(nanoseconds: string | undefined): number | null {
	if (nanoseconds === undefined || !/^\d{1,20}$/.test(nanoseconds)) return null;
	const ns = BigInt(nanoseconds);
	// the largest 64-bit number: no accounting for this unit
	if (ns === 0xffff_ffff_ffff_ffffn) return null;
	return Number(ns / 1_000_000n);
}
const unitSuffix = (n: string) => (n.includes('.') ? n : `${n}.service`);

/**
 * When the main process started, as ISO time; null when it never did. Read from the monotonic
 * microseconds since boot: the text form depends on the server's time zone ("CET" is no date to
 * JavaScript) and is "n/a" for a unit that never ran, which used to fail the whole page.
 */
export function startedAt(
	p: Record<string, string>,
	uptimeSec: number,
	now = Date.now()
): string | null {
	const mono = numOrNull(p.ExecMainStartTimestampMonotonic);
	if (mono !== null && mono > 0)
		return new Date(now - (uptimeSec * 1e6 - mono) / 1e3).toISOString();
	const text = new Date(p.ExecMainStartTimestamp ?? '');
	return Number.isNaN(text.getTime()) ? null : text.toISOString();
}

async function getService(name: string) {
	const r = await exec('systemctl', ['show', '-p', SHOW_PROPS, '--', unitSuffix(name)], {
		env: SYSTEMCTL_ENV
	});
	const p = parseShow(r.stdout);
	if (!p.Id || p.LoadState === 'not-found')
		throw new AgentError('not_found', `service ${name} not found`);
	return {
		name: p.Id,
		description: p.Description ?? '',
		load: p.LoadState ?? '',
		active: p.ActiveState ?? '',
		sub: p.SubState ?? '',
		enabled: p.UnitFileState ?? 'unknown',
		mainPid: Number(p.MainPID ?? 0),
		startedAt: startedAt(p, uptime()),
		memoryBytes: numOrNull(p.MemoryCurrent),
		cpuMs: cpuMsOf(p.CPUUsageNSec),
		restarts: Number(p.NRestarts ?? 0),
		fragmentPath: p.FragmentPath ?? '',
		result: p.Result ?? ''
	};
}
defineOp('service.get', ({ name }) => getService(name));

const PROTECTED_UNITS = new Set(['atc-agent.service']);
defineOp('service.action', async ({ name, action }) => {
	const unit = unitSuffix(name);
	if (PROTECTED_UNITS.has(unit) && action !== 'restart')
		throw new AgentError('forbidden', `${unit} cannot be ${action}ed from the panel`);
	if (action === 'enable' || action === 'disable') {
		// starts nothing: only what happens at the next boot changes
		const atBoot = action;
		await exec('systemctl', [atBoot, '--', unit], { env: SYSTEMCTL_ENV, timeoutMs: 120_000 });
		const s = await getService(unit);
		return { ok: true as const, active: s.active, enabled: s.enabled };
	}
	// Handed to systemd and watched from here: waited for with `systemctl stop`, a service that
	// takes longer to stop than the wait (a database that writes itself out) was reported as
	// failed while systemd went on and stopped it.
	const limits = parseShow(
		(
			await exec(
				'systemctl',
				['show', '-p', 'TimeoutStartUSec,TimeoutStopUSec,LoadState', '--', unit],
				{ env: SYSTEMCTL_ENV }
			)
		).stdout
	);
	if (limits.LoadState === 'not-found')
		throw new AgentError('not_found', `service ${name} not found`);
	// the administrator's own order is not a service that keeps falling over
	if (action === 'start' || action === 'restart') await forgetStarts(unit);
	await exec('systemctl', [action, '--no-block', '--', unit], {
		env: SYSTEMCTL_ENV,
		timeoutMs: 30_000
	});
	const until = Date.now() + actionWaitMs(action, limits);
	let now = await jobState(unit);
	while (now.pending && Date.now() < until) {
		await sleep(ACTION_POLL_MS);
		now = await jobState(unit);
	}
	const s = await getService(unit);
	if (now.pending)
		return { ok: true as const, active: s.active, enabled: s.enabled, pending: true };
	if (action !== 'stop' && s.active === 'failed')
		throw new AgentError(
			'exec_failed',
			`${unit} did not ${action}: ${now.result || 'failed'} (its last lines are in the journal)`,
			{ unit, result: now.result }
		);
	return { ok: true as const, active: s.active, enabled: s.enabled };
});

const ACTION_POLL_MS = 400;
/** The longest a service action is waited for; past it the answer is "still going". */
export const ACTION_WAIT_MAX_MS = 75_000;
/** A span as systemd prints it ("1min 30s", "500ms", "infinity") in milliseconds. */
export function parseSpan(text: string | undefined): number {
	if (!text || text === 'infinity') return Infinity;
	const unit: Record<string, number> = {
		us: 0.001,
		ms: 1,
		s: 1000,
		min: 60_000,
		h: 3_600_000,
		d: 86_400_000,
		w: 604_800_000
	};
	let ms = 0;
	for (const m of text.matchAll(/([\d.]+)\s*([a-z]+)/g))
		ms += Number(m[1]) * (unit[m[2] ?? ''] ?? 0);
	return ms > 0 ? ms : Infinity;
}
/** How long this action of this unit is waited for: its own limits, never past the longest wait. */
export function actionWaitMs(
	action: 'start' | 'stop' | 'restart' | 'reload',
	limits: { TimeoutStartUSec?: string; TimeoutStopUSec?: string }
): number {
	const start = parseSpan(limits.TimeoutStartUSec);
	const stop = parseSpan(limits.TimeoutStopUSec);
	const own = action === 'stop' ? stop : action === 'restart' ? start + stop : start;
	return Math.min(own + 5000, ACTION_WAIT_MAX_MS);
}
/** Whether systemd still works on the unit, and how its last run ended. */
async function jobState(unit: string): Promise<{ pending: boolean; result: string }> {
	const p = parseShow(
		(await exec('systemctl', ['show', '-p', 'Job,Result', '--', unit], { env: SYSTEMCTL_ENV }))
			.stdout
	);
	return { pending: (p.Job ?? '') !== '', result: p.Result ?? '' };
}

// ---- processes ---------------------------------------------------------------------------------
export function parsePs(text: string) {
	const rows: {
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
	}[] = [];
	for (const line of text.split('\n').slice(1)) {
		const m =
			/^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(
				line
			);
		if (!m) continue;
		rows.push({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			user: m[3]!,
			cpuPct: Number(m[4]),
			memPct: Number(m[5]),
			rssBytes: Number(m[6]) * 1024,
			elapsed: m[7]!,
			state: m[8]!,
			command: m[9]!,
			args: (m[10] ?? '').slice(0, 300)
		});
	}
	return rows;
}
const PS_SORT_KEYS = {
	cpu: '%cpu',
	mem: '%mem',
	pid: 'pid',
	user: 'user',
	rss: 'rss',
	elapsed: 'etime',
	command: 'comm'
} as const;
/**
 * When a process began, in ticks since the server started (field 22 of its `stat`): a number is given
 * out again, this never. Null: it is gone.
 */
export async function startOf(pid: number): Promise<string | null> {
	const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
	// its name is in brackets and may hold spaces and brackets itself
	return (
		stat
			?.slice(stat.lastIndexOf(')') + 2)
			.split(' ')[19]
			?.trim() ?? null
	);
}
defineOp('system.processes', async ({ sort, order, limit }) => {
	const r = await exec('ps', [
		'-eo',
		'pid,ppid,user:32,%cpu,%mem,rss,etime,stat,comm,args',
		`--sort=${order === 'desc' ? '-' : ''}${PS_SORT_KEYS[sort]}`
	]);
	const rows = parsePs(r.stdout).slice(0, limit);
	return {
		processes: await Promise.all(
			rows.map(async (p) => {
				const start = await startOf(p.pid);
				return start === null ? p : { ...p, start };
			})
		)
	};
});
defineOp('process.kill', async ({ pid, signal, start }) => {
	if (pid === process.pid) throw new AgentError('forbidden', 'refusing to kill the agent');
	// the page may be minutes old
	if (start !== undefined && (await startOf(pid)) !== start)
		throw new AgentError('not_found', `no process ${pid}`);
	try {
		process.kill(pid, `SIG${signal}`);
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === 'ESRCH') throw new AgentError('not_found', `no process ${pid}`);
		throw new AgentError('exec_failed', `kill ${pid}: ${code ?? String(e)}`);
	}
	return { ok: true as const };
});

// ---- restarts nobody asked for -----------------------------------------------------------------
/**
 * Why a unit ended last, from what systemd wrote about it: the result it failed with, or how its
 * main process went. Lines are the newest last.
 */
export function endOf(lines: readonly { at: string; message: string }[]): {
	reason: string;
	at: string;
} | null {
	const newestFirst = lines.toReversed();
	for (const line of newestFirst) {
		const failed = /Failed with result '([a-z-]{1,40})'/.exec(line.message)?.[1];
		if (failed) return { reason: failed, at: line.at };
	}
	for (const line of newestFirst) {
		const exited = /Main process exited, code=([a-z]{1,20}), status=(\d{1,3})/.exec(line.message);
		const how = exited?.[1];
		// ended by itself with no error and started again by the unit's rule
		if (how) return { reason: how === 'exited' && exited[2] === '0' ? 'exit' : how, at: line.at };
	}
	return null;
}

defineOp('system.unitRestarts', async ({ units }) => {
	const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim();
	const shown = await exec('systemctl', ['show', '-p', 'Id,NRestarts', '--', ...units], {
		env: SYSTEMCTL_ENV
	});
	const counts = new Map(
		shown.stdout
			.split(/\n\s*\n/)
			.map(parseShow)
			.filter((p) => p.Id)
			.map((p) => [p.Id, numOrNull(p.NRestarts) ?? 0])
	);
	const out = [];
	const hung = await watchdogEnds();
	for (const unit of units) {
		const restarts = counts.get(unit) ?? 0;
		let end: ReturnType<typeof endOf> = null;
		// what systemd itself wrote about the unit in this boot, read only when there is a restart
		if (restarts > 0) {
			const r = await exec(
				'journalctl',
				[
					'-b',
					'-n',
					'60',
					'-o',
					'json',
					'--no-pager',
					'--output-fields=MESSAGE',
					'_PID=1',
					`UNIT=${unit}`
				],
				{ okCodes: [0, 1], timeoutMs: 15_000 }
			).catch(() => null);
			// ended from the watchdog because it answered nothing: systemd saw only the signal
			end = withWatchdog(endOf(parseJournalLines(r?.stdout ?? '')), hung.get(unit));
		}
		out.push({ unit, restarts, reason: end?.reason ?? null, at: end?.at ?? null });
	}
	return { boot, units: out };
});

// ---- journal -----------------------------------------------------------------------------------
/**
 * A field as journalctl writes it: text, the bytes of a text that is not UTF-8, null for one too
 * long to print, and a list of those when the record carries the field more than once.
 */
type RawField = string | number | null | undefined | RawField[];
type RawEntry = Record<string, RawField>;
function str(v: RawField): string | null {
	if (v === undefined || v === null) return null;
	if (typeof v === 'string') return v;
	if (typeof v === 'number') return String(v);
	if (v.length > 0 && v.every((b) => typeof b === 'number')) return Buffer.from(v).toString('utf8');
	// the field more than once: the last one, as journalctl itself shows it
	return v.length > 0 ? str(v[v.length - 1]) : null;
}

/** syslog's levels; a record whose level is none of them is shown as "info", like one without. */
const INFO = 6;
function priorityOf(v: RawField): number {
	const text = str(v);
	return text !== null && /^[0-7]$/.test(text.trim()) ? Number(text.trim()) : INFO;
}

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
/**
 * A record of the journal as the panel shows it, or null for one that cannot be shown. A record is
 * written by whoever logs: one with a level outside 0-7, a field twice or a time that is no number
 * used to fail the check of the whole answer, and the page of the system log stayed shut for as long
 * as that record was among the newest.
 */
export function toJournalEntry(raw: RawEntry): JournalEntry | null {
	const cursor = str(raw.__CURSOR);
	const ts = str(raw.__REALTIME_TIMESTAMP);
	if (!cursor || !ts || !/^\d{1,17}$/.test(ts)) return null;
	const pid = str(raw._PID);
	const entry = journalEntry.safeParse({
		cursor,
		at: new Date(Number(ts) / 1000).toISOString(),
		priority: priorityOf(raw.PRIORITY),
		unit: str(raw._SYSTEMD_UNIT),
		identifier: str(raw.SYSLOG_IDENTIFIER),
		pid: pid && /^\d{1,10}$/.test(pid) ? Number(pid) : null,
		message: cutLine((str(raw.MESSAGE) ?? '').replace(ANSI_RE, ''))
	});
	return entry.success ? entry.data : null;
}
export function parseJournalLines(text: string): JournalEntry[] {
	const out: JournalEntry[] = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) continue;
		try {
			const e = toJournalEntry(JSON.parse(line) as RawEntry);
			if (e) out.push(e);
		} catch {
			/* skip malformed line */
		}
	}
	return out;
}
const JOURNAL_FIELDS = '--output-fields=MESSAGE,PRIORITY,_SYSTEMD_UNIT,SYSLOG_IDENTIFIER,_PID';
function journalArgs(p: {
	unit?: string;
	priority?: number;
	since?: string;
	grep?: string;
	afterCursor?: string;
	boot?: boolean;
}): string[] {
	const a = ['-o', 'json', '-a', '--no-pager', JOURNAL_FIELDS];
	if (p.unit) a.push('-u', unitSuffix(p.unit));
	if (p.priority !== undefined) a.push('-p', String(p.priority));
	if (p.since) a.push('--since', p.since);
	if (p.grep) a.push('--grep', p.grep, '--case-sensitive=false');
	if (p.afterCursor) a.push('--after-cursor', p.afterCursor);
	if (p.boot) a.push('-b');
	return a;
}
defineOp('journal.query', async (p) => {
	const r = await exec('journalctl', [...journalArgs(p), '-n', String(p.lines)], {
		env: SYSTEMCTL_ENV,
		maxOutputBytes: 32 * 1024 * 1024,
		okCodes: [0, 1]
	});
	// the newest that fit in an answer; the cursor is that of the newest either way
	const entries = newestThatFit(parseJournalLines(r.stdout));
	return { entries, cursor: entries.at(-1)?.cursor ?? null };
});
/** Of what journalctl complains about, the end is kept. */
const SAID_KEPT = 2000;
defineOp(
	'journal.follow',
	(p, ctx: OpContext) =>
		new Promise((resolve, reject) => {
			const args = [...journalArgs(p), '-f', '-n', p.afterCursor ? '0' : '50'];
			const child = spawn('journalctl', args, {
				env: { PATH: '/usr/bin:/bin', ...SYSTEMCTL_ENV },
				stdio: ['ignore', 'pipe', 'pipe'],
				detached: true
			});
			const ending = endable(child, { signal: ctx.signal });
			let said = '';
			child.stderr.on('data', (chunk: Buffer) => {
				said = (said + chunk.toString('utf8')).slice(-SAID_KEPT);
			});
			const lines = new Lines(
				(line) => {
					for (const e of parseJournalLines(line)) ctx.emit('log', e);
				},
				{ max: LINE_PARSED }
			);
			// journald measures what each unit writes itself; the reader waits while the panel reads
			const wait = holdBack(ctx, child.stdout);
			child.stdout.on('data', (chunk: Buffer) => {
				lines.pushBytes(chunk);
				wait();
			});
			child.on('error', (e) => {
				ending.over();
				reject(new AgentError('exec_failed', `journalctl: ${e.message}`));
			});
			child.on('close', (code) => {
				ending.over();
				if (code === 0 || ending.why) return resolve({ ended: true as const });
				// a journal that cannot be read is no journal that is over
				const why = said.trim().split('\n').at(-1) || `exit ${code ?? 'signal'}`;
				reject(new AgentError('exec_failed', `journalctl: ${why}`));
			});
		})
);

// ---- packages ---------------------------------------------------------------------------------------
let lastUpdates: { stamp: string; packages: PackageUpdate[] } | null = null;
/**
 * The packages that wait. The list is asked of the package manager again only when its lists or
 * what is installed changed since the last answer: the rule of every hour started `apt list` each
 * time, on a server where nothing had changed for days.
 */
export async function updatesOf(
	pm: Pick<PackageManager, 'updates' | 'stamp'>
): Promise<PackageUpdate[]> {
	const stamp = (await pm.stamp?.().catch(() => null)) ?? null;
	if (stamp !== null && lastUpdates?.stamp === stamp) return lastUpdates.packages;
	const packages = await pm.updates();
	// read again after: a change while the list was made is seen by the next question
	const after = (await pm.stamp?.().catch(() => null)) ?? null;
	lastUpdates = stamp !== null && after === stamp ? { stamp, packages } : null;
	return packages;
}
defineOp('packages.updates', async ({ refresh }) => {
	const { packages, rebootRequired } = platform();
	if (refresh) await packages.refresh();
	return {
		packages: await updatesOf(packages),
		checkedAt: new Date().toISOString(),
		rebootRequired: await rebootRequired()
	};
});
const KEPT_BACK_WHY: Record<KeptBack['reason'], string> = {
	held: 'held by the administrator (apt-mark hold)',
	removal: 'upgrading it would remove another package; do that by hand with "apt full-upgrade"',
	deferred: 'held back by the distribution for now (a phased update or a pin)'
};
/** What the log says about the packages an upgrade of everything left as they are. */
export function keptBackLines(keptBack: readonly KeptBack[]): string[] {
	if (keptBack.length === 0) return [];
	return [
		`${keptBack.length} package${keptBack.length === 1 ? ' was' : 's were'} left as ${keptBack.length === 1 ? 'it is' : 'they are'}:`,
		...keptBack.map((k) => `  ${k.name}: ${KEPT_BACK_WHY[k.reason]}`)
	];
}
defineOp('packages.upgrading', async () => ({ running: await platform().packages.upgrading() }));
defineOp('packages.upgrade', async ({ packages: names, attach }, ctx: OpContext) => {
	const { packages, rebootRequired } = platform();
	const lines = jobLines(ctx);
	const { upgraded, keptBack } = await packages
		.upgrade(names, { onLine: (line) => lines.push({ line }), signal: ctx.signal, attach })
		.finally(() => lines.flush());
	// said at the end of the log, where the result is read
	for (const line of keptBackLines(keptBack)) ctx.emit('log', { line });
	return { ok: true as const, upgraded, keptBack, rebootRequired: await rebootRequired() };
});
defineOp('system.reboot', async () => {
	await exec('systemctl', ['reboot', '--no-wall'], { timeoutMs: 10_000 });
	return { ok: true as const };
});
