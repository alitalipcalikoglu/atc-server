// Regression: `sleep` moved out of a shared file, and memory.mjs, which runs only at night, asked for
// it there for days and ended at its first line. Every name a script takes from another file of the
// repository has to be one that file gives.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const names = (list) =>
	list
		.replace(/\/\/.*$/gm, '')
		.split(',')
		.map((n) => n.trim())
		.filter(Boolean);

/** What a module gives; null when it passes on everything of another one. */
function given(file) {
	const text = readFileSync(file, 'utf8');
	if (/^export \* from/m.test(text)) return null;
	const out = new Set();
	for (const m of text.matchAll(/^export (?:async )?(?:function\*?|class|const|let) ([\w$]+)/gm))
		out.add(m[1]);
	for (const m of text.matchAll(/^export \{([^}]*)\}/gm))
		for (const n of names(m[1])) out.add(n.split(/\s+as\s+/).pop());
	return out;
}

test('every name a script imports is one the other file exports', () => {
	const files = execFileSync('find', [join(root, 'scripts'), '-name', '*.mjs'], {
		encoding: 'utf8'
	})
		.split('\n')
		.filter(Boolean);
	assert.ok(files.length > 50);
	const missing = [];
	for (const file of files) {
		const text = readFileSync(file, 'utf8');
		for (const m of text.matchAll(/^import \{([^}]*)\} from '(\.[^']+\.mjs)';/gm)) {
			const target = join(dirname(file), m[2]);
			const have = existsSync(target) ? given(target) : new Set();
			for (const n of have ? names(m[1]) : []) {
				const name = n.split(/\s+as\s+/)[0];
				if (!have.has(name)) missing.push(`${relative(root, file)}: ${name} from ${m[2]}`);
			}
		}
	}
	assert.deepEqual(missing, []);
});
