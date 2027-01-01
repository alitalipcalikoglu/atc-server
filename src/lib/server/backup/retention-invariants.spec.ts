// What must hold of the retention whatever the history looks like: histories made at random, with
// the clock ahead, backups that did not end and ones with warnings among them. The seeds are fixed,
// so a failure comes back with its number.
import { describe, expect, it } from 'vitest';
import type { ResticPolicy, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { isAhead, retentionForget, type SetOf } from './backup-retention.js';

const HOST = 'here';
const START = Date.parse('2026-10-20T00:00:00Z');
const HOUR = 3_600_000;

/** mulberry32: small, and the same on every machine. */
const randomOf = (seed: number) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

type Made = { set: string; series: string; time: string; rank: number; failed: boolean };

function history(seed: number) {
	const random = randomOf(seed);
	const upTo = (n: number) => Math.floor(random() * (n + 1));
	const sets = new Map<string, Made>();
	const snapshots: ResticSnapshot[] = [];
	let at = START;
	for (let i = 0; i < 20 + upTo(40); i++) {
		at += Math.ceil(random() * (random() < 0.3 ? 200 : 26)) * HOUR;
		const time = new Date(random() < 0.05 ? at + 400 * 24 * HOUR : at).toISOString();
		const series = random() < 0.7 ? 'files' : 'only:shop';
		const failed = random() < 0.15;
		const made = { set: `s${i}`, series, time, rank: failed ? 2 : upTo(2), failed };
		sets.set(made.set, made);
		for (let part = 0; part <= upTo(3); part++)
			snapshots.push({
				id: `s${i}-${part}`,
				time,
				hostname: random() < 0.05 ? 'elsewhere' : HOST,
				paths: [],
				tags: [part === 0 ? 'files' : 'db']
			} as unknown as ResticSnapshot);
	}
	const some = () => (random() < 0.5 ? 0 : 1 + upTo(6));
	const policy: ResticPolicy = {
		...{ keepLast: some(), keepHourly: some(), keepDaily: some() },
		...{ keepWeekly: some(), keepMonthly: some(), keepYearly: some() }
	};
	return { sets, snapshots, policy, now: at + HOUR };
}
const dayOf = (time: string) => new Date(time).toDateString();

describe('the retention, whatever the history', () => {
	it.each(Array.from({ length: 200 }, (_, i) => i))('history %i', (seed) => {
		const { sets, snapshots, policy, now } = history(seed);
		const of = (s: ResticSnapshot) => sets.get(s.id.split('-')[0])!;
		const setOf: SetOf = of;
		const run = (list: ResticSnapshot[]) =>
			new Set(retentionForget(list, HOST, setOf, policy, new Set(), now));
		const gone = run(snapshots);
		const own = snapshots.filter((s) => s.hostname === HOST);

		// another server's, and what the clock put ahead, are not touched
		for (const s of snapshots)
			if (s.hostname !== HOST || isAhead(s.time, now)) expect(gone).not.toContain(s.id);
		// a backup goes whole or not at all
		const fate = new Map<string, boolean>();
		for (const s of own) {
			const { set } = of(s);
			expect(gone.has(s.id)).toBe(fate.get(set) ?? gone.has(s.id));
			fate.set(set, gone.has(s.id));
		}
		// a second run right after finds nothing more
		expect(run(snapshots.filter((s) => !gone.has(s.id)))).toEqual(new Set());

		const wanted = Object.values(policy).reduce((a, n) => a + n, 0);
		// a policy that names nothing lets only those go that did not end
		if (wanted === 0)
			for (const [set, left] of fate) expect(left && !sets.get(set)!.failed).toBe(false);
		for (const series of ['files', 'only:shop']) {
			const ended = [...fate]
				.map(([set, left]) => ({ ...sets.get(set)!, left }))
				.filter((b) => b.series === series && !b.failed && !isAhead(b.time, now))
				.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
			if (!ended.length) continue;
			// the newest one that ended stays, and the newest whole one
			expect(ended[0].left).toBe(false);
			expect(ended.find((b) => b.rank === 0)?.left ?? false).toBe(false);
			// each of the days it is to keep still has one
			const days = [...new Set(ended.map((b) => dayOf(b.time)))].slice(0, policy.keepDaily);
			for (const day of days)
				expect(ended.some((b) => !b.left && dayOf(b.time) === day)).toBe(true);
			// and no more stays than twice what it names
			if (wanted > 0) expect(ended.filter((b) => !b.left).length).toBeLessThanOrEqual(2 * wanted);
		}
	});
});
