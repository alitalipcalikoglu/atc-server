import { createHmac } from 'node:crypto';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { auditActions, withDb } from './auth';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import argon2 from 'argon2';
import {
	expect,
	hydrated,
	ownTest,
	expectSteady,
	test,
	expectNoOverflow,
	rowMenu,
	project,
	closeToasts,
	leavesNothing
} from './fixtures';
import { SITE_RULE_HEADER, signSiteRule, siteRuleKey } from '../server/site-rule.mjs';

// The sites pages talk to the fake agent (caddy.*, job.runSteps, fs.*, panel.*). Both Playwright
// projects share one database and one agent, so every test names its sites and domains after its
// project; the fake agent knows `secure-<project>` (valid) and `expiring-<project>` (3 days left).

leavesNothing('site');

/** A throw-away pair for `name`, made on the spot. */
function selfSigned(name: string): { cert: string; key: string } {
	const dir = mkdtempSync(join(tmpdir(), 'atc-e2e-cert-'));
	try {
		execFileSync(
			'openssl',
			[
				...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
				...['-days', '90', '-subj', '/CN=e2e', '-addext', `subjectAltName=DNS:${name}`],
				...['-keyout', 'k.pem', '-out', 'c.pem']
			],
			{ cwd: dir, stdio: 'ignore' }
		);
		return {
			cert: readFileSync(join(dir, 'c.pem'), 'utf8'),
			key: readFileSync(join(dir, 'k.pem'), 'utf8')
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const domain = (slug: string, t: TestInfo) => `${slug}-${project(t)}.example.test`;
const siteRow = (page: Page, id: string) =>
	page.locator(`[data-testid="site-row"][data-id="${id}"]`);

async function openCreate(page: Page): Promise<Locator> {
	await page.goto('/sites');
	await page.getByRole('button', { name: 'Yeni site…' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	return dialog;
}

async function fill(
	dialog: Locator,
	o: { name: string; domains: string; kind?: 'Proxy' | 'Uygulama'; upstream?: string }
): Promise<void> {
	await dialog.getByLabel('Ad', { exact: true }).fill(o.name);
	await dialog.getByLabel('Alan adları', { exact: true }).fill(o.domains);
	if (o.kind) {
		await dialog.getByRole('combobox', { name: 'Tür' }).click();
		await dialog.page().getByRole('option', { name: o.kind }).click();
	}
	if (o.upstream !== undefined) await dialog.getByLabel('Hedef adres').fill(o.upstream);
}

async function createStatic(page: Page, name: string, domains: string): Promise<void> {
	const dialog = await openCreate(page);
	await fill(dialog, { name, domains });
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog).toBeHidden();
}

ownTest('the sites pages open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/sites');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
	await own.page.goto('/sites/anything');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
});

ownTest(
	'creates static sites and shows the Caddy and certificate status',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await createStatic(page, `Blog ${project(t)}`, domain('blog', t));
		await createStatic(
			page,
			`Multi ${project(t)}`,
			`${domain('multi', t)}\n${domain('www-multi', t)}`
		);

		await expect(page.locator('h1')).toHaveText('Siteler');
		await expect(page.getByTestId('caddy-status')).toContainText('Çalışıyor');
		await expect(page.getByTestId('caddy-status')).toContainText('Sürüm v2.fake');

		const blog = siteRow(page, `blog-${project(t)}`);
		await expect(blog).toContainText(`Blog ${project(t)}`);
		await expect(blog.getByTestId('site-domain')).toHaveText(domain('blog', t));
		await expect(blog).toContainText('Statik');
		// the icon opens the live address in a new tab
		const visit = blog.getByRole('link', { name: `Blog ${project(t)} sitesini yeni sekmede aç` });
		await expect(visit).toHaveAttribute('href', `https://${domain('blog', t)}`);
		await expect(visit).toHaveAttribute('target', '_blank');
		// nothing of the name column (badges, address) runs under the switch beside it
		expect(
			await page
				.getByTestId('sites-table')
				.locator('tbody td:first-child')
				.evaluateAll((cells) =>
					cells.filter((c) => c.scrollWidth > c.clientWidth).map((c) => c.textContent)
				)
		).toEqual([]);
		// no certificate yet: overdue
		await expect(blog.getByTestId('site-cert')).toHaveAttribute('data-kind', 'renewal_due');
		await expect(blog.getByTestId('site-cert')).toContainText('Sertifika bekleniyor');

		// the second domain shows as "+1"
		await expect(siteRow(page, `multi-${project(t)}`)).toContainText('+1');

		// the header search narrows by name or domain and says so when nothing matches
		const search = page.getByRole('searchbox', { name: 'Site ara' });
		await search.fill(domain('www-multi', t));
		await expect(page.getByTestId('site-row')).toHaveCount(1);
		await search.fill('no-such-site-xyz');
		await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
		await search.fill('');
		await expect(blog).toBeVisible();

		await expectNoOverflow(page);
		await expect(page.locator('h1')).toHaveCount(1);
	}
);

ownTest(
	'certificate badges: valid with its end date, overdue, none without TLS',
	async ({ own }, t) => {
		const { page } = own;
		await createStatic(page, `Valid ${project(t)}`, domain('secure', t));
		await createStatic(page, `Late ${project(t)}`, domain('expiring', t));
		const valid = siteRow(page, `valid-${project(t)}`);
		await expect(valid.getByTestId('site-cert')).toHaveAttribute('data-kind', 'valid');
		await expect(valid.getByTestId('site-cert')).toContainText(/HTTPS · \d{4}-\d{2}-\d{2}$/);
		// 3 days left: renewal is overdue
		const late = siteRow(page, `late-${project(t)}`);
		await expect(late.getByTestId('site-cert')).toHaveAttribute('data-kind', 'renewal_due');
		await expect(late.getByTestId('site-cert')).toContainText('Sertifika bekleniyor');

		const dialog = await openCreate(page);
		await fill(dialog, { name: `Plain ${project(t)}`, domains: domain('plain', t) });
		await dialog.getByRole('switch', { name: 'Otomatik HTTPS' }).click();
		await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
		await expect(dialog).toBeHidden();
		const plain = siteRow(page, `plain-${project(t)}`).getByTestId('site-cert');
		await expect(plain).toContainText('HTTPS kapalı');
		// a neutral label has no glyph: a minus sign read as a dash before the text
		await expect(plain.locator('svg')).toHaveCount(0);
	}
);

// regression: the size switch of the window had the focus, three stops before the first field
ownTest('a new site starts in its name and can be watched from the start', async ({ own }, t) => {
	const { page } = own;
	await page.goto('/uptime');
	const dialog = await openCreate(page);
	await expect(dialog.getByLabel('Ad', { exact: true })).toBeFocused();
	const name = `Followed ${project(t)}`;
	await page.keyboard.type(name);
	await dialog.getByLabel('Alan adları', { exact: true }).fill(domain('followed', t));
	await dialog.getByRole('switch', { name: 'Erişilebilirliğini izle' }).click();
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog).toBeHidden();
	await createStatic(page, `Unwatched ${project(t)}`, domain('unwatched', t));
	await page.goto('/uptime');
	await expect(page.getByTestId('uptime-row').filter({ hasText: name })).toContainText(
		domain('followed', t)
	);
	await expect(page.getByTestId('uptime-unwatched')).not.toContainText(name);
	await expect(page.getByTestId('uptime-unwatched')).toContainText('İzlenmeyen siteler');
});

ownTest('a domain can belong to one site only', async ({ own }, t) => {
	const { page } = own;
	await createStatic(page, `First ${project(t)}`, domain('dup', t));
	const dialog = await openCreate(page);
	await fill(dialog, { name: `Second ${project(t)}`, domains: domain('dup', t) });
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog.getByRole('alert')).toContainText(domain('dup', t));
	await expect(dialog.getByText(/başka bir sitede ya da panelde/).first()).toBeVisible();
	await expect(siteRow(page, `second-${project(t)}`)).toHaveCount(0);

	// an invalid domain is a field error that keeps the typed values
	await dialog.getByLabel('Alan adları', { exact: true }).fill('not a domain');
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog.getByText('Geçerli en az bir alan adı girin (en çok 20).')).toBeVisible();
	await expect(dialog.getByLabel('Ad', { exact: true })).toHaveValue(`Second ${project(t)}`);
});

