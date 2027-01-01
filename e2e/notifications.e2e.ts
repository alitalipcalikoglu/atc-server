import type { Page } from '@playwright/test';
import { auditActions, withDb } from './auth';
import { expect, ownTest, expectNoOverflow } from './fixtures';

// The Notifications page runs on the fake senders (ATC_E2E_FAKE_STATS=1): a test send succeeds
// without network access and the browser-push subscribe flow (which needs a real permission prompt)
// is not exercised; subscriptions are added through the API instead. The flows change shared state
// (channels, events), so they run in file order, and each project starts from none of it.

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/e2e-subscription-endpoint';
const SECRET = 'e2e-webhook-signing-key';

async function openRowMenu(page: Page, name: string, item: string | RegExp): Promise<void> {
	await page.getByRole('button', { name: `${name} kanalı işlemleri` }).click();
	await page.getByRole('menuitem', { name: item }).click();
}

// One after another: they share one stand-in of the server (or one row of the database), and a later
// test starts from what the one before it left.
ownTest.describe.configure({ mode: 'serial' });
ownTest.beforeAll(() =>
	withDb((db) => {
		for (const table of ['outbox', 'event', 'channel'])
			db.prepare(`delete from notification_${table}`).run();
		db.prepare(`delete from push_subscription`).run();
		db.prepare(`delete from setting where key in ('notify_rules', 'heartbeat_url_enc')`).run();
		db.prepare(`delete from audit_log where action like 'notify.%'`).run();
	})
);

ownTest(
	'the notifications page open right after sign-in without a second code',
	async ({ own }) => {
		await own.page.goto('/notifications');
		await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
	}
);

