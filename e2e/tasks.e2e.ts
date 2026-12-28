import type { Page } from '@playwright/test';
import { expect, hydrated, ownTest, closeToasts } from './fixtures';

// Server › Scheduled tasks against the E2E fakes: a run finishes at once with a fixed output
// (failing when the command has `exit N`); each project has its own fake crontab line.

const row = (page: Page, name: string) => page.getByTestId('task-row').filter({ hasText: name });
async function menu(page: Page, name: string, item: string): Promise<void> {
	await row(page, name)
		.getByRole('button', { name: `${name} için işlemler` })
		.click();
	await page.getByRole('menuitem', { name: item, exact: true }).click();
}

ownTest(
	'scheduled tasks: create, run, read the history, stop, move a crontab line and delete',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const name = `Report ${t.project.name}`;
		await page.goto('/server?tab=tasks');
		await hydrated(page);
		await expect(page).toHaveTitle(/Zamanlanmış görevler/);

		// a new task starts on a ready-made schedule and shows its next runs
		await page.getByTestId('task-new').click();
		let dialog = page.getByRole('dialog');
		await expect(dialog.getByTestId('task-next')).toContainText('Sonraki çalışmalar');
		await dialog.getByRole('textbox', { name: 'Ad', exact: true }).fill(name);
		await dialog.getByLabel('Komut').fill('echo report');
		// a schedule that is not cron is refused before anything is written
		await dialog.getByRole('combobox', { name: 'Ne zaman' }).click();
		await page.getByRole('option', { name: 'Özel (cron ifadesi)' }).click();
		await dialog.getByLabel('Cron ifadesi').fill('30 2 * * 1-5');
		await expect(dialog).toContainText('Sonraki çalışmalar');
		await dialog.getByLabel('Cron ifadesi').fill('every day');
		await expect(dialog).toContainText('Geçerli bir cron ifadesi değil');
		await dialog.getByRole('button', { name: 'Görevi oluştur' }).click();
		await expect(dialog).toContainText('Geçerli bir cron ifadesi girin');
		// the other fields keep what was typed
		await expect(dialog.getByLabel('Komut')).toHaveValue('echo report');
		await dialog.getByLabel('Cron ifadesi').fill('30 2 * * 1-5');
		await dialog.getByRole('button', { name: 'Görevi oluştur' }).click();
		await expect(dialog).toBeHidden();
		await expect(row(page, name)).toContainText('Henüz çalışmadı');
		await expect(row(page, name)).toContainText('echo report');

		// run now asks first, shows what runs, then the result lands in the list and the history
		await row(page, name)
			.getByRole('button', { name: `${name} görevini şimdi çalıştır…` })
			.click();
		dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('echo report');
		await dialog.getByRole('button', { name: 'Şimdi çalıştır' }).click();
		await expect(row(page, name).getByTestId('task-last')).toContainText('Başarılı');
		await menu(page, name, 'Geçmişi göster…');
		const history = page.getByTestId('task-history');
		await expect(history.getByTestId('task-run')).toHaveCount(1);
		await expect(history).toContainText('fake run output');
		await history.getByRole('button', { name: 'Kapat', exact: true }).first().click();

		// regression: a run that is going could not be ended from the panel
		await menu(page, name, 'Düzenle…');
		dialog = page.getByRole('dialog');
		await dialog.getByLabel('Komut').fill('sleep 600');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await row(page, name)
			.getByRole('button', { name: `${name} görevini şimdi çalıştır…` })
			.click();
		await page.getByRole('dialog').getByRole('button', { name: 'Şimdi çalıştır' }).click();
		await expect(row(page, name)).toContainText('Çalışıyor');
		await closeToasts(page);
		await menu(page, name, 'Çalışmayı durdur…');
		const stop = page.getByRole('alertdialog');
		await expect(stop).toContainText('bütün süreçler sonlandırılır');
		await stop.getByRole('button', { name: 'Çalışmayı durdur' }).click();
		await expect(row(page, name)).not.toContainText('Çalışıyor');
		await expect(row(page, name).getByTestId('task-last')).toContainText('Yarıda kesildi');
		await closeToasts(page);

		// a failing command: the list says how it ended
		await menu(page, name, 'Düzenle…');
		dialog = page.getByRole('dialog');
		await expect(dialog.getByLabel('Cron ifadesi')).toHaveValue('30 2 * * 1-5');
		await dialog.getByLabel('Komut').fill('exit 3');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await row(page, name)
			.getByRole('button', { name: `${name} görevini şimdi çalıştır…` })
			.click();
		await page.getByRole('dialog').getByRole('button', { name: 'Şimdi çalıştır' }).click();
		await expect(row(page, name).getByTestId('task-last')).toContainText('Çıkış kodu 3');

		// stopped tasks say so and have no next run
		await menu(page, name, 'Durdur');
		await expect(row(page, name)).toContainText('Durduruldu');
		await menu(page, name, 'Yeniden başlat');
		await expect(row(page, name)).not.toContainText('Durduruldu');

		// a hand-written crontab line moves to the panel once
		const command = `/usr/local/bin/sync-${t.project.name}`;
		const line = page.getByTestId('crontab-row').filter({ hasText: command });
		// the failed run's message lies over the row on a phone until it is closed
		await closeToasts(page);
		await line.getByRole('button', { name: `${command} satırını panele taşı…` }).click();
		dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('yorum satırına çevrilir');
		await expect(dialog).toContainText('SYNC_TARGET=nas one');
		await dialog.getByRole('button', { name: 'Panele taşı' }).click();
		await expect(dialog).toBeHidden();
		await expect(line).toHaveCount(0);
		// the schedule reads as a sentence; the expression stays on the line's title
		await expect(row(page, command)).toContainText('10 dakikada bir');
		await expect(row(page, command).locator('[title="*/10 * * * *"]')).toHaveCount(1);

		// deleting says what goes
		for (const n of [name, command]) {
			await menu(page, n, 'Sil…');
			const confirm = page.getByRole('alertdialog');
			await expect(confirm).toContainText('çalışma geçmişi silinir');
			await confirm.getByRole('button', { name: 'Görevi sil' }).click();
			await expect(row(page, n)).toHaveCount(0);
		}
	}
);
