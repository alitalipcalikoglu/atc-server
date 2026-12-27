#!/usr/bin/env node
// Which real tests (e2e-real/) a machine of CI takes: all of them on one take half an hour. They are
// dealt by the seconds they took in an earlier run, a new file counts as an average one.
//
//   node scripts/real-parts.mjs 2/5                   the files of that part, one a line
//   node scripts/real-parts.mjs --measure part-*.log  writes e2e-real/durations.json from the logs of
//                                                     the `data` jobs of a CI run
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deal, middle, partOf } from './lib/deal.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const DURATIONS = `${root}e2e-real/durations.json`;
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

/** The seconds of each file, from the lines of vitest: `✓ real e2e-real/x.real.spec.ts (3 tests) 45993ms`. */
export function realDurations(logs) {
	const out = {};
	for (const log of logs)
		for (const [, file, ms] of log
			.replace(COLOURS, '')
			.matchAll(/e2e-real\/([\w.-]+\.real\.spec\.ts) \(\d+ tests?[^)]*\)\s+(\d+)\s?ms/g))
			out[file] = Math.max(1, Math.round(Number(ms) / 1000));
	return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Every file in exactly one of `total` parts. */
export function realParts(durations, files, total) {
	const usual = middle(Object.values(durations));
	return deal(
		files.map((name) => ({ name, seconds: durations[name] ?? usual })),
		total
	).map((p) => ({ seconds: p.seconds, files: p.units.map((u) => u.name).sort() }));
}

export const realFiles = () =>
	readdirSync(`${root}e2e-real`).filter((f) => f.endsWith('.real.spec.ts'));

if (import.meta.url === `file://${process.argv[1]}`) {
	const [first, ...logs] = process.argv.slice(2);
	if (first === '--measure') {
		const all = realDurations(logs.map((f) => readFileSync(f, 'utf8')));
		const missing = realFiles().filter((f) => !(f in all));
		if (missing.length) throw new Error(`not in the logs: ${missing.join(', ')}`);
		writeFileSync(DURATIONS, `${JSON.stringify(all, null, '\t')}\n`);
	} else {
		const [index, total] = partOf(first ?? '', 'real-parts');
		const part = realParts(JSON.parse(readFileSync(DURATIONS, 'utf8')), realFiles(), total)[index];
		console.log(part.files.map((f) => `e2e-real/${f}`).join('\n'));
	}
}