ownTest(
	'the panel home adds a channel in the same dialog and tests it from the toast',
	async ({ own }) => {
		const { page } = own;
		await page.goto('/');
		const row = page.locator('[data-testid="setup-check"][data-id="notifications"]');
		await expect(row).toHaveAttribute('data-state', 'todo');
		await row.getByRole('button', { name: 'Ayarla: Bildirim kanalı' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByRole('combobox', { name: 'Kanal türü' }).click();
		await page.getByRole('option', { name: 'Webhook' }).click();
		await expect(dialog.getByTestId('webhook-help')).toContainText('X-ATC-Signature-256');
		await dialog.getByLabel('Ad', { exact: true }).fill('Home hook');
		await dialog.getByLabel('Adres', { exact: true }).fill('https://hooks.example.com/home');
		await dialog.getByLabel('İmza anahtarı').fill(SECRET);
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		const toast = page
			.locator('[data-sonner-toast]')
			.filter({ hasText: 'Home hook kanalı eklendi' });
		await expect(toast).toBeVisible();
		await expect(row).toHaveAttribute('data-state', 'ok');
		await expect(page).toHaveURL(/\/$/);
		await toast.getByRole('button', { name: 'Test gönder' }).click();
		await expect(page.getByText('Webhook kanalı testi gönderildi')).toBeVisible();
		await expect.poll(() => auditActions()).toContain('notify.channel.test');

		// gone again: the next test starts without channels
		await page.goto('/notifications');
		await openRowMenu(page, 'Home hook', 'Sil…');
		await page.getByRole('alertdialog').getByRole('button', { name: 'Kanalı sil' }).click();
		await expect(page.getByText('Home hook kanalı silindi')).toBeVisible();
	}
);

ownTest('adds a webhook channel with validation, tests, edits and disables it', async ({ own }) => {
	const { page } = own;
	await page.goto('/notifications');
	await expect(page.locator('h1')).toHaveText('Bildirimler');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.getByTestId('no-channels')).toContainText('Henüz kanal yok');
	await expectNoOverflow(page);

	await page.getByRole('button', { name: 'Kanal ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('combobox', { name: 'Kanal türü' }).click();
	await page.getByRole('option', { name: 'Telegram' }).click();
	await expect(dialog.getByTestId('telegram-help')).toContainText('@BotFather');
	await expect(dialog.getByTestId('telegram-help')).toContainText('@userinfobot');
	await dialog.getByRole('combobox', { name: 'Kanal türü' }).click();
	await page.getByRole('option', { name: 'Webhook' }).click();
	await expect(dialog.getByTestId('webhook-help')).toContainText('X-ATC-Signature-256');
	await expect(dialog.getByTestId('webhook-help')).toContainText(
		'HMAC_SHA256(secret, "<ts>.<body>")'
	);
	await expect(dialog.getByLabel('İmza anahtarı')).toHaveAttribute('type', 'password');
	await expect(dialog.getByTestId('kinds-group').getByRole('checkbox').first()).toBeChecked();

	await dialog.getByLabel('Ad', { exact: true }).fill('Hook');
	await dialog.getByLabel('Adres', { exact: true }).fill('http://hooks.example.com/atc');
	await dialog.getByLabel('İmza anahtarı').fill(SECRET);
	await dialog.getByRole('button', { name: 'Kaydet' }).click();
	await expect(dialog.getByText('Yalnızca https:// adresleri kabul edilir.').first()).toBeVisible();
	await expect(dialog.getByLabel('Adres', { exact: true })).toHaveValue(
		'http://hooks.example.com/atc'
	);

	await dialog.getByLabel('Adres', { exact: true }).fill('https://hooks.example.com/atc');
	await dialog.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByText('Hook kanalı eklendi')).toBeVisible();
	const row = page.getByTestId('channel-row').filter({ hasText: 'Hook' });
	await expect(row).toContainText('Webhook');
	await expect(page.getByRole('switch', { name: 'Hook kanalı etkin' })).toBeChecked();
	expect(auditActions()).toContain('notify.channel.create');

	// verbs act immediately and the toast names the channel kind
	await openRowMenu(page, 'Hook', 'Test gönder');
	await expect(page.getByText('Webhook kanalı testi gönderildi')).toBeVisible();
	await expect.poll(() => auditActions()).toContain('notify.channel.test');

	// edit: the secret is never echoed, a blank field keeps it, the rest changes
	await openRowMenu(page, 'Hook', 'Düzenle…');
	const edit = page.getByRole('dialog');
	await expect(edit.getByTestId('ch-secret-state')).toHaveText('Ayarlı · Değiştir');
	await expect(edit.getByLabel('İmza anahtarı')).toHaveValue('');
	await expect(edit.getByLabel('Adres', { exact: true })).toHaveValue(
		'https://hooks.example.com/atc'
	);
	await edit.getByLabel('Ad', { exact: true }).fill('Hook 2');
	await edit.getByRole('combobox', { name: 'En düşük önem' }).click();
	await page.getByRole('option', { name: 'Uyarı' }).click();
	await edit.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByText('Hook 2 kanalı güncellendi')).toBeVisible();
	await expect(page.getByTestId('channel-row').filter({ hasText: 'Hook 2' })).toContainText(
		'Uyarı'
	);
	await openRowMenu(page, 'Hook 2', 'Düzenle…');
	await expect(page.getByRole('dialog').getByTestId('ch-secret-state')).toHaveText(
		'Ayarlı · Değiştir'
	);
	await expect(page.getByRole('dialog')).not.toContainText(SECRET);
	await page.getByRole('dialog').getByRole('button', { name: 'Vazgeç' }).click();

	// the enabled switch applies on change
	const toggle = page.getByRole('switch', { name: 'Hook 2 kanalı etkin' });
	await toggle.click();
	await expect(page.getByText('Hook 2 kanalı kapatıldı')).toBeVisible();
	await expect(toggle).not.toBeChecked();
	await page.reload();
	await expect(page.getByRole('switch', { name: 'Hook 2 kanalı etkin' })).not.toBeChecked();
	await page.getByRole('switch', { name: 'Hook 2 kanalı etkin' }).click();
	await expect(page.getByText('Hook 2 kanalı açıldı')).toBeVisible();
	await expect(page.getByRole('switch', { name: 'Hook 2 kanalı etkin' })).toBeChecked();
	expect(auditActions()).toEqual(
		expect.arrayContaining(['notify.channel.update', 'notify.channel.flag'])
	);
});

ownTest('saves the alert rules with validation and applies the switches', async ({ own }) => {
	const { page } = own;
	await page.goto('/notifications?tab=rules');
	await expectNoOverflow(page);
	await expect(page.getByText('5 puan altına inince')).toBeVisible();

	await page.getByLabel('Disk doluluğu').fill('20');
	await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('Değer 50–99 arasında olmalı.')).toBeVisible();
	await expect(page.getByLabel('Disk doluluğu')).toHaveValue('20');

	await page.getByLabel('Disk doluluğu').fill('85');
	await page.getByLabel('Sertifika uyarısı').fill('14');
	await page.getByLabel('Uygulama diski uyarısı').fill('90');
	await page.getByLabel('Uygulama diski kritik').fill('85');
	await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('Kritik eşik, uyarı eşiğinden küçük olamaz')).toBeVisible();
	await page.getByLabel('Uygulama diski uyarısı').fill('75');
	await page.getByLabel('Uygulama belleği uyarısı').fill('70');
	await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('Kurallar kaydedildi')).toBeVisible();
	await page.reload();
	await expect(page.getByLabel('Disk doluluğu')).toHaveValue('85');
	await expect(page.getByLabel('Sertifika uyarısı')).toHaveValue('14');
	await expect(page.getByLabel('Uygulama diski uyarısı')).toHaveValue('75');
	await expect(page.getByLabel('Uygulama belleği uyarısı')).toHaveValue('70');

	const flag = page.getByRole('switch', { name: 'Yedekleme sonuçları' });
	await expect(flag).toBeChecked();
	await flag.click();
	await expect(page.getByText('Yedekleme sonuçları ayarı kaydedildi')).toBeVisible();
	await expect(flag).not.toBeChecked();
	await flag.click();
	await expect(flag).toBeChecked();
	expect(auditActions()).toEqual(
		expect.arrayContaining(['notify.rules.save', 'notify.rules.flag'])
	);
});

