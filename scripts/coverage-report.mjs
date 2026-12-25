// Turns the coverage summary of the unit tests into a page: areas, files no test runs, the least
// covered files. Run by `.github/workflows/coverage.yml` once a week; it fails nothing.
//   node scripts/coverage-report.mjs <coverage-summary.json> [out.md]
import { readFileSync, writeFileSync } from 'node:fs';
import { report } from './lib/coverage-table.mjs';

const [from, to] = process.argv.slice(2);
if (!from) {
	console.error('coverage-report.mjs <coverage-summary.json> [out.md]');
	process.exit(2);
}
const text = report(JSON.parse(readFileSync(from, 'utf8')), process.cwd());
if (to) writeFileSync(to, text);
else process.stdout.write(text);
