// The watchdog of the panel and the agent (install/watchdog.mjs) is a timer of systemd. The agent
// puts its units in place when it starts: that is every install, every update and every boot, and
// the units of the release that runs. A release from before the watchdog leaves them where they
// are; their condition keeps them quiet there.
import { readFile } from 'node:fs/promises';
import { exec } from './exec.ts';
import { putUnitFiles } from './os/units.ts';

export const WATCHDOG_UNITS = ['atc-watchdog.service', 'atc-watchdog.timer'] as const;
export const WATCHDOG_TIMER = 'atc-watchdog.timer';
/** Where the watchdog writes when it last ended a unit (install/watchdog.mjs: LAST_FILE). */
export const WATCHDOG_LAST = '/run/atc-watchdog/last.json';

type Systemctl = (args: string[]) => Promise<{ code: number }>;
const systemctl: Systemctl = (args) =>
	exec('systemctl', args, { timeoutMs: 60_000, okCodes: [0, 1, 3, 4] });

/** Copies the units that differ and starts the timer. True when anything was changed. */
export async function ensureWatchdog(
	o: { from?: string; to?: string; systemctl?: Systemctl; unread?: string } = {}
): Promise<boolean> {
	const from = o.from ?? '/opt/atc-server/current/install';
	const to = o.to ?? '/etc/systemd/system';
	const ctl = o.systemctl ?? systemctl;
	const files: Record<string, string> = {};
	for (const unit of WATCHDOG_UNITS)
		files[`${to}/${unit}`] = await readFile(`${from}/${unit}`, 'utf8');
	let failed: Error | undefined;
	const written = await putUnitFiles(files, {
		reload: async () => {
			const { code } = await ctl(['daemon-reload']);
			if (code !== 0) throw new Error(`systemctl daemon-reload: ${code}`);
		},
		unread: o.unread
	}).catch((e: unknown) => {
		failed = e instanceof Error ? e : new Error(String(e));
		return true;
	});
	// dup-check: allow unit-state (asked through the tests' own systemctl)
	const running = (await ctl(['is-active', '--quiet', WATCHDOG_TIMER])).code === 0;
	const enabled = (await ctl(['is-enabled', '--quiet', WATCHDOG_TIMER])).code === 0;
	if (running && enabled && !written) return false;
	await ctl(['enable', '--now', WATCHDOG_TIMER]);
	// a timer that ran with the old text keeps its old times
	if (written && running) await ctl(['restart', WATCHDOG_TIMER]);
	// said once the timer runs: with its old text it still guards
	if (failed) throw failed;
	return true;
}

/** When the watchdog last ended each unit, in this boot. */
export async function watchdogEnds(file = WATCHDOG_LAST): Promise<Map<string, number>> {
	const out = new Map<string, number>();
	try {
		const value: unknown = JSON.parse(await readFile(file, 'utf8'));
		if (value && typeof value === 'object')
			for (const [unit, at] of Object.entries(value)) {
				const ms = typeof at === 'string' ? Date.parse(at) : NaN;
				if (Number.isFinite(ms)) out.set(unit, ms);
			}
	} catch {
		/* it never ended one */
	}
	return out;
}

/** How far the watchdog's own note and systemd's line of one end may lie apart. */
const SAME_END_MS = 3 * 60_000;
/**
 * The end of a unit as it is told: one the watchdog brought about is named so, since systemd only
 * saw a signal.
 */
export function withWatchdog(
	end: { reason: string; at: string } | null,
	watchdogAt: number | undefined
): { reason: string; at: string } | null {
	if (watchdogAt === undefined) return end;
	if (end === null) return { reason: 'watchdog', at: new Date(watchdogAt).toISOString() };
	return Math.abs(Date.parse(end.at) - watchdogAt) <= SAME_END_MS
		? { reason: 'watchdog', at: end.at }
		: end;
}