ownTest('creates a proxy site after fixing the upstream', async ({ own }, t) => {
	const { page } = own;
	const dialog = await openCreate(page);
	await fill(dialog, {
		name: `Proxy ${project(t)}`,
		domains: domain('proxy', t),
		kind: 'Proxy',
		upstream: 'not-an-address'
	});
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog.getByText('127.0.0.1:3000 ya da https://', { exact: false })).toBeVisible();
	await dialog.getByLabel('Hedef adres').fill('127.0.0.1:3000');
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog).toBeHidden();
	const row = siteRow(page, `proxy-${project(t)}`);
	await expect(row).toContainText('Proxy');
	await expect(row).toContainText('127.0.0.1:3000');
	// proxy sites have no deploys
	await row.getByRole('button', { name: /için işlemler$/ }).click();
	await expect(page.getByRole('menuitem', { name: 'Dağıt…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
});

// regression: an https upstream whose name started like a local address (10.example.com) had its
// certificate never checked, and nothing on the page said whether one was checked at all
ownTest('says whether the certificate of an https upstream is checked', async ({ own }, t) => {
	const { page } = own;
	const dialog = await openCreate(page);
	await fill(dialog, {
		name: `Verify ${project(t)}`,
		domains: domain('verify', t),
		kind: 'Proxy',
		upstream: '127.0.0.1:3000'
	});
	const verify = dialog.getByRole('switch', { name: 'Hedefin sertifikasını doğrula' });
	await expect(verify).toHaveCount(0);
	await dialog.getByLabel('Hedef adres').fill('https://192.168.1.10:8443');
	await expect(verify).not.toBeChecked();
	await dialog.getByLabel('Hedef adres').fill('https://10.example.com:443');
	await expect(verify).toBeChecked();
	await verify.click();
	await expect(verify).not.toBeChecked();
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog).toBeHidden();
	await page.goto(`/sites/verify-${project(t)}?tab=settings`);
	await expect(
		page.getByRole('switch', { name: 'Hedefin sertifikasını doğrula' })
	).not.toBeChecked();
});

ownTest(
	'shows the requests of a site, filters them, and turns its log off',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = `visits-${project(t)}`;
		await createStatic(page, `Visits ${project(t)}`, domain('visits', t));
		await page.goto(`/sites/${id}?tab=log`);
		const rows = page.getByTestId('visit-row');
		await expect(rows).toHaveCount(4);
		await expect(rows.nth(2)).toContainText('502');
		await expect(rows.nth(3)).toContainText('Engellendi');

		const filter = page.getByTestId('visits-filter');
		await filter.getByRole('combobox', { name: 'Yanıt' }).click();
		await page.getByRole('option', { name: 'Sunucu hatası (5xx)' }).click();
		await filter.getByRole('button', { name: 'Süz', exact: true }).click();
		await expect(rows).toHaveCount(1);
		await expect(page).toHaveURL(/status=5/);
		await rows.getByRole('button', { name: 'İsteğin ayrıntısı' }).click();
		const detail = page.getByRole('dialog');
		await expect(detail).toContainText('GET /checkout');
		await expect(detail).toContainText('https://example.com/');
		await detail.getByRole('button', { name: 'Kapat', exact: true }).last().click();
		await filter.getByLabel('Ara').fill('nothing-like-it');
		await filter.getByLabel('Ara').press('Enter');
		await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
		await expectNoOverflow(page);

		await page.getByRole('switch', { name: 'İstekleri kaydet' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('bütün kayıtları silinir');
		await confirm.getByRole('button', { name: 'Kapat ve sil' }).click();
		await expect(page.getByRole('switch', { name: 'İstekleri kaydet' })).not.toBeChecked();
		await expect(filter).toHaveCount(0);
		expect(auditActions()).toContain('sites.rules.log.off');
	}
);

ownTest(
	'installs the protection component, limits requests, and turns the firewall on',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = `shield-${project(t)}`;
		await createStatic(page, `Shield ${project(t)}`, domain('shield', t));
		await page.goto(`/sites/${id}?tab=shield`);
		const card = page.getByTestId('site-shield');
		// without the component there is nothing to set
		await expect(card.getByRole('button', { name: 'İstek sınırını düzenle' })).toBeDisabled();
		await card.getByRole('button', { name: 'Kur…' }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('birkaç saniye yanıt vermez');
		await dialog.getByRole('button', { name: 'Kur ve yeniden başlat' }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Koruma bileşeni');
		await expect(job).toContainText('Caddy is ready');
		await job.getByRole('button', { name: 'Kapat', exact: true }).last().click();
		await expect(job).toBeHidden();
		await expect(card).toContainText('bütün siteler için ortak');

		await card.getByRole('button', { name: 'İstek sınırını düzenle' }).click();
		await dialog.getByLabel('Kurallar').fill('/login 10');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('Satır 1: ');
		await dialog.getByLabel('Kurallar').fill('/login 10/1m');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(card).toContainText('1 kural');

		await card.getByRole('button', { name: 'Web uygulama güvenlik duvarını düzenle' }).click();
		await dialog.getByRole('combobox', { name: 'Davranış' }).click();
		await page.getByRole('option', { name: 'Yalnızca izle' }).click();
		await dialog.getByLabel('Atlanan kurallar').fill('949110');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('atlanabilecek bir kural numarası değil');
		await dialog.getByLabel('Atlanan kurallar').fill('942100');
		await dialog.getByLabel('Denetlenmeyen yollar').fill('*.png');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('sitenin tamamı ya da *.uzantı olamaz');
		await dialog.getByLabel('Denetlenmeyen yollar').fill('/wp-admin/*');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(card).toContainText('1 kural atlanıyor · 1 yol denetlenmiyor');
		await expectNoOverflow(page);
		expect(auditActions()).toEqual(
			expect.arrayContaining(['sites.filter.install', 'sites.rules.limits', 'sites.rules.waf'])
		);

		await closeToasts(page);
		await card.getByRole('link', { name: 'Bulgular' }).click();
		await expect(page.getByTestId('visit-row')).toHaveCount(1);
		await page.getByTestId('visit-row').getByRole('button', { name: 'İsteğin ayrıntısı' }).click();
		await expect(dialog).toContainText('Güvenlik duvarı kuralı 942100');
		await dialog.getByRole('button', { name: 'Kapat', exact: true }).last().click();

		// it stays while a site uses it, and goes afterwards
		const remove = async () => {
			await card.getByRole('button', { name: 'Kaldır…' }).click();
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: 'Kaldır ve yeniden başlat' })
				.click();
		};
		await page.goto(`/sites/${id}?tab=shield`);
		await remove();
		await expect(page.getByText('Önce onları kapatın')).toBeVisible();
		await page.keyboard.press('Escape');
		await card.getByRole('button', { name: 'İstek sınırını düzenle' }).click();
		await dialog.getByLabel('Kurallar').fill('');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await card.getByRole('button', { name: 'Web uygulama güvenlik duvarını düzenle' }).click();
		await dialog.getByRole('combobox', { name: 'Davranış' }).click();
		await page.getByRole('option', { name: 'Kapalı' }).click();
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await remove();
		await expect(job).toBeVisible();
		await job.getByRole('button', { name: 'Kapat', exact: true }).last().click();
		await expect(card).toContainText('Kurulu değil');
	}
);

