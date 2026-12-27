// Walks an installed panel as a person would (every menu, page, tab and window), measures each step
// and each request made meanwhile, and writes what looks abnormal. Only when somebody asks for it:
// no part of CI or of a release.
//   TOUR_PASSWORD=… npm run tour -- http://server [user]
// It changes nothing: a button is pressed only when its label ends in "…" (it opens a window), and
// every request that is not a read is stopped in the browser, as is every terminal.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { report } from './verdict.mjs';
import { walk } from './walk.mjs';

const [base, username = 'atc'] = process.argv.slice(2);
const password = process.env.TOUR_PASSWORD;
if (!base || !/^https?:\/\//.test(base) || !password) {
	console.error('usage: TOUR_PASSWORD=… [TOUR_CODE=…] npm run tour -- http://server [user]');
	process.exit(2);
}
const url = base.replace(/\/+$/, '');

const root = 'tour-report';
mkdirSync(root, { recursive: true });
const started = new Date();
// (made before the new one: the newest there is the tour before this)
const last = readdirSync(root)
	.sort()
	.reverse()
	.map((d) => {
		try {
			return JSON.parse(readFileSync(join(root, d, 'steps.json'), 'utf8'));
		} catch {
			return null;
		}
	})
	.find((x) => x?.url === url);
const out = join(root, started.toISOString().slice(0, 19).replaceAll(':', '-'));
mkdirSync(out);

const browser = await chromium.launch();
let done;
try {
	done = await walk(browser, { url, username, password, code: process.env.TOUR_CODE, out });
} finally {
	await browser.close();
}
const tour = {
	...done,
	url,
	started: started.toLocaleString('tr-TR'),
	seconds: (Date.now() - started.getTime()) / 1000
};
writeFileSync(join(out, 'steps.json'), JSON.stringify(tour, null, '\t'));
writeFileSync(join(out, 'report.md'), report(tour, last?.steps));
console.log(
	`${tour.steps.length} steps in ${Math.round(tour.seconds)} s: ${join(out, 'report.md')}`
);
