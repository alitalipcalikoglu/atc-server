// Photographs the pages and windows of the sample panel (seed.mjs) in the dark theme, named after
// the pages. The README shows a few of them, docs/ekran-goruntuleri/README.md all.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { ACCOUNT } from './account.mjs';

const BASE = process.env.BASE;
const OUT = fileURLToPath(new URL('../../docs/ekran-goruntuleri/', import.meta.url));

/** File name, title in the list, address, and the window to open on that page. */
const SHOTS = [
	['panel', 'Panel', '/'],
	['sunucu', 'Sunucu', '/server'],
	['sunucu-ayarlar', 'Sunucu › Ayarlar', '/server?tab=settings'],
	['servisler', 'Servisler', '/services'],
	['servisler-gunluk', 'Servisler › Günlük', '/services?tab=journal'],
	['terminal', 'Terminal', '/terminal'],
	['dosyalar', 'Dosyalar', '/files?path=%2Fsrv%2Fapps'],
	['siteler', 'Siteler', '/sites'],
	['siteler-yeni', 'Siteler › Yeni site', '/sites', 'Yeni site…'],
	['uygulamalar', 'Uygulamalar', '/apps'],
	['uygulamalar-yeni', 'Uygulamalar › Yeni uygulama', '/apps', 'Yeni uygulama…'],
	['uygulama', 'Uygulama ayrıntısı', '/apps/blog'],
	['uygulama-dagitim', 'Uygulama › Dağıtım', '/apps/blog?tab=deploy'],
	['uygulama-surumler', 'Uygulama › Sürümler', '/apps/blog?tab=releases'],
	['docker', 'Docker', '/docker'],
	['docker-kapsayici-olustur', 'Docker › Kapsayıcı oluştur', '/docker', 'Kapsayıcı oluştur…'],
	['docker-yiginlar', 'Docker › Yığınlar', '/docker?tab=stacks'],
	['docker-yigin-olustur', 'Docker › Yığın oluştur', '/docker?tab=stacks', 'Yığın oluştur…'],
	['veritabanlari', 'Veritabanları', '/databases'],
	['veritabanlari-yeni', 'Veritabanları › Yeni', '/databases', 'Yeni veritabanı…'],
	['veritabani-yedekler', 'Veritabanı › Yedekler', '/databases/blog-verisi?tab=dumps'],
	['guvenlik', 'Güvenlik', '/security'],
	['guvenlik-duvari', 'Güvenlik › Güvenlik duvarı', '/security?tab=firewall'],
	['guvenlik-kural-ekle', 'Güvenlik › Kural ekle', '/security?tab=firewall', 'Kural ekle…'],
	['yedekler', 'Yedekler', '/backups'],
	['yedekler-anlik-goruntuler', 'Yedekler › Anlık görüntüler', '/backups?tab=snapshots'],
	['yedekler-plan', 'Yedekler › Plan', '/backups?tab=plan'],
	['yedekler-icindekiler', 'Yedeğin içindekiler', 'contents'],
	['yedekler-geri-yukle', 'Yedekten geri yükleme', 'contents', 'Geri yükle…'],
	['bildirimler', 'Bildirimler', '/notifications'],
	['bildirimler-kanal-ekle', 'Bildirimler › Kanal ekle', '/notifications', 'Kanal ekle…'],
	['ayarlar', 'Ayarlar', '/settings'],
	['ayarlar-guncellemeler', 'Ayarlar › Güncellemeler', '/settings?tab=updates']
];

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
		await open(path === 'contents' ? contents : path);
		if (opens) {
			await page.getByRole('button', { name: opens }).first().click();
			await page.locator('[role=dialog],[role=alertdialog]').first().waitFor();
		}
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