ownTest(
	'takes a site offline and back with a confirm, and edits it',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await createStatic(page, `Toggle ${project(t)}`, domain('toggle', t));
		const row = siteRow(page, `toggle-${project(t)}`);
		const sw = row.getByRole('switch');
		await expect(sw).toBeChecked();

		await sw.click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('site trafiği durur');
		await expect(confirm).toContainText(domain('toggle', t));
		await confirm.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(sw).toBeChecked();

		await sw.click();
		await confirm.getByRole('button', { name: 'Yayından kaldır' }).click();
		await expect(confirm).toBeHidden();
		await expect(sw).not.toBeChecked();

		await sw.click();
		await expect(confirm).toContainText('yeniden yanıt vermeye başlar');
		await confirm.getByRole('button', { name: 'Yayına al' }).click();
		await expect(sw).toBeChecked();
		// on a phone the two notices of the switch lie over the row's menu button until they go
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 });

		await rowMenu(row, 'Düzenle…');
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByLabel('Ad', { exact: true })).toHaveValue(`Toggle ${project(t)}`);
		await dialog.getByLabel('Ad', { exact: true }).fill(`Renamed ${project(t)}`);
		await dialog
			.getByLabel('Alan adları', { exact: true })
			.fill(`${domain('toggle', t)}\n${domain('toggle-alias', t)}`);
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(row).toContainText(`Renamed ${project(t)}`);
		await expect(row).toContainText('+1');

		// the kind of an existing site can change, and change back; the dialog says what happens to its files
		const switchTo = async (from: string, kind: string, note: string, target?: string) => {
			await rowMenu(row, 'Düzenle…');
			const select = dialog.getByRole('combobox', { name: 'Tür' });
			await expect(select).toContainText(from);
			await select.click();
			await page.getByRole('option', { name: kind, exact: true }).click();
			await expect(dialog).toContainText(note);
			if (target) await dialog.getByLabel('Hedef adres').fill(target);
			await dialog.getByRole('button', { name: 'Kaydet' }).click();
			await expect(dialog).toBeHidden();
		};
		await switchTo('Statik', 'Proxy', 'Yüklü dosyalar sunucuda kalır', '127.0.0.1:3000');
		await expect(row).toContainText('127.0.0.1:3000');
		await switchTo('Proxy', 'Statik', 'ilk dağıtıma kadar boş kalır');
		await expect(row).not.toContainText('127.0.0.1:3000');

		// the settings tab of a static site offers the same; every kind has its own page now, so the
		// proxy stays on it, without the static site's deploy tabs
		await page.goto(`/sites/toggle-${project(t)}?tab=settings`);
		await page.getByRole('combobox', { name: 'Tür' }).click();
		await page.getByRole('option', { name: 'Proxy', exact: true }).click();
		await expect(page.getByText('Yüklü dosyalar sunucuda kalır')).toBeVisible();
		await page.getByLabel('Hedef adres').fill('127.0.0.1:3001');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByRole('tab', { name: 'Dağıtım' })).toHaveCount(0);
		await expect(page.getByRole('tab', { name: 'Erişim ve yönlendirme' })).toBeVisible();
		await page.goto(`/sites?q=toggle-${project(t)}`);
		await expect(row).toContainText('127.0.0.1:3001');
		await expectNoOverflow(page);
	}
);

ownTest(
	'deploys from git, from an archive, rolls back and deletes',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = `deploy-${project(t)}`;
		await createStatic(page, `Deploy ${project(t)}`, domain('deploy', t));
		await siteRow(page, id)
			.getByRole('link', { name: `Deploy ${project(t)}`, exact: true })
			.click();
		await expect(page).toHaveURL(new RegExp(`/sites/${id}$`));
		await expect(page.locator('h1')).toHaveText(`Deploy ${project(t)}`);
		await expect(page).toHaveTitle(/Dağıtım/);

		// no source yet: git deploy is disabled
		await expect(page.getByRole('button', { name: "Git'ten dağıt…" })).toBeDisabled();
		await page.getByLabel('Depo adresi').fill('not a url');
		await page.getByRole('button', { name: 'Kaynağı kaydet' }).click();
		await expect(page.getByText('Geçerli bir git adresi girin.')).toBeVisible();
		await page.getByLabel('Depo adresi').fill('git@github.com:acme/blog.git');
		await page.getByLabel('Dal').fill('main');
		await page.getByRole('button', { name: 'Kaynağı kaydet' }).click();
		const key = page.getByTestId('deploy-key');
		await expect(key).toContainText('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5FAKEKEY');
		await expect(key).toContainText('salt okunur');
		await expect(key.getByRole('button', { name: 'Anahtarı kopyala' })).toBeVisible();
		await expectNoOverflow(page);

		// deploy from git: confirm, then the job dialog streams the log (on a phone the toasts of the
		// steps before sit over the button)
		// toasts pause while the pointer rests on them: move it away, then let them go
		await page.mouse.move(0, 0);
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 });
		await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
		const confirm = page.getByRole('dialog');
		await expect(confirm).toContainText('Önceki sürüm geri alma için saklanır');
		await confirm.getByRole('button', { name: 'Dağıt', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('deadbeef');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();

		await page.getByRole('tab', { name: 'Sürümler' }).click();
		await expect(page).toHaveURL(/tab=releases/);
		const rows = page.getByTestId('release-row');
		await expect(rows).toHaveCount(1);
		await expect(rows.first()).toContainText('Başarılı');
		await expect(rows.first()).toContainText('deadbee');
		await expect(rows.first().getByTestId('release-current')).toBeVisible();

		// archive upload; a second later so the release directories differ
		await page.waitForTimeout(1100);
		await page.getByRole('tab', { name: 'Dağıtım' }).click();
		await page.getByRole('button', { name: 'Arşiv yükle ve dağıt…' }).click();
		await page.getByTestId('archive-input').setInputFiles({
			name: 'site.zip',
			mimeType: 'application/zip',
			buffer: Buffer.from('PK-fake')
		});
		await expect(page.getByTestId('job-dialog')).toContainText('extracted 1 entry');
		await expect(page.getByTestId('job-dialog')).toContainText('Tamamlandı');
		await page
			.getByTestId('job-dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.click();

		await page.getByRole('tab', { name: 'Sürümler' }).click();
		await expect(rows).toHaveCount(2);
		await expect(rows.first()).toContainText('Arşiv');
		await expect(rows.first().getByTestId('release-current')).toBeVisible();
		await expect(rows.nth(1).getByTestId('release-current')).toHaveCount(0);

		// the log of the git release is stored
		await rowMenu(rows.nth(1), 'Günlüğü göster…');
		await expect(page.getByTestId('release-log-dialog')).toContainText('deadbeef');
		await page
			.getByTestId('release-log-dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.click();

		// roll back to it: confirm names the impact, a rollback row becomes the current one
		await page.waitForTimeout(1100);
		await rowMenu(rows.nth(1), 'Geri al…');
		const rollback = page.getByRole('dialog');
		await expect(rollback).toContainText('hemen');
		await expect(rollback).toContainText('Dosyalar silinmez');
		await rollback.getByRole('button', { name: 'Geri al', exact: true }).click();
		await expect(page.getByTestId('job-dialog')).toContainText('Tamamlandı');
		await page
			.getByTestId('job-dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.click();
		await expect(rows).toHaveCount(3);
		await expect(rows.first()).toContainText('Geri alma');
		await expect(rows.first().getByTestId('release-current')).toBeVisible();
		await expectNoOverflow(page);

		// settings: same form as the dialog, then delete from the danger zone
		await page.getByRole('tab', { name: 'Ayarlar' }).click();
		await expect(page).toHaveURL(/tab=settings/);
		await page.getByLabel('Ad', { exact: true }).fill(`Deploy renamed ${project(t)}`);
		await page.getByRole('switch', { name: /Tek sayfa uygulaması/ }).click();
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByRole('heading', { name: `Deploy renamed ${project(t)}` })).toBeVisible();
		await expectNoOverflow(page);

		// the saved toast lies over the button on phones, and pauses while the pointer is over it
		await page.getByRole('button', { name: 'Close toast' }).click();
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
		await page.getByRole('button', { name: 'Siteyi sil…' }).click();
		const del = page.getByRole('alertdialog');
		await expect(del).toContainText(domain('deploy', t));
		await expect(del).toContainText(`/srv/sites/${id}`);
		await del.getByRole('button', { name: 'Siteyi sil', exact: true }).click();
		await expect(page).toHaveURL(/\/sites$/);
		await expect(siteRow(page, id)).toHaveCount(0);
	}
);

ownTest(
	'builds a static site from its source before it is published',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = `build-${project(t)}`;
		await createStatic(page, `Build ${project(t)}`, domain('build', t));
		await page.goto(`/sites/${id}`);
		await page.getByLabel('Depo adresi').fill('https://github.com/acme/docs.git');
		await page.getByLabel('Dal').fill('main');
		const save = page.getByRole('button', { name: 'Kaynağı kaydet' });
		const place = () => save.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
		const before = await place();
		await save.click();
		await expect(page.getByTestId('deploy-key')).toBeVisible();
		// a note above the form went with the first save, and the next tap missed its switch
		// WebKit gives a place in fractions of a pixel
		expect(await place()).toBeCloseTo(before, 0);

		const card = page.getByTestId('site-build');
		await expect(card.getByLabel('Komutlar')).toHaveCount(0);
		await card.getByRole('switch', { name: 'Yayımlamadan önce derle' }).click();
		await expect(card.getByLabel('Komutlar')).toHaveValue(/npm run build/);
		// the project itself holds its sources and packages: it is never what is published
		await card.getByLabel('Çıktı klasörü').fill('../dist');
		await card.getByLabel('Ortam değişkenleri').fill('no value here');
		await card.getByRole('button', { name: 'Derlemeyi kaydet' }).click();
		await expect(card.getByText('Şu satırlar AD=değer biçiminde değil: 1')).toBeVisible();
		await card.getByLabel('Ortam değişkenleri').fill('API_URL=https://api.test');
		await card.getByRole('button', { name: 'Derlemeyi kaydet' }).click();
		await expect(card.getByLabel('Çıktı klasörü')).toHaveAttribute('aria-invalid', 'true');
		await card.getByLabel('Çıktı klasörü').fill('dist');
		await card.getByRole('button', { name: 'Derlemeyi kaydet' }).click();
		await expect(page.getByText('Derleme ayarları kaydedildi')).toBeVisible();
		// the folder of the repository is not asked for beside it
		await expect(page.getByLabel('Yayımlanacak klasör')).toHaveCount(0);
		await expectNoOverflow(page);
		expect(auditActions()).toContain('site.build');

		await page.reload();
		await expect(card.getByLabel('Ortam değişkenleri')).toHaveValue('API_URL=https://api.test');
		await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Dağıt', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText(`building as site-${id}`);
		await expect(job).toContainText('Tamamlandı');
	}
);

ownTest('deletes a site from the list with a confirm', async ({ own }, t) => {
	const { page } = own;
	await createStatic(page, `Remove ${project(t)}`, domain('remove', t));
	const row = siteRow(page, `remove-${project(t)}`);
	await rowMenu(row, 'Siteyi sil…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText(domain('remove', t));
	await expect(confirm).toContainText(`/srv/sites/remove-${project(t)}`);
	await confirm.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(row).toBeVisible();
	await rowMenu(row, 'Siteyi sil…');
	await confirm.getByRole('button', { name: 'Siteyi sil', exact: true }).click();
	await expect(row).toHaveCount(0);
	// the freed domain can be used again
	await createStatic(page, `Again ${project(t)}`, domain('remove', t));
	await expect(siteRow(page, `again-${project(t)}`)).toBeVisible();
});

ownTest(
	'the panel address tab validates, confirms and shows the restart countdown',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await page.goto('/sites');
		await page.getByRole('tab', { name: 'Panel adresi' }).click();
		await expect(page).toHaveURL(/tab=panel/);
		await expect(page.getByTestId('panel-origin')).toContainText('http');
		await expect(page.getByRole('button', { name: 'Yeni site…' })).toHaveCount(0);
		await expectNoOverflow(page);

		// regression: without a domain the panel had plain http and nothing else.
		// HTTPS is offered there too, and the page says what the browser will make of it
		const confirm = page.getByRole('alertdialog');
		const tls = page.getByRole('switch', { name: 'Otomatik HTTPS' });
		await expect(page.getByLabel('Alan adı', { exact: true })).toHaveValue('');
		await expect(tls).not.toBeChecked();
		await expect(page.getByText('sertifikayı Caddy kendisi imzalar')).toBeVisible();
		await expect(page.getByTestId('panel-root-cert')).toHaveCount(0);
		await tls.click();
		await page.getByRole('button', { name: 'Kaydet…' }).click();
		await expect(confirm).toContainText('sunucunun adresinde https ile açılır');
		await expect(confirm).toContainText('bağlantının güvenli olmadığını söyleyecek');
		await expect(confirm).toContainText('Düz http üzerinden açılmış bütün oturumlar kapanır');
		await expectNoOverflow(page);
		await confirm.getByRole('button', { name: 'Vazgeç' }).click();
		await tls.click();

		await page.getByLabel('Alan adı', { exact: true }).fill('not a domain');
		await expect(page.getByText('sertifikayı Caddy kendisi imzalar')).toHaveCount(0);
		await page.getByRole('button', { name: 'Kaydet…' }).click();
		await expect(confirm).toContainText('yeniden başlar');
		await confirm.getByRole('button', { name: 'Adresi değiştir' }).click();
		await expect(page.getByText('Geçerli bir alan adı yazın')).toHaveCount(2);

		const host = domain('panel', t);
		await page.getByLabel('Alan adı', { exact: true }).fill(host);
		await page.getByRole('switch', { name: 'Otomatik HTTPS' }).click();
		// user request: the panel's address redirects like a site's
		await expect(page.getByRole('switch', { name: "HTTP'yi HTTPS'e yönlendir" })).toBeChecked();
		await expect(page.getByRole('combobox', { name: 'Alan adı yönlendirmesi' })).toBeVisible();
		await page.getByRole('button', { name: 'Kaydet…' }).click();
		await confirm.getByRole('button', { name: 'Adresi değiştir' }).click();
		// regression: a name that leads nowhere took the panel away from its administrator
		await expect(page.getByText('hiçbir adrese yönlenmiyor')).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId('panel-restart')).toHaveCount(0);
		await expectNoOverflow(page);
		await page.getByRole('switch', { name: 'Yine de değiştir' }).click();
		await page.getByRole('button', { name: 'Kaydet…' }).click();
		await confirm.getByRole('button', { name: 'Adresi değiştir' }).click();
		await expect(page.getByTestId('panel-restart')).toContainText(
			/Panel yeniden başlatılıyor, \d sn sonra https:\/\/panel-\w+\.example\.test adresine yönlendirileceksiniz/
		);
		await expectNoOverflow(page);
	}
);

