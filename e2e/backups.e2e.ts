import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { connectionCode } from '../src/lib/depot';
import { auditActions, withDb } from './auth';
import {
	fillTwice,
	expect,
	ownTest,
	whenStill,
	expectNoOverflow,
	isPhone,
	project
} from './fixtures';

// The Backups page runs on the in-process fake restic (ATC_E2E_FAKE_STATS=1) that every test file and
// both Playwright projects share: not installed at first, a repository that remembers its password,
// instant jobs. The flows change that state, so they run on the desktop project only, in file
// order; the phone project checks layout on all four tabs.

const PASSWORD = 'e2e-restic-password-1';
const DB_ID = 'bk-desktop';

async function finishJob(page: Page, expected: string): Promise<void> {
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText(expected);
	// a container made anew is watched for three seconds before it counts as up
	await expect(job).toContainText('Tamamlandı', { timeout: 20_000 });
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(job).toHaveCount(0);
}

/** In the open dialog: the field is read-only, the disk comes first, then a folder on it. */
async function pickFolder(page: Page, name: string): Promise<void> {
	const field = page.getByLabel('Disk ve klasör');
	await expect(field).toHaveValue('');
	await expect(field).toHaveAttribute('readonly', '');
	await field.click();
	const picker = page.getByRole('dialog', { name: 'Hedef klasör seç' });
	await picker.getByRole('button', { name: /^Bu sunucu/ }).click();
	await picker.getByRole('button', { name, exact: true }).click();
	await picker.getByRole('button', { name: 'Bu klasörü seç' }).click();
	await expect(picker).toBeHidden();
	await expect(field).toHaveValue(`/${name}`);
}

async function connectLocal(page: Page, password: string): Promise<void> {
	await page.getByRole('button', { name: 'Depo ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await pickFolder(page, 'srv');
	await fillTwice(dialog, 'Depo parolası', password);
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
}

async function repoMenu(page: Page, name: string, item: string): Promise<void> {
	await page.getByRole('button', { name: `${name} işlemleri` }).click();
	await page.getByRole('menuitem', { name: item }).click();
}

// One after another: they share one stand-in of the server (or one row of the database), and a later
// test starts from what the one before it left.
ownTest.describe.configure({ mode: 'serial' });

ownTest('the backups page open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/backups');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
});

ownTest('installs restic through a confirm and a job', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/backups');
	await expect(page.locator('h1')).toHaveText('Yedekler');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.getByTestId('restic-missing')).toContainText('restic kurulu değil');
	await expectNoOverflow(page);

	await page.getByRole('button', { name: "restic'i kur…" }).click();
	const confirm = page.getByRole('dialog');
	await expect(confirm).toContainText('Çalışan servisler etkilenmez');
	await confirm.getByRole('button', { name: "restic'i kur", exact: true }).click();
	await finishJob(page, 'restic 0.20.0 installed');
	await expect(page.getByTestId('restic-missing')).toHaveCount(0);
	expect(auditActions()).toContain('backups.install');

	// the server's own repository comes with it and cannot be disconnected
	await expect(page.getByTestId('no-repo')).toHaveCount(0);
	await page.goto('/backups?tab=repository');
	const own1 = page.getByTestId('repo-row');
	await expect(own1).toContainText('/var/backups/atc-restic');
	await expect(own1).toContainText('Varsayılan');
	await page.getByRole('button', { name: 'Sunucu deposu işlemleri' }).click();
	await expect(page.getByRole('menuitem', { name: 'Bağlantıyı test et' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Bağlantıyı kaldır…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
});

ownTest('connects, removes and re-opens a repository', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/backups?tab=repository');
	await expect(page.getByTestId('repo-row')).toHaveCount(1);

	await page.getByRole('button', { name: 'Depo ekle…' }).click();
	const dialog = page.getByRole('dialog');
	// only a folder on a disk the server has; other disks are added on the Server page
	await expect(dialog.getByRole('combobox', { name: 'Nerede' })).toContainText(
		'Bir diskteki klasör'
	);
	await expect(dialog.getByRole('button', { name: 'Uzak disk ekle…' })).toBeVisible();
	await pickFolder(page, 'srv');

	// the password is optional: empty shows the unencrypted warning, a generated one (32 chars)
	// comes with the red "save it now" warning and a copy button
	await expect(dialog).toContainText('Parolasız depo');
	expect(
		await dialog.getByLabel('Depo parolası', { exact: true }).getAttribute('required')
	).toBeNull();
	await dialog.getByRole('button', { name: 'Üret' }).click();
	await expect(dialog).toContainText('Bu parola olmadan yedekler açılamaz');
	expect(await dialog.getByLabel('Depo parolası', { exact: true }).inputValue()).toHaveLength(32);
	await expect(
		dialog.getByRole('button', { name: 'Depo parolası değerini kopyala' })
	).toBeVisible();

	await fillTwice(dialog, 'Depo parolası', 'short');
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
	await expect(
		dialog.getByText('Parolayı boş bırakın ya da en az 8 karakter girin.')
	).toBeVisible();
	await expect(dialog.getByLabel('Disk ve klasör')).toHaveValue('/srv');

	await fillTwice(dialog, 'Depo parolası', PASSWORD);
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
	await expect(page.getByText('Yeni depo oluşturuldu')).toBeVisible();
	const card = page.locator('[data-testid="repo-row"][data-name="srv"]');
	await expect(card).toContainText('/srv');
	await expect(card).not.toContainText(PASSWORD);

	await repoMenu(page, 'srv', 'Bağlantıyı test et');
	await expect(page.getByText('srv açıldı, bağlantı çalışıyor')).toBeVisible();
	// regression: the locks a killed restic left could only be removed in a shell
	await repoMenu(page, 'srv', 'Bayat kilitleri kaldır');
	await expect(page.getByText('srv: bayat kilitler kaldırıldı')).toBeVisible();
	// regression: what a check suggests can be done here, without a shell
	await repoMenu(page, 'srv', 'Depoyu onar…');
	const repair = page.getByRole('dialog');
	await expect(repair).toContainText('srv onarılsın mı?');
	await expect(repair.getByLabel('Yapılacak işlem')).toContainText('Dizini yeniden oluştur');
	await repair.getByRole('button', { name: 'Onarımı başlat' }).click();
	const repaired = page.getByRole('dialog').filter({ hasText: 'Depo onarımı' });
	await expect(repaired).toContainText('check the repository again');
	await repaired.getByRole('button', { name: 'Kapat', exact: true }).first().click();
	// regression: the kind chosen last time was still chosen in the next window, also
	// the one that gives every snapshot a new id
	await repoMenu(page, 'srv', 'Depoyu onar…');
	await repair.getByLabel('Yapılacak işlem').click();
	await page.getByRole('option').nth(2).click();
	await expect(repair.getByLabel('Yapılacak işlem')).not.toContainText('Dizini yeniden oluştur');
	await page.keyboard.press('Escape');
	await expect(repair).toBeHidden();
	await repoMenu(page, 'srv', 'Depoyu onar…');
	await expect(repair.getByLabel('Yapılacak işlem')).toContainText('Dizini yeniden oluştur');
	await page.keyboard.press('Escape');

	await repoMenu(page, 'srv', 'Bağlantıyı kaldır…');
	const remove = page.getByRole('alertdialog');
	await expect(remove).toContainText('Depodaki anlık görüntüler silinmez');
	await expect(remove).toContainText('/srv');
	await remove.getByRole('button', { name: 'Bağlantıyı kaldır' }).click();
	await expect(page.getByText('Depo bağlantısı kaldırıldı')).toBeVisible();
	await expect(card).toHaveCount(0);

	// the repository now exists with PASSWORD: another one is rejected inline, the right one opens it
	await connectLocal(page, 'another-password-2');
	const wrong = page.getByRole('dialog');
	await expect(
		wrong.getByText('Parola yanlış veya bu depoyu açan bir anahtar bulunamadı.').first()
	).toBeVisible();
	await expect(wrong.getByLabel('Depo parolası', { exact: true })).toHaveValue(
		'another-password-2'
	);
	await fillTwice(wrong, 'Depo parolası', PASSWORD);
	await wrong.getByRole('button', { name: 'Depoyu ekle' }).click();
	await expect(page.getByText('Var olan depo açıldı')).toBeVisible();
	await expect(card).toContainText('/srv');
	// what follows uses the server's own repository
	await repoMenu(page, 'srv', 'Bağlantıyı kaldır…');
	await remove.getByRole('button', { name: 'Bağlantıyı kaldır' }).click();
	await expect(card).toHaveCount(0);
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'backups.repo.connect',
			'backups.repo.test',
			'backups.repo.unlock',
			'backups.repo.repair.index',
			'backups.repo.remove'
		])
	);
});

