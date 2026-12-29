// Photographs the pages and windows of the sample panel (seed.mjs) in the dark theme, named after
// the pages. The README shows a few of them, docs/ekran-goruntuleri/README.md all.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { ACCOUNT } from './account.mjs';
import { BEFORE_MAIL, SHOTS } from './shots.mjs';

const BASE = process.env.BASE;
const OUT = fileURLToPath(new URL('../../docs/ekran-goruntuleri/', import.meta.url));

// Usage: shoot.mjs before | after | <names>   (before and after the mail server is installed)
const asked = process.argv.slice(2);
const names = SHOTS.map(([name]) => name);
const only =
	asked[0] === 'before'
		? BEFORE_MAIL
		: asked[0] === 'after'
			? names.filter((n) => !BEFORE_MAIL.includes(n))
			: asked;
if (asked[0] === 'before') rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
// the pictures are public: none may show the address of the computer they are made on, nor the name
// its provider gave it (the numbers in either order, with dots or dashes)
const trace = await (await fetch('https://1.1.1.1/cdn-cgi/trace')).text();
const own = /^ip=(\d+)\.(\d+)\.(\d+)\.(\d+)$/m.exec(trace)?.slice(1);
if (!own) throw new Error('the own public IPv4 address is unknown: it could not be kept out');
const OWN = new RegExp([own, [...own].reverse()].map((x) => x.join('[.-]')).join('|'));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, locale: 'tr-TR' });
page.setDefaultTimeout(20_000);
const open = async (path) => {
	await page.goto(BASE + path);
	await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
};
await open('/login');
await page.getByLabel('Kullanıcı adı').fill(ACCOUNT.username);
await page.getByLabel('Parola').fill(ACCOUNT.password);
await page.getByRole('button', { name: 'Giriş yap' }).click();
await page.waitForURL((u) => !u.pathname.includes('/login'));
await open('/backups?tab=snapshots');
const contents = await page
	.getByTestId('restore-result')
	.first()
	.getByRole('link', { name: 'İçindekiler' })
	.getAttribute('href');

let failed = 0;
for (const [name, title, path, opens] of SHOTS) {
	if (!only.includes(name)) continue;
	try {
		// `contents` is the opened backup's page, with its own query after it
		const query = path.startsWith('contents?') ? path.slice('contents?'.length) : '';
		await open(
			path.startsWith('contents')
				? `${contents}${query ? `${contents.includes('?') ? '&' : '?'}${query}` : ''}`
				: path
		);
		// what opens the window: a button, or a few steps (`menuitem:` a menu entry, `switch:` a switch)
		const steps = opens ? [opens].flat() : [];
		for (const [i, step] of steps.entries()) {
			const [role, name] = /^(menuitem|switch):/.test(step)
				? [step.slice(0, step.indexOf(':')), step.slice(step.indexOf(':') + 1)]
				: ['button', step];
			// the page's first match; later steps act in what the previous one opened
			// `=` first: this name and no longer one that holds it
			const exact = name.startsWith('=');
			const target = page.getByRole(role, { name: exact ? name.slice(1) : name, exact });
			await (i === 0 ? target.first() : target.last()).click();
		}
		if (opens) await page.locator('[role=dialog],[role=alertdialog]').first().waitFor();
		// live pages never go quiet: streamed parts and animations get a moment
		await page.waitForTimeout(2500);
		// (a DNS or score page asks servers elsewhere)
		await page.waitForFunction(() => !document.querySelector('[data-slot=skeleton]'));
		const shown = await page.evaluate(
			() =>
				document.body.innerText +
				[...document.querySelectorAll('input,textarea')].map((f) => f.value).join('\n')
		);
		if (OWN.test(shown)) throw new Error('it shows the public address of this computer');
		const png = await page.screenshot();
		await sharp(png).webp({ quality: 82 }).toFile(`${OUT}${name}.webp`);
	} catch (e) {
		failed++;
		console.log(`FAIL ${title}: ${e.message.split('\n')[0]}`);
	}
}
await browser.close();
writeFileSync(
	`${OUT}README.md`,
	`# Ekran görüntüleri

Örnek verilerle dolu bir panelden alınmıştır. \`npm run screenshots\` hepsini yeniden üretir.

${SHOTS.map(([name, title]) => `## ${title}\n\n![${title}](${name}.webp)`).join('\n\n')}
`
);
process.exitCode = failed ? 1 : 0;
