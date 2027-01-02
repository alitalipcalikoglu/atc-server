// systemd services, processes, journal, package updates and reboot. Everything through execFile with argv arrays.
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { forgetStarts, showUnit, showUnits, unitSuffix } from '../os/units.ts';
import { watchdogEnds, withWatchdog } from '../watchdog-units.ts';
import { parseJournalLines } from './journal.ts';
import { defineOp } from './registry.ts';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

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
		exec('systemctl', [
			'list-units',
			'--type=service',
			'--all',
			'--output=json',
			'--no-pager',
			'--plain'
		]),
		// who reads the state alone (the alert rule) is not told what starts with the server
		enabled === false
			? { stdout: '[]' }
			: exec('systemctl', ['list-unit-files', '--type=service', '--output=json', '--no-pager'])
	]);
	return {
		services: mergeServices(
			parseJsonArray<ListedUnit>(units.stdout),
			parseJsonArray<UnitFile>(files.stdout)
		)
	};
});

const SHOW_PROPS = [
	'Id',
	'Description',
	'LoadState',
	'ActiveState',
	'SubState',
	'UnitFileState',
	'MainPID',
	'ExecMainStartTimestamp',
	'ExecMainStartTimestampMonotonic',
	'MemoryCurrent',
	'CPUUsageNSec',
	'NRestarts',
	'FragmentPath',
	'Result'
];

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

/**
 * When the main process started, as ISO time; null when it never did. Read from the monotonic
 * microseconds of systemd's clock (not `os.uptime()`, which a container may have of its own): the text form depends on the server's time zone ("CET" is no date to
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
	const p = await showUnit(unitSuffix(name), ...SHOW_PROPS);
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
		startedAt: startedAt(p, Number(process.hrtime.bigint()) / 1e9),
		memoryBytes: numOrNull(p.MemoryCurrent),
		cpuMs: cpuMsOf(p.CPUUsageNSec),
		restarts: Number(p.NRestarts ?? 0),
		fragmentPath: p.FragmentPath ?? '',
		result: p.Result ?? ''
	};
}

defineOp('service.get', ({ name }) => getService(name));

/** Services by name only: what they start is the end of the server, or a part of it nobody reaches. */
const ENDS_SERVER =
	/^(systemd-(poweroff|reboot|halt|kexec|soft-reboot|suspend|hibernate|hybrid-sleep|suspend-then-hibernate)|rescue|emergency|initrd-.*)\.service$/;
const PROTECTED_UNITS = new Set(['atc-agent.service', 'atc-panel.service']);

/** Refuses what no action from here may reach. */
function mayAct(unit: string, action: string): void {
	if (ENDS_SERVER.test(unit)) throw new AgentError('forbidden', `${unit} ends the server itself`);
	if (PROTECTED_UNITS.has(unit) && action !== 'restart')
		throw new AgentError('forbidden', `${unit} cannot be ${action}ed from the panel`);
}

defineOp('service.action', async ({ name, action }) => {
	const unit = unitSuffix(name);
	// a target could turn the server off, and it is no service
	if (!unit.endsWith('.service')) throw new AgentError('bad_request', `${unit} is no service`);
	mayAct(unit, action);
	// by another name of it (an alias) as little
	const { Id } = await showUnit(unit, 'Id');
	if (Id) mayAct(Id, action);
	if (action === 'enable' || action === 'disable') {
		// starts nothing: only what happens at the next boot changes
		const atBoot = action;
		await exec('systemctl', [atBoot, '--', unit], { timeoutMs: 120_000 });
		const s = await getService(unit);
		return { ok: true as const, active: s.active, enabled: s.enabled };
	}
	// Handed to systemd and watched from here: waited for with `systemctl stop`, a service that
	// takes longer to stop than the wait (a database that writes itself out) was reported as
	// failed while systemd went on and stopped it.
	const limits = await showUnit(unit, 'TimeoutStartUSec', 'TimeoutStopUSec', 'LoadState');
	if (limits.LoadState === 'not-found')
		throw new AgentError('not_found', `service ${name} not found`);
	// the administrator's own order is not a service that keeps falling over
	if (action === 'start' || action === 'restart') await forgetStarts(unit);
	await exec('systemctl', [action, '--no-block', '--', unit], {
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
	const p = await showUnit(unit, 'Job', 'Result');
	return { pending: (p.Job ?? '') !== '', result: p.Result ?? '' };
}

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
	const shown = await showUnits(units, ['Id', 'NRestarts']);
	const counts = new Map(shown.filter((p) => p.Id).map((p) => [p.Id, numOrNull(p.NRestarts) ?? 0]));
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
