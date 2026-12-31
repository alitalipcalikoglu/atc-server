// The journal of the server: a part of it, and what is written from now on.
import type { JournalEntry } from '../../../src/lib/shared/agent/ops.ts';
import { journalEntry } from '../../../src/lib/shared/agent/ops/schemas.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { cutLine, newestThatFit } from '../answer-fit.ts';
import { endable } from '../endable.ts';
import { exec } from '../exec.ts';
import { LINE_PARSED, Lines } from '../lines.ts';
import { holdBack } from '../output-flow.ts';
import { defineOp, type OpContext } from './registry.ts';
import { SYSTEMCTL_ENV, unitSuffix } from '../os/units.ts';
import { spawn } from 'node:child_process';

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