ownTest('connects with the code another panel gave out', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	const name = `kod-${project(t)}`;
	await page.goto('/backups?tab=repository');
	await page.getByRole('button', { name: 'Depo ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('combobox', { name: 'Nerede' }).click();
	await page.getByRole('option', { name: 'Bağlantı kodu (başka bir panelden)' }).click();
	// the code brings the passwords with it
	await expect(dialog.getByLabel('Depo parolası')).toHaveCount(0);
	const code = connectionCode({
		url: `https://${name}.example.com/ofis/`,
		user: 'ofis',
		secret: 'gizli-hesap',
		password: PASSWORD
	});
	await dialog.getByLabel('Bağlantı kodu').fill(code.slice(0, -9));
	await dialog.getByLabel('Depo adı').fill(name);
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
	await expect(dialog).toContainText('Kod okunamadı');
	await dialog.getByLabel('Bağlantı kodu').fill(code);
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
	const row = page.locator(`[data-testid="repo-row"][data-name="${name}"]`);
	await expect(row).toContainText('Silinemez');
	await expect(row).toContainText(`https://${name}.example.com/ofis`);
	await expect(row).not.toContainText('gizli-hesap');
	await repoMenu(page, name, 'Bağlantıyı kaldır…');
	await page.getByRole('alertdialog').getByRole('button', { name: 'Bağlantıyı kaldır' }).click();
	await expect(row).toHaveCount(0);
});

ownTest('backs up to a server that refuses to delete', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	const name = `depo-${project(t)}`;
	await page.goto('/backups?tab=repository');
	await page.getByRole('button', { name: 'Depo ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('combobox', { name: 'Nerede' }).click();
	await page.getByRole('option', { name: 'Yedek sunucusu (silinemeyen depo)' }).click();
	await expect(dialog.getByLabel('Disk ve klasör')).toHaveCount(0);
	await dialog.getByLabel('Yedek sunucusunun adresi').fill('yanlis');
	await dialog.getByLabel('Kullanıcı adı').fill('web1');
	await dialog.getByLabel('Kullanıcı parolası').fill('gizli-parola');
	await dialog.getByLabel('Depo adı').fill(name);
	await fillTwice(dialog, 'Depo parolası', PASSWORD);
	await expectNoOverflow(page);
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
	await expect(dialog.getByText('https:// ile başlayan bir adres girin')).toBeVisible();
	await dialog.getByLabel('Yedek sunucusunun adresi').fill(`https://${name}.example.com`);
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
	const row = page.locator(`[data-testid="repo-row"][data-name="${name}"]`);
	await expect(row).toContainText('Silinemez');
	await expect(row).toContainText(`https://${name}.example.com/web1`);
	await expect(row).not.toContainText('gizli-parola');
	await page.getByRole('button', { name: `${name} işlemleri` }).click();
	await expect(page.getByRole('menuitem', { name: 'Depoyu doğrula…' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Depoyu onar…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await page.goto('/backups?tab=snapshots');
	await page.getByRole('radio', { name, exact: true }).click();
	await expect(page.getByTestId('snapshots-undeletable')).toBeVisible();
	await page.goto('/backups?tab=repository');
	await repoMenu(page, name, 'Bağlantıyı kaldır…');
	const remove = page.getByRole('alertdialog');
	await remove.getByRole('button', { name: 'Bağlantıyı kaldır' }).click();
	await expect(row).toHaveCount(0);
});

ownTest('names what is in no backup and puts it into the plan', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	const name = 'e2e-gap';
	const now = new Date().toISOString();
	const planWas = withDb((db) =>
		db.prepare("select value from setting where key = 'backup_plan'").get()
	) as { value: string } | undefined;
	withDb((db) =>
		db
			.prepare('insert into stack (name, dir, created_at, updated_at) values (?, ?, ?, ?)')
			.run(name, `/srv/stacks/${name}`, now, now)
	);
	try {
		await page.goto('/backups?tab=plan');
		await page.getByRole('switch', { name: 'Docker verileri' }).click();
		await expect(page.getByRole('switch', { name: 'Docker verileri' })).not.toBeChecked();

		await page.getByRole('tab', { name: 'Yedekte olmayanlar' }).click();
		const row = page.locator('[data-testid=gap-row][data-gap="off:includeDocker"]');
		await expect(row).toContainText(name);
		await expectNoOverflow(page);
		await row.getByRole('button', { name: /yedek dışında bırak$/ }).click();
		await expect(row).toContainText('Bilerek dışarıda');
		await row.getByRole('button', { name: /yeniden uyar$/ }).click();
		await expect(row).toContainText('Yedekte yok');
		await row.getByRole('button', { name: /yedeğe ekle$/ }).click();
		await expect(row).toHaveCount(0);

		await page.goto('/backups?tab=plan');
		await expect(page.getByRole('switch', { name: 'Docker verileri' })).toBeChecked();
	} finally {
		withDb((db) => {
			db.prepare('delete from stack where name = ?').run(name);
			if (planWas)
				db.prepare("update setting set value = ? where key = 'backup_plan'").run(planWas.value);
		});
	}
});

ownTest('edits the plan with validation, switches and a retention summary', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/backups?tab=plan');
	await expectNoOverflow(page);

	// a fresh server backs up nightly: the plan is on before anyone touches it
	const plan = page.getByRole('switch', { name: 'Otomatik yedek' });
	await expect(plan).toBeChecked();
	await plan.click();
	await expect(page.getByText('Otomatik yedek kapatıldı')).toBeVisible();
	await expect(plan).not.toBeChecked();
	await plan.click();
	await expect(page.getByText('Otomatik yedek açıldı')).toBeVisible();
	await expect(plan).toBeChecked();
	await page.getByRole('switch', { name: 'Siteler' }).click();
	await expect(page.getByText('Siteler kaynağı güncellendi')).toBeVisible();
	await expect(page.getByRole('switch', { name: 'Siteler' })).not.toBeChecked();
	await page.getByRole('switch', { name: 'Siteler' }).click();
	await expect(page.getByRole('switch', { name: 'Siteler' })).toBeChecked();

	// schedule section: a preset hides the cron field, "Özel" shows it and it is validated
	await page.getByRole('combobox', { name: 'Sıklık' }).click();
	await page.getByRole('option', { name: 'Her gece 03:00' }).click();
	await expect(page.getByLabel('Yedekleme zamanı (cron)')).toHaveCount(0);
	await expect(page.getByTestId('cron-next')).toContainText('Sonraki çalışmalar:');
	// the next runs follow the choice before it is saved (times: the test server's zone may differ)
	const nightly = await page.getByTestId('cron-next').innerText();
	await page.getByRole('combobox', { name: 'Sıklık' }).click();
	await page.getByRole('option', { name: 'Haftalık Pazar 04:00' }).click();
	await expect(page.getByTestId('cron-next')).not.toHaveText(nightly);
	await page.getByRole('combobox', { name: 'Sıklık' }).click();
	await page.getByRole('option', { name: 'Özel' }).click();
	await page.getByLabel('Yedekleme zamanı (cron)').fill('every day');
	await expect(page.getByText('Bu cron ifadesi geçerli değil')).toBeVisible();
	await page.getByLabel('Yedekleme zamanı (cron)').fill('15 2 * * *');
	await expect(page.getByText('Bu cron ifadesi geçerli değil')).toHaveCount(0);
	await expect(page.getByText(/Sonraki çalışmalar:/)).toBeVisible();
	await page.getByLabel('Yedekleme zamanı (cron)').fill('every day');
	await page.getByRole('button', { name: 'Zamanlamayı kaydet' }).click();
	await expect(page.getByText('Geçerli bir 5 alanlı cron girin')).toBeVisible();
	await expect(page.getByLabel('Yedekleme zamanı (cron)')).toHaveValue('every day');
	await page.getByRole('combobox', { name: 'Sıklık' }).click();
	await page.getByRole('option', { name: 'Her 6 saatte' }).click();
	await expect(page.getByLabel('Yedekleme zamanı (cron)')).toHaveCount(0);
	await page.getByRole('combobox', { name: 'Depo doğrulaması' }).click();
	await page.getByRole('option', { name: 'Haftalık Pazar 05:00' }).click();
	await page.getByRole('button', { name: 'Zamanlamayı kaydet' }).click();
	await expect(page.getByText('Zamanlama kaydedildi')).toBeVisible();
	await expect(page.getByTestId('cron-next')).toContainText('Sonraki çalışmalar:');
	await expect(page.getByTestId('check-next')).toContainText('Sonraki doğrulama:');

	// scope section: its own validation and save; the resolved selection sits below the fields
	await page.getByLabel('Ek yollar').fill('relative/path');
	await page.getByRole('button', { name: 'Kapsamı kaydet' }).click();
	await expect(page.getByText('Her satır / ile başlayan bir yol olmalı')).toBeVisible();
	await page.getByLabel('Ek yollar').fill('/srv/extra');
	// the picker browses the server and appends the chosen path as a new line
	await page.getByRole('button', { name: 'Yol seç…' }).first().click();
	const picker = page.getByRole('dialog', { name: 'Yedeğe eklenecek yol' });
	await picker.getByRole('button', { name: /^Bu sunucu/ }).click();
	await picker.getByRole('button', { name: 'etc', exact: true }).click();
	await picker.getByRole('button', { name: 'hosts', exact: true }).click();
	await expect(page.getByLabel('Ek yollar')).toHaveValue('/srv/extra\n/etc/hosts');
	await page.getByRole('button', { name: 'Yol seç…' }).nth(1).click();
	const excludePicker = page.getByRole('dialog', { name: 'Hariç tutulacak yol' });
	await excludePicker.getByRole('button', { name: /^Bu sunucu/ }).click();
	await excludePicker.getByRole('button', { name: 'srv', exact: true }).click();
	await excludePicker.getByRole('button', { name: 'Bu klasörü seç' }).click();
	await expect(page.getByLabel('Hariç tutulanlar')).toHaveValue(/\/srv$/);
	await page.getByLabel('Ek yollar').fill('/srv/extra');
	await page.getByRole('button', { name: 'Kapsamı kaydet' }).click();
	await expect(page.getByText('Kapsam kaydedildi')).toBeVisible();
	await expect(page.getByLabel('Ek yollar')).toHaveValue('/srv/extra');
	await expect(page.getByTestId('selection')).toContainText('/srv/extra');
	await expect(page.getByTestId('selection')).toContainText('Yedeklenen Docker yığınları');

	// retention section: a preset fills the numbers, a hand edit makes it "Özel", the sentence follows
	await page.getByRole('combobox', { name: 'Hazır kural' }).click();
	await page.getByRole('option', { name: /^Uzun/ }).click();
	await expect(page.getByLabel('Yıllık')).toHaveValue('3');
	await expect(page.getByTestId('retention-summary')).toHaveText(
		'3 yıllık, 12 aylık, 4 haftalık, 7 günlük tutulur.'
	);
	await page.getByLabel('Yıllık').fill('0');
	await expect(page.getByRole('combobox', { name: 'Hazır kural' })).toContainText('Özel');
	await expect(page.getByTestId('retention-summary')).toHaveText(
		'12 aylık, 4 haftalık, 7 günlük tutulur.'
	);
	await page.getByRole('button', { name: 'Saklama kuralını kaydet' }).click();
	await expect(page.getByText('Saklama kuralı kaydedildi')).toBeVisible();
	await expect(page.getByLabel('Aylık')).toHaveValue('12');

	await page.goto('/');
	await expect(page.getByTestId('home-backup')).toHaveAttribute('data-issue', 'stale');
	await expect(page.getByTestId('home-security')).toContainText('48 saattir');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['backups.plan.save', 'backups.plan.flag'])
	);
});

ownTest(
	"the panel home sets the backup plan in a dialog, with the plan page's parts",
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake host state');
		const { page } = own;
		await page.goto('/backups?tab=plan');
		const pageSwitch = page.getByRole('switch', { name: 'Otomatik yedek' });
		await pageSwitch.click();
		await expect(page.getByText('Otomatik yedek kapatıldı')).toBeVisible();

		// off: the home's setup row opens the dialog instead of sending to the backups page
		await page.goto('/');
		const row = page.locator('[data-testid="setup-check"][data-id="backup"]');
		await expect(row).toHaveAttribute('data-state', 'todo');
		await row.getByRole('button', { name: 'Ayarla: Otomatik yedek' }).click();
		const dialog = page.getByTestId('backup-plan-dialog');
		await expect(dialog.getByRole('heading', { name: 'Yedek planı' })).toBeVisible();
		await expect(page).toHaveURL(/\/$/);
		// the same switch and schedule form as Backups › Plan
		await expect(dialog.getByTestId('plan-time-form')).toBeVisible();
		await dialog.getByRole('combobox', { name: 'Sıklık' }).click();
		await page.getByRole('option', { name: 'Haftalık Pazar 04:00' }).click();
		await dialog.getByRole('button', { name: 'Zamanlamayı kaydet' }).click();
		await expect(page.getByText('Zamanlama kaydedildi')).toBeVisible();
		await dialog.getByRole('switch', { name: 'Otomatik yedek' }).click();
		await expect(page.getByText('Otomatik yedek açıldı')).toBeVisible();
		await expect(dialog.getByRole('switch', { name: 'Otomatik yedek' })).toBeChecked();
		await expect(page).toHaveURL(/\/$/);

		// saved for the plan page too; the nightly preset goes back for the next tests
		await page.goto('/backups?tab=plan');
		await expect(pageSwitch).toBeChecked();
		await expect(page.getByRole('combobox', { name: 'Sıklık' })).toHaveText('Haftalık Pazar 04:00');
		await page.getByRole('combobox', { name: 'Sıklık' }).click();
		await page.getByRole('option', { name: 'Her gece 03:00' }).click();
		await page.getByRole('button', { name: 'Zamanlamayı kaydet' }).click();
		await expect(page.getByText('Zamanlama kaydedildi')).toBeVisible();
	}
);

