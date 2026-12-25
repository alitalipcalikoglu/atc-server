#!/usr/bin/env node
// The verdict of a speed comparison (`.github/workflows/perf-compare.yml`): the numbers are compared
// whether or not they are within the budgets, but a panel that failed under the load, a protection
// that did not answer, a measurement that is missing or holds no numbers, or a step that crashed
// makes the comparison fail instead of passing as a slow version.
//   node scripts/perf-verdict.mjs <folder> <rounds> <version>...
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const UNITS = ['panel', 'agent'];

/** What an idle measurement (scripts/resource-budget.mjs --json) lacks; empty when it is whole. */
export function idleGaps(m) {
	if (!m || typeof m !== 'object') return ['not an object'];
	const gaps = [];
	for (const u of UNITS)
		for (const k of ['memoryMb', 'rssMb', 'cpuPercent'])
			if (!num(m[u]?.[k])) gaps.push(`${u}.${k}`);
	if (!num(m.databaseMb)) gaps.push('databaseMb');
	if (!Array.isArray(m.over)) gaps.push('over');
	return gaps;
}

/** What a soak summary (scripts/soak.mjs --json) lacks; empty when it is whole. */
export function soakGaps(m) {
	if (!m || typeof m !== 'object') return ['not an object'];
	const gaps = [];
	if (!num(m.p95)) gaps.push('p95');
	if (!m.totals || !num(m.totals.requests) || m.totals.requests <= 0) gaps.push('totals.requests');
	for (const g of ['valid.api', 'valid.page'])
		if (!num(m.groups?.[g]?.p95)) gaps.push(`groups.${g}`);
	if (!Array.isArray(m.findings)) gaps.push('findings');
	return gaps;
}

/**
 * The exit codes the run wrote down: `<step> <version> [round <r>] exit <code>`, step
 * `resource-budget` or `soak`.
 */
export function exitCodes(text) {
	return text
		.split('\n')
		.map((l) => /^(resource-budget|soak) (\S+)(?: round (\d+))? exit (\d+)$/.exec(l.trim()))
		.filter(Boolean)
		.map(([line, step, version, round, code]) => ({
			line,
			step,
			version,
			round: round ? Number(round) : null,
			code: Number(code)
		}));
}

/**
 * What grew from one version to the next on the same machine: idle memory or processor time more
 * than a tenth higher. A budget is an absolute line and a version that doubled its idle memory
 * stayed under it (audit 2026-12-23). Small numbers are noise: 3 MB and 0.2 points are let through.
 */
export function idleGrowth(before, after) {
	const out = [];
	for (const u of UNITS) {
		const grew = (k, least) =>
			after[u][k] > before[u][k] * 1.1 && after[u][k] - before[u][k] > least
				? out.push(`${u}.${k} ${before[u][k]} → ${after[u][k]}`)
				: 0;
		grew('memoryMb', 3);
		grew('cpuPercent', 0.2);
	}
	return out;
}

/**
 * Reads what the run left in `folder`: `idle-<v>.json`, `soak-<v>-<r>.json` and `exit-codes.txt`.
 * `failures` end the run red; `overages` are only reported.
 */
export function verdict(folder, rounds, versions) {
	const failures = [];
	const overages = [];
	const read = (name, gapsOf) => {
		const file = join(folder, name);
		if (!existsSync(file)) return void failures.push(`${name}: missing`);
		let data;
		try {
			data = JSON.parse(readFileSync(file, 'utf8'));
		} catch {
			return void failures.push(`${name}: not a measurement`);
		}
		const gaps = gapsOf(data);
		if (gaps.length) return void failures.push(`${name}: no numbers for ${gaps.join(', ')}`);
		return data;
	};
	/** What each measurement said was wrong, by its file: an exit 1 is explained by it. */
	const said = new Map();
	/** The idle measurement of the version before, in the order the versions were given. */
	let last = null;
	for (const v of versions) {
		const idle = read(`idle-${v}.json`, idleGaps);
		if (idle) {
			if (last)
				for (const g of idleGrowth(last.idle, idle))
					failures.push(`idle-${v}.json: grew since ${last.v}: ${g}`);
			last = { v, idle };
			said.set(`idle-${v}.json`, idle.over.length);
			for (const o of idle.over) overages.push(`idle-${v}.json: ${o}`);
		}
		for (let r = 1; r <= rounds; r++) {
			const name = `soak-${v}-${r}.json`;
			const soak = read(name, soakGaps);
			if (!soak) continue;
			said.set(name, soak.findings.length);
			for (const f of soak.findings)
				(f.kind === 'budget' ? overages : failures).push(`${name}: ${f.code}: ${f.text}`);
		}
	}
	const codes = join(folder, 'exit-codes.txt');
	if (existsSync(codes))
		for (const c of exitCodes(readFileSync(codes, 'utf8'))) {
			const file =
				c.step === 'soak' ? `soak-${c.version}-${c.round}.json` : `idle-${c.version}.json`;
			// review: 1 means over a budget only when the measurement names what was over
			if (c.code !== 1 || !(said.get(file) > 0)) failures.push(`broke off: ${c.line}`);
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