// regression: a panel without a domain could not leave plain http, where its
// session cookie reaches every port of the address
// on one screen only: the stand-in panel never restarts, so the second move would change nothing
// (the page itself is looked at on the phone by the test above)
ownTest(
	'the panel moves to HTTPS without a domain, at the address of the server',
	async ({ own }) => {
		const { page } = own;
		await page.goto('/sites?tab=panel');
		await expect(page.getByLabel('Alan adı', { exact: true })).toHaveValue('');
		await page.getByRole('switch', { name: 'Otomatik HTTPS' }).click();
		// nothing to redirect by name without one
		await expect(page.getByRole('combobox', { name: 'Alan adı yönlendirmesi' })).toHaveCount(0);
		await page.getByRole('button', { name: 'Kaydet…' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Adresi değiştir' }).click();
		await expect(page.getByTestId('panel-restart')).toContainText(
			/Panel yeniden başlatılıyor, \d sn sonra https:\/\/[\d.]+ adresine yönlendirileceksiniz/
		);
		const last = withDb(
			(db) =>
				db
					.prepare(
						"select target, detail from audit_log where action = 'sites.panel_domain' order by id desc limit 1"
					)
					.get() as { target: string; detail: string }
		);
		expect(last.target).toBe('-');
		expect(JSON.parse(last.detail)).toMatchObject({ tls: true });
	}
);

ownTest(
	'certificates: dates and use, reissue, retry and removal of unused ones',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await createStatic(
			page,
			`Certs ${project(t)}`,
			[domain('owned', t), domain('waiting', t), domain('refused', t)].join('\n')
		);
		await rowMenu(siteRow(page, `certs-${project(t)}`), 'Sertifikalar');
		await expect(page).toHaveURL(/tab=certificates/);
		const search = page.getByRole('searchbox', { name: 'Sertifika ara' });
		await expect(search).toHaveValue(`Certs ${project(t)}`);
		const certRow = (slug: string) =>
			page.locator(`[data-testid="cert-row"][data-domain="${domain(slug, t)}"]`);
		await expect(page.getByTestId('cert-row')).toHaveCount(3);
		const owned = certRow('owned');
		await expect(owned).toContainText(/(59|60) gün kaldı/);
		await expect(owned).toContainText('Fake CA');
		await expect(owned).toContainText('tarihinde yenilenir');

		// replace the certificate in use
		await rowMenu(owned, 'Sil ve yeniden oluştur…');
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('eski sertifika geri konur');
		await confirm.getByRole('button', { name: 'Yeniden oluştur' }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(owned).toContainText(/(89|90) gün kaldı/);

		// a domain without a certificate can be tried again; a refusal shows its reason
		await expect(certRow('waiting')).toContainText('Sertifika bekleniyor');
		await rowMenu(certRow('waiting'), 'Yeniden dene');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(certRow('waiting')).toContainText('gün kaldı');
		await rowMenu(certRow('refused'), 'Yeniden dene');
		await expect(job).toContainText('rateLimited');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();

		// unused ones can be deleted, and only those
		await search.fill(domain('old', t));
		await expect(certRow('old')).toContainText('Süresi doldu');
		await expect(certRow('old')).toContainText('Kullanılmıyor');
		await rowMenu(certRow('old'), 'Sil…');
		await page.getByRole('alertdialog').getByRole('button', { name: 'Sertifikayı sil' }).click();
		await expect(page.getByText('1 sertifika silindi')).toBeVisible();
		await expect(certRow('old')).toHaveCount(0);
		await search.fill(domain('gone', t));
		await expect(certRow('gone')).toContainText('Kullanılmıyor');
		await expectNoOverflow(page);
	}
);

ownTest(
	'HTTPS is switched from the list and from the certificates tab',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const create = async (name: string, d: string) => {
			const dialog = await openCreate(page);
			await fill(dialog, { name, domains: d });
			await dialog.getByRole('switch', { name: 'Otomatik HTTPS' }).click();
			await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
			await expect(dialog).toBeHidden();
		};
		const finish = async (text: string, state: string) => {
			const job = page.getByTestId('job-dialog');
			await expect(job).toContainText(text);
			await expect(job).toContainText(state);
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		};
		await create(`Https ${project(t)}`, domain('https', t));
		const plain = siteRow(page, `https-${project(t)}`);
		await expect(plain.getByTestId('site-cert')).toHaveAttribute('data-kind', 'none');

		await rowMenu(plain, "HTTPS'i aç…");
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText(domain('https', t));
		await dialog.getByRole('button', { name: "HTTPS'i aç" }).click();
		await finish('Asking for a new certificate', 'Tamamlandı');
		await expect(plain.getByTestId('site-cert')).not.toHaveAttribute('data-kind', 'none');

		await rowMenu(plain, "HTTPS'i kapat…");
		await page.getByRole('alertdialog').getByRole('button', { name: "HTTPS'i kapat" }).click();
		await expect(page.getByText('HTTPS kapatıldı')).toBeVisible();
		await expect(plain.getByTestId('site-cert')).toHaveAttribute('data-kind', 'none');

		// a refused certificate must not leave the site redirecting to an address that does not open
		await create(`Refused ${project(t)}`, `refused-plain-${project(t)}.example.test`);
		await page.goto('/sites?tab=certificates');
		await page.getByRole('button', { name: 'Sertifika iste…' }).click();
		const request = page.getByRole('dialog');
		await request.getByRole('combobox', { name: 'Site' }).click();
		await page.getByRole('option', { name: `Refused ${project(t)}` }).click();
		await expect(request).toContainText(`refused-plain-${project(t)}`);
		await request.getByRole('button', { name: "HTTPS'i aç" }).click();
		await finish('HTTPS is off again', 'Başarısız');
		await page.goto(`/sites?q=refused-${project(t)}`);
		const refused = siteRow(page, `refused-${project(t)}`);
		await expect(refused.getByTestId('site-cert')).toHaveAttribute('data-kind', 'none');
		await expectNoOverflow(page);
	}
);

ownTest('deploys on a signed git push and stops when turned off', async ({ own }, t) => {
	const { page } = own;
	const id = `hook-${project(t)}`;
	await createStatic(page, `Hook ${project(t)}`, domain('hook', t));
	await page.goto(`/sites/${id}?tab=deploy`);
	await hydrated(page);
	const card = page.getByTestId('autodeploy');
	const toggle = card.getByRole('switch', { name: 'Push gelince dağıt' });
	// no git source yet: nothing to deploy on a push
	await expect(toggle).toBeDisabled();
	await page.getByLabel('Depo adresi').fill('git@github.com:acme/hook.git');
	await page.getByLabel('Dal').fill('main');
	await page.getByRole('button', { name: 'Kaynağı kaydet' }).click();
	await expect(page.getByTestId('deploy-key')).toBeVisible();
	await expect(card).toContainText('Yalnızca main dalına');

	// turning it on says what happens, then shows the address and the secret once
	await toggle.click();
	const confirm = page.getByRole('dialog');
	await expect(confirm).toContainText('yalnızca bir kez gösterilir');
	await confirm.getByRole('button', { name: 'Aç', exact: true }).click();
	const shown = page.getByTestId('autodeploy-secret');
	await expect(shown).toContainText('yalnızca şimdi gösteriliyor');
	const [url, secret] = await shown.locator('code').allTextContents();
	expect(url).toMatch(/\/hooks\/deploy\/[A-Za-z0-9_-]{24}$/);
	expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
	await shown.getByRole('button', { name: 'Kapat', exact: true }).first().click();
	await expect(page.getByTestId('autodeploy-last')).toContainText('Henüz çağrı gelmedi');
	await expect(page.locator('code', { hasText: secret })).toHaveCount(0);
	await expect(page.getByText('application/json').first()).toBeVisible();

	// the push service's call: signed, from no session
	const body = JSON.stringify({ ref: 'refs/heads/main', after: 'c'.repeat(40), commits: [] });
	const hmac = (key: string) => createHmac('sha256', key).update(body).digest('hex');
	const send = (signature: string) =>
		page.request.post(new URL(url).pathname, {
			data: body,
			headers: {
				'content-type': 'application/json',
				'x-github-event': 'push',
				'x-hub-signature-256': `sha256=${signature}`,
				cookie: ''
			}
		});
	expect((await send(hmac('wrong'))).status()).toBe(401);
	const ok = await send(hmac(secret));
	expect(ok.status()).toBe(202);
	expect(await ok.json()).toEqual({ result: 'started' });

	// the deploy ran like one from the button and is listed as started by a push
	await page.goto(`/sites/${id}?tab=releases`);
	const rows = page.getByTestId('release-row');
	await expect
		.poll(async () => {
			await page.reload();
			return rows.first().textContent();
		})
		.toContain('Başarılı');
	await expect(rows.first()).toContainText('Git (push ile)');
	await page.goto(`/sites/${id}?tab=deploy`);
	await expect(page.getByTestId('autodeploy-last')).toContainText('Dağıtım başladı');
	await expect(page.getByTestId('autodeploy-last')).toContainText('cccccc');
	await hydrated(page);

	// turned off: the address stops working
	await card.getByRole('switch', { name: 'Push gelince dağıt' }).click();
	const off = page.getByRole('alertdialog');
	await expect(off).toContainText('Sürümler ve dağıtım geçmişi kalır');
	await off.getByRole('button', { name: 'Otomatik dağıtımı kapat', exact: true }).click();
	await expect(card.getByRole('switch', { name: 'Push gelince dağıt' })).not.toBeChecked();
	expect((await send(hmac(secret))).status()).toBe(401);

	await page.goto(`/sites/${id}?tab=settings`);
	await page.getByRole('button', { name: 'Siteyi sil…' }).click();
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Siteyi sil', exact: true })
		.click();
	await expect(page).toHaveURL(/\/sites$/);
});

ownTest(
	'monitors what the user adds: a site that stops responding is flagged, configured, paused and deleted',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = `watch-${project(t)}`;
		await createStatic(page, `Watch ${project(t)}`, `down-${project(t)}.example.test`);
		// user request: uptime is its own page, and a new site is not monitored on its own
		await page.goto('/uptime');
		await hydrated(page);
		await expect(page).toHaveTitle(/İzleme/);
		await expect(page.getByRole('heading', { level: 1, name: 'İzleme' })).toBeVisible();
		const named = (name: string) => page.getByTestId('uptime-row').filter({ hasText: name });
		await expect(named(`Watch ${project(t)}`)).toHaveCount(0);

		await page.getByRole('button', { name: 'İzleme ekle…' }).click();
		const add = page.getByRole('dialog');
		await add.getByRole('combobox', { name: 'Site' }).click();
		await page.getByRole('option', { name: `Watch ${project(t)}` }).click();
		await expect(add.getByLabel('Adres')).toHaveAttribute(
			'placeholder',
			`https://down-${project(t)}.example.test/`
		);
		await add.getByRole('button', { name: 'İzleme ekle', exact: true }).click();
		await expect(add).toBeHidden();
		await expect(page.getByText(`Watch ${project(t)} izlenmeye başladı`)).toBeVisible();
		const row = named(`Watch ${project(t)}`);
		await expect(row).toContainText(`https://down-${project(t)}.example.test/`);
		await expect(row.getByTestId('uptime-state')).toHaveAttribute('data-state', 'unknown');
		await expectNoOverflow(page);

		// one failure is not an outage; the second one is
		await rowMenu(row, 'Şimdi dene');
		await expect(page.getByText(`Watch ${project(t)} yanıt vermedi: HTTP 503`)).toBeVisible();
		await expect(row.getByTestId('uptime-state')).toHaveAttribute('data-state', 'unknown');
		await rowMenu(row, 'Şimdi dene');
		await expect(row.getByTestId('uptime-state')).toHaveAttribute('data-state', 'down');
		await expect(row).toContainText('Yanıt vermiyor');
		await page.goto(`/sites?q=${id}`);
		await expect(siteRow(page, id).getByTestId('site-down')).toContainText('Yanıt vermiyor');

		// the address stays on the site's own domains; a 503 can be what the site should answer
		await page.goto('/uptime');
		await hydrated(page);
		await rowMenu(row, 'Ayarla…');
		const edit = page.getByRole('dialog');
		await edit.getByLabel('Adres').fill('https://evil.example.test/');
		await edit.getByRole('button', { name: 'Kaydet' }).click();
		await expect(edit).toContainText('alan adlarından biriyle başlamalı');
		await edit.getByLabel('Adres').fill(`https://down-${project(t)}.example.test/health`);
		await edit.getByLabel('Beklenen durum kodu').fill('503');
		// user request: hours up to a day are offered as well
		await edit.getByRole('combobox', { name: 'Sıklık' }).click();
		await page.getByRole('option', { name: '4 saatte bir', exact: true }).click();
		await expect(edit).toContainText('bir kesintinin bildirimi 8 saat kadar gecikebilir');
		// user request: how many failures in a row make an outage is set per monitor
		await edit.getByRole('combobox', { name: 'Yanıt vermiyor sayılması için' }).click();
		await page.getByRole('option', { name: 'Art arda 3 başarısız deneme' }).click();
		await expect(edit).toContainText('3 deneme art arda başarısız olunca');
		await expect(edit).toContainText('bir kesintinin bildirimi 12 saat kadar gecikebilir');
		await edit.getByRole('button', { name: 'Kaydet' }).click();
		await expect(edit).toBeHidden();
		await rowMenu(row, 'Ayarla…');
		await expect(edit.getByRole('combobox', { name: 'Sıklık' })).toHaveText('4 saatte bir');
		await expect(edit.getByRole('combobox', { name: 'Yanıt vermiyor sayılması için' })).toHaveText(
			'Art arda 3 başarısız deneme'
		);
		await edit.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(edit).toBeHidden();
		await rowMenu(row, 'Şimdi dene');
		await expect(row.getByTestId('uptime-state')).toHaveAttribute('data-state', 'up');
		await expect(row).toContainText('/health');

		// the history: uptime of the period and the response time chart
		await rowMenu(row, 'Geçmişi göster…');
		const history = page.getByTestId('uptime-history');
		await expect(history).toContainText('24 saat: %');
		await expect(history.getByRole('img', { name: 'Yanıt süresi grafiği' })).toBeVisible();
		await expect(history.getByRole('img', { name: 'Başarılı denemeler grafiği' })).toBeVisible();
		// regression: the window went empty at every change of the range and jumped
		const asked = page.waitForRequest(/api\/uptime\/.*range=7d/);
		await page.route(/api\/uptime\/.*range=/, async (route) => {
			await new Promise((r) => setTimeout(r, 400));
			await route.continue();
		});
		await expectSteady(history, async () => {
			await history.getByRole('radio', { name: '7 gün', exact: true }).click();
			await asked;
			// the old charts stay until the new ones are there
			await expect(history.getByRole('img', { name: 'Yanıt süresi grafiği' })).toBeVisible();
			await expect(history).toContainText('7 gün: %');
		});
		await history.getByRole('button', { name: 'Kapat', exact: true }).first().click();

		await rowMenu(row, 'İzlemeyi durdur');
		await expect(row.getByTestId('uptime-state')).toHaveAttribute('data-state', 'off');
		await expectNoOverflow(page);

		// any public address can be monitored too, under a name of its own
		const ping = `Durum ${project(t)}`;
		await page.getByRole('button', { name: 'İzleme ekle…' }).click();
		await add.getByRole('combobox', { name: 'İzlenecek' }).click();
		await page.getByRole('option', { name: 'Adres' }).click();
		await expect(add.getByRole('combobox', { name: 'Site' })).toHaveCount(0);
		await add.getByLabel('Ad', { exact: true }).fill(ping);
		await add.getByLabel('Adres').fill('ftp://status.example.test/');
		await add.getByRole('button', { name: 'İzleme ekle', exact: true }).click();
		await expect(add).toContainText('Geçerli bir http ya da https adresi girin.');
		await add.getByLabel('Adres').fill('https://status.example.test/ping');
		await add.getByRole('button', { name: 'İzleme ekle', exact: true }).click();
		await expect(add).toBeHidden();
		await expect(named(ping)).toContainText('Adres');
		await rowMenu(named(ping), 'Şimdi dene');
		await expect(named(ping).getByTestId('uptime-state')).toHaveAttribute('data-state', 'up');
		await expect(page.getByText(`${ping} yanıt verdi`)).toBeVisible();

		// deleting a monitor leaves the site alone
		for (const name of [ping, `Watch ${project(t)}`]) {
			await rowMenu(named(name), 'İzlemeyi sil…');
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: 'İzlemeyi sil', exact: true })
				.click();
			await expect(named(name)).toHaveCount(0);
		}

		await page.goto(`/sites?q=${id}`);
		await rowMenu(siteRow(page, id), 'Siteyi sil…');
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Siteyi sil', exact: true })
			.click();
		await expect(siteRow(page, id)).toHaveCount(0);
	}
);

