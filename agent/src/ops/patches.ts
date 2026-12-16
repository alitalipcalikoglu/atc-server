// What the daily security patching (unattended-upgrades) did: its own log says when it ran and how
// it ended, apt's history says which versions were really installed. Both are read with their
// rotated parts, so the list reaches back months.
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { defineOp } from './registry.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

export type PatchRun = OpResult<'system.patchRuns'>['runs'][number];
type KeptReason = PatchRun['kept'][number]['reason'];

const MAX_RUNS = 60;
const LOG = '/var/log/unattended-upgrades/unattended-upgrades.log';
const HISTORY = '/var/log/apt/history.log';

/** Both logs write the server's local time without a zone. */
const localIso = (date: string, time: string): string | null => {
	const d = new Date(`${date}T${time.replace(',', '.')}`);
	return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const KEPT: [RegExp, KeptReason][] = [
	[/^Package (\S+) is marked to be held back/, 'hold'],
	[/^Package (\S+) is blacklisted/, 'excluded'],
	[/^Package (\S+) is not (?:on the strict whitelist|whitelisted)/, 'excluded'],
	[/^Package (\S+) has conffile prompt/, 'config'],
	[/^Package (\S+)'s origin is not trusted/, 'other'],
	[/^Package (\S+) is kept back/, 'related']
];

type LogRun = PatchRun & { planned: string[]; done: boolean };

/** The run log → one entry per "Starting unattended upgrades script". */
export function parsePatchLog(text: string): LogRun[] {
	const runs: LogRun[] = [];
	for (const line of text.split('\n')) {
		const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d,\d+) ([A-Z]+) (.*)$/.exec(line);
		if (!m) continue;
		const [, date, time, level, message] = m as unknown as [string, string, string, string, string];
		if (message.startsWith('Starting unattended upgrades script')) {
			const startedAt = localIso(date, time);
			if (startedAt)
				runs.push({
					startedAt,
					result: 'unknown',
					packages: [],
					kept: [],
					error: null,
					planned: [],
					done: false
				});
			continue;
		}
		const run = runs.at(-1);
		if (!run) continue;
		const planned = /^Packages that will be upgraded:\s*(.*)$/.exec(message);
		if (planned) run.planned.push(...planned[1]!.split(/\s+/).filter(Boolean));
		else if (message.startsWith('All upgrades installed')) run.done = true;
		else if (message.startsWith('No packages found that can be upgraded')) run.result = 'nothing';
		else if (level === 'ERROR') {
			// "error message: …" names the cause; the line before it only says that it failed
			const cause = /^error message: (.+)$/.exec(message)?.[1];
			run.error = cause ?? run.error ?? message;
		} else {
			for (const [re, reason] of KEPT) {
				const name = re.exec(message)?.[1];
				if (name && !run.kept.some((k) => k.name === name)) run.kept.push({ name, reason });
			}
		}
	}
	return runs;
}

type HistoryBlock = { at: string; packages: PatchRun['packages']; error: string | null };

/** apt's history → the transactions that unattended-upgrades made. */
export function parsePatchHistory(text: string): HistoryBlock[] {
	const out: HistoryBlock[] = [];
	for (const block of text.split(/\n\s*\n/)) {
		if (!/^Commandline: \S*unattended-upgrade/m.test(block)) continue;
		const start = /^Start-Date: (\S+)\s+(\S+)/m.exec(block);
		const at = start && localIso(start[1]!, start[2]!);
		if (!at) continue;
		const list = /^Upgrade: (.*)$/m.exec(block)?.[1] ?? '';
		out.push({
			at,
			packages: [...list.matchAll(/([^\s:,()]+):\S+ \(([^,()]+), ([^,()]+)[^()]*\)/g)].map((p) => ({
				name: p[1]!,
				from: p[2]!,
				to: p[3]!
			})),
			error: /^Error: (.*)$/m.exec(block)?.[1] ?? null
		});
	}
	return out;
}

/** Run log + apt history → newest first. */
export function joinPatchRuns(log: string, history: string): PatchRun[] {
	const runs = parsePatchLog(log).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
	const blocks = parsePatchHistory(history);
	const out: PatchRun[] = [];
	const used = new Set<HistoryBlock>();
	runs.forEach((run, i) => {
		const next = runs[i + 1]?.startedAt;
		// history has whole seconds: it may read as just before the run that started it
		const from = new Date(Date.parse(run.startedAt) - 1000).toISOString();
		const mine = blocks.filter((b) => !used.has(b) && b.at >= from && (!next || b.at < next));
		for (const b of mine) used.add(b);
		const packages = mine.flatMap((b) => b.packages);
		const error = run.error ?? mine.find((b) => b.error)?.error ?? null;
		const installed = new Set(packages.map((p) => p.name));
		const missing = [...new Set(run.planned)].filter((n) => !installed.has(n));
		const kept = [...run.kept];
		if (run.done && !error) {
			// the history may be rotated away; the run itself says that all of them are installed
			packages.push(...missing.map((name) => ({ name, from: null, to: null })));
		} else {
			for (const name of missing)
				if (!kept.some((k) => k.name === name)) kept.push({ name, reason: 'failed' });
		}
		const result = error
			? 'failed'
			: packages.length > 0
				? 'installed'
				: run.done
					? 'nothing'
					: run.result === 'unknown' && run.planned.length === 0
						? 'download'
						: run.result;
		out.push({ startedAt: run.startedAt, result, packages, kept, error });
	});
	// transactions older than the run log (or a log this parser does not understand)
	for (const b of blocks)
		if (!used.has(b))
			out.push({
				startedAt: b.at,
				result: b.error ? 'failed' : 'installed',
				packages: b.packages,
				kept: [],
				error: b.error
			});
	return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, MAX_RUNS);
}

/** A log with its rotated parts (`.1.gz`, `.2.gz`…), oldest first. */
async function readRotated(path: string, parts: number): Promise<string> {
	const texts: string[] = [];
	for (let i = parts; i >= 1; i--) {
		const plain = await readFile(`${path}.${i}`, 'utf8').catch(() => null);
		const packed = plain === null ? await readFile(`${path}.${i}.gz`).catch(() => null) : null;
		if (plain !== null) texts.push(plain);
		else if (packed)
			texts.push(
				await promisify(gunzip)(packed, { maxOutputLength: 32 * 1024 * 1024 })
					.then((b) => b.toString('utf8'))
					.catch(() => '')
			);
	}
	texts.push(await readFile(path, 'utf8').catch(() => ''));
	return texts.join('\n\n');
}

defineOp('system.patchRuns', async () => {
	const [log, history] = await Promise.all([readRotated(LOG, 6), readRotated(HISTORY, 6)]);
	return { runs: joinPatchRuns(log, history) };
});
