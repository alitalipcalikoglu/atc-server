#!/usr/bin/env node
// Writes e2e/durations.json: the seconds each browser test file took, per project, from the logs of
// a CI run. The parts of the run are dealt by these numbers (scripts/lib/e2e-shards.mjs). They need
// no care from day to day: a new file counts as an average one until it is measured. Worth running
// again when the parts of CI have drifted apart by minutes.
//
//   gh api repos/<owner>/<repo>/actions/jobs/<id>/logs > part-1.log     (one per e2e job)
//   node scripts/e2e-durations.mjs part-*.log
//   node scripts/e2e-durations.mjs --webkit part-*.log       (those of webkit.yml)
import { readFileSync, writeFileSync } from 'node:fs';

const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) (.*)$/;
const STARTED = /\[\d+\/\d+\] \[(desktop|phone)\] › (?:e2e\/)?([\w.-]+\.e2e\.ts)/;
/** The name of the part before a line (scripts/e2e-side-by-side.mjs). */
const PART = /^(?:part (\d+) \| )?(.*)$/;
/** The colour codes of a terminal. */
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
const ENDED = /^\s+\d+ (passed|failed|flaky)\b/;

/**
 * The seconds between the first line of each file and the first line of the next one, summed per
 * `<project> <file>`. `log` is the log of one job as GitHub hands it out: a time before every line,
 * the lines of Playwright's line reporter after it.
 */
export function durationsOf(log) {
	const out = {};
	let at = null;
	/** The file at work, by the part that runs it: parts side by side write into one log. */
	const running = new Map();
	const close = (part, now) => {
		const current = running.get(part);
		if (current) out[current.key] = (out[current.key] ?? 0) + (now - current.since) / 1000;
		running.delete(part);
	};
	// the line reporter rewrites one line: its updates come apart at carriage returns
	for (const raw of log.replace(COLOURS, '').split(/[\r\n]+/)) {
		const stamped = STAMP.exec(raw);
		if (stamped) at = Date.parse(stamped[1]);
		const [, part = '', line] = PART.exec(stamped ? stamped[2] : raw);
		if (at === null) continue;
		const started = STARTED.exec(line);
		if (started) {
			const key = `${started[1]} ${started[2]}`;
			if (running.get(part)?.key === key) continue;
			close(part, at);
			running.set(part, { key, since: at });
		} else if (ENDED.test(line)) close(part, at);
	}
	return out;
}

/** Several logs as one list, whole seconds, at least one, in the order of the names. */
export function merged(logs) {
	const sum = {};
	for (const log of logs)
		for (const [key, seconds] of Object.entries(durationsOf(log)))
			sum[key] = (sum[key] ?? 0) + seconds;
	return Object.fromEntries(
		Object.keys(sum)
			.sort()
			.map((key) => [key, Math.max(1, Math.round(sum[key]))])
	);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const webkit = process.argv[2] === '--webkit';
	const out = webkit ? 'e2e/durations-webkit.json' : 'e2e/durations.json';
	const files = process.argv.slice(webkit ? 3 : 2);
	if (files.length === 0) {
		console.error('usage: node scripts/e2e-durations.mjs [--webkit] <log of an e2e job>...');
		process.exit(2);
	}
	const all = merged(files.map((f) => readFileSync(f, 'utf8')));
	if (Object.keys(all).length === 0) {
		console.error('no test line found in the logs');
		process.exit(1);
	}
	writeFileSync(out, `${JSON.stringify(all, null, '\t')}\n`);
	const total = Object.values(all).reduce((a, b) => a + b, 0);
	console.log(`${out}: ${Object.keys(all).length} entries, ${total} s`);
}
