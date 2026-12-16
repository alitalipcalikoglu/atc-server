// systemd services, processes, journal, apt and reboot. Everything through execFile with argv arrays.
import { readFile, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { defineOp, type OpContext } from './registry.ts';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { JournalEntry } from '../../../src/lib/shared/agent/ops.ts';

const SYSTEMCTL_ENV = { SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' };

type ListedUnit = { unit: string; load: string; active: string; sub: string; description: string };
type UnitFile = { unit_file: string; state: string };

export function parseJsonArray<T>(text: string): T[] {
	const v: unknown = JSON.parse(text || '[]');
	return Array.isArray(v) ? (v as T[]) : [];
}

export function mergeServices(units: ListedUnit[], files: UnitFile[]) {
	const enabled = new Map(files.map((f) => [f.unit_file, f.state]));
	return units
		.filter((u) => u.unit.endsWith('.service') && !u.unit.includes('@'))
		.map((u) => ({
			name: u.unit,
			description: u.description,
			load: u.load,
			active: u.active,
			sub: u.sub,
			enabled: enabled.get(u.unit) ?? 'unknown'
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
	'Id,Description,LoadState,ActiveState,SubState,UnitFileState,MainPID,ExecMainStartTimestamp,MemoryCurrent,CPUUsageNSec,NRestarts,FragmentPath,Result';
const numOrNull = (v: string | undefined) =>
	v === undefined || v === '' || v === '[not set]' || !/^\d+$/.test(v) ? null : Number(v);
const unitSuffix = (n: string) => (n.includes('.') ? n : `${n}.service`);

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
		startedAt: p.ExecMainStartTimestamp ? new Date(p.ExecMainStartTimestamp).toISOString() : null,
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
			let buf = '';
			child.stdout.setEncoding('utf8');
			child.stdout.on('data', (chunk: string) => {
				buf += chunk;
				let nl: number;
				while ((nl = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, nl);
					buf = buf.slice(nl + 1);
					for (const e of parseJournalLines(line)) ctx.emit('log', e);
				}
			});
			child.on('error', (e) => reject(new AgentError('exec_failed', `journalctl: ${e.message}`)));
			child.on('close', () => resolve({ ended: true as const }));
			ctx.signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
		})
);

// ---- apt ---------------------------------------------------------------------------------------
export function parseAptList(text: string) {
	const out: { name: string; current: string; candidate: string; security: boolean }[] = [];
	for (const line of text.split('\n')) {
		// name/suite candidate arch [upgradable from: current]
		const m = /^([^/\s]+)\/(\S+)\s+(\S+)\s+\S+\s+\[upgradable from:\s*([^\]]+)\]/.exec(line);
		if (m)
			out.push({
				name: m[1]!,
				candidate: m[3]!,
				current: m[4]!.trim(),
				security: /-security/.test(m[2]!)
			});
	}
	return out;
}
const rebootRequired = () =>
	access('/run/reboot-required').then(
		() => true,
		() => false
	);
defineOp('apt.updates', async ({ refresh }) => {
	if (refresh) await exec('apt-get', ['update', '-qq'], { timeoutMs: 300_000 });
	const r = await exec('apt', ['list', '--upgradable'], { env: { LC_ALL: 'C.UTF-8' } });
	return {
		packages: parseAptList(r.stdout),
		checkedAt: new Date().toISOString(),
		rebootRequired: await rebootRequired()
	};
});
defineOp(
	'apt.upgrade',
	(p, ctx: OpContext) =>
		new Promise((resolve, reject) => {
			const args = [
				'-y',
				'-o',
				'Dpkg::Options::=--force-confdef',
				'-o',
				'Dpkg::Options::=--force-confold',
				p.packages?.length ? 'install' : 'upgrade',
				...(p.packages ?? [])
			];
			const child = spawn('apt-get', args, {
				env: {
					PATH: '/usr/sbin:/usr/bin:/sbin:/bin',
					DEBIAN_FRONTEND: 'noninteractive',
					LC_ALL: 'C.UTF-8',
					HOME: '/root'
				},
				stdio: ['ignore', 'pipe', 'pipe'],
				detached: true
			});
			let upgraded = 0;
			let tail = '';
			const onLine = (line: string) => {
				if (/^Unpacking /.test(line)) upgraded++;
				ctx.emit('log', { line });
			};
			for (const stream of [child.stdout, child.stderr]) {
				let buf = '';
				stream.setEncoding('utf8');
				stream.on('data', (c: string) => {
					buf += c;
					let nl: number;
					while ((nl = buf.indexOf('\n')) >= 0) {
						const line = buf.slice(0, nl);
						buf = buf.slice(nl + 1);
						tail = (tail + line + '\n').slice(-4000);
						onLine(line);
					}
				});
			}
			child.on('error', (e) => reject(new AgentError('exec_failed', `apt-get: ${e.message}`)));
			child.on('close', (code) => {
				if (code === 0)
					void rebootRequired().then((rb) =>
						resolve({ ok: true as const, upgraded, rebootRequired: rb })
					);
				else
					reject(
						new AgentError('exec_failed', `apt-get exited with ${code}`, { code, stderr: tail })
					);
			});
			ctx.signal.addEventListener(
				'abort',
				() => {
					if (child.pid) process.kill(-child.pid, 'SIGTERM');
				},
				{ once: true }
			);
		})
);
defineOp('system.reboot', async () => {
	await exec('systemctl', ['reboot', '--no-wall'], { timeoutMs: 10_000 });
	return { ok: true as const };
});

export async function readRebootRequiredPackages(): Promise<string[]> {
	return (await readFile('/run/reboot-required.pkgs', 'utf8').catch(() => ''))
		.split('\n')
		.filter(Boolean);
}