ownTest('quiet hours need two different hours and stay after a reload', async ({ own }) => {
	const { page } = own;
	await page.goto('/notifications?tab=rules');
	const choose = async (label: string, option: string) => {
		await page.getByLabel(label).click();
		// a list nobody scrolled yet goes back to its marked line when a script scrolls it
		await page.locator('[data-select-viewport]').dispatchEvent('wheel');
		await page.getByRole('option', { name: option, exact: true }).click();
	};
	await expect(page.getByLabel('Sessiz saat bitişi')).toHaveCount(0);
	await choose('Sessiz saat başlangıcı', '23:00');
	await choose('Sessiz saat bitişi', '23:00');
	await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByRole('alert').first()).toBeVisible();
	await choose('Sessiz saat bitişi', '07:00');
	await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('Kurallar kaydedildi')).toBeVisible();
	await page.reload();
	await expect(page.getByLabel('Sessiz saat başlangıcı')).toContainText('23:00');
	await expect(page.getByLabel('Sessiz saat bitişi')).toContainText('07:00');
	await choose('Sessiz saat başlangıcı', 'Kapalı');
	await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('Kurallar kaydedildi')).toBeVisible();
	await page.reload();
	await expect(page.getByLabel('Sessiz saat bitişi')).toHaveCount(0);
	const crashes = page.getByRole('switch', { name: /Çökme/ });
	await expect(crashes).toBeChecked();
});

ownTest('the outside watcher takes a working https address only', async ({ own }) => {
	const { page } = own;
	await page.goto('/notifications?tab=rules');
	const card = page.getByTestId('heartbeat');
	const save = card.getByRole('button', { name: 'Adresi kaydet' });
	await expect(save).toBeDisabled();
	await card.locator('#heartbeat-url').fill('http://watch.example/ping');
	await save.click();
	await expect(card).toContainText('https:// ile başlayan geçerli bir adres girin.');
	const address = 'https://watch.example/ping/secret-part';
	await card.locator('#heartbeat-url').fill(address);
	await save.click();
	await expect(card.getByTestId('heartbeat-state')).toContainText('Son çağrı başarılı');
	// write-only: the address is a secret
	await page.reload();
	await expect(card.getByTestId('heartbeat-state')).toBeVisible();
	expect(await page.content()).not.toContain('secret-part');
	await card.getByRole('button', { name: 'Dış gözetimi kapat' }).click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('Dış gözetim kapatılsın mı?');
	await confirm.getByRole('button', { name: 'Dış gözetimi kapat' }).click();
	await expect(card.getByTestId('heartbeat-state')).toHaveCount(0);
});

