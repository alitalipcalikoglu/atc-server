#!/usr/bin/env node
// The verdict of a speed comparison (`.github/workflows/perf-compare.yml`): the numbers are compared
// whether or not they are within the budgets, but a panel that failed under the load, or a
// measurement that is missing, makes the comparison fail instead of passing as a slow version.
//   node scripts/perf-verdict.mjs <folder> <rounds> <version>...
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Problems of a soak that mean the service failed, not that it was slow. */
const FAILURE =
	/answers 5xx|requests failed|unexpected answers|restarted during the run|successful answers </;

/**
 * Reads what the run left in `folder`: `idle-<v>.json`, `soak-<v>-<r>.json`, and `exit-<name>` files
 * with the exit code of each step. `failures` end the run red; `overages` are only reported.
 */
export function verdict(folder, rounds, versions) {
	const failures = [];
	const overages = [];
	const read = (name) => {
		const file = join(folder, name);
		if (!existsSync(file)) return void failures.push(`${name}: missing`);
		try {
			return JSON.parse(readFileSync(file, 'utf8'));
		} catch {
			failures.push(`${name}: not a measurement`);
		}
	};
	for (const v of versions) {
		const idle = read(`idle-${v}.json`);
		if (idle && typeof idle !== 'object') failures.push(`idle-${v}.json: not a measurement`);
		for (let r = 1; r <= rounds; r++) {
			const name = `soak-${v}-${r}.json`;
			const soak = read(name);
			if (!soak) continue;
			for (const p of Array.isArray(soak.problems) ? soak.problems : [])
				(FAILURE.test(p) ? failures : overages).push(`${name}: ${p}`);
		}
	}
	return { failures, overages };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const [folder, rounds, ...versions] = process.argv.slice(2);
	const { failures, overages } = verdict(folder, Number(rounds), versions);
	for (const o of overages) console.log(`::warning::over a budget: ${o}`);
	for (const f of failures) console.log(`::error::${f}`);
	if (failures.length) process.exit(1);
	console.log(`PERF: ${overages.length} budget overages, no failures`);
}
