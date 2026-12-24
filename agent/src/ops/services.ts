// systemd services, processes, journal, package updates and reboot. Everything through execFile with argv arrays.
import { spawn } from 'node:child_process';
import { uptime } from 'node:os';
import { defineOp, type OpContext } from './registry.ts';
import { exec } from '../exec.ts';
import { platform } from '../os/index.ts';
import { forgetStarts } from '../os/units.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { JournalEntry } from '../../../src/lib/shared/agent/ops.ts';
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

defineOp('service.list', async () => {
	const [units, files] = await Promise.all([
		exec(
			'systemctl',
			['list-units', '--type=service', '--all', '--output=json', '--no-pager', '--plain'],
			{ env: SYSTEMCTL_ENV }
		),
		exec('systemctl', ['list-unit-files', '--type=service', '--output=json', '--no-pager'], {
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
const numOrNull = (v: string | undefined) =>
	v === undefined || v === '' || v === '[not set]' || !/^\d+$/.test(v) ? null : Number(v);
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
		cpuNs: numOrNull(p.CPUUsageNSec),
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
	// the administrator's own order is not a service that keeps falling over
	if (action === 'start' || action === 'restart') await forgetStarts(unit);
	await exec('systemctl', [action, '--', unit], { env: SYSTEMCTL_ENV, timeoutMs: 120_000 });
	const s = await getService(unit);
	return { ok: true as const, active: s.active, enabled: s.enabled };
});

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
defineOp('system.processes', async ({ sort, order, limit }) => {
	const r = await exec('ps', [
		'-eo',
		'pid,ppid,user:32,%cpu,%mem,rss,etime,stat,comm,args',
		`--sort=${order === 'desc' ? '-' : ''}${PS_SORT_KEYS[sort]}`
	]);
	return { processes: parsePs(r.stdout).slice(0, limit) };
});
defineOp('process.kill', ({ pid, signal }) => {
	if (pid === process.pid) throw new AgentError('forbidden', 'refusing to kill the agent');
	try {
		process.kill(pid, `SIG${signal}`);
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === 'ESRCH') throw new AgentError('not_found', `no process ${pid}`);
		throw new AgentError('exec_failed', `kill ${pid}: ${code ?? String(e)}`);
	}
	return Promise.resolve({ ok: true as const });
});

// ---- journal -----------------------------------------------------------------------------------
type RawEntry = Record<string, string | number[] | undefined>;
const str = (v: string | number[] | undefined): string | null =>
	v === undefined ? null : Array.isArray(v) ? Buffer.from(v).toString('utf8') : v;

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
export function toJournalEntry(raw: RawEntry): JournalEntry | null {
	const cursor = str(raw.__CURSOR);
	const ts = str(raw.__REALTIME_TIMESTAMP);
	if (!cursor || !ts) return null;
	const pid = str(raw._PID);
	return {
		cursor,
		at: new Date(Number(ts) / 1000).toISOString(),
		priority: Number(str(raw.PRIORITY) ?? 6),
		unit: str(raw._SYSTEMD_UNIT),
		identifier: str(raw.SYSLOG_IDENTIFIER),
		pid: pid && /^\d+$/.test(pid) ? Number(pid) : null,
		message: (str(raw.MESSAGE) ?? '').replace(ANSI_RE, '')
	};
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
	const entries = parseJournalLines(r.stdout);
	return { entries, cursor: entries.at(-1)?.cursor ?? null };
});
defineOp(
	'journal.follow',
	(p, ctx: OpContext) =>
		new Promise((resolve, reject) => {
			const args = [...journalArgs(p), '-f', '-n', p.afterCursor ? '0' : '50'];
			const child = spawn('journalctl', args, {
				env: { PATH: '/usr/bin:/bin', ...SYSTEMCTL_ENV },
				stdio: ['ignore', 'pipe', 'pipe']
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
			child.on('error', (e) => reject(new AgentError('exec_failed', `journalctl: ${e.message}`)));
			child.on('close', () => resolve({ ended: true as const }));
			ctx.signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
		})
);

// ---- packages ---------------------------------------------------------------------------------------
defineOp('packages.updates', async ({ refresh }) => {
	const { packages, rebootRequired } = platform();
	if (refresh) await packages.refresh();
	return {
		packages: await packages.updates(),
		checkedAt: new Date().toISOString(),
		rebootRequired: await rebootRequired()
	};
});
defineOp('packages.upgrade', async ({ packages: names }, ctx: OpContext) => {
	const { packages, rebootRequired } = platform();
	const lines = jobLines(ctx);
	const upgraded = await packages
		.upgrade(names, { onLine: (line) => lines.push({ line }), signal: ctx.signal })
		.finally(() => lines.flush());
	return { ok: true as const, upgraded, rebootRequired: await rebootRequired() };
});
defineOp('system.reboot', async () => {
	await exec('systemctl', ['reboot', '--no-wall'], { timeoutMs: 10_000 });
	return { ok: true as const };
});
