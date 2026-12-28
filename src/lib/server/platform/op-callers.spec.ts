// regression: six operations of the root agent had no caller anywhere. An operation nobody
// calls is root-privileged surface that no test and no page exercises: it is removed, or listed
// here with its reason.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ops } from '#lib/shared/agent/ops.js';

/** Operations called from outside the sources read below. */
const CALLED_ELSEWHERE: Record<string, string> = {
	'fs.chmodTree': 'the agent runs it in its worker process for a recursive `fs.chmod`'
};

const ROOTS = ['src', 'server', 'scripts', 'install'];
const SKIP = /(^|\/)(paraglide|node_modules)(\/|$)|src\/lib\/shared\/agent\//;

/** The stand-ins of the tests answer every operation: they counted as its callers. */
const TESTS = /\.(spec|test|perf)\.|-(fake|testing)\.|^fakes?\./;

function sources(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (SKIP.test(path)) continue;
		if (entry.isDirectory()) sources(path, out);
		else if (/\.(ts|svelte|mjs|sh)$/.test(entry.name) && !TESTS.test(entry.name)) out.push(path);
	}
	return out;
}

describe('the operations of the agent', () => {
	it('each have a caller in the panel, its server or its scripts', () => {
		const text = ROOTS.flatMap((root) => sources(root))
			.map((file) => readFileSync(file, 'utf8'))
			.join('\n');
		const unused = Object.keys(ops).filter(
			(name) =>
				!(name in CALLED_ELSEWHERE) &&
				!text.includes(`'${name}'`) &&
				!text.includes(`"${name}"`) &&
				!text.includes(`\`${name}\``)
		);
		expect(unused).toEqual([]);
	});
});