ownTest(
	'access and redirects: rules are checked, saved and shown on every kind of site',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = `rules-${project(t)}`;
		const bare = domain('rules', t);
		await createStatic(page, `Rules ${project(t)}`, bare);
		await page.goto(`/sites/${id}?tab=access`);
		await hydrated(page);
		await expect(page).toHaveTitle(/Erişim ve yönlendirme/);
		// user request: an icon right of the tabs opens the site in a new tab
		const visit = page.getByTestId('site-visit');
		await expect(visit).toHaveAttribute(
			'href',
			new RegExp(`^https?://${bare.replace(/\./g, '\\.')}$`)
		);
		await expect(visit).toHaveAttribute('target', '_blank');

		// a www redirect needs both names; a broken line is named and nothing is saved
		await page.getByRole('button', { name: 'Düzenle…' }).first().click();
		let dialog = page.getByRole('dialog');
		await dialog.getByRole('combobox', { name: 'Alan adı yönlendirmesi' }).click();
		// user request: short options that fit the field, the full effect under it
		await page.getByRole('option', { name: 'root → www', exact: true }).click();
		await expect(dialog.getByText('adresine gelen ziyaretçi www.')).toBeVisible();
		await dialog.getByLabel('Özel yönlendirmeler').fill('/old /new\n/x {env.APP_KEY}');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('hem çıplak ad hem de www');
		await dialog.getByRole('combobox', { name: 'Alan adı yönlendirmesi' }).click();
		await page.getByRole('option', { name: 'Yönlendirme yok', exact: true }).click();
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('Satır 2: hedef');
		// user request: plain HTTP goes to HTTPS unless it is switched off
		const toHttps = dialog.getByRole('switch', { name: "HTTP'yi HTTPS'e yönlendir" });
		await expect(toHttps).toBeChecked();
		await toHttps.click();
		await dialog
			.getByLabel('Özel yönlendirmeler')
			.fill('# moved\n/old /new\n/blog/* https://blog.example.com 302');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByText('Yönlendirmeler kaydedildi')).toBeVisible();
		await expect(page.getByText('2 özel yönlendirme')).toBeVisible();
		await expect(page.getByText(/HTTP → HTTPS/)).toHaveCount(0);

		// a path can lead to another server; a slash at the end of the target is kept as it was typed
		await page.getByRole('button', { name: 'Düzenle…' }).nth(1).click();
		dialog = page.getByRole('dialog');
		await dialog.getByLabel('Yollar').fill('/api 127.0.0.1:4000/\n/x app:no-such-app');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('Satır 2: bu adda bir uygulama yok');
		await dialog.getByLabel('Yollar').fill('/api 127.0.0.1:4000/');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByText('1 yol başka bir sunucuya gidiyor')).toBeVisible();
		await page.getByRole('button', { name: 'Düzenle…' }).nth(1).click();
		await expect(page.getByRole('dialog').getByLabel('Yollar')).toHaveValue('/api 127.0.0.1:4000/');
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();

		// headers that the server owns are refused
		await page.getByRole('button', { name: 'Düzenle…' }).nth(2).click();
		dialog = page.getByRole('dialog');
		await dialog.getByLabel('Başlıklar').fill('Content-Length: 1');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('Satır 1: bu başlığı sunucu kendisi yönetir');
		await dialog.getByLabel('Başlıklar').fill('X-Frame-Options: DENY');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByText('1 başlık her yanıta eklenir')).toBeVisible();

		// password protection: the password is never shown again, removing it asks first
		await page.getByRole('button', { name: 'Parola koy…' }).click();
		dialog = page.getByRole('dialog');
		await dialog.getByRole('textbox', { name: 'Kullanıcı adı' }).fill('bob');
		await dialog.getByLabel('Parola', { exact: true }).fill('short');
		await dialog.getByRole('button', { name: 'Parolayı kaydet' }).click();
		await expect(dialog).toContainText('8-128 karakter');
		await dialog.getByLabel('Parola', { exact: true }).fill('a long password');
		await dialog.getByRole('button', { name: 'Parolayı kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByTestId('site-auth')).toContainText('Açık: bob');
		await page.getByRole('button', { name: 'Korumayı kaldır' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText(bare);
		await confirm.getByRole('button', { name: 'Korumayı kaldır' }).click();
		await expect(page.getByTestId('site-auth')).toContainText('Kapalı');

		// the allowlist takes addresses and networks only
		await page.getByRole('button', { name: 'Düzenle…' }).nth(3).click();
		dialog = page.getByRole('dialog');
		await dialog.getByLabel('İzinli adresler').fill('203.0.113.7\nexample.com');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('Satır 2: geçerli bir IP adresi');
		await dialog.getByLabel('İzinli adresler').fill('203.0.113.7\n10.0.0.0/8');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByText('Yalnız 2 adres ya da ağdan açılır')).toBeVisible();

		// the maintenance page is a service-affecting switch: it asks, names the site, then turns on
		const maintenance = page.getByTestId('site-maintenance').getByRole('switch');
		await maintenance.click();
		const on = page.getByRole('alertdialog');
		await expect(on).toContainText(bare);
		await on.getByRole('button', { name: 'Bakım sayfasını aç' }).click();
		await expect(maintenance).toBeChecked();
		await page.getByRole('button', { name: 'Düzenle…' }).nth(4).click();
		dialog = page.getByRole('dialog');
		await dialog.getByLabel('Bakım metni').fill('Back at five.');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByText('Back at five.')).toBeVisible();

		// everything is still there after a reload, and the password hash is not in the page
		await page.reload();
		await hydrated(page);
		await expect(page.getByText('2 özel yönlendirme')).toBeVisible();
		await expect(maintenance).toBeChecked();
		expect(await page.content()).not.toContain('argon2');
		await maintenance.click();
		await page.getByRole('dialog').getByRole('button', { name: 'Bakım sayfasını kapat' }).click();
		await expect(maintenance).not.toBeChecked();
		await expectNoOverflow(page);

		// a proxy site has no deploys but the same access tab
		const proxy = `rules-proxy-${project(t)}`;
		const create = await openCreate(page);
		await fill(create, {
			name: `Rules proxy ${project(t)}`,
			domains: domain('rules-proxy', t),
			kind: 'Proxy',
			upstream: '127.0.0.1:9'
		});
		await create.getByRole('button', { name: 'Siteyi oluştur' }).click();
		await expect(create).toBeHidden();
		await siteRow(page, proxy)
			.getByRole('link', { name: `Rules proxy ${project(t)}`, exact: true })
			.click();
		await expect(page).toHaveURL(new RegExp(`/sites/${proxy}$`));
		await expect(page.getByRole('tab')).toHaveText([
			'Erişim ve yönlendirme',
			'Koruma',
			'Önbellek',
			'Erişim günlüğü',
			'Ayarlar'
		]);
		await expect(page.getByTestId('site-auth')).toContainText('Kapalı');
	}
);

