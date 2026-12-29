// What the browser tests ran of the panel's server code (.github/workflows/coverage.yml).
//   node scripts/e2e-coverage.mjs read <raw folder> <part.json>      after the tests of one part
//   node scripts/e2e-coverage.mjs join <summary.json> <part.json>…   all parts as one summary
// `read` needs @vitest/coverage-v8, which only that workflow installs.
import { readFileSync, writeFileSync } from 'node:fs';
import { joined, readRaw, summaryOf } from './lib/e2e-lines.mjs';

const [what, a, b, ...more] = process.argv.slice(2);
if (what === 'read' && a && b) {
	const { convert } = await import('ast-v8-to-istanbul');
	const { parseAst } = await import('vite');
	const lines = await readRaw(a, process.cwd(), { convert, parse: parseAst });
	writeFileSync(b, JSON.stringify(lines));
} else if (what === 'join' && a && b) {
	const parts = [b, ...more].map((path) => JSON.parse(readFileSync(path, 'utf8')));
	writeFileSync(a, JSON.stringify(summaryOf(joined(parts))));
} else {
	console.error(
		'e2e-coverage.mjs read <raw folder> <part.json> | join <summary.json> <part.json>…'
	);
	process.exit(2);
}
