// Photographs the pages and windows of the sample panel (seed.mjs) in the dark theme, named after
// the pages. The README shows a few of them, docs/ekran-goruntuleri/README.md all.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { ACCOUNT } from './account.mjs';
import { SHOTS } from './shots.mjs';

const BASE = process.env.BASE;
const OUT = fileURLToPath(new URL('../../docs/ekran-goruntuleri/', import.meta.url));

const only = process.argv.slice(2);
if (only.length === 0) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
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
	if (only.length > 0 && !only.includes(name)) continue;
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