ownTest(
	'an uploaded certificate is checked, used by its site and can be removed',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const name = domain('own-cert', t);
		const { cert, key } = selfSigned(name);
		await createStatic(page, `Own cert ${project(t)}`, name);
		await page.goto('/sites?tab=certificates');
		await hydrated(page);
		await page.getByRole('button', { name: 'Kendi sertifikanızı yükleyin…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Sertifika (PEM)').fill(cert);
		await dialog.getByLabel('Özel anahtar (PEM)').fill(selfSigned(name).key);
		await dialog.getByRole('button', { name: 'Sertifikayı yükle' }).click();
		await expect(dialog).toContainText('Bu anahtar bu sertifikanın değil.');
		await dialog.getByLabel('Özel anahtar (PEM)').fill(key);
		await dialog.getByRole('button', { name: 'Sertifikayı yükle' }).click();
		await expect(dialog).toBeHidden();
		const row = page.locator(`[data-testid="cert-row"][data-domain="${name}"]`);
		await expect(row).toContainText('Yüklediğiniz sertifika');
		await expect(row).toContainText('panel yenilemez');
		await expect(row).not.toContainText('Kullanılmıyor');
		expect(await page.content()).not.toContain('PRIVATE KEY');
		await expectNoOverflow(page);

		await rowMenu(row, 'Sil…');
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('otomatik sertifikaya geçer');
		await confirm.getByRole('button', { name: 'Sertifikayı sil' }).click();
		await expect(row).toContainText('Sertifika bekleniyor');
	}
);

