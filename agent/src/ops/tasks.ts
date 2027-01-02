// Scheduled tasks: each is a systemd service (the command, as its user, in the background-work
// slice) started by a timer. A small recorder notes each run's start and end with systemd's
// invocation id, so the panel can list the runs and read each one's output from the journal.
import { resolveUser } from '../account-ids.ts';
import { appTmp, tmpEnv } from '../app-tmp.ts';
import { shellQuote } from '../../../src/lib/shared/shell-quote.ts';
import { writeDurable } from '../os/system-file.ts';
import { chmod, chown, mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import type { OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exists } from '../os/files.ts';
import { TASK_SLICE } from '../worker.ts';
import { platform } from '../os/index.ts';
import { forgetStarts, parseShows, showUnits } from '../os/units.ts';
import { dirname } from 'node:path';
import { totalMemory } from '../os/memory.ts';

const UNIT_DIR = '/etc/systemd/system';
const SCRIPT_DIR = '/etc/atc-server/tasks';
const RUN_DIR = '/var/lib/atc-server/task-runs';
export const RECORDER = '/usr/local/lib/atc-server/task-record';
const PREFIX = 'atc-task-';

export type TaskSpec = {
	id: string;
	user: string;
	cwd: string;
	script: string;
	env: Record<string, string>;
	calendars: string[];
	timeoutSec: number;
	persistent: boolean;
	enabled: boolean;
};

export const RECORDER_SCRIPT = `#!/bin/sh
# Written by ATC Server: notes the start and the end of a scheduled task run (runs as root).
set -eu
case "$2" in *[!a-z0-9-]*|'') exit 0 ;; esac
dir=${RUN_DIR}
mkdir -p "$dir"
chmod 0700 "$dir"
f="$dir/$2.jsonl"
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
inv=$(printf '%s' "\${INVOCATION_ID:-}" | tr -cd 'a-f0-9')
if [ "$1" = start ]; then
	printf '{"inv":"%s","event":"start","at":"%s"}\\n' "$inv" "$now" >> "$f"
else
	res=$(printf '%s' "\${SERVICE_RESULT:-}" | tr -cd 'a-z-')
	st=$(printf '%s' "\${EXIT_STATUS:-}" | tr -cd 'A-Za-z0-9')
	printf '{"inv":"%s","event":"stop","at":"%s","result":"%s","status":"%s"}\\n' "$inv" "$now" "$res" "$st" >> "$f"
fi
# append only; trimmed (a new file) once it passes 64 KiB, so the agent can read just the new lines
if [ "$(wc -c < "$f")" -gt 65536 ]; then tail -n 300 "$f" > "$f.tmp" && mv "$f.tmp" "$f"; fi
`;

/** The task's script: its environment as exports, then the owner's command as written. */
export const taskScript = (t: Pick<TaskSpec, 'env' | 'script'>): string =>
	[
		'# Written by ATC Server (Server > Scheduled tasks); changes are overwritten.',
		...Object.entries(t.env).map(([k, v]) => `export ${k}=${shellQuote(v)}`),
		t.script,
		''
	].join('\n');

/** Unit files take no line breaks or `%` specifiers in values. */
const unitValue = (v: string): string => v.replace(/%/g, '%%').replace(/[\r\n]/g, ' ');

export const serviceUnit = (
	t: TaskSpec,
	/** TMPDIR of the app it belongs to (app-tmp.ts). */
	tmp: Record<string, string> = {}
): string => `# Written by ATC Server (Server > Scheduled tasks); changes are overwritten.
[Unit]
Description=ATC Server scheduled task ${t.id}

[Service]
Type=oneshot
User=${t.user}
WorkingDirectory=${unitValue(t.cwd)}
${Object.entries(tmp)
	.map(([name, value]) => `Environment="${name}=${unitValue(value)}"\n`)
	.join(
		''
	)}${t.user !== 'root' && appTmp(t.cwd) ? 'ProtectProc=invisible\n' : ''}ExecStartPre=-+${RECORDER} start ${t.id}
ExecStart=/bin/bash ${SCRIPT_DIR}/${t.id}.sh
ExecStopPost=-+${RECORDER} stop ${t.id}
TimeoutStartSec=${t.timeoutSec}
Slice=${TASK_SLICE}
MemoryMax=${taskMemory()}
Nice=10
IOSchedulingClass=idle
OOMScoreAdjust=900
`;
// ProtectProc: the task of an app sees the app's processes only. One somebody runs under an account
// of the server may be there to look after the processes of others.
// `-` before the recorder: a note that cannot be written (a full disk) must not keep the task from
// running, least of all the task that makes room. The memory of one task has a
// ceiling of its own and the task is the first to go when memory runs out: before, a task that
// leaked could have a backup killed in its place.
/** What one task may use: half of the memory, at least 512 MB. */
export const taskMemory = (total = totalMemory()): number =>
	Math.round(Math.max(512 * 1024 * 1024, total * 0.5));

export const timerUnit = (
	t: TaskSpec
): string => `# Written by ATC Server (Server > Scheduled tasks); changes are overwritten.
[Unit]
Description=Schedule of ATC Server task ${t.id}

[Timer]
${t.calendars.map((c) => `OnCalendar=${c}`).join('\n')}
Persistent=${t.persistent ? 'true' : 'false'}
AccuracySec=1s

[Install]
WantedBy=timers.target
`;

export type RunRecord = {
	id: string;
	inv: string;
	startedAt: string | null;
	finishedAt: string | null;
	result: string | null;
	code: number | null;
};

/** The recorder's lines paired by invocation; a start without an end is a run in progress. */
export function parseRunLog(id: string, text: string): RunRecord[] {
	const runs = new Map<string, RunRecord>();
	for (const line of text.split('\n')) {
		let r: { inv?: string; event?: string; at?: string; result?: string; status?: string };
		try {
			r = JSON.parse(line) as typeof r;
		} catch {
			continue;
		}
		if (!r.inv || !/^[0-9a-f]{32}$/.test(r.inv)) continue;
		const run = runs.get(r.inv) ?? {
			id,
			inv: r.inv,
			startedAt: null,
			finishedAt: null,
			result: null,
			code: null
		};
		if (r.event === 'start') run.startedAt = r.at ?? null;
		if (r.event === 'stop') {
			run.finishedAt = r.at ?? null;
			run.result = r.result || null;
			run.code = /^\d+$/.test(r.status ?? '') ? Number(r.status) : null;
		}
		runs.set(r.inv, run);
	}
	return [...runs.values()];
}

const SPECIAL: Record<string, string> = {
	'@hourly': '0 * * * *',
	'@daily': '0 0 * * *',
	'@midnight': '0 0 * * *',
	'@weekly': '0 0 * * 0',
	'@monthly': '0 0 1 * *',
	'@yearly': '0 0 1 1 *',
	'@annually': '0 0 1 1 *'
};
const cronAlias = (word: string): string => SPECIAL[word] ?? word;

export type CronLine = {
	line: number;
	text: string;
	user: string;
	schedule: string;
	command: string;
	/** The variables set above the line; they hold for it under cron as well. */
	env: Record<string, string>;
};

/** Variables that mean something to cron itself, or that cron does not let a crontab set. */
const CRON_OWN = new Set(['MAILTO', 'MAILFROM', 'LOGNAME', 'USER', 'SHELL']);
const ENV_LINE = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const unquoted = (v: string): string => /^(["'])(.*)\1$/.exec(v)?.[2] ?? v;

/**
 * What cron does with `%`: `\%` is a percent sign, the first bare one ends the command and what
 * follows is its input, where every further one is a line break.
 */
export function cronCommand(text: string): string {
	const parts = text.split(/(?<!\\)%/).map((p) => p.replace(/\\%/g, '%'));
	const [command = '', ...input] = parts;
	if (input.length === 0) return command;
	return `{ ${command.trim()}\n} <<'CRON_INPUT'\n${input.join('\n')}\nCRON_INPUT`;
}

/** Job lines of a crontab: `withUser` for /etc/crontab and /etc/cron.d (a user column). */
export function parseCrontab(text: string, withUser: boolean, owner = ''): CronLine[] {
	const out: CronLine[] = [];
	const env: Record<string, string> = {};
	text.split('\n').forEach((raw, i) => {
		const t = raw.trim();
		if (!t || t.startsWith('#')) return;
		const set = ENV_LINE.exec(t);
		if (set) {
			if (!CRON_OWN.has(set[1]!)) env[set[1]!] = unquoted(set[2]!.trim());
			return;
		}
		const parts = t.split(/\s+/);
		const first = parts[0] ?? '';
		const special = first.startsWith('@');
		const n = special ? 1 : 5;
		if (parts.length < n + (withUser ? 2 : 1)) return;
		const when: string = special ? cronAlias(first) : parts.slice(0, 5).join(' ');
		const user = withUser ? (parts[n] ?? '') : owner;
		// as written: spaces inside quotes are part of the command
		const skip = n + (withUser ? 1 : 0);
		const command = cronCommand(t.replace(new RegExp(`^(?:\\S+\\s+){${skip}}`), ''));
		out.push({ line: i + 1, text: raw, user, schedule: when, command, env: { ...env } });
	});
	return out;
}

/** The distribution's own run-parts lines are not the owner's tasks. */
const isSystemLine = (l: CronLine): boolean =>
	/\brun-parts\b|\/etc\/cron\.(hourly|daily|weekly|monthly)/.test(l.command);

const unitPath = (id: string, kind: 'service' | 'timer') => `${UNIT_DIR}/${PREFIX}${id}.${kind}`;

async function systemctl(args: string[]): Promise<void> {
	await exec('systemctl', args, { timeoutMs: 60_000 });
}

/** Whole and with its owner and mode from the first byte: a script may hold secrets of its app. */
async function writeIfChanged(path: string, text: string, mode: number, gid = 0): Promise<boolean> {
	const before = await readFile(path, 'utf8').catch(() => null);
	if (before === text) return false;
	await mkdir(dirname(path), { recursive: true });
	await writeDurable(path, text, { mode, uid: 0, gid });
	return true;
}

async function badCalendar(calendars: string[]): Promise<string | null> {
	const r = await exec('systemd-analyze', ['calendar', ...calendars], {
		timeoutMs: 10_000,
		okCodes: [0, 1]
	});
	return r.code === 0 ? null : (r.stderr.trim().split('\n')[0] ?? 'invalid schedule');
}

/** One at a time: two would write the same files and each remove what the other just made. */
defineOp('tasks.sync', (p) => oneAtATime('tasks.sync', () => syncUnits(p)));

async function syncUnits(p: OpParams<'tasks.sync'>): Promise<OpResult<'tasks.sync'>> {
	await writeIfChanged(RECORDER, RECORDER_SCRIPT, 0o755);
	// each user opens its own script by name; which tasks there are is nobody's to list
	await mkdir(SCRIPT_DIR, { recursive: true });
	await chmod(SCRIPT_DIR, 0o711);
	const problems: { id: string; error: string }[] = [];
	// `keep`: the tasks given are a part of all, these are all; else the tasks given are all
	const keep = new Set<string>(p.keep ?? []);
	const on: string[] = [];
	const off: string[] = [];
	for (const t of p.tasks) {
		keep.add(t.id);
		const bad = await badCalendar(t.calendars);
		if (bad) {
			problems.push({ id: t.id, error: bad });
			continue;
		}
		const gid = await exec('id', ['-g', t.user], { timeoutMs: 5_000 }).then(
			(r) => Number(r.stdout.trim()),
			() => null
		);
		if (gid === null) {
			problems.push({ id: t.id, error: `user ${t.user} not found` });
			continue;
		}
		const tmp = await tmpEnv(t.cwd, await resolveUser(t.user));
		const script = `${SCRIPT_DIR}/${t.id}.sh`;
		await writeIfChanged(script, taskScript(t), 0o640, gid);
		// the user reads its own script (it may hold the app's secrets); nobody else does
		await chown(script, 0, gid);
		await writeIfChanged(unitPath(t.id, 'service'), serviceUnit(t, tmp), 0o644);
		await writeIfChanged(unitPath(t.id, 'timer'), timerUnit(t), 0o644);
		(t.enabled ? on : off).push(`${PREFIX}${t.id}.timer`);
	}
	// units of tasks that are gone
	const stale = (await readdir(UNIT_DIR).catch(() => [] as string[]))
		.filter((f) => f.startsWith(PREFIX) && f.endsWith('.timer'))
		.map((f) => f.slice(PREFIX.length, -'.timer'.length))
		.filter((id) => !keep.has(id));
	if (stale.length) {
		await exec('systemctl', ['disable', '--now', ...stale.map((id) => `${PREFIX}${id}.timer`)], {
			timeoutMs: 60_000,
			okCodes: [0, 1, 5]
		});
		// a run that is going ends with its task, before its files go: it used to run on in the
		// background, and its end wrote the run log of a task that was no more
		await exec('systemctl', ['stop', ...stale.map((id) => `${PREFIX}${id}.service`)], {
			timeoutMs: 120_000,
			okCodes: [0, 1, 5]
		});
	}
	// A timer systemd did not stop goes on starting its task: the files of such a task stay (a
	// unit without its script would only fail at every start) and the task is told as a problem,
	// where "disable" answering 1 used to count as "it was not there".
	const stuck = new Set(await timersOn(stale));
	for (const id of stuck)
		problems.push({
			id,
			error: 'its timer could not be stopped: the task still runs at its times'
		});
	for (const id of stale) {
		if (stuck.has(id)) continue;
		await rm(unitPath(id, 'timer'), { force: true });
		await rm(unitPath(id, 'service'), { force: true });
		await rm(`${SCRIPT_DIR}/${id}.sh`, { force: true });
		await rm(`${RUN_DIR}/${id}.jsonl`, { force: true });
	}
	// one whose last run failed stayed in the list of failed units, without a file
	if (stale.length)
		await exec('systemctl', ['reset-failed', ...stale.map((id) => `${PREFIX}${id}.service`)], {
			timeoutMs: 60_000,
			okCodes: [0, 1, 5]
		});
	await systemctl(['daemon-reload']);
	await forgetStarts(...on);
	if (on.length) await systemctl(['enable', '--now', ...on]);
	if (off.length)
		await exec('systemctl', ['disable', '--now', ...off], {
			timeoutMs: 60_000,
			okCodes: [0, 1, 5]
		});
	const offIds = off.map((u) => u.slice(PREFIX.length, -'.timer'.length));
	for (const id of await timersOn(offIds))
		problems.push({
			id,
			error: 'its timer could not be stopped: the task still runs at its times'
		});
	return { problems };
}

/** The tasks among `ids` whose timer waits for its time or is set to start with the server. */
export function timersOnOf(units: readonly Record<string, string>[]): string[] {
	const on: string[] = [];
	for (const u of units) {
		const m = /^atc-task-([a-z0-9-]+)\.timer$/.exec(u.Id ?? '');
		if (!m) continue;
		if (/^(active|activating)$/.test(u.ActiveState ?? '') || /^enabled/.test(u.UnitFileState ?? ''))
			on.push(m[1]!);
	}
	return on.sort();
}

const timersOn = async (ids: readonly string[]): Promise<string[]> =>
	timersOnOf(
		await showUnits(
			ids.map((id) => `${PREFIX}${id}.timer`),
			['Id', 'ActiveState', 'UnitFileState']
		)
	);

/** Where the next read of a run log starts: the file (device:inode) and a byte offset in it. */
export type RunCursor = { file: string; offset: number };

/**
 * The runs a log holds past `cursor`, and the cursor for next time. Only the new bytes are read;
 * a trimmed log is a new file (another inode) and is read whole. The cursor stops at the start of
 * a run that has not ended, so its start and end are read together later (systemd never runs two
 * of one unit at once, so only the newest run can be open).
 */
export async function readRunLog(
	id: string,
	path: string,
	cursor: RunCursor | undefined
): Promise<{ runs: RunRecord[]; cursor: RunCursor | null }> {
	const st = await stat(path).catch(() => null);
	if (!st) return { runs: [], cursor: null };
	const file = `${st.dev}:${st.ino}`;
	const from = cursor && cursor.file === file && cursor.offset <= st.size ? cursor.offset : 0;
	if (from === st.size) return { runs: [], cursor: { file, offset: from } };
	const fh = await open(path, 'r');
	let buf: Buffer;
	try {
		buf = Buffer.alloc(st.size - from);
		const { bytesRead } = await fh.read(buf, 0, buf.length, from);
		buf = buf.subarray(0, bytesRead);
	} finally {
		await fh.close();
	}
	// a line still being written waits for the next read
	const end = buf.lastIndexOf(0x0a) + 1;
	let open_: { at: number; inv: string } | null = null;
	let pos = 0;
	while (pos < end) {
		const nl = buf.indexOf(0x0a, pos);
		const line = buf.subarray(pos, nl).toString('utf8');
		const m = /"inv":"([0-9a-f]{32})","event":"(start|stop)"/.exec(line);
		if (m?.[2] === 'start') open_ = { at: pos, inv: m[1]! };
		else if (m?.[2] === 'stop' && open_?.inv === m[1]) open_ = null;
		pos = nl + 1;
	}
	const runs = parseRunLog(id, buf.subarray(0, end).toString('utf8')).filter(
		(r) => r.inv !== open_?.inv
	);
	return { runs, cursor: { file, offset: from + (open_ ? open_.at : end) } };
}

/**
 * What systemd says of the tasks' units, from `systemctl show` of all of them at once: the tasks
 * that run now, and when each timer last started its task (ISO; never: absent).
 */
export function unitStatesOf(units: readonly Record<string, string>[]): {
	active: string[];
	triggers: Record<string, string>;
	/** What systemd says of the last run of each task (`Result`: success, exit-code, …). */
	results: Record<string, string>;
} {
	const active: string[] = [];
	const results: Record<string, string> = {};
	const triggers: Record<string, string> = {};
	for (const u of units) {
		const m = /^atc-task-([a-z0-9-]+)\.(service|timer)$/.exec(u.Id ?? '');
		if (!m) continue;
		const id = m[1]!;
		if (m[2] === 'service') {
			if (/^(active|activating|deactivating)$/.test(u.ActiveState ?? '')) active.push(id);
			if (u.Result && /^[a-z-]+$/.test(u.Result)) results[id] = u.Result;
			continue;
		}
		const at = /^@(\d+)/.exec(u.LastTriggerUSec ?? '');
		if (at && Number(at[1]) > 0) triggers[id] = new Date(Number(at[1]) * 1000).toISOString();
	}
	return { active: active.sort(), triggers, results };
}

defineOp('tasks.runs', async (p) => {
	const runs: RunRecord[] = [];
	const cursors: Record<string, RunCursor> = {};
	for (const id of p.ids) {
		const r = await readRunLog(id, `${RUN_DIR}/${id}.jsonl`, p.cursors?.[id]);
		runs.push(...r.runs);
		if (r.cursor) cursors[id] = r.cursor;
	}
	const units = await exec(
		// dup-check: allow unit-state (by a pattern, with the times as numbers)
		'systemctl',
		[
			'show',
			`${PREFIX}*.service`,
			`${PREFIX}*.timer`,
			'--timestamp=unix',
			'-p',
			'Id',
			'-p',
			'ActiveState',
			'-p',
			'LastTriggerUSec',
			'-p',
			'Result'
		],
		{ timeoutMs: 15_000, okCodes: [0, 1] }
	).then(
		(r) => unitStatesOf(parseShows(r.stdout)),
		() => ({ active: [], triggers: {}, results: {} })
	);
	return { runs, cursors, ...units };
});

/** Ends the run of a task that is going; its end is recorded like any other (result: signal). */
defineOp('tasks.stop', async (p) => {
	if (!(await exists(unitPath(p.id, 'service'))))
		throw new AgentError('not_found', `task ${p.id} is not installed`);
	await exec('systemctl', ['stop', `${PREFIX}${p.id}.service`], { timeoutMs: 120_000 });
	return {};
});

/** The last lines a run printed, at most 16 KiB. */
defineOp('tasks.output', async (p) => {
	const r = await exec(
		'journalctl',
		[`_SYSTEMD_INVOCATION_ID=${p.inv}`, '-o', 'cat', '-n', '200', '--no-pager'],
		{ timeoutMs: 15_000, okCodes: [0, 1] }
	);
	const out = r.stdout;
	return { output: out.length > 16_384 ? out.slice(-16_384) : out };
});

defineOp('tasks.start', async (p) => {
	if (!(await exists(unitPath(p.id, 'service'))))
		throw new AgentError('not_found', `task ${p.id} is not installed`);
	await forgetStarts(`${PREFIX}${p.id}.service`);
	await systemctl(['start', '--no-block', `${PREFIX}${p.id}.service`]);
	return {};
});

const CRON_FILE =
	/^\/etc\/crontab$|^\/etc\/cron\.d\/[A-Za-z0-9_.-]+$|^\/var\/spool\/cron\/crontabs\/[a-z_][a-z0-9_-]{0,31}$/;

defineOp('tasks.crontabs', async () => {
	const entries: (CronLine & { file: string })[] = [];
	const add = (file: string, lines: CronLine[]) =>
		entries.push(...lines.filter((l) => !isSystemLine(l)).map((l) => ({ ...l, file })));
	add('/etc/crontab', parseCrontab(await readFile('/etc/crontab', 'utf8').catch(() => ''), true));
	for (const f of await readdir('/etc/cron.d').catch(() => [] as string[])) {
		const file = `/etc/cron.d/${f}`;
		if (!CRON_FILE.test(file) || (await platform().packages.ownsFile(file))) continue;
		add(file, parseCrontab(await readFile(file, 'utf8').catch(() => ''), true));
	}
	const spool = '/var/spool/cron/crontabs';
	for (const u of await readdir(spool).catch(() => [] as string[])) {
		const file = `${spool}/${u}`;
		if (!CRON_FILE.test(file)) continue;
		add(file, parseCrontab(await readFile(file, 'utf8').catch(() => ''), false, u));
	}
	return { entries };
});

/** Comments one crontab line out after the panel took it over; the line must still read the same. */
defineOp('tasks.crontabDisable', async (p) => {
	if (!CRON_FILE.test(p.file)) throw new AgentError('bad_request', 'not a crontab');
	const text = await readFile(p.file, 'utf8').catch(() => {
		throw new AgentError('not_found', 'crontab not found');
	});
	const lines = text.split('\n');
	if (lines[p.line - 1] !== p.text) throw new AgentError('conflict', 'the line changed');
	lines[p.line - 1] = `# moved to ATC Server (Server > Scheduled tasks): ${p.text}`;
	const st = await stat(p.file);
	// a new file renamed over the old one: cron sees the directory change and reads it again
	await writeDurable(p.file, lines.join('\n'), {
		mode: st.mode & 0o7777,
		uid: st.uid,
		gid: st.gid
	});
	return {};
});
