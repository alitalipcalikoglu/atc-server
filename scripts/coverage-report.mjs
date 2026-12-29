// Turns the coverage summary of the unit tests into a page: areas, files no test runs, the least
// covered files. Run by `.github/workflows/coverage.yml` once a week; it fails nothing. An area that
// lost lines against scripts/coverage-before.json is a warning of the run; the figures there are
// set by hand from the page when they have changed for good.
//   node scripts/coverage-report.mjs <coverage-summary.json> [out.md] [unit|browser]
import { readFileSync, writeFileSync } from 'node:fs';
import { fallen, report } from './lib/coverage-table.mjs';

const [from, to, tests = 'unit'] = process.argv.slice(2);
if (!from) {
	console.error('coverage-report.mjs <coverage-summary.json> [out.md]');
	process.exit(2);
}
const summary = JSON.parse(readFileSync(from, 'utf8'));
const text = report(summary, process.cwd(), { of: `the ${tests} tests` });
const before = JSON.parse(readFileSync('scripts/coverage-before.json', 'utf8'))[tests] ?? {};
for (const line of fallen(summary, process.cwd(), before))
	console.log(`::warning title=Coverage of the ${tests} tests::${line}`);
if (to) writeFileSync(to, text);
else process.stdout.write(text);