/** A throw-away certificate authority, and a certificate that is none. */
function testAuthority(): { ca: string; leaf: string } {
	const dir = mkdtempSync(join(tmpdir(), 'atc-e2e-ca-'));
	const openssl = (...args: string[]) =>
		execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
	const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
	try {
		openssl(
			...['req', '-x509', ...EC, '-days', '400', '-subj', '/CN=origin-pull.e2e.test'],
			...['-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'ca.crt']
		);
		openssl(
			...['req', '-x509', ...EC, '-days', '30', '-subj', '/CN=client', '-CA', 'ca.crt'],
			...['-CAkey', 'ca.key', '-addext', 'basicConstraints=critical,CA:FALSE'],
			...['-keyout', 'leaf.key', '-out', 'leaf.crt']
		);
		return {
			ca: readFileSync(join(dir, 'ca.crt'), 'utf8'),
			leaf: readFileSync(join(dir, 'leaf.crt'), 'utf8')
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

ownTest(
	'the front proxy tab says when Cloudflare is believed, asks for its certificate and keeps own proxies',
	async ({ own }, t) => {
		ownTest.skip(t.project.name === 'phone', 'one setting for the whole panel');
		const { page } = own;
		const stored = () =>
			withDb(
				(db) =>
					JSON.parse(
						(
							db.prepare("select value from setting where key = 'trusted_proxies'").get() as
								{ value: string } | undefined
						)?.value ?? '{}'
					) as { cloudflare?: unknown; ranges?: string[]; clientCa?: string }
			);
		await page.goto('/sites?tab=proxy');
		await hydrated(page);
		const cloudflare = page.getByTestId('proxy-cloudflare');
		const unproven = page.getByTestId('proxy-unproven');
		const dialog = page.getByRole('dialog');
		const choose = async (mode: string) => {
			await cloudflare.getByRole('button', { name: 'Değiştir…' }).click();
			await dialog.getByRole('combobox').click();
			await page.getByRole('option', { name: mode, exact: true }).click();
			await dialog.getByRole('button', { name: 'Kaydet' }).click();
			await expect(dialog).toBeHidden();
		};
		// regression: Cloudflare was believed on every server from the start,
		// behind Cloudflare or not
		await expect(cloudflare).toContainText("Cloudflare'e güvenilmiyor");
		await expect(cloudflare).toContainText(
			'Otomatik: panelin ve sitelerin alan adlarından hiçbiri'
		);
		await expect(unproven).toHaveCount(0);

		// believed always: the page says what that rests on and how to close it
		await choose('Her zaman');
		await expect(cloudflare).toContainText("Cloudflare'e güveniliyor");
		await expect(unproven).toContainText('Authenticated Origin Pulls');
		expect(stored().cloudflare).toBe(true);

		// the certificate Cloudflare has to show: only an authority is taken
		const cert = page.getByTestId('proxy-client-ca');
		const { ca, leaf } = testAuthority();
		await expect(cert).toContainText('Sertifika istenmiyor');
		await cert.getByRole('button', { name: 'Zorunlu kıl…' }).click();
		const submit = dialog.getByRole('button', { name: 'Zorunlu kıl', exact: true });
		await dialog.getByRole('textbox').fill('not a certificate');
		await submit.click();
		await expect(dialog).toContainText('Sertifika bulunamadı');
		await dialog.getByRole('textbox').fill(leaf);
		await submit.click();
		await expect(dialog).toContainText('Bu bir yetkili sertifikası değil');
		await dialog.getByRole('textbox').fill(ca);
		await submit.click();
		await expect(dialog).toBeHidden();
		await expect(cert).toContainText('Sertifika zorunlu');
		await expect(cert).toContainText('origin-pull.e2e.test');
		await expect(unproven).toHaveCount(0);
		expect(stored().clientCa).toContain('-----BEGIN CERTIFICATE-----');

		await page.getByTestId('proxy-ranges').getByRole('button', { name: 'Düzenle…' }).click();
		await dialog.getByRole('textbox').fill('0.0.0.0/0');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('Bu kadar geniş bir ağa güvenilemez');
		await dialog.getByRole('textbox').fill('203.0.113.7');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		// regression: the row said a site's allow list sentence ("opens only from 1 address")
		await expect(page.getByText('Yalnız 1 adres')).toHaveCount(0);
		await expect(
			page.getByText('1 adres ya da ağın bildirdiği ziyaretçi adresine güveniliyor')
		).toBeVisible();
		// regression: saving the other proxies wrote Cloudflare's setting anew; what was chosen stays
		expect(stored()).toMatchObject({ cloudflare: true, ranges: ['203.0.113.7'] });
		expect(stored().clientCa).toContain('-----BEGIN CERTIFICATE-----');

		// and back: no certificate asked, nobody believed
		await cert.getByRole('button', { name: 'Kaldır…' }).click();
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Kaldır', exact: true })
			.click();
		await expect(cert).toContainText('Sertifika istenmiyor');
		await expect(unproven).toBeVisible();
		await choose('Hiçbir zaman');
		await expect(cloudflare).toContainText("Cloudflare'e güvenilmiyor");
		await expect(unproven).toHaveCount(0);
		await page.getByTestId('proxy-ranges').getByRole('button', { name: 'Düzenle…' }).click();
		await dialog.getByRole('textbox').fill('');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await choose('Otomatik');
		await expect(cloudflare).toContainText('Otomatik');
		expect(stored()).toEqual({ cloudflare: 'auto', ranges: [] });
		expect(auditActions()).toEqual(
			expect.arrayContaining([
				'sites.proxy_cloudflare',
				'sites.proxy_client_ca',
				'sites.proxy_client_ca_remove',
				'sites.proxy_ranges'
			])
		);
	}
);

// regression: no place to give the certificate authorities an address, and request headers
// with `_` or `.` in their names never reached an app
ownTest(
	'the front proxy tab keeps the certificate e-mail and the header names the apps expect',
	async ({ own }, t) => {
		ownTest.skip(t.project.name === 'phone', 'one setting for the whole panel');
		const { page } = own;
		const stored = () =>
			withDb(
				(db) =>
					JSON.parse(
						(
							db.prepare("select value from setting where key = 'caddy_options'").get() as
								{ value: string } | undefined
						)?.value ?? '{}'
					) as { email?: string; headers?: string[] }
			);
		await page.goto('/sites?tab=proxy');
		await hydrated(page);
		const dialog = page.getByRole('dialog');
		const save = async () => {
			await dialog.getByRole('button', { name: 'Kaydet' }).click();
		};

		const mail = page.getByTestId('caddy-email');
		await expect(mail).toContainText('Ayarlı değil');
		await mail.getByRole('button', { name: 'Düzenle…' }).click();
		await dialog.getByLabel('E-posta adresi').fill('admin@example.org');
		await save();
		await expect(dialog).toBeHidden();
		await expect(mail).toContainText('admin@example.org');
		expect(stored().email).toBe('admin@example.org');

		const names = page.getByTestId('caddy-headers');
		await expect(names).toContainText('Liste boş');
		await names.getByRole('button', { name: 'Düzenle…' }).click();
		// a name that needs no entry is said so, and the dialog keeps what was typed
		await dialog.getByLabel('Başlık adları').fill('x-api-key');
		await save();
		await expect(dialog).toContainText('listeye yazmanız gerekmez');
		await dialog.getByLabel('Başlık adları').fill('X_Api_Key\nx.trace.id');
		await save();
		await expect(dialog).toBeHidden();
		await expect(names).toContainText('x_api_key, x.trace.id');
		expect(stored().headers).toEqual(['x_api_key', 'x.trace.id']);

		// as it was, for the other tests
		await mail.getByRole('button', { name: 'Düzenle…' }).click();
		await dialog.getByLabel('E-posta adresi').fill('');
		await save();
		await expect(dialog).toBeHidden();
		await names.getByRole('button', { name: 'Düzenle…' }).click();
		await dialog.getByLabel('Başlık adları').fill('');
		await save();
		await expect(dialog).toBeHidden();
		expect(stored()).toEqual({ headers: [] });
	}
);

// regression: Caddy hashed every password a visitor of a site sent, itself and without a
// limit. It asks the panel now; nobody else gets an answer there, and the answer carries nothing of
// the panel to the visitor of the site.
test('the password of a site is checked for Caddy alone, and locks after its tries', async ({
	playwright,
	baseURL
}, t) => {
	const api = await playwright.request.newContext({ baseURL });
	const key = siteRuleKey(Buffer.alloc(32, 42).toString('base64'));
	const hash = await argon2.hash('a long password', {
		type: argon2.argon2id,
		memoryCost: 19_456,
		timeCost: 2,
		parallelism: 1
	});
	// each project its own site: the tries of an address are counted by site
	const site = `probe-${t.project.name}`;
	const rule = signSiteRule({ site, user: 'bob', hash }, key);
	const basic = (password: string) => `Basic ${Buffer.from(`bob:${password}`).toString('base64')}`;
	const ask = (headers: Record<string, string>) =>
		api.get('/api/site-auth?next=/somewhere', { headers, maxRedirects: 0 });

	// no rule, or one the panel did not sign: nothing here, not even a hint that it exists
	const unsigned: Record<string, string>[] = [
		{},
		{ authorization: basic('a long password') },
		{ [SITE_RULE_HEADER]: 'a.b' }
	];
	for (const headers of unsigned) expect((await ask(headers)).status()).toBe(404);

	const none = await ask({ [SITE_RULE_HEADER]: rule });
	expect(none.status()).toBe(401);
	expect(none.headers()['www-authenticate']).toBe('Basic realm="restricted", charset="UTF-8"');
	// what goes on to the visitor of a site: no cookie and no page rules of the panel
	expect(none.headers()['set-cookie']).toBeUndefined();
	expect(none.headers()['content-security-policy']).toBeUndefined();

	const ok = await ask({ [SITE_RULE_HEADER]: rule, authorization: basic('a long password') });
	expect(ok.status()).toBe(200);
	expect(ok.headers()['set-cookie']).toBeUndefined();

	let last = none;
	for (let i = 0; i < 10; i++)
		last = await ask({ [SITE_RULE_HEADER]: rule, authorization: basic(`guess ${i}`) });
	expect(last.status()).toBe(429);
	expect(Number(last.headers()['retry-after'])).toBeGreaterThan(800);
	// locked: the right password is refused unseen as well
	expect(
		(await ask({ [SITE_RULE_HEADER]: rule, authorization: basic('a long password') })).status()
	).toBe(429);
	expect(auditActions()).toContain('sites.password.fail');
	await api.dispose();
});