ownTest('sends a test notification and resolves an open alert', async ({ own }) => {
	const { page } = own;
	await page.goto('/notifications?tab=events');
	await expect(page.getByText('Açık uyarı yok')).toBeVisible();

	await page.getByRole('button', { name: 'Test bildirimi gönder…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('combobox', { name: 'Önem derecesi' }).click();
	await page.getByRole('option', { name: 'Uyarı' }).click();
	await dialog.getByLabel('Mesaj').fill('e2e test message');
	await dialog.getByRole('button', { name: 'Gönder' }).click();
	await expect(page.getByText('Test bildirimi 1 kanala kuyruğa alındı')).toBeVisible();
	const recent = page.getByTestId('recent-event').filter({ hasText: 'Test bildirimi' }).first();
	await expect(recent).toContainText('Uyarı');
	await expect(recent).toContainText('Test');
	expect(auditActions()).toContain('notify.event.test');

	// an open warning shows on the events tab, the severity filter and the panel home
	withDb((db) =>
		db
			.prepare(
				`insert into notification_event (kind, key, severity, title, body, data, state, count, fired_at, last_notified_at)
				 values ('disk.high', '/e2e', 'warning', 'Disk /e2e is 91% full', '2 GiB free', '{}', 'firing', 1, ?, ?)`
			)
			.run(new Date().toISOString(), new Date().toISOString())
	);
	await page.goto('/notifications?tab=events');
	const open = page.getByTestId('open-event');
	await expect(open).toHaveCount(1);
	await expect(open).toContainText('Disk /e2e is 91% full');
	await expect(open).toContainText('Uyarı');
	await page.getByRole('radio', { name: 'Kritik' }).click();
	await expect(page).toHaveURL(/tab=events&severity=critical$/);
	await expect(page.getByText('Açık uyarı yok')).toBeVisible();
	await page.getByRole('radio', { name: 'Tümü' }).click();
	await expect(page.getByTestId('open-event')).toHaveCount(1);

	await page.goto('/');
	await expect(page.getByTestId('home-alerts')).toContainText('Açık uyarıları göster');
	await expect(page.getByTestId('home-security')).toContainText('açık uyarı');
	await page.getByTestId('home-alerts').getByRole('link').click();
	await expect(page).toHaveURL(/\/notifications\?tab=events$/);

	// silenced it stays open, but the home page counts it no more
	await page.getByRole('button', { name: 'Bir daha hatırlatma' }).click();
	await expect(page.getByTestId('open-event')).toContainText('Susturuldu');
	await page.goto('/');
	await expect(page.getByTestId('home-alerts')).toHaveCount(0);
	await page.goto('/notifications?tab=events');

	await page.getByRole('button', { name: 'Çözüldü olarak işaretle' }).click();
	await expect(
		page.getByText('Uyarı çözüldü olarak işaretlendi: Disk /e2e is 91% full')
	).toBeVisible();
	await expect(page.getByText('Açık uyarı yok')).toBeVisible();
	await expect(
		page.getByTestId('recent-event').filter({ hasText: 'Elle çözüldü' }).first()
	).toContainText('Çözüldü');
	expect(auditActions()).toContain('notify.event.resolve');
});

ownTest('lists and removes browser subscriptions', async ({ own }) => {
	const { page } = own;
	await page.goto('/notifications?tab=browser');
	await expect(page.getByText('Abone tarayıcı yok')).toBeVisible();
	await expect(page.getByRole('switch', { name: 'Bu tarayıcıda bildirimleri aç' })).toBeVisible();
	await expect(page.getByTestId('vapid-key')).toBeVisible();
	await expect(
		page.getByRole('button', { name: /Genel anahtar \(VAPID\) değerini kopyala/ })
	).toBeVisible();
	await expect(page.getByTestId('push-state')).not.toHaveAttribute('data-state', 'checking');

	// a real subscription needs the browser's permission prompt: add one through the API instead
	// as PushSubscription.toJSON() gives it, expirationTime included (the service worker posts that)
	const res = await page.request.post('/api/push', {
		data: {
			endpoint: ENDPOINT,
			expirationTime: null,
			keys: { p256dh: 'p'.repeat(40), auth: 'a'.repeat(16) }
		}
	});
	expect(await res.text()).not.toContain('invalid subscription');
	if (!res.ok()) {
		withDb((db) =>
			db
				.prepare(
					`insert into push_subscription (id, endpoint, p256dh, auth, user_agent, created_at)
					 values ('e2e-sub', ?, ?, ?, 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0', ?)`
				)
				.run(ENDPOINT, 'p'.repeat(40), 'a'.repeat(16), new Date().toISOString())
		);
	}
	await page.reload();
	const sub = page.getByTestId('subscription');
	await expect(sub).toHaveCount(1);
	await expect(sub).toContainText('fcm.googleapis.com');
	await expect(sub).not.toContainText('e2e-subscription-endpoint');
	await expectNoOverflow(page);

	// regression: the subscription was removed by the click itself, without a question
	await page.getByRole('button', { name: 'fcm.googleapis.com aboneliğini kaldır' }).click();
	const ask = page.getByRole('alertdialog');
	await expect(ask).toContainText('Tarayıcı aboneliği kaldırılsın mı?');
	await expect(ask).toContainText('artık bildirim almaz');
	await ask.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(sub).toHaveCount(1);
	expect(auditActions()).not.toContain('notify.push.remove');
	await page.getByRole('button', { name: 'fcm.googleapis.com aboneliğini kaldır' }).click();
	await ask.getByRole('button', { name: 'Kaldır', exact: true }).click();
	await expect(page.getByText('fcm.googleapis.com aboneliği kaldırıldı')).toBeVisible();
	await expect(page.getByText('Abone tarayıcı yok')).toBeVisible();
	expect(auditActions()).toContain('notify.push.remove');

	// regression: keys that did not read were replaced unseen, and nothing reached a browser again
	const before = await page.getByTestId('vapid-key').textContent();
	withDb((db) =>
		db.prepare(`update setting set value = '"damaged"' where key = 'vapid_keys_enc'`).run()
	);
	await page.reload();
	const lost = page.getByTestId('push-keys-lost');
	await expect(lost).toContainText('Tarayıcı bildirimlerinin anahtarları okunamadı');
	await expect(page.getByRole('switch', { name: 'Bu tarayıcıda bildirimleri aç' })).toBeDisabled();
	await expectNoOverflow(page);
	await lost.getByRole('button', { name: 'Yeni anahtar üret…' }).click();
	await ask.getByRole('button', { name: 'Yeni anahtar üret', exact: true }).click();
	await expect(lost).toBeHidden();
	await expect(page.getByTestId('vapid-key')).not.toHaveText(before!);
});

ownTest('clears a channel queue only after the confirm, keeping the channel', async ({ own }) => {
	const { page } = own;
	const id = withDb(
		(db) =>
			(
				db.prepare(`select id from notification_channel where name = 'Hook 2'`).get() as {
					id: string;
				}
			).id
	);
	withDb((db) => {
		// rows earlier tests left on this channel may be sent or given up on while this test runs
		// (regression: the count changed between the confirm and the clear)
		db.prepare(`delete from notification_outbox where channel_id = ?`).run(id);
		const ev = db
			.prepare(
				`insert into notification_event (kind, key, severity, state, title, fired_at)
				 values ('test', 'e2e-clear', 'info', 'resolved', 'Kuyruk testi', ?)`
			)
			.run(new Date().toISOString()).lastInsertRowid;
		const row = db.prepare(
			`insert into notification_outbox (event_id, channel_id, payload, status, attempts, next_at, last_error, created_at)
			 values (?, ?, '{}', ?, ?, ?, 'HTTP 400', ?)`
		);
		const later = new Date(Date.now() + 3_600_000).toISOString();
		const now = new Date().toISOString();
		row.run(ev, id, 'pending', 1, later, now);
		row.run(ev, id, 'dead', 5, later, now);
	});
	const q = { pending: 1, dead: 1 };
	await page.goto('/notifications');
	await openRowMenu(page, 'Hook 2', 'Bekleyenleri temizle…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText(`bekleyen ${q.pending} ve gönderilemeyen ${q.dead} bildirim`);
	await confirm.getByRole('button', { name: 'Kuyruğu temizle' }).click();
	await expect(
		page.getByText(`Hook 2 kanalı: ${q.pending + q.dead} bildirim kuyruktan silindi`)
	).toBeVisible();
	await expect(page.getByTestId('channel-row')).toContainText('Hook 2');
	await expect(page.getByTestId('channel-row')).not.toContainText('bekliyor');
	await page.getByRole('button', { name: 'Hook 2 kanalı işlemleri' }).click();
	await expect(page.getByRole('menuitem', { name: 'Bekleyenleri temizle…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	expect(auditActions()).toContain('notify.channel.clear');
});

ownTest('deletes a channel only after the confirm', async ({ own }) => {
	const { page } = own;
	await page.goto('/notifications');
	await openRowMenu(page, 'Hook 2', 'Sil…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('bekleyen');
	await expect(confirm).toContainText('Hook 2');
	await confirm.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(page.getByTestId('channel-row')).toHaveCount(1);

	await openRowMenu(page, 'Hook 2', 'Sil…');
	await page.getByRole('alertdialog').getByRole('button', { name: 'Kanalı sil' }).click();
	await expect(page.getByText('Hook 2 kanalı silindi')).toBeVisible();
	await expect(page.getByTestId('no-channels')).toBeVisible();
	expect(auditActions()).toContain('notify.channel.delete');
});

ownTest(
	'every notifications tab and dialog fits the screen without sideways scrolling',
	async ({ own }) => {
		const { page } = own;
		for (const tab of ['channels', 'rules', 'events', 'browser']) {
			await page.goto(`/notifications?tab=${tab}`);
			await expect(page.locator('h1')).toHaveCount(1);
			await expectNoOverflow(page);
		}
		await page.goto('/notifications?tab=channels');
		await page.getByRole('button', { name: 'Kanal ekle…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByRole('combobox', { name: 'Kanal türü' }).click();
		await page.getByRole('option', { name: 'Webhook' }).click();
		await expect(dialog.getByTestId('webhook-help')).toBeVisible();
		await expectNoOverflow(page);
	}
);

ownTest('the events tab clears settled events and keeps open alerts', async ({ own }) => {
	const { page } = own;
	const now = new Date().toISOString();
	const cleanup = () =>
		withDb((db) =>
			db
				.prepare(`delete from notification_event where key in ('/clear-open', '/clear-settled')`)
				.run()
		);
	cleanup();
	withDb((db) => {
		const ins = db.prepare(
			`insert into notification_event (kind, key, severity, title, body, data, state, count, fired_at)
			 values ('disk.high', ?, 'warning', ?, '', '{}', ?, 1, ?)`
		);
		ins.run('/clear-settled', 'Settled clear-me', 'resolved', now);
		ins.run('/clear-open', 'Open keep-me', 'firing', now);
	});
	try {
		await page.goto('/notifications?tab=events');
		await expect(page.getByText('Settled clear-me')).toBeVisible();
		await page.getByRole('button', { name: 'Temizle…' }).click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText('Olay geçmişi temizlensin mi?');
		await expect(dialog).toContainText(/\d+ olay/);
		await dialog.getByRole('button', { name: 'Temizle', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page.getByText(/\d+ olay silindi/)).toBeVisible();
		await expect(page.getByText('Settled clear-me')).toHaveCount(0);
		await expect(page.getByText('Open keep-me').first()).toBeVisible();
		expect(auditActions()).toContain('notify.events.clear');
	} finally {
		cleanup();
	}
});
