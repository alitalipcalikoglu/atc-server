// The weekly coverage measurement as a page a person reads (scripts/coverage-report.mjs).

/** Where a file belongs: the parts of the product tests are planned for. */
const AREAS = [
	['agent/src/', 'Root agent'],
	['src/lib/server/', 'Panel server'],
	['src/routes/', 'Routes'],
	['src/lib/', 'Shared and browser code']
];
const areaOf = (file) => AREAS.find(([prefix]) => file.startsWith(prefix))?.[1] ?? 'Other';
const pct = (covered, total) => (total === 0 ? 100 : Math.round((covered / total) * 1000) / 10);

/**
 * The lines of the report from vitest's `json-summary` (`{ total, "<path>": { lines: { total,
 * covered } } }`): each file with its lines, relative to `root`, the least covered first.
 */
export function filesOf(summary, root) {
	const prefix = root.endsWith('/') ? root : `${root}/`;
	return Object.entries(summary)
		.filter(([name]) => name !== 'total')
		.map(([name, v]) => {
			const file = name.startsWith(prefix) ? name.slice(prefix.length) : name;
			const { total, covered } = v.lines;
			return { file, area: areaOf(file), total, covered, pct: pct(covered, total) };
		})
		.sort((a, b) => a.pct - b.pct || b.total - a.total || a.file.localeCompare(b.file));
}

/** Lines and files per area, and of everything. */
export function areasOf(files) {
	const sum = (list) => {
		const total = list.reduce((n, f) => n + f.total, 0);
		const covered = list.reduce((n, f) => n + f.covered, 0);
		return {
			files: list.length,
			untouched: list.filter((f) => f.covered === 0 && f.total > 0).length,
			total,
			covered,
			pct: pct(covered, total)
		};
	};
	const names = [...new Set(files.map((f) => f.area))].sort();
	return [
		...names.map((name) => ({ name, ...sum(files.filter((f) => f.area === name)) })),
		{ name: 'All', ...sum(files) }
	];
}

/** The areas that lost more than `by` points against `before` (`{ "<area>": percent }`), in words. */
export function fallen(summary, root, before, by = 2) {
	return areasOf(filesOf(summary, root)).flatMap(({ name, pct: now }) =>
		before[name] !== undefined && now < before[name] - by
			? [`${name}: ${now} % of the lines are run, ${before[name]} % before`]
			: []
	);
}

/**
 * The report as Markdown: the areas, the files no test runs a line of, and the `least` least
 * covered of the files with at least `minLines` lines. There is no limit to fail on: the page says
 * where a test is missing, a number to reach would be met with tests that assert nothing. What an
 * area lost since it was last looked at is a warning (`fallen`).
 */
export function report(summary, root, { least = 40, minLines = 30, of = 'the unit tests' } = {}) {
	const files = filesOf(summary, root);
	const row = (cells) => `| ${cells.join(' | ')} |`;
	const out = [
		`## Coverage of ${of}`,
		'',
		row(['Area', 'Files', 'No line run', 'Lines', 'Run']),
		row(['---', '---:', '---:', '---:', '---:'])
	];
	for (const a of areasOf(files))
		out.push(row([a.name, a.files, a.untouched, a.total, `${a.pct} %`]));
	const untouched = files.filter((f) => f.covered === 0 && f.total > 0);
	out.push('', `### Files no test runs a line of (${untouched.length})`, '');
	if (untouched.length === 0) out.push('None.');
	else {
		out.push(row(['File', 'Lines']), row(['---', '---:']));
		for (const f of [...untouched].sort((a, b) => b.total - a.total))
			out.push(row([`\`${f.file}\``, f.total]));
	}
	const partly = files.filter((f) => f.covered > 0 && f.total >= minLines).slice(0, least);
	out.push('', `### The ${partly.length} least covered files of ${minLines} lines and more`, '');
	out.push(row(['File', 'Lines', 'Run']), row(['---', '---:', '---:']));
	for (const f of partly) out.push(row([`\`${f.file}\``, f.total, `${f.pct} %`]));
	return out.join('\n') + '\n';
}