ownTest('backs up files and a database, then lists, restores and pulls', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	// a whole backup, a restore, a pull and the cleanup in one go: on a busy CI runner it came close
	// to the usual 30 s and failed at its last step
	ownTest.slow();
	const { page } = own;

	const confirm = page.getByRole('dialog');
	const job = page.getByTestId('job-dialog');
	const fileRow = page.locator('[data-testid="snapshot-row"][data-kind="files"]');
	const dbRow = page.locator('[data-testid="snapshot-row"][data-kind="db"]');
	const restore = page.getByRole('dialog');
	const reopen = page.getByRole('alertdialog');

	await ownTest.step('a database to back up', async () => {
		// a managed database so the backup has a database snapshot too
		await page.goto('/databases');
		await page.getByRole('button', { name: 'Yeni veritabanı…' }).click();
		const create = page.getByRole('dialog');
		await create.getByRole('combobox', { name: 'Motor' }).click();
		await page.getByRole('option', { name: 'Valkey' }).click();
		await create.getByLabel('Ad', { exact: true }).fill(DB_ID);
		await create.getByRole('button', { name: 'Veritabanını oluştur' }).click();
		await finishJob(page, `started atc-db-${DB_ID}`);
		await page
			.getByTestId('credentials-dialog')
			.getByRole('button', { name: 'Tamam, kaydettim' })
			.click();
	});

	await ownTest.step('a backup and its history', async () => {
		await page.goto('/backups');
		await expect(page.getByTestId('runs-table')).toHaveCount(0);
		// regression: the version of restic stood for the panel's, and the document was not there
		const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
		await expect(page.getByTestId('docs-link')).toHaveAttribute(
			'href',
			new RegExp(`/blob/v${version}/docs/yedekleme\\.md$`)
		);
		await page.getByRole('button', { name: 'Şimdi yedekle…' }).click();
		await expect(confirm).toContainText('/etc/atc-server');
		await expect(confirm).toContainText('/srv/extra');
		await expect(confirm).toContainText('1 veritabanının yedeği');
		await expect(confirm).toContainText('Servisler çalışmaya devam eder.');
		await confirm.getByRole('button', { name: 'Yedeklemeyi başlat' }).click();
		// files, the database, the container and the list of the three
		await expect(job).toContainText('retention: kept 4, removed 0');
		await expect(job).toContainText('list of parts: snapshot');
		await expect(job).toContainText('Tamamlandı');
		await expect(job).toContainText(`db ${DB_ID}: snapshot`);
		// a container made in the panel is part of the backup, with its volumes
		await expect(job).toContainText('docker e2e-web: snapshot');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();

		const rows = page.getByTestId('run-row');
		await expect(rows.filter({ has: page.getByText('Dosyalar', { exact: true }) })).toHaveCount(1);
		await expect(page.locator('[data-testid="run-row"][data-kind="files"]')).toHaveAttribute(
			'data-status',
			'ok'
		);
		await expect(page.locator(`[data-testid="run-row"][data-kind="db:${DB_ID}"]`)).toContainText(
			`DB: ${DB_ID}`
		);
		await expect(page.locator('[data-testid="run-row"][data-kind="forget"]')).toBeVisible();
		await expect(page.getByText('Başarılı').first()).toBeVisible();
		await expectNoOverflow(page);

		// the log of a run opens in a dialog
		await page
			.locator('[data-testid="run-row"][data-kind="files"]')
			.getByRole('button', { name: /^Ayrıntılar: / })
			.click();
		await expect(page.getByTestId('run-dialog')).toContainText('unchanged 1188');
		// the repository tile says when restic measured it (the value is cached between loads)
		await expect(page.getByText(/anlık görüntü · .* · ölçüm /)).toBeVisible();
		await page
			.getByTestId('run-dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.click();

		// the home alert is gone once a backup succeeded
		await page.goto('/');
		await expect(page.getByTestId('home-backup')).toHaveCount(0);
	});

	await ownTest.step('the list of snapshots', async () => {
		await page.goto('/backups?tab=snapshots');
		await expect(page.getByTestId('snapshot-row')).toHaveCount(3);
		await expect(fileRow).toContainText('Dosyalar');
		await expect(dbRow).toContainText(`DB: ${DB_ID}`);
		await expect(dbRow.getByText('db', { exact: true })).toHaveCount(0);
		// a date breaks between its words only, never inside the time
		const time = fileRow.getByTestId('snapshot-time');
		expect(await time.evaluate((el) => getComputedStyle(el).overflowWrap)).toBe('normal');
		expect(await time.evaluate((el) => getComputedStyle(el).wordBreak)).toBe('normal');
		await expectNoOverflow(page);

		const filter = page.getByRole('navigation', { name: 'Etikete göre süz' });
		await filter.getByRole('radio', { name: 'Dosyalar' }).click();
		await expect(page).toHaveURL(/tab=snapshots&tag=files$/);
		await expect(page.getByTestId('snapshot-row')).toHaveCount(1);
		await filter.getByRole('radio', { name: 'Tümü' }).click();
		await expect(page.getByTestId('snapshot-row')).toHaveCount(3);
	});

	await ownTest.step('open a backup, twice', async () => {
		// restore goes to a separate folder; the result shows its path
		await fileRow.getByRole('button', { name: /anlık görüntüsü için işlemler/ }).click();
		await page.getByRole('menuitem', { name: 'Yedeği aç…' }).click();
		await expect(restore).toContainText('ayrı bir dizine açılır');
		await expect(restore).toContainText('üzerine yazılmaz');
		await restore.getByRole('button', { name: 'Yedeği aç', exact: true }).click();
		await finishJob(page, 'restored 1200 files');
		const result = page.getByTestId('restore-result').first();
		await expect(result.getByTestId('restore-path')).toContainText('/restores/');
		// copying works without the Clipboard API too (the panel may run on plain http)
		await page.evaluate(() =>
			Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
		);
		await result.getByRole('button', { name: 'Yolu kopyala', exact: true }).click();
		await expect(page.getByText('Yedeğin yolu kopyalandı')).toBeVisible();
		// the restored tree opens in a dialog with the embedded file manager, not on the Files page
		await result.getByRole('button', { name: 'Dosyalarda aç…' }).click();
		const browse = page.getByTestId('browse-dialog');
		await expect(browse).toContainText('Geri yüklenen dosyalar');
		await expect(browse).toContainText('/restores/');
		await expect(browse.getByTestId('file-manager')).toHaveAttribute('data-embedded', 'true');
		await expect(browse.getByRole('navigation', { name: 'Klasör yolu' })).toContainText('restores');
		await expect(page).toHaveURL(/\/backups/);
		await browse.getByRole('button', { name: 'Pencereyi kapat' }).click();

		// a snapshot that is open already says so; opening it again replaces the copy
		const firstPath = (await result.getByTestId('restore-path').textContent()) ?? '';
		await fileRow.getByRole('button', { name: /anlık görüntüsü için işlemler/ }).click();
		await page.getByRole('menuitem', { name: 'Yedeği aç…' }).click();
		await expect(reopen).toContainText('zaten açılmış');
		await expect(reopen).toContainText(firstPath);
		await expect(reopen.getByRole('button', { name: 'Dosyalarda aç…' })).toBeVisible();
		await expectNoOverflow(page);
		await reopen.getByRole('button', { name: 'Sil ve yeniden aç' }).click();
		await expect(page.getByTestId('job-dialog').getByTestId('job-next')).toHaveText(
			'Yedeğin içeriğine git'
		);
		await finishJob(page, `deleted ${firstPath}`);
		await expect(page.getByTestId('restore-result')).toHaveCount(1);
		await expect(page.getByTestId('restore-path')).not.toHaveText(firstPath);
	});

	await ownTest.step('bring one database back', async () => {
		// what is inside is listed, and one item goes back to its place
		await page.getByTestId('restore-result').getByRole('link', { name: 'İçindekiler' }).click();
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Yedeğin içindekiler');
		// the first tab brings back everything, but for the settings of the server itself
		// (the run itself is tried on a real system: scripts/os-test)
		const whole = page.getByTestId('restore-all');
		await expect(whole).toContainText('Veritabanları');
		await expect(whole).not.toContainText('Sunucu ayarları');
		await expect(page.getByText('Bittikten sonra elle yapılacaklar')).toBeVisible();
		await expectNoOverflow(page);
		await whole.getByRole('button', { name: 'Hepsini geri yükle…' }).click();
		const all = page.getByRole('alertdialog');
		await expect(all).toContainText('bu sunucuda da var');
		await all.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(all).toHaveCount(0);
		expect(auditActions()).not.toContain('backups.place-all');
		await page.getByRole('tab', { name: 'Sunucu ayarları' }).click();
		await expect(page.locator('[data-testid="restore-item"][data-id="ssh"]')).toBeVisible();
		// regression: a folder added to the plan was in the backup and nowhere on this page
		await page.getByRole('tab', { name: 'Klasörler' }).click();
		const folder = page.locator('[data-testid="restore-item"][data-id="/srv/extra"]');
		await expect(folder).toBeVisible();
		await expectNoOverflow(page);
		await page.getByRole('tab', { name: 'Veritabanları' }).click();
		const item = page.locator(`[data-testid="restore-item"][data-id="${DB_ID}"]`);
		await expect(item).toContainText('Sunucuda var');
		await expectNoOverflow(page);
		// regression: "Vazgeç" sat in the form without a type, so it submitted it and restored anyway
		const placed = () => auditActions().filter((x) => x === 'backups.place').length;
		const before = placed();
		await item.getByRole('button', { name: 'Geri yükle…' }).click();
		const place = page.getByRole('alertdialog');
		await expect(place).toBeVisible();
		await place.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(place).toHaveCount(0);
		await expect(page.getByTestId('job-dialog')).toHaveCount(0);
		expect(placed()).toBe(before);
		await item.getByRole('button', { name: 'Geri yükle…' }).click();
		await expect(place).toContainText('Yedekten sonra yapılan değişiklikler kaybolur');
		// what is there now is saved first unless that is switched off
		await expect(place.getByRole('switch', { name: 'Önce şimdiki halini yedekle' })).toBeChecked();
		await expect(place).toContainText('şimdiki dökümü alınır');
		await place.getByRole('button', { name: 'Geri yükle', exact: true }).click();
		await finishJob(page, '== done');
		expect(auditActions()).toContain('backups.place');
		await page.goto('/databases');
		await expect(page.getByRole('link', { name: DB_ID })).toBeVisible();
		await page.goto('/backups?tab=snapshots');
	});

	await ownTest.step('the window of the jobs', async () => {
		// moving between the jobs of the window never flashes a waiting text or a wrong state
		if (page.viewportSize()!.width >= 768) {
			await page.getByTestId('job-tray').getByRole('button').click();
			const detail = page.getByTestId('job-detail');
			// the window opens with an animation; places are compared once it stands still
			await whenStill(page.getByTestId('jobs-window'));
			await expect(detail.getByTestId('log-row').first()).toBeVisible();
			await detail.evaluate((el) => {
				const seen: string[] = [];
				Object.assign(window, { seen });
				new MutationObserver(() => seen.push((el as HTMLElement).innerText)).observe(el, {
					childList: true,
					characterData: true,
					subtree: true
				});
			});
			const pane = detail.getByTestId('log-view');
			const top = (await pane.boundingBox())!.y;
			for (const i of [1, 0, 1]) {
				await page.getByTestId('job-row').nth(i).click();
				await expect(page.getByTestId('job-row').nth(i)).toHaveAttribute('aria-current', 'true');
				await expect(detail.getByTestId('log-row').first()).toBeVisible();
				expect((await pane.boundingBox())!.y).toBeCloseTo(top, 0);
			}
			const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
			expect(seen.length).toBeGreaterThan(0);
			expect(seen.filter((t) => /Çıktı bekleniyor|Sürüyor/.test(t))).toEqual([]);
			await page.getByRole('button', { name: 'Pencereyi kapat' }).click();
		}
	});

	await ownTest.step('pull a dump and load it', async () => {
		// the dump of a database snapshot lands in the database's dump list
		await dbRow.getByRole('button', { name: /anlık görüntüsü için işlemler/ }).click();
		await page.getByRole('menuitem', { name: 'Veritabanının yedeklerine ekle…' }).click();
		const pull = page.getByRole('dialog');
		await expect(pull).toContainText(`Veritabanları › ${DB_ID} › Yedekler`);
		await pull.getByRole('button', { name: 'Yedeklere ekle', exact: true }).click();
		await finishJob(page, 'dump ready');
		await dbRow.getByRole('button', { name: /anlık görüntüsü için işlemler/ }).click();
		await page.getByRole('menuitem', { name: 'Veritabanının yedeklerine ekle…' }).click();
		await expect(reopen).toContainText('zaten ekli');
		await expect(reopen).toContainText('restic-');
		await expect(reopen.getByRole('link', { name: 'Yedeklere git' })).toBeVisible();
		await reopen.getByRole('button', { name: 'Sil ve yeniden aç' }).click();
		// the window leads to what the job made, and is closed by going there
		const ended = page.getByTestId('job-dialog');
		await expect(ended).toContainText('deleted ');
		await ended.getByRole('link', { name: 'Yedeklere git' }).click();
		await expect(page).toHaveURL(new RegExp(`/databases/${DB_ID}\\?tab=dumps$`));
		await expect(ended).toHaveCount(0);
		// the one pulled out of the backup, and the one the restore above saved first
		await expect(page.getByTestId('dump-row')).toHaveCount(2);
		await expect(page.getByTestId('dump-row').filter({ hasText: 'load-' })).toHaveCount(1);
		const pulled = page.getByTestId('dump-row').filter({ hasText: 'restic-' });
		await expect(pulled).toHaveCount(1);
		// a key/value store restores too: file swap, a start without AOF, AOF back on, normal start
		await pulled.getByRole('button', { name: /için işlemler$/ }).click();
		await page.getByRole('menuitem', { name: 'Geri yükle…', exact: true }).click();
		const kvConfirm = page.getByRole('alertdialog');
		await expect(kvConfirm).toContainText('iki kez yeniden başlatılır');
		await kvConfirm.getByRole('button', { name: 'Geri yükle', exact: true }).click();
		const kvJob = page.getByTestId('job-dialog');
		await expect(kvJob).toContainText('disable appendonly');
		await expect(kvJob).toContainText('re-enable appendonly');
		await expect(kvJob).toContainText('Tamamlandı');
		await kvJob.getByRole('button', { name: 'Kapat', exact: true }).click();
		expect(auditActions()).toContain('databases.restore');
	});

	await ownTest.step('check the repository', async () => {
		await page.goto('/backups');
		await page.getByRole('button', { name: 'Depoyu doğrula…' }).click();
		// the page refresh after the start is slow (restic holds the lock): the confirm must still
		// close at once and the job dialog take over, instead of looking as if nothing happened
		let holdData = true;
		await page.route('**/backups/__data.json**', async (route) => {
			if (holdData) await new Promise((r) => setTimeout(r, 4000));
			await route.continue();
		});
		await page.getByRole('dialog').getByRole('button', { name: 'Doğrulamayı başlat' }).click();
		await expect(page.getByTestId('job-dialog')).toBeVisible({ timeout: 2000 });
		await expect(page.getByRole('button', { name: 'Doğrulamayı başlat' })).toHaveCount(0);
		holdData = false;
		await finishJob(page, 'no errors were found');
		await expect(page.locator('[data-testid="run-row"][data-kind="check"]')).toBeVisible();
		await expect(page.locator('[data-testid="run-row"][data-kind="restore"]')).toBeVisible();
		expect(auditActions()).toEqual(
			expect.arrayContaining([
				'backups.run',
				'backups.check',
				'backups.restore',
				'backups.dump.pull'
			])
		);
	});

	await ownTest.step('remove the opened backups', async () => {
		// a restore can be removed again: its directory goes, the snapshot stays
		await page.goto('/backups?tab=snapshots');
		await page.getByTestId('restore-result').first().getByRole('button', { name: 'Sil…' }).click();
		const del = page.getByRole('alertdialog');
		await expect(del).toContainText('/restores/');
		await expect(del).toContainText('anlık görüntüye dokunulmaz');
		await del.getByRole('button', { name: 'Açılmış yedeği sil', exact: true }).click();
		await expect(page.getByText('Açılmış yedek silindi')).toBeVisible();
		await expect(page.getByTestId('restore-results')).toHaveCount(0);
		await expect(page.getByTestId('snapshot-row')).toHaveCount(3);
		expect(auditActions()).toContain('backups.restore.delete');

		// the maintenance tab shows the restore directories and can wipe them too
		await fileRow.getByRole('button', { name: /anlık görüntüsü için işlemler/ }).click();
		await page.getByRole('menuitem', { name: 'Yedeği aç…' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Yedeği aç', exact: true }).click();
		await finishJob(page, 'restored 1200 files');
		await page.goto('/settings?tab=maintenance');
		const restoresRow = page.getByTestId('restores-row');
		await expect(restoresRow).toHaveAttribute('data-count', '1');
		await expect(restoresRow).toContainText('3.0 KB');
		await restoresRow.getByRole('button', { name: 'Temizle…' }).click();
		const wipe = page.getByRole('alertdialog');
		await expect(wipe).toContainText('1 açılmış yedeğin dizini');
		await wipe.getByRole('button', { name: 'Temizle', exact: true }).click();
		await expect(page.getByText('1 açılmış yedek silindi')).toBeVisible();
		await expect(page.getByTestId('restores-row')).toHaveAttribute('data-count', '0');
		expect(auditActions()).toContain('settings.restores.clear');
		await page.goto('/backups?tab=snapshots');
		await expect(page.getByTestId('restore-results')).toHaveCount(0);
	});

	await ownTest.step('delete the snapshots and the history', async () => {
		// one snapshot goes through its row menu, the rest through the header, then the history clears
		await dbRow.getByRole('button', { name: /anlık görüntüsü için işlemler/ }).click();
		await page.getByRole('menuitem', { name: 'Sil…' }).click();
		const delSnap = page.getByRole('alertdialog');
		await expect(delSnap).toContainText(`DB: ${DB_ID}`);
		await expect(delSnap).toContainText('kalıcı olarak silinir');
		await delSnap.getByRole('button', { name: 'Anlık görüntüyü sil', exact: true }).click();
		await finishJob(page, 'removed 1 snapshots');
		await expect(page.getByTestId('snapshot-row')).toHaveCount(2);
		await page.getByRole('button', { name: 'Tümünü sil…' }).click();
		const delAll = page.getByRole('alertdialog');
		await expect(delAll).toContainText('2 anlık görüntü');
		await delAll.getByRole('button', { name: 'Tümünü sil', exact: true }).click();
		await finishJob(page, 'removed 2 snapshots');
		await expect(page.getByTestId('snapshot-row')).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Tümünü sil…' })).toHaveCount(0);
		await page.goto('/backups');
		await expect(page.locator('[data-testid="run-row"][data-kind="forget"]').first()).toBeVisible();
		await page.getByRole('button', { name: 'Geçmişi temizle…' }).click();
		const clear = page.getByRole('alertdialog');
		await expect(clear).toContainText('anlık görüntülere dokunulmaz');
		await clear.getByRole('button', { name: 'Geçmişi temizle', exact: true }).click();
		await expect(page.getByText(/çalıştırma kaydı silindi/)).toBeVisible();
		await expect(page.getByTestId('runs-table')).toHaveCount(0);
		expect(auditActions()).toEqual(
			expect.arrayContaining([
				'backups.snapshot.delete',
				'backups.snapshots.delete',
				'backups.runs.clear'
			])
		);
	});
});

ownTest('keeps several repositories and backs up to the chosen ones', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/backups?tab=repository');
	await page.getByRole('button', { name: 'Depo ekle…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Depo ekle' });
	await pickFolder(page, 'home');
	await dialog.getByLabel('Depo adı').fill('İkinci disk');
	await dialog.getByRole('button', { name: 'Depoyu ekle' }).click();
	await expect(page.getByText('Yeni depo oluşturuldu')).toBeVisible();
	const rows = page.getByTestId('repo-row');
	await expect(rows).toHaveCount(2);

	await repoMenu(page, 'İkinci disk', 'Adını değiştir…');
	const rename = page.getByRole('dialog');
	await rename.getByLabel('Depo adı').fill('Sunucu deposu');
	await rename.getByRole('button', { name: 'Adı değiştir' }).click();
	await expect(rename.getByText('Bu adda başka bir depo var.')).toBeVisible();
	await rename.getByLabel('Depo adı').fill('USB disk');
	await rename.getByRole('button', { name: 'Adı değiştir' }).click();
	await expect(page.locator('[data-testid="repo-row"][data-name="USB disk"]')).toBeVisible();

	const scheduled = page.getByRole('switch', { name: 'USB disk: otomatik yedek' });
	await expect(scheduled).toBeChecked();
	await scheduled.click();
	await expect(page.getByText('USB disk otomatik yedeklerden çıkarıldı')).toBeVisible();
	await expect(scheduled).not.toBeChecked();
	await expectNoOverflow(page);

	// the dialog offers every repository and starts with the scheduled ones
	await page.goto('/backups');
	await page.getByRole('button', { name: 'Şimdi yedekle…' }).click();
	const run = page.getByRole('dialog');
	await expect(run.getByRole('checkbox', { name: 'Sunucu deposu' })).toBeChecked();
	await expect(run.getByRole('checkbox', { name: 'USB disk' })).not.toBeChecked();
	await run.getByRole('checkbox', { name: 'USB disk' }).click();
	await run.getByRole('button', { name: 'Yedeklemeyi başlat' }).click();
	await finishJob(page, '== USB disk (/home)');
	await expect(page.locator('[data-testid="run-row"][data-kind="files"]')).toHaveCount(2);
	await expect(page.getByTestId('runs-table')).toContainText('USB disk');

	await page.goto('/backups?tab=snapshots');
	await page
		.getByRole('navigation', { name: 'Depo', exact: true })
		.getByRole('radio', { name: 'USB disk' })
		.click();
	await expect(page).toHaveURL(/repo=/);
	await expect(page.getByTestId('snapshot-row')).toHaveCount(3);

	// the window of the job is closed and its stream silent: the list still shows the new backup
	// (its last run; the size may stay, retention lets the older backup go)
	const last = page.locator('[data-name="USB disk"]').getByTestId('repo-last').first();
	await page.goto('/backups?tab=repository');
	const before = (await last.getAttribute('data-run')) ?? '';
	await page.route('**/api/jobs/*/stream', (r) =>
		r.fulfill({ contentType: 'text/event-stream', body: '' })
	);
	await repoMenu(page, 'USB disk', 'Şimdi yedekle…');
	await page.getByRole('dialog').getByRole('button', { name: 'Yedeklemeyi başlat' }).click();
	await page.getByTestId('job-dialog').getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(last).not.toHaveAttribute('data-run', before, { timeout: 15_000 });
	await page.unroute('**/api/jobs/*/stream');

	// its files go only when that is asked for: the box starts empty every time
	await repoMenu(page, 'USB disk', 'Bağlantıyı kaldır…');
	const remove = page.getByRole('alertdialog');
	const wipe = remove.getByRole('checkbox', { name: 'Yedek dosyalarını kalıcı olarak sil' });
	await expect(wipe).not.toBeChecked();
	await wipe.click();
	await expect(remove).toContainText('geri alınamaz');
	await remove.getByRole('button', { name: 'Vazgeç' }).click();
	await repoMenu(page, 'USB disk', 'Bağlantıyı kaldır…');
	await expect(wipe).not.toBeChecked();
	await wipe.click();
	await remove.getByRole('button', { name: 'Yedekleri sil ve kaldır' }).click();
	await finishJob(page, 'deleted /home; repository removed');
	await expect(rows).toHaveCount(1);
	expect(auditActions()).toEqual(
		expect.arrayContaining(['backups.repo.rename', 'backups.repo.schedule', 'backups.repo.wipe'])
	);
});

ownTest('the repository dialog adds a remote disk with the disks page form', async ({ own }, t) => {
	ownTest.skip(t.project.name === 'phone', 'one remote disk list for both projects');
	const { page } = own;
	const name = `bk-nas-${t.project.name}`;
	await page.goto('/backups?tab=repository');
	await page.getByRole('button', { name: 'Depo ekle…' }).click();
	const connect = page.getByRole('dialog').filter({ hasText: 'Depo parolası' });
	await connect.getByRole('button', { name: 'Uzak disk ekle…' }).click();
	// Server › Disks' own form opens over the repository dialog
	const disk = page.getByRole('dialog').filter({ hasText: 'Dene ve ekle' });
	await disk.getByLabel('Ad', { exact: true }).fill(name);
	await disk.getByLabel('Sunucu adresi').fill('nas.test');
	await disk.getByLabel('Paylaşım', { exact: true }).fill('ortak');
	await disk.getByLabel('Kullanıcı adı').fill('ali');
	await disk.getByLabel('Parola', { exact: true }).fill('gizli');
	await disk.getByRole('button', { name: 'Dene ve ekle' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	// back in the repository dialog, on the same page
	await expect(connect).toBeVisible();
	await expect(page).toHaveURL(/\/backups/);
	await connect.getByRole('button', { name: 'Vazgeç' }).click();

	// the disk is the disks page's own
	await page.goto('/server?tab=disks');
	const row = page.locator(`[data-testid="remote-disk"][data-name="${name}"]`);
	await expect(row).toContainText('Bağlı');
	await row.getByRole('button').click();
	await page.getByRole('menuitem', { name: 'Kaldır…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Diski kaldır' }).click();
	await expect(row).toHaveCount(0);
});

// 1.36.0: what stops for a moment during a backup is chosen per app, stack and container; 1.39.0:
// the card lists the chosen ones only, the rest is searched in a window, a page at a time
ownTest(
	'chooses what stops during a backup among hundreds and keeps the choice',
	async ({ own }, t) => {
		ownTest.skip(t.project.name !== 'desktop', 'one shared plan');
		const { page } = own;
		const now = new Date().toISOString();
		withDb((db) => {
			const add = db.prepare(
				'insert or ignore into stack (name, dir, created_at, updated_at) values (?, ?, ?, ?)'
			);
			for (let i = 0; i < 150; i++) {
				const name = `e2e-pause-${String(i).padStart(3, '0')}`;
				add.run(name, `/srv/stacks/${name}`, now, now);
			}
		});
		try {
			await page.goto('/backups?tab=plan');
			const card = page
				.locator('[data-slot=card]')
				.filter({ has: page.getByRole('heading', { name: 'Yedek sırasında durdurma' }) });
			await expect(card).toContainText('en çok');
			await expect(card.getByTestId('pause-summary')).toContainText('0 yığın');

			await card.getByRole('button', { name: 'Ekle…' }).click();
			const dialog = page.getByRole('dialog');
			const boxes = dialog.getByRole('checkbox');
			await expect(boxes).toHaveCount(100);
			await dialog.getByTestId('load-more').scrollIntoViewIfNeeded();
			await expect(boxes).not.toHaveCount(100);
			// regression: the page that arrived asked for the next one, three times a second
			let asked = 0;
			page.on('request', (r) => {
				if (r.url().includes('/api/backups/pausable')) asked++;
			});
			await page.waitForTimeout(1500);
			expect(asked).toBe(0);
			await dialog.getByText(/^Yığın \(/).click();
			await dialog.getByLabel('Ad ara').fill('e2e-pause-14');
			await expect(boxes).toHaveCount(10);
			await dialog.getByLabel('e2e-pause-140 · Docker yığını').check();
			await dialog.getByLabel('e2e-pause-141 · Docker yığını').check();
			// the ticks stay through another search
			await dialog.getByLabel('Ad ara').fill('e2e-pause-001');
			await dialog.getByLabel('e2e-pause-001 · Docker yığını').check();
			await expect(dialog).toContainText('3 öğe seçili.');
			await dialog.getByRole('button', { name: '3 öğeyi ekle' }).click();
			await expect(page.getByText('3 öğe yedek sırasında durdurulacaklara eklendi.')).toBeVisible();
			await expect(card.getByTestId('pause-row')).toHaveCount(3);
			await expect(card.getByTestId('pause-summary')).toContainText('3 yığın');

			// regression: the window that starts a backup said that every service keeps running
			await page.goto('/backups');
			await page.getByRole('button', { name: 'Şimdi yedekle…' }).click();
			await expect(page.getByRole('dialog')).toContainText('listesindeki 3 öğe kısa süre durur');

			await page.goto('/backups?tab=plan');
			const row = card.locator('[data-testid=pause-row][data-target="stack:e2e-pause-141"]');
			await expect(row).toBeVisible();
			await row.getByRole('button', { name: 'e2e-pause-141 listeden çıkar' }).click();
			await expect(
				page.getByText('e2e-pause-141 yedek alınırken çalışmaya devam edecek.')
			).toBeVisible();
			await expect(card.getByTestId('pause-row')).toHaveCount(2);

			// one deleted meanwhile stays, marked, until it is taken off
			withDb((db) => db.prepare("delete from stack where name = 'e2e-pause-001'").run());
			await page.reload();
			const gone = card.locator('[data-testid=pause-row][data-target="stack:e2e-pause-001"]');
			await expect(gone).toContainText('Bulunamadı');
			await gone.getByRole('button', { name: 'e2e-pause-001 listeden çıkar' }).click();
			await expect(gone).toHaveCount(0);
			await card
				.locator('[data-testid=pause-row][data-target="stack:e2e-pause-140"]')
				.getByRole('button', { name: 'e2e-pause-140 listeden çıkar' })
				.click();
			await expect(card.getByTestId('pause-row')).toHaveCount(0);
		} finally {
			withDb((db) => db.prepare("delete from stack where name like 'e2e-pause-%'").run());
		}
	}
);

ownTest('cleans up: schedule off, database deleted', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/backups?tab=plan');
	await page.getByRole('switch', { name: 'Otomatik yedek' }).click();
	await expect(page.getByText('Otomatik yedek kapatıldı')).toBeVisible();

	await page.goto(`/databases/${DB_ID}?tab=settings`);
	await page.getByRole('button', { name: 'Veritabanını sil…' }).click();
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Veritabanını sil', exact: true })
		.click();
	await expect(page.getByText(`${DB_ID} silindi`)).toBeVisible();
});

// regression: a restore whose take-back kept failing on one step left a journal behind that
// nothing showed and nothing could end; every later restore was refused
ownTest('shows a restore that could not be taken back and lets its steps go', async ({ own }) => {
	const { page } = own;
	const journal = {
		item: 'app:shop',
		startedAt: '2026-12-01T00:00:00.000Z',
		steps: [
			{ label: 'files of shop', op: 'rename', from: '/srv/x-before', to: '/srv/x', done: true },
			{ label: 'old container of shop-db', op: 'rename', from: '/srv/y-before', to: '/srv/y' }
		]
	};
	withDb((db) =>
		db
			.prepare('insert or replace into setting (key, value, updated_at) values (?, ?, ?)')
			.run('restore_journal', JSON.stringify(journal), new Date().toISOString())
	);
	try {
		await page.goto('/backups');
		const notice = page.getByTestId('restore-pending');
		await expect(notice).toContainText('Yarım kalan bir geri yükleme geri alınamadı');
		// what is left to take back, not what was already done
		await expect(notice.getByRole('listitem')).toHaveText(['old container of shop-db']);
		await expectNoOverflow(page);
		await notice.getByRole('button', { name: 'Kalan adımları bırak…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('old container of shop-db');
		await expect(confirm).toContainText('yerinde kalır');
		await expectNoOverflow(page);
		await confirm.getByRole('button', { name: 'Adımları bırak', exact: true }).click();
		await expect(page.getByText('Kalan adımlar bırakıldı')).toBeVisible();
		await expect(notice).toHaveCount(0);
		expect(auditActions()).toContain('backups.restore.drop');
	} finally {
		withDb((db) => db.prepare("delete from setting where key = 'restore_journal'").run());
	}
});

ownTest(
	'every backups tab and dialog fits the screen without sideways scrolling',
	{ tag: '@phone' },
	async ({ own }) => {
		const { page } = own;
		for (const tab of ['overview', 'snapshots', 'plan', 'repository']) {
			await page.goto(`/backups?tab=${tab}`);
			await expect(page.locator('h1')).toHaveCount(1);
			await expectNoOverflow(page);
		}
		await page.goto('/backups?tab=repository');
		// the button needs restic, which the other project installs in the shared fake host
		const connect = page.getByRole('button', { name: 'Depo ekle…' });
		if ((await connect.count()) === 0) return;
		await connect.click();
		await expect(page.getByRole('dialog')).toBeVisible();
		await expectNoOverflow(page);
	}
);

// regression: the tile said "with warnings" and nothing on the page said which
ownTest('explains what the last backup warned about', async ({ own }, t) => {
	// the page shows no backup until restic is there, which the desktop project installs
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
	const add = (kind: string, status: string, log: string, parent: number | null, when: number) =>
		withDb((db) =>
			Number(
				db
					.prepare(
						`INSERT INTO backup_run (kind, trigger, status, started_at, finished_at, log, parent_id)
						VALUES (?, 'manual', ?, ?, ?, ?, ?)`
					)
					.run(kind, status, at(when), at(when), log, parent).lastInsertRowid
			)
		);
	const T = '2026-12-28T00:00:00.000Z';
	// newer than any backup the other tests make meanwhile
	const run = add(
		'backup',
		'warning',
		[
			`warning ${T} → ${T}  files`,
			`warning ${T} → ${T}  docker wiki (copy of live database files, may be inconsistent)`
		].join('\n'),
		null,
		60
	);
	try {
		add('files', 'warning', 'error: open /srv/a.sock: no such file', run, 60);
		await page.goto('/backups');
		await page.getByTestId('last-backup-why').click();
		const problems = page.getByTestId('run-dialog').getByTestId('run-problems');
		await expect(problems).toContainText('Dosyalar: bazı dosyalar okunamadı');
		await expect(problems).toContainText('/srv/a.sock');
		await expect(problems).toContainText('wiki: veritabanı dosyaları çalışırken kopyalandı');
		await page.setViewportSize({ width: 390, height: 844 });
		await expectNoOverflow(page);
	} finally {
		withDb((db) =>
			db.prepare('DELETE FROM backup_run WHERE id = ? OR parent_id = ?').run(run, run)
		);
	}
});
