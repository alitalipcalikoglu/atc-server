import { auditActions, sideBySide, withDb } from './auth';
import type { Locator, Page } from '@playwright/test';
import { noHorizontalOverflow } from './auth';
import {
	appRow,
	expect,
	hydrated,
	ownTest,
	expectSteady,
	closeToasts,
	openPage,
	openSection,
	plainGit,
	startFromFile,
	expectNoOverflow,
	rowMenu,
	project,
	leavesNothing
} from './fixtures';

// The apps pages run on the fake agent (users.*, fs.*, job.runSteps) and the in-process pm2 fake
// (ATC_E2E_FAKE_STATS=1): a successful deploy makes the process "online". Both Playwright projects
// share one database, so every test names its app after its project.

leavesNothing('app');

const GIT = 'git@github.com:acme/shop.git';

async function openCreate(page: Page): Promise<Locator> {
	await page.goto('/apps');
	await page.getByRole('button', { name: 'Yeni uygulama…' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	await plainGit(dialog);
	return dialog;
}

/** Creates an app with a git source and lands on its deploy tab; returns its id. */
async function createApp(page: Page, name: string): Promise<string> {
	const dialog = await openCreate(page);
	await dialog.getByLabel('Ad', { exact: true }).fill(name);
	await dialog.getByLabel('Depo adresi').fill(GIT);
	await startFromFile(dialog, 'server.js');
	await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
	await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);
	return /\/apps\/([\w-]+)\?/.exec(page.url())![1];
}

async function deployFromGit(page: Page): Promise<void> {
	await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Dağıt', exact: true }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('deadbeef');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
}

// regression: the buttons of a long form were below the edge of the window until it was scrolled
ownTest('the button that saves a long form is in sight from the start', async ({ own }) => {
	const { page } = own;
	const dialog = await openCreate(page);
	const submit = dialog.getByRole('button', { name: 'Uygulamayı oluştur' });
	await expect(submit).toBeInViewport({ ratio: 1 });
	// the last fields are not hidden behind it once scrolled to
	const body = dialog.locator('[data-slot="dialog-body"]');
	await body.evaluate((e) => e.scrollTo(0, e.scrollHeight));
	await expect(submit).toBeInViewport({ ratio: 1 });
	const gap = await dialog.evaluate((d) => {
		const foot = d.querySelector('[data-slot="dialog-footer"]')!;
		const last = foot.previousElementSibling!.getBoundingClientRect();
		return foot.getBoundingClientRect().top - last.bottom;
	});
	expect(gap).toBeGreaterThanOrEqual(0);
});

// regression: two people with the same settings open; the later save undid the first in silence
ownTest("a save over somebody else's change is refused", async ({ own }, info) => {
	const { page } = own;
	const id = await createApp(page, `seen-${project(info)}`);
	await page.goto(`/apps/${id}?tab=env`);
	const other = await openPage(page.context());
	await other.goto(`/apps/${id}?tab=env`);
	const save = async (on: Page, text: string) => {
		await on.locator('#app-env').fill(text);
		await on.getByRole('button', { name: 'Kaydet', exact: true }).click();
	};
	await save(other, 'A=1');
	await expect(other.getByText(/kaydedildi/).first()).toBeVisible();
	// once more from the same page: its own save is not somebody else's
	await save(other, 'A=2');
	await expect(other.getByText(/siz düzenlerken değişti/)).toHaveCount(0);
	await other.close();
	await save(page, 'B=1');
	await expect(page.getByText(/siz düzenlerken değişti/)).toBeVisible();
	await page.reload();
	await expect(page.locator('#app-env')).toHaveValue(/A=2/);
});

// user request (2026-12-22): the root folder is asked among the rarely needed settings
ownTest(
	'the new-app dialog asks for the root folder under the advanced settings',
	async ({ own }) => {
		const { page } = own;
		await page.goto('/apps');
		await hydrated(page);
		const dialog = await openCreate(page);
		const root = dialog.getByLabel('Kök klasör', { exact: true });
		await expect(root).toBeHidden();
		await expect(dialog.getByLabel('Depo adresi')).toBeVisible();
		await dialog.getByRole('button', { name: 'Gelişmiş ayarlar' }).click();
		await expect(root).toBeVisible();
		expect(await dialog.getByTestId('app-advanced').locator('[name=rootDir]').count()).toBe(1);
	}
);

ownTest('the apps pages open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/apps');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
	await own.page.goto('/apps/anything');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
});

ownTest(
	'creates an app, validates the git address and lists the port',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const name = `Shop ${project(t)}`;
		const dialog = await openCreate(page);
		await expect(page.locator('h1')).toHaveText('Uygulamalar');
		await expect(page.locator('h1')).toHaveCount(1);

		await dialog.getByLabel('Ad', { exact: true }).fill(name);
		await dialog.getByLabel('Depo adresi').fill('not a url');
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(dialog.getByText('Geçerli bir git adresi girin.')).toBeVisible();
		// the typed values survive the failed submit
		await expect(dialog.getByLabel('Ad', { exact: true })).toHaveValue(name);

		await dialog.getByLabel('Depo adresi').fill(GIT);
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(page).toHaveURL(new RegExp(`/apps/shop-${project(t)}\\?tab=deploy$`));
		await expect(page.locator('h1')).toHaveText(name);
		// the deploy key was generated at creation
		await expect(page.getByTestId('deploy-key')).toContainText('ssh-ed25519');
		await expectNoOverflow(page);

		await page.goto('/apps');
		const row = appRow(page, `shop-${project(t)}`);
		await expect(row).toContainText(name);
		await expect(row.getByTestId('app-port')).toHaveText(/^Port 4\d{3}$/);
		await expect(row.getByTestId('app-status')).toHaveAttribute('data-status', 'none');
		await expect(row).toContainText('Dağıtılmadı');
		// the status badge sits on the name's line, not under it
		expect(await sideBySide(row.getByRole('link', { name }), row.getByTestId('app-status'))).toBe(
			true
		);
		// port and Node version share that line; the usage of a running app is the only line below
		if (t.project.name === 'desktop')
			for (const part of ['app-port', 'app-node'])
				expect(await sideBySide(row.getByRole('link', { name }), row.getByTestId(part))).toBe(true);
		await expectNoOverflow(page);

		// the search narrows the list by name or port and says so when nothing matches
		const search = page.getByRole('searchbox', { name: 'Uygulama ara' });
		await search.fill('no-such-app-xyz');
		await expect(page.getByTestId('app-row')).toHaveCount(0);
		await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
		await search.fill(name.toLowerCase());
		await expect(row).toBeVisible();
		await search.fill('');
	}
);

ownTest(
	'deploys from git, then shows the process and the release',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Deploy ${project(t)}`);

		const confirm = page.getByRole('dialog');
		const job = page.getByTestId('job-dialog');

		await ownTest.step('the remote before a deploy', async () => {
			// nothing deployed yet: the remote head is compared with no commit
			await page.getByRole('button', { name: 'Uzak dalı kontrol et' }).click();
			await expect(page.getByTestId('check-result')).toContainText('Henüz dağıtım yok');
			await expect(page.getByTestId('check-result')).toContainText('aaaaaaa');
		});

		await ownTest.step('the steps of the deploy', async () => {
			// recipe editor: add a step, save, it runs in the deploy
			// regression: the steps were hidden behind a button; they are shown from the start
			await expect(
				page.getByTestId('recipe').getByRole('button', { name: '3 adım' })
			).toHaveAttribute('aria-expanded', 'true');
			// the start is the fixed last step: it says what is started and can be switched off
			const start = page.getByTestId('recipe-start');
			await expect(start).toContainText('Başlat (pm2)');
			await expect(start).toContainText('package.json içindeki start betiği');
			await start.getByRole('switch', { name: 'Dağıtımdan sonra başlat' }).click();
			await expect(start).toHaveAttribute('data-enabled', 'false');
			await expect(start).toContainText('başlatmaz');
			await expect(page.getByText('Dağıtım adımları kaydedildi')).toBeVisible();
			await page.reload();
			await expect(start).toHaveAttribute('data-enabled', 'false');
			await start.getByRole('switch', { name: 'Dağıtımdan sonra başlat' }).click();
			await expect(start).toHaveAttribute('data-enabled', 'true');
			// its toast goes before the next save is checked
			await expect(page.getByText('Dağıtım adımları kaydedildi')).toBeVisible();
			await expect(page.getByText('Dağıtım adımları kaydedildi')).toHaveCount(0, {
				timeout: 15_000
			});
			await page.getByRole('button', { name: 'Adım ekle' }).click();
			const steps = page.getByTestId('recipe-step');
			await expect(steps).toHaveCount(4);
			await steps.last().getByLabel('Adım adı').fill('test');
			await steps.last().getByLabel('Komut').fill('npm test');
			// on phones the creation toast can sit over the button, so click without hit testing
			await page.getByRole('button', { name: 'Adımları kaydet' }).dispatchEvent('click');
			await expect(page.getByText('Dağıtım adımları kaydedildi')).toBeVisible();
			await expectNoOverflow(page);

			// a step can be switched off instead of removed; that is saved at once and the deploy skips it
			await steps.nth(2).getByRole('switch', { name: 'prune adımı dağıtımda çalışsın' }).click();
			await expect(steps.nth(2)).toHaveAttribute('data-enabled', 'false');
			await expect(page.getByRole('button', { name: 'Adımları kaydet' })).toBeEnabled();
			await page.reload();
			await expect(
				page.getByTestId('recipe').getByRole('button', { name: '4 adım' })
			).toHaveAttribute('aria-expanded', 'true');
			await expect(steps).toHaveCount(4);
			await expect(
				steps.nth(2).getByRole('switch', { name: 'prune adımı dağıtımda çalışsın' })
			).not.toBeChecked();
		});

		await ownTest.step('deploy from git', async () => {
			await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
			await expect(confirm).toContainText('Önceki sürüm geri alma için saklanır');
			await confirm.getByRole('button', { name: 'Dağıt', exact: true }).click();
			await expect(job).toContainText('deadbeef');
			await expect(job).toContainText('fake: npm test');
			await expect(job).toContainText('prune: switched off, skipped');
			await expect(job).not.toContainText('fake: npm prune');
			await expect(job).toContainText('Tamamlandı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		});

		await ownTest.step('run a script of the release', async () => {
			// the release's package.json scripts are listed and run as a job after a confirm
			const scripts = page.getByTestId('app-scripts');
			await expect(scripts.locator('[data-script]')).toHaveCount(3);
			await expect(scripts.locator('[data-script="build"]')).toContainText('vite build');
			await scripts
				.locator('[data-script="build"]')
				.getByRole('button', { name: 'Çalıştır…' })
				.click();
			const runDialog = page.getByRole('dialog', { name: 'build betiğini çalıştır' });
			await expect(runDialog).toContainText('“vite build” komutu');
			await runDialog.getByRole('button', { name: 'Çalıştır', exact: true }).click();
			await expect(job).toContainText('fake: npm run build');
			await expect(job).toContainText('Tamamlandı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
			// the next one opens as well: the same script again, after a cancel, and another one
			const run = (name: string) =>
				scripts
					.locator(`[data-script="${name}"]`)
					.getByRole('button', { name: 'Çalıştır…' })
					.click();
			await run('build');
			await runDialog.getByRole('button', { name: 'Vazgeç' }).click();
			await expect(runDialog).toBeHidden();
			await run('build');
			await runDialog.getByRole('button', { name: 'Çalıştır', exact: true }).click();
			await expect(job).toContainText('Tamamlandı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
			const other = (await scripts
				.locator('[data-script]:not([data-script="build"])')
				.first()
				.getAttribute('data-script'))!;
			await run(other);
			await expect(page.getByRole('dialog', { name: `${other} betiğini çalıştır` })).toBeVisible();
			await page.keyboard.press('Escape');
		});

		await ownTest.step('the process and its use', async () => {
			// the remote head moved on from the deployed commit
			await page.getByRole('button', { name: 'Uzak dalı kontrol et' }).click();
			await expect(page.getByTestId('check-result')).toHaveAttribute('data-state', 'behind');
			await expect(page.getByTestId('check-result')).toContainText('Yeni commit var: aaaaaaa');

			await page.getByRole('tab', { name: 'Genel bakış' }).click();
			await expect(page).toHaveURL(/tab=overview/);
			await expect(page.getByTestId('process-status')).toHaveAttribute('data-status', 'online');
			await expect(page.getByTestId('process-status')).toContainText('Çalışıyor');
			// the process card and the linked-sites card share a row on wide screens
			const cards = [
				page.getByRole('heading', { name: 'Süreç', exact: true }),
				page.getByRole('heading', { name: 'Bağlı siteler' })
			];
			expect(await sideBySide(cards[0], cards[1])).toBe(t.project.name === 'desktop');
			await expect(page.getByText('Bellek', { exact: true }).first()).toBeVisible();
			// the resource history: sampled every minute, so a fresh app may have none yet
			const usage = page.getByTestId('usage-history');
			await expect(usage.getByRole('img', { name: 'İşlemci grafiği' })).toBeVisible();
			await expectSteady(usage, async () => {
				await page.getByRole('radio', { name: '1 saat', exact: true }).click();
				await expect(usage.getByTestId('history-charts')).toHaveAttribute('data-range', '1h');
			});
			const api = await page.request.get(`/api/apps/${encodeURIComponent(id)}/usage?range=7d`);
			expect(api.status()).toBe(200);
			expect(Array.isArray(((await api.json()) as { points: unknown }).points)).toBe(true);
			await expectNoOverflow(page);
		});

		await ownTest.step('the release and its log', async () => {
			await page.getByRole('tab', { name: 'Sürümler' }).click();
			const rows = page.getByTestId('release-row');
			await expect(rows).toHaveCount(1);
			await expect(rows.first()).toContainText('Başarılı');
			await expect(rows.first()).toContainText('deadbee');
			await expect(rows.first().getByTestId('release-current')).toBeVisible();
			await rowMenu(rows.first(), 'Günlüğü göster…');
			const logDialog = page.getByTestId('release-log-dialog');
			await expect(logDialog).toContainText('deadbeef');
			// the log dialog grows through three preset sizes (phones are full width: no switch there)
			await expect(logDialog).toHaveAttribute('data-size', 'sm');
			const sizes = logDialog.getByRole('group', { name: 'Pencere boyutu' });
			if (t.project.name === 'phone') {
				await expect(sizes).toBeHidden();
			} else {
				await expect(sizes.getByRole('button')).toHaveText(['S', 'M', 'L']);
				await sizes.getByRole('button', { name: 'Büyük' }).click();
				await expect(logDialog).toHaveAttribute('data-size', 'lg');
				await expect(sizes.getByRole('button', { name: 'Büyük' })).toHaveAttribute(
					'aria-pressed',
					'true'
				);
				await sizes.getByRole('button', { name: 'Orta' }).click();
				await expect(logDialog).toHaveAttribute('data-size', 'md');
			}
			await logDialog.getByRole('button', { name: 'Kapat', exact: true }).click();
			await expectNoOverflow(page);
		});

		await ownTest.step('the list of apps', async () => {
			await page.goto('/apps');
			const row = appRow(page, id);
			await expect(row.getByTestId('app-status')).toHaveAttribute('data-status', 'online');
			await expect(row.getByTestId('app-usage')).toHaveText(
				/^\s*RAM .+ · CPU .+ · \d+ yeniden başlatma · .+ çevrimiçi\s*$/
			);
			await expectNoOverflow(page);
		});
	}
);

ownTest(
	'environment variables reject reserved keys and offer a restart',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Env ${project(t)}`);
		await deployFromGit(page);
		await page.goto(`/apps/${id}?tab=env`);
		await expect(page.locator('h1')).toHaveText(`Env ${project(t)}`);

		const field = page.getByRole('textbox', { name: 'Değişkenler' });
		const env = page.getByTestId('runtime-env');

		await ownTest.step('what is refused and warned of', async () => {
			await field.fill('PORT=80\nFOO=bar');
			await page.getByRole('button', { name: 'Kaydet' }).click();
			// the help text says the same words, so look at the error itself
			await expect(
				page.getByRole('alert').filter({ hasText: 'PORT panel tarafından ayarlanır' })
			).toBeVisible();
			await expect(field).toHaveValue('PORT=80\nFOO=bar');

			// regression: nothing said what a name the dynamic loader obeys does
			await expect(page.getByTestId('env-loader')).toHaveCount(0);
			await field.fill('FOO=bar\n# LD_AUDIT=off\nLD_PRELOAD=/srv/lib/fast.so');
			await expect(page.getByTestId('env-loader')).toContainText('LD_PRELOAD: bu adlar');
			await expect(page.getByTestId('env-loader')).not.toContainText('LD_AUDIT');
			await expectNoOverflow(page);
		});

		await ownTest.step('save and restart', async () => {
			await field.fill('FOO=bar\nGREETING="hello world"\nAPI_TOKEN=s3cret-token');
			await expect(page.getByTestId('env-loader')).toHaveCount(0);
			await page.getByRole('button', { name: 'Kaydet' }).click();
			await expect(
				page.getByText('Değişiklik bir sonraki dağıtımda ya da yeniden başlatmada')
			).toBeVisible();
			await expectNoOverflow(page);

			// the message of the save lies over the button on a phone until it is closed
			await closeToasts(page);
			await page.getByRole('button', { name: 'Şimdi yeniden başlat…' }).click();
			const confirm = page.getByRole('dialog');
			await expect(confirm).toContainText('Dosyalar, sürümler ve ayarlar korunur');
			// what a restart does is spelled out: no deploy, the saved settings are applied
			await expect(confirm).toContainText('Bu bir dağıtım değildir');
			await expect(confirm).toContainText('ortam değişkenleri');
			await confirm.getByRole('button', { name: 'Yeniden başlat', exact: true }).click();
			await expect(page.getByText(`Env ${project(t)} yeniden başlatıldı`)).toBeVisible();
		});

		await ownTest.step('what the process runs with', async () => {
			// the overview shows what the running process was started with; secrets stay dotted
			await page.goto(`/apps/${id}`);
			await hydrated(page);
			await page.getByRole('button', { name: 'Çalışma ortamı…' }).click();
			await expect(env.locator('[data-env-key="FOO"]')).toContainText('bar');
			await expect(env.locator('[data-env-key="PORT"]')).toBeVisible();
			await expect(env.locator('[data-env-key="API_TOKEN"]')).not.toContainText('s3cret-token');
			await env.getByLabel('Gizli değerleri göster').click();
			await expect(env.locator('[data-env-key="API_TOKEN"]')).toContainText('s3cret-token');
			// pm2's own bookkeeping stays out unless asked for
			await expect(env.locator('[data-env-key="pm_id"]')).toHaveCount(0);
			await env.getByLabel("pm2'nin kendi değişkenlerini göster").click();
			await expect(env.locator('[data-env-key="pm_id"]')).toBeVisible();
			await env.getByLabel('Değişken ara').fill('greet');
			await expect(env.locator('[data-env-key]')).toHaveCount(1);
			await expectNoOverflow(page);
			await env.getByRole('button', { name: 'Kapat', exact: true }).first().click();
		});

		await ownTest.step('the run mode', async () => {
			// stored (encrypted) and shown again after a reload
			await page.goto(`/apps/${id}?tab=env`);
			await expect(page.getByRole('textbox', { name: 'Değişkenler' })).toHaveValue(
				'FOO=bar\nGREETING="hello world"\nAPI_TOKEN=s3cret-token'
			);

			// NODE_ENV comes from the run mode: a preset or a custom value, kept across reloads
			const mode = page.getByRole('combobox', { name: 'Çalışma modu' });
			await expect(mode).toContainText('production');
			await mode.click();
			await page.getByRole('option', { name: 'Özel değer' }).click();
			await page.getByLabel('Özel NODE_ENV').fill('not valid!');
			await page.getByRole('button', { name: 'Kaydet' }).click();
			await expect(page.getByText('Geçerli bir NODE_ENV değeri girin.')).toBeVisible();
			await page.getByLabel('Özel NODE_ENV').fill('staging');
			await page.getByRole('button', { name: 'Kaydet' }).click();
			await expect(page.getByText('Ortam değişkenleri kaydedildi')).toBeVisible();
			await page.goto(`/apps/${id}?tab=env`);
			await expect(page.getByRole('combobox', { name: 'Çalışma modu' })).toContainText(
				'Özel değer'
			);
			await expect(page.getByLabel('Özel NODE_ENV')).toHaveValue('staging');
		});

		await ownTest.step('unsaved text is asked about', async () => {
			// regression: text that was typed and not saved was lost without a question when
			// the page was left (another tab of it, the back gesture)
			// reached inside the app, so the step back is one the panel can ask about (a step back
			// out of the document is the browser's own question)
			await page.getByRole('tab', { name: 'Genel bakış' }).click();
			await expect(page).not.toHaveURL(/tab=env/);
			await page.getByRole('tab', { name: 'Ortam değişkenleri' }).click();
			const text = page.getByRole('textbox', { name: 'Değişkenler' });
			await text.fill('FOO=not saved yet');
			await page.getByRole('tab', { name: 'Genel bakış' }).click();
			const ask = page.getByRole('alertdialog');
			await expect(ask).toContainText('Kaydedilmemiş değişiklikler var');
			await ask.getByRole('button', { name: 'Vazgeç' }).click();
			await expect(page).toHaveURL(/tab=env/);
			// the refused tab is not the marked one, and the text is still on the screen
			await expect(page.getByRole('tab', { name: 'Ortam değişkenleri' })).toHaveAttribute(
				'aria-selected',
				'true'
			);
			await expect(text).toBeVisible();
			await expect(text).toHaveValue('FOO=not saved yet');
			await page.goBack();
			await expect(ask).toContainText('Kaydedilmemiş değişiklikler var');
			await ask.getByRole('button', { name: 'Vazgeç' }).click();
			await expect(text).toHaveValue('FOO=not saved yet');
			await page.getByRole('tab', { name: 'Genel bakış' }).click();
			await ask.getByRole('button', { name: 'Kaydetmeden ayrıl' }).click();
			await expect(page).not.toHaveURL(/tab=env/);
			await expect(ask).toHaveCount(0);
		});
	}
);

ownTest(
	'logs show the last lines, follow live and can be cleared',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Logs ${project(t)}`);
		await deployFromGit(page);
		await page.goto(`/apps/${id}?tab=logs`);

		const rows = page.getByTestId('log-row');
		await expect(rows.first()).toContainText(`app-${id} listening on port 4000`);
		await expect(rows.nth(1)).toContainText('GET / 200');

		// the error stream is empty
		await page.getByRole('radio', { name: 'Hatalar' }).click();
		await expect(page.getByText('Günlük boş')).toBeVisible();
		await page.getByRole('radio', { name: 'Çıktı' }).click();

		await page.getByRole('switch', { name: 'Canlı akış' }).click();
		await expect(rows.filter({ hasText: 'tick 1' }).first()).toBeVisible();
		await expectNoOverflow(page);
		await page.getByRole('switch', { name: 'Canlı akış' }).click();

		await page.getByRole('button', { name: 'Günlükleri temizle…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('yeniden başlamaz');
		await confirm.getByRole('button', { name: 'Günlükleri temizle', exact: true }).click();
		await expect(page.getByText(`Logs ${project(t)} günlükleri temizlendi`)).toBeVisible();
		// the confirm closes on its own once the action is sent
		await expect(confirm).toHaveCount(0);
	}
);

ownTest('restarts and stops a running app after a confirm', async ({ own }, t) => {
	const { page } = own;
	const id = await createApp(page, `Ctl ${project(t)}`);
	await deployFromGit(page);
	await page.goto(`/apps/${id}`);

	// user request: the process controls are icons at the right of the tab row, on every tab;
	// the runtime environment leads the overview's own row
	const tabButtons = page.getByTestId('tab-buttons');
	for (const name of ['Yeniden başlat…', 'Durdur…'])
		await expect(tabButtons.getByRole('button', { name })).toBeVisible();
	await expect(
		page.getByTestId('process-actions').getByRole('button').first()
	).toHaveAccessibleName('Çalışma ortamı…');
	await page.getByRole('tab', { name: 'Günlükler' }).click();
	await expect(page).toHaveURL(/tab=logs/);
	await expect(tabButtons.getByRole('button', { name: 'Yeniden başlat…' })).toBeVisible();
	await page.getByRole('tab', { name: 'Genel bakış' }).click();
	await expect(page).toHaveURL(/tab=overview/);

	await page.getByRole('button', { name: 'Yeniden başlat…' }).click();
	const restart = page.getByRole('dialog');
	await expect(restart).toContainText('Birkaç saniye yanıt veremez');
	await restart.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(restart).toBeHidden();
	await page.getByRole('button', { name: 'Yeniden başlat…' }).click();
	await restart.getByRole('button', { name: 'Yeniden başlat', exact: true }).click();
	await expect(page.getByText(`Ctl ${project(t)} yeniden başlatıldı`)).toBeVisible();

	// reload needs cluster mode, so it is not offered here
	await expect(page.getByRole('button', { name: 'Yeniden yükle…' })).toHaveCount(0);

	await page.getByRole('button', { name: 'Durdur…' }).click();
	const stop = page.getByRole('alertdialog');
	await expect(stop).toContainText('yeniden başlatılana kadar');
	// regression: the stop showed no loader; the confirm now waits, its button
	// turning and the global loader running, until the page shows the process stopped
	let release = (): void => undefined;
	const held = new Promise<void>((r) => (release = r));
	const stopping = (url: URL) => url.search.endsWith('/process');
	await page.route(stopping, async (route) => {
		await held;
		await route.continue();
	});
	const submit = stop.getByRole('button', { name: 'Durdur', exact: true });
	await submit.click();
	await expect(page.getByTestId('global-loader')).toHaveAttribute('data-state', 'loading');
	await expect(stop).toBeVisible();
	await expect(submit).toHaveAttribute('aria-busy', 'true');
	release();
	await expect(stop).toBeHidden();
	await page.unroute(stopping);
	await expect(page.getByTestId('process-status')).toHaveAttribute('data-status', 'stopped');
	await expect(page.getByTestId('global-loader')).toHaveAttribute('data-state', 'idle');

	// from the list: start again through the row menu
	await page.goto('/apps');
	const row = appRow(page, id);
	await rowMenu(row, 'Başlat…');
	// the start says what it does: no deploy, the saved settings, and how the start file is found
	await expect(page.getByRole('dialog')).toContainText('Bu bir dağıtım değildir');
	await expect(page.getByRole('dialog')).toContainText('package.json içindeki start betiği');
	await page.getByRole('dialog').getByRole('button', { name: 'Başlat', exact: true }).click();
	await expect(row.getByTestId('app-status')).toHaveAttribute('data-status', 'online');

	// the user asked: the pm2 process can be removed (a changed start file), then started afresh
	await page.goto(`/apps/${id}`);
	await page.getByRole('button', { name: 'pm2 sürecini sil…' }).click();
	const remove = page.getByRole('alertdialog');
	await expect(remove).toContainText('Dosyalar, sürümler ve ayarlar silinmez');
	await expect(remove).toContainText('başlatılacak dosyayı yeniden arar');
	await remove.getByRole('button', { name: 'Süreci sil', exact: true }).click();
	await expect(page.getByTestId('process-status')).toHaveAttribute('data-status', 'none');
	await expect(page.getByText("pm2'de bu uygulamanın süreci yok")).toBeVisible();
	await page.getByRole('button', { name: 'Başlat…' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Başlat', exact: true }).click();
	await expect(page.getByTestId('process-status')).toHaveAttribute('data-status', 'online');
});

ownTest(
	'the outgoing traffic of an app is limited to what is written',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Egress ${project(t)}`);
		await page.goto(`/apps/${id}?tab=settings`);
		const form = page.getByTestId('egress');
		const only = form.getByRole('switch', { name: 'Yalnız yazdığım adreslere bağlansın' });
		const list = form.getByLabel('İzin verilen adresler');
		const apply = form.getByRole('button', { name: 'Uygula', exact: true });
		await expect(list).toHaveCount(0);
		await only.click();
		await list.fill('api.example.test:443\nhttps://example.test/a');
		await apply.click();
		await expect(
			form.getByText('Anlaşılmayan satır: https://example.test/a').first()
		).toBeVisible();
		await list.fill('api.example.test:443\nunknown.example.test');
		await apply.click();
		await expect(page.getByText('Çıkış trafiği sınırlandı')).toBeVisible();
		await expect(form.getByText(/^unknown\.example\.test: şu an/)).toBeVisible();
		// what was refused is one click away from the list
		await form.getByRole('button', { name: '198.51.100.20:443 adresini listeye ekle' }).click();
		await expect(list).toHaveValue(/\n198\.51\.100\.20:443$/);
		await expectNoOverflow(page);
		await apply.click();
		await expect(form.getByTestId('walls-refused')).toHaveCount(0);
		await page.reload();
		await expect(list).toHaveValue('api.example.test:443\nunknown.example.test\n198.51.100.20:443');
		await only.click();
		await apply.click();
		await expect(page.getByText('Çıkış trafiği serbest')).toBeVisible();
		await page.reload();
		await expect(only).not.toBeChecked();
	}
);

ownTest(
	'a new app reaches only the services it is given',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const other = `Neighbour ${project(t)}`;
		await createApp(page, other);
		const id = await createApp(page, `Reach ${project(t)}`);
		await page.goto(`/apps/${id}?tab=settings`);
		const form = page.getByTestId('reach');
		const only = form.getByRole('switch', { name: 'Yalnız seçtiğim servislere bağlansın' });
		const apply = form.getByRole('button', { name: 'Uygula', exact: true });
		const ports = form.getByLabel('Öbür portlar');
		await expect(only).toBeChecked();
		const neighbour = form.getByRole('checkbox', { name: `${other} (uygulama)` });
		await expect(neighbour).not.toBeChecked();
		// the app itself is not in its own list
		await expect(form.getByRole('checkbox', { name: /^Reach/ })).toHaveCount(0);
		await neighbour.click();
		await ports.fill('70000');
		await apply.click();
		await expect(form.getByText('Geçersiz port: 70000').first()).toBeVisible();
		await ports.fill('');
		// what was refused is one click away from being open
		await form.getByRole('button', { name: 'Port 6400 adresini listeye ekle' }).click();
		await expect(ports).toHaveValue('6400');
		await expectNoOverflow(page);
		await apply.click();
		await expect(page.getByText('Uygulama yalnız seçtiğiniz servislere bağlanır')).toBeVisible();
		await page.reload();
		await expect(neighbour).toBeChecked();
		await expect(ports).toHaveValue('6400');
		await only.click();
		await apply.click();
		await expect(page.getByText('Uygulama sunucudaki bütün servislere bağlanabilir')).toBeVisible();
		await page.reload();
		await expect(only).not.toBeChecked();
	}
);

ownTest(
	'settings save, offer cluster mode and the app can be deleted',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Cfg ${project(t)}`);
		await page.goto(`/apps/${id}?tab=settings`);

		// the mode is always shown; with one instance it is fixed to fork
		await expect(page.getByRole('combobox', { name: 'Çalışma kipi' })).toBeDisabled();
		await page.getByLabel('Örnek sayısı').fill('2');
		await expect(page.getByRole('combobox', { name: 'Çalışma kipi' })).toBeEnabled();
		await page.getByRole('combobox', { name: 'Çalışma kipi' }).click();
		await page.getByRole('option', { name: 'Küme (cluster)' }).click();
		await startFromFile(page, 'build/index.js');
		await page.getByLabel('Argümanlar').fill('--flag "two words"');
		await page.getByLabel('Bellek sınırı').fill('512');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`Cfg ${project(t)} ayarları kaydedildi`)).toBeVisible();
		await page.reload();
		await expect(page.getByLabel('Örnek sayısı')).toHaveValue('2');
		await expect(page.getByLabel('Başlangıç dosyası')).toHaveValue('build/index.js');
		await expect(page.getByLabel('Argümanlar')).toHaveValue('--flag "two words"');
		await expect(page.getByLabel('Bellek sınırı')).toHaveValue('512');

		await page.getByLabel('Başlangıç dosyası').fill('/etc/passwd');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText('Sürüm dizinine göre bir yol yazın').first()).toBeVisible();
		await expectNoOverflow(page);

		await page.getByRole('button', { name: 'Uygulamayı sil…' }).click();
		const del = page.getByRole('alertdialog');
		await expect(del).toContainText(`app-${id}`);
		await expect(del).toContainText(`/srv/apps/${id}`);
		await expect(del).toContainText('devre dışı bırakılır');
		// regression: the confirm closed at once; it now waits, its button turning, for the answer
		let release = (): void => undefined;
		const held = new Promise<void>((r) => (release = r));
		const deleting = (url: URL) => url.search.endsWith('/delete');
		await page.route(deleting, async (route) => {
			await held;
			await route.continue();
		});
		const submit = del.getByRole('button', { name: 'Uygulamayı sil', exact: true });
		await submit.click();
		await expect(page.getByTestId('global-loader')).toHaveAttribute('data-state', 'loading');
		await expect(del).toBeVisible();
		await expect(submit).toHaveAttribute('aria-busy', 'true');
		release();
		await expect(page).toHaveURL(/\/apps$/);
		await page.unroute(deleting);
		await expect(appRow(page, id)).toHaveCount(0);
	}
);

ownTest(
	'an app without a start file runs every entry of its ecosystem file',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const name = `Workers ${project(t)}`;
		const dialog = await openCreate(page);
		await dialog.getByLabel('Ad', { exact: true }).fill(name);
		await dialog.getByLabel('Depo adresi').fill('git@github.com:acme/workers.git');
		// the process and the advanced settings start closed in the window
		for (const part of ['Süreç', 'Gelişmiş ayarlar'])
			await expect(dialog.getByRole('button', { name: part, exact: true })).toHaveAttribute(
				'aria-expanded',
				'false'
			);
		await openSection(dialog, 'Süreç');
		// the start is found by itself unless chosen: the release's ecosystem file decides
		await expect(dialog.getByRole('combobox', { name: 'Başlatma' })).toHaveText(
			'Kendiliğinden bulunsun'
		);
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);
		const id = /\/apps\/([\w-]+)\?/.exec(page.url())![1];

		await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Dağıt', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('ecosystem.config.cjs (web, worker)');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();

		// The Files tab is confined to the app directory, lists the release's config files and
		// opens them in the editor window.
		await page.getByRole('tab', { name: 'Dosyalar' }).click();
		await expect(page).toHaveURL(/\?tab=files$/);
		// a terminal opens on the page, as the app's own account
		await page.getByTestId('files-terminal').click();
		const shell = page.getByTestId('terminal-dialog');
		await expect(shell.locator('.xterm-rows')).toContainText(`as app-${id}`, { timeout: 15_000 });
		await page.keyboard.type('exit');
		await page.keyboard.press('Enter');
		await expect(shell.getByText(/Kabuk çıktı/)).toBeVisible();
		await shell.getByRole('button', { name: 'Pencereyi kapat' }).click();
		await expect(page).toHaveURL(/\?tab=files$/);
		const config = page.getByTestId('app-config-files');
		await expect(config.locator('[data-config-file="ecosystem.config.cjs"]')).toBeVisible();
		await expect(config.locator('[data-config-file="package.json"]')).toHaveCount(0);
		const crumbs = page.getByRole('navigation', { name: 'Klasör yolu' });
		await expect(crumbs).toContainText(id);
		await expect(crumbs).not.toContainText('srv');
		await page.goto(`/apps/${id}?tab=files&path=${encodeURIComponent('/etc')}`);
		await expect(crumbs).toHaveText(id);
		await page.getByRole('button', { name: 'Yeni klasör…' }).click();
		const folder = page.getByRole('dialog');
		await folder.getByLabel('Ad', { exact: true }).fill('notlar');
		await folder.getByRole('button', { name: 'Klasör oluştur' }).click();
		const row = page.locator('[data-testid="file-row"][data-name="notlar"]');
		await expect(row).toHaveAttribute('data-type', 'dir');
		await row.getByRole('button', { name: 'notlar için işlemler' }).click();
		await page.getByRole('menuitem', { name: 'Sil…', exact: true }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(row).toHaveCount(0);
		// the editor opens as a window over the tab and leaves it as it was
		await config.getByRole('button', { name: 'Düzenle' }).click();
		const editor = page.getByTestId('file-editor');
		await expect(editor.getByTestId('editor')).toHaveValue('module.exports={apps:[]}');
		await page.keyboard.press('Escape');
		await expect(editor).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`/apps/${id}\\?tab=files`));

		await page.getByRole('tab', { name: 'Genel bakış' }).click();
		await expect(page.getByTestId('process-status')).toHaveAttribute('data-status', 'online');
		const procs = page.getByTestId('app-processes');
		await expect(procs.locator('[data-process="web"]')).toContainText('Çalışıyor');
		await expect(procs.locator('[data-process="worker"]')).toContainText('Çalışıyor');
		await expectNoOverflow(page);

		// stopping the app stops every entry
		await page.getByRole('button', { name: 'Durdur…' }).click();
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Durdur', exact: true })
			.click();
		await expect(page.getByTestId('process-status')).toHaveAttribute('data-status', 'stopped');
		await expect(procs.locator('[data-process="worker"]')).toContainText('Durdu');

		await page.goto('/apps');
		await rowMenu(appRow(page, id), 'Uygulamayı sil…');
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Uygulamayı sil', exact: true })
			.click();
		await expect(appRow(page, id)).toHaveCount(0);
	}
);

ownTest('deletes an app from the list with a confirm', async ({ own }, t) => {
	const { page } = own;
	const id = await createApp(page, `Gone ${project(t)}`);
	await page.goto('/apps');
	const row = appRow(page, id);
	// the menu is as wide as its longest item: the delete entry stays on one line
	await row.getByRole('button', { name: /için işlemler$/ }).click();
	const item = page.getByRole('menuitem', { name: 'Uygulamayı sil…' });
	const box = await item.boundingBox();
	expect(box && box.height).toBeLessThan(44);
	await page.keyboard.press('Escape');
	await rowMenu(row, 'Uygulamayı sil…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText(`/srv/apps/${id}`);
	await confirm.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(row).toBeVisible();
	// regression: the dialog closed at once and nothing showed until the list changed; now the
	// button turns and the global loader runs until the page shows the app gone
	let release = (): void => undefined;
	const held = new Promise<void>((r) => (release = r));
	await page.route('**/__data.json*', async (route) => {
		await held;
		await route.continue();
	});
	await rowMenu(row, 'Uygulamayı sil…');
	const submit = confirm.getByRole('button', { name: 'Uygulamayı sil', exact: true });
	await submit.click();
	await expect(page.getByTestId('global-loader')).toHaveAttribute('data-state', 'loading');
	await expect(confirm).toBeVisible();
	await expect(submit).toBeDisabled();
	release();
	await expect(confirm).toBeHidden();
	await expect(row).toHaveCount(0);
	await expect(page.getByTestId('global-loader')).toHaveAttribute('data-state', 'idle');
	await page.unroute('**/__data.json*');
});

ownTest(
	'Node versions: find, install as a job and remove',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		// the two projects share one runtime list, so each installs its own major
		const major = project(t) === 'desktop' ? '22' : '23';
		const version = `v${major}.11.0`;
		await page.goto('/apps');
		await page.getByRole('tab', { name: 'Sürümler', exact: true }).click();
		await expect(page).toHaveURL(/tab=runtimes/);
		await expect(page.getByRole('button', { name: 'Yeni uygulama…' })).toHaveCount(0);
		await expect(page.getByTestId('runtimes-table')).toContainText('v26.15.0');
		await expectNoOverflow(page);

		await page.getByLabel('Sürüm', { exact: true }).fill('lts/*');
		await page.getByRole('button', { name: 'Sürümü bul' }).click();
		await expect(page.getByText('v24, 24.x ya da 24.11 gibi').first()).toBeVisible();

		// an LTS line is marked, a short-lived one is offered with a warning (ranges: unit tests)
		const found = page.getByTestId('runtime-found');
		await page.getByLabel('Sürüm', { exact: true }).fill('24');
		await page.getByRole('button', { name: 'Sürümü bul' }).click();
		await expect(found).toContainText('v24.11.0 bulundu.');
		await expect(found).toContainText('LTS');
		await expect(found.getByTestId('node-not-lts')).toHaveCount(0);
		await page.getByLabel('Sürüm', { exact: true }).fill('25');
		await page.getByRole('button', { name: 'Sürümü bul' }).click();
		await expect(found).toContainText('v25.11.0 bulundu.');
		await expect(found.getByTestId('node-not-lts')).toContainText('v25.11.0 bir LTS sürümü değil');

		await page.getByLabel('Sürüm', { exact: true }).fill(`v${major}`);
		await page.getByRole('button', { name: 'Sürümü bul' }).click();
		await expect(found).toContainText(`${version} bulundu.`);
		// 22 is an LTS line, 23 is not
		await expect(found.getByTestId('node-not-lts')).toHaveCount(major === '22' ? 0 : 1);
		await page.getByRole('button', { name: `${version} kur…` }).click();
		const confirm = page.getByRole('dialog');
		await expect(confirm).toContainText('birkaç dakika sürebilir');
		await confirm.getByRole('button', { name: 'Kur', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('verified sha256');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		const row = page.locator(`[data-testid="runtime-row"][data-version="${version}"]`);
		await expect(row).toBeVisible();
		// the installed list has a header search like every other list
		const search = page.getByRole('searchbox', { name: 'Sürüm ara' });
		await search.fill('no-such-version');
		await expect(page.getByTestId('runtime-row')).toHaveCount(0);
		await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
		await search.fill(version);
		await expect(row).toBeVisible();
		await search.fill('');
		await expect(row).toContainText('0 uygulama');
		await expectNoOverflow(page);

		// a version an app uses cannot be removed
		const id = await createApp(page, `Pinned ${project(t)}`);
		await page.goto(`/apps/${id}?tab=settings`);
		await page.getByRole('combobox', { name: 'Node sürümü' }).click();
		await page.getByRole('option', { name: version }).click();
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`Pinned ${project(t)} ayarları kaydedildi`)).toBeVisible();
		await page.goto('/apps?tab=runtimes');
		await expect(row).toContainText('1 uygulama');
		await expect(row.getByRole('button', { name: `${version} sürümünü kaldır` })).toBeDisabled();

		// free again: remove it
		await page.goto(`/apps/${id}?tab=settings`);
		await page.getByRole('combobox', { name: 'Node sürümü' }).click();
		await page.getByRole('option', { name: 'Sistem varsayılanı' }).click();
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`Pinned ${project(t)} ayarları kaydedildi`)).toBeVisible();
		await page.goto('/apps?tab=runtimes');
		// the round button of the background work lies over the corner of the page: the page ends
		// later while it shows, so a last row's button can be scrolled out from under it (WebKit)
		await expect(page.getByTestId('job-tray')).toBeVisible();
		expect(
			await page.locator('main#content').evaluate((el) => getComputedStyle(el, '::after').height)
		).toBe('56px');
		await row.getByRole('button', { name: `${version} sürümünü kaldır` }).click();
		const remove = page.getByRole('alertdialog');
		await expect(remove).toContainText(`/opt/atc-server/runtimes/${version}`);
		await remove.getByRole('button', { name: 'Sürümü kaldır' }).click();
		await expect(row).toHaveCount(0);
	}
);

ownTest(
	'the releases tab tracks release directories: browses, removes failed and unrecorded ones',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		// the first deploy fails (no release to fall back to) and leaves its directory behind
		const dialog = await openCreate(page);
		await dialog.getByLabel('Ad', { exact: true }).fill(`Cleanup ${project(t)}`);
		await dialog.getByLabel('Depo adresi').fill('git@github.com:acme/broken.git');
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);
		const id = /\/apps\/([\w-]+)\?/.exec(page.url())![1];
		await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Dağıt', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('repository not found');
		await expect(job).toContainText('Başarısız');
		// above the raw log: what went wrong and what to do
		await expect(job.getByTestId('deploy-diagnosis')).toContainText('Depoya erişilemedi');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();

		// then a working source deploys fine
		await page.getByLabel('Depo adresi').fill('git@github.com:acme/workers.git');
		await page.getByRole('button', { name: 'Kaynağı kaydet' }).click();
		await expect(page.getByText('Kaynak kaydedildi')).toBeVisible();
		await deployFromGit(page);

		// a directory nobody recorded, as an interrupted run would leave it
		await page.goto(`/apps/${id}?tab=files&path=${encodeURIComponent(`/srv/apps/${id}/releases`)}`);
		await page.getByRole('button', { name: 'Yeni klasör…' }).click();
		const folder = page.getByRole('dialog');
		await folder.getByLabel('Ad', { exact: true }).fill('20200101T000000Z');
		await folder.getByRole('button', { name: 'Klasör oluştur' }).click();
		await expect(
			page.locator('[data-testid="file-row"][data-name="20200101T000000Z"]')
		).toBeVisible();

		await page.getByRole('tab', { name: 'Sürümler' }).click();
		await expect(page).toHaveURL(/tab=releases$/);
		// what the failed deploy fetched is gone already: the live release and the unrecorded one
		await expect(page.getByTestId('releases-disk')).toContainText('2 sürüm klasörü');
		const rows = page.getByTestId('release-row');
		await expect(rows).toHaveCount(2);
		const current = rows.filter({ has: page.getByTestId('release-current') });
		const failed = page.locator('[data-testid="release-row"][data-status="failed"]');
		await expect(failed).toHaveCount(1);
		await expectNoOverflow(page);

		// "Files…" opens the release directory in a dialog that is URL state
		await rowMenu(current, 'Dosyalar…');
		const files = page.getByTestId('release-files-dialog');
		await expect(files).toBeVisible();
		await expect(page).toHaveURL(/tab=releases&release=[\w-]+$/);
		await expect(
			files.locator('[data-testid="file-row"][data-name="ecosystem.config.cjs"]')
		).toBeVisible();
		await files.getByRole('button', { name: 'Pencereyi kapat' }).click();
		await expect(files).toHaveCount(0);
		await expect(page).toHaveURL(/tab=releases$/);

		// the current release cannot be deleted; a failed one can, here all of them at once
		await rowMenu(current, 'Günlüğü göster…');
		await expect(page.getByRole('menuitem', { name: 'Sil…' })).toHaveCount(0);
		await page
			.getByTestId('release-log-dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.click();
		await page.getByRole('button', { name: 'Başarısız sürümleri sil…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('1 başarısız dağıtım kaydı');
		await confirm.getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(page.getByText('1 başarısız sürüm silindi')).toBeVisible();
		await expect(rows).toHaveCount(1);
		await expect(page.getByRole('button', { name: 'Başarısız sürümleri sil…' })).toHaveCount(0);
		await expect(page.getByTestId('releases-disk')).toContainText('2 sürüm klasörü');

		// the unrecorded directory is listed apart and removed in one go
		const orphans = page.getByTestId('orphan-dirs');
		await expect(
			orphans.locator('[data-testid="orphan-row"][data-name="20200101T000000Z"]')
		).toBeVisible();
		await orphans.getByRole('button', { name: 'Tümünü sil…' }).click();
		await expect(confirm).toContainText('1 klasör');
		await confirm.getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(page.getByText('1 klasör silindi')).toBeVisible();
		await expect(orphans).toHaveCount(0);
		await expect(page.getByTestId('releases-disk')).toContainText('1 sürüm klasörü');
		// regression: what the package managers keep between deploys was neither shown nor
		// could it be removed from the panel
		await expect(page.getByTestId('releases-cache')).toContainText('310 MB');
		await page.getByRole('button', { name: 'Önbelleği temizle…' }).click();
		await expect(confirm).toContainText('yaklaşık 310 MB yer açılır');
		await confirm.getByRole('button', { name: 'Temizle', exact: true }).click();
		await expect(page.getByText('Önbellek temizlendi: 310 MB yer açıldı')).toBeVisible();
		await expect(page.getByTestId('releases-cache')).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Önbelleği temizle…' })).toHaveCount(0);
		expect(auditActions()).toContain('apps.clearCache');
		expect(auditActions()).toContain('apps.deleteFailedReleases');
		expect(auditActions()).toContain('apps.deleteOrphanDirs');
	}
);

ownTest(
	'saves the database before a deploy and says so before going back',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Data ${project(t)}`);
		await page.getByRole('button', { name: 'Adım ekle' }).click();
		const step = page.getByTestId('recipe-step').last();
		await step.getByLabel('Adım adı').fill('schema');
		await step.getByLabel('Komut').fill('npx prisma migrate deploy');
		await page.getByRole('button', { name: 'Adımları kaydet' }).dispatchEvent('click');
		// the step is recognised, the backup is suggested and stays off until switched on
		await expect(page.getByText('Bu dağıtım veritabanını değiştiriyor (schema)')).toBeVisible();
		const backup = page.getByRole('switch', { name: 'Dağıtımdan önce veritabanını yedekle' });
		await expect(backup).not.toBeChecked();
		await deployFromGit(page);
		await backup.click();
		await expect(page.getByText('Dağıtımlardan önce veritabanı yedeklenecek.')).toBeVisible();
		await expect(backup).toBeChecked();
		await deployFromGit(page);
		await expectNoOverflow(page);

		const noGap = page.getByRole('switch', { name: 'Kesintisiz dağıtım' });
		await expect(noGap).not.toBeChecked();
		await noGap.click();
		await expect(page.getByText('Dağıtımlar kesintisiz yapılacak.')).toBeVisible();
		await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
		await expect(page.getByRole('alertdialog').or(page.getByRole('dialog'))).toContainText(
			'site kesilmez'
		);
		await page.keyboard.press('Escape');
		await deployFromGit(page);
		await expect(noGap).toBeChecked();

		await page.getByRole('tab', { name: 'Sürümler' }).click();
		// on a phone the messages of the deploys lie over the last rows
		await closeToasts(page);
		await rowMenu(page.getByTestId('release-row').last(), 'Geri al…');
		const note = page.getByRole('dialog').getByTestId('rollback-db');
		await expect(note).toContainText('Veritabanı bu sürüme dönmez');
		await expect(note).toContainText('schema');
		await expect(note).toContainText('data/app.db');
		await expect(note).toContainText(`/srv/apps/${id}/shared/.before-deploy/`);
		await expectNoOverflow(page);
		await page.keyboard.press('Escape');
		expect(auditActions()).toContain('apps.backupBefore');
		expect(auditActions()).toContain('apps.zeroDowntime');
	}
);

ownTest(
	'points at a loose health check and at a cut deploy that could not be put right',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Loose ${project(t)}`);
		withDb((db) => {
			db.prepare(
				`UPDATE app SET health_path = '/', health_statuses = '200-499', health_code = 200 WHERE id = ?`
			).run(id);
			db.prepare(
				`INSERT INTO deploy_recovery (app_id, release_dir, switched, was_running, state, next_at, error, created_at)
				 VALUES (?, ?, 1, 1, 'failed', ?, 'health check failed', ?)`
			).run(id, `/srv/apps/${id}/releases/x`, '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z');
		});
		await page.goto('/apps');
		await expect(appRow(page, id)).toContainText('Sağlık denetimi gevşek');
		await page.goto(`/apps/${id}`);
		const cut = page.getByTestId('deploy-recovery');
		await expect(cut).toContainText('Yarım kalan dağıtım toparlanamadı');
		await expect(cut).toContainText('health check failed');
		const loose = page.getByTestId('health-loose');
		await expect(loose).toContainText('Son dağıtımda 200 döndü');
		await expectNoOverflow(page);
		await loose.getByRole('button', { name: '200-399 yap…' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: '200-399 yap' }).click();
		await expect(loose).toHaveCount(0);
		// a deploy that succeeds ends the warning
		await cut.getByRole('link', { name: 'Dağıtım sekmesini aç' }).click();
		await deployFromGit(page);
		await expect(cut).toHaveCount(0);
	}
);

ownTest(
	'the settings tab groups the fields, always shows the mode and keeps persistent paths',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Grouped ${project(t)}`);
		await page.goto(`/apps/${id}?tab=settings`);
		// user request: every group is its own card, two to a row on a wide screen
		const card = (name: string) => page.getByRole('heading', { name, exact: true });
		for (const name of ['Uygulama', 'Süreç', 'Sağlık denetimi', 'Gelişmiş'])
			await expect(card(name)).toBeVisible();
		if (t.project.name === 'desktop') {
			expect(await sideBySide(card('Uygulama'), card('Süreç'))).toBe(true);
			expect(await sideBySide(card('Sağlık denetimi'), card('Gelişmiş'))).toBe(true);
		}
		// nothing is folded away on this page
		await expect(page.getByRole('button', { name: 'Gelişmiş ayarlar' })).toHaveCount(0);
		// the port and the state badge share the title's line (on phones the row may wrap)
		if (t.project.name === 'desktop')
			expect(
				await sideBySide(
					page.getByRole('heading', { level: 1 }),
					page.getByTestId('app-header-port')
				)
			).toBe(true);
		// one instance: the mode is shown but fixed to fork
		const mode = page.getByRole('combobox', { name: 'Çalışma kipi' });
		await expect(mode).toBeVisible();
		await expect(mode).toBeDisabled();
		await page.getByLabel('Örnek sayısı').fill('2');
		await expect(mode).toBeEnabled();
		await page.getByLabel('Örnek sayısı').fill('1');

		const paths = page.getByLabel('Kalıcı yollar');
		await paths.fill('../etc\nuploads');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText('Yollar geçersiz')).toBeVisible();
		await paths.fill('uploads\nprisma/app.db\n');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`Grouped ${project(t)} ayarları kaydedildi`)).toBeVisible();
		await page.reload();
		await expect(page.getByLabel('Kalıcı yollar')).toHaveValue('uploads\nprisma/app.db');
		await noHorizontalOverflow(page);
	}
);

ownTest(
	'reads the repository before the app is added and takes its Node version, variables and paths',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const name = `Profiled ${project(t)}`;
		const dialog = await openCreate(page);
		await dialog.getByLabel('Ad', { exact: true }).fill(name);
		const inspect = dialog.getByRole('button', { name: 'Depoyu incele' });
		await expect(inspect).toBeDisabled();

		// an address read with the server's key can only be read after the app exists
		await dialog.getByLabel('Depo adresi').fill(GIT);
		await inspect.click();
		await expect(dialog.getByText('sunucunun SSH anahtarıyla okunur')).toBeVisible();

		const found = dialog.getByTestId('repo-suggestions');
		// a language this page does not run: where it is installed instead
		await dialog.getByLabel('Depo adresi').fill('https://github.com/acme/python.git');
		await inspect.click();
		await expect(found.getByTestId('inspect-built-as')).toContainText('Bu bir Python projesi');
		await expect(found.getByRole('link', { name: 'Docker sayfasını aç' })).toBeVisible();
		await expect(found.getByTestId('inspect-node')).toHaveCount(0);

		await dialog.getByLabel('Depo adresi').fill('https://github.com/acme/web.git');
		await inspect.click();
		await expect(found.getByTestId('inspect-node')).toHaveText(
			'Depo Node 22 istiyor (.nvmrc). v22.11.0 seçildi; ilk dağıtımda indirilir.'
		);
		await expect(found.getByTestId('node-not-lts')).toHaveCount(0);
		await expect(found).toContainText('Paketler npm ile kurulur (package-lock.json).');
		await expect(found.getByRole('textbox', { name: 'DATABASE_URL', exact: true })).toHaveValue(
			'file:./data/app.db'
		);
		await expect(found.getByRole('textbox', { name: 'MAIL_FROM', exact: true })).toHaveValue(
			'noreply@example.com'
		);
		// a secret gets a fresh value, never the example's blank
		await expect(found.getByRole('textbox', { name: 'SESSION_SECRET', exact: true })).toHaveValue(
			/^[A-Za-z0-9]{48}$/
		);
		await expect(found.getByText('Rastgele üretildi · .env.example')).toBeVisible();
		await expect(found.getByLabel('data · .env.example › DATABASE_URL')).toBeChecked();
		await found.getByLabel('public/uploads · public/uploads/.gitkeep').uncheck();
		await found.getByRole('textbox', { name: 'MAIL_FROM', exact: true }).fill('panel@example.org');
		await expectNoOverflow(page);

		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);
		const id = /\/apps\/([\w-]+)\?/.exec(page.url())![1];
		await page.goto(`/apps/${id}?tab=settings`);
		await expect(page.getByRole('combobox', { name: 'Node sürümü' })).toContainText('v22.11.0');
		await expect(page.getByLabel('Kalıcı yollar')).toHaveValue('data');
		await page.goto(`/apps/${id}?tab=env`);
		const vars = page.getByRole('textbox', { name: 'Değişkenler' });
		await expect(vars).toHaveValue(
			/^DATABASE_URL=file:\.\/data\/app\.db\nSESSION_SECRET=\w{48}\nMAIL_FROM=panel@example\.org$/
		);
	}
);

ownTest(
	'warns about files written into the release and makes their folder persistent',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Uploads writes ${project(t)}`);
		await deployFromGit(page);
		await page.goto(`/apps/${id}`);
		const warn = page.getByTestId('release-writes');
		await expect(warn).toContainText('Bu dosyalar sonraki dağıtımda kaybolur');
		await expect(warn).toContainText('uploads · 3 yeni dosya');
		await expectNoOverflow(page);
		await warn.getByRole('button', { name: 'Kalıcı yap…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('Dosyalar silinmez');
		await confirm.getByRole('button', { name: 'Kalıcı yap', exact: true }).click();
		await expect(page.getByText('uploads artık kalıcı')).toBeVisible();
		await expect(page.getByTestId('release-writes')).toHaveCount(0);
		await page.goto(`/apps/${id}?tab=settings`);
		await expect(page.getByLabel('Kalıcı yollar')).toHaveValue('uploads');
	}
);

// regression: the settings took the name of a path alone; the files stayed in the release, the
// next deploy linked an empty folder and going back removed them
ownTest(
	'does not take a path by name while the running release holds its files: it moves them',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const id = await createApp(page, `Settings writes ${project(t)}`);
		await deployFromGit(page);
		await page.goto(`/apps/${id}?tab=settings`);
		const paths = page.getByLabel('Kalıcı yollar');
		/** Saves and waits for the answer: the toast of an earlier save may still be on the page. */
		const save = async () => {
			const button = page.getByRole('button', { name: 'Kaydet' });
			await Promise.all([
				page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('/update')),
				button.click()
			]);
			// busy until the page has its new data: a reload before that cuts the request off, which
			// WebKit writes to the console as a failed load
			await expect(button).toHaveAttribute('aria-busy', 'false');
		};
		await paths.fill('uploads\ncache');
		await save();
		await expect(page.getByText('Yolu yazmak dosyaları taşımaz')).toBeVisible();
		// what was typed stays, nothing was saved
		await expect(paths).toHaveValue('uploads\ncache');
		const notice = page.getByTestId('unmoved-paths');
		await expect(notice).toContainText('Önce dosyalar taşınmalı');
		await expect(notice.getByRole('listitem')).toHaveText(/^\s*uploads/);
		await expectNoOverflow(page);
		await notice.getByRole('button', { name: 'Kalıcı yap…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('Dosyalar silinmez');
		await confirm.getByRole('button', { name: 'Kalıcı yap', exact: true }).click();
		await expect(page.getByText('uploads artık kalıcı')).toBeVisible();
		await expect(notice).toHaveCount(0);
		await expect(page.getByText('Yolu yazmak dosyaları taşımaz')).toHaveCount(0);
		// the rest of the form is saved as usual now
		await save();
		await expect(page.getByText(`Settings writes ${project(t)} ayarları kaydedildi`)).toBeVisible();
		await page.reload();
		await expect(page.getByLabel('Kalıcı yollar')).toHaveValue('uploads\ncache');
		// a path inside a kept one is kept with it, and the panel's own names are not taken
		await page.getByLabel('Kalıcı yollar').fill('uploads\nuploads/2026\ncache');
		await save();
		await page.reload();
		await expect(page.getByLabel('Kalıcı yollar')).toHaveValue('uploads\ncache');
		await page.getByLabel('Kalıcı yollar').fill('.ssh');
		await save();
		await expect(page.getByText('adları panele ayrılmıştır')).toBeVisible();
	}
);

ownTest(
	'offers to download the Node version the repository asks for, in one click',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		// a version of its own per project: the fake server keeps what was downloaded
		const major = t.project.name === 'desktop' ? 19 : 17;
		const dialog = await openCreate(page);
		await dialog.getByLabel('Depo adresi').fill(`https://github.com/acme/node-${major}.git`);
		await dialog.getByRole('button', { name: 'Depoyu incele' }).click();
		const found = dialog.getByTestId('repo-suggestions');
		const node = found.getByTestId('inspect-node');
		await expect(node).toContainText('ilk dağıtımda indirilir');
		await found.getByRole('button', { name: `Node v${major}.11.0'ı şimdi indir` }).click();
		await expect(found.getByTestId('log-row').filter({ hasText: 'verified sha256' })).toBeVisible();
		await expect(node).toHaveText(
			`Depo Node ${major} istiyor (.nvmrc). Sunucuda kurulu v${major}.11.0 kullanılacak.`
		);
		await expect(found.getByRole('button', { name: /şimdi indir/ })).toHaveCount(0);
		await expectNoOverflow(page);
		expect(auditActions()).toContain('apps.runtime.install');
	}
);

ownTest(
	'a disk limit needs quota switched on, then shows its use and warns near the limit',
	{ tag: '@phone' },
	async ({ own }, t) => {
		// quota is one switch for the whole (fake) server: the phone run would find it on
		ownTest.skip(t.project.name !== 'desktop', 'shared fake quota state');
		const { page } = own;
		const id = await createApp(page, `Full disk ${project(t)}`);
		await page.goto(`/apps/${id}?tab=settings`);
		const limit = page.getByLabel('Disk sınırı', { exact: true });
		await limit.fill('1');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText('Disk sınırları bu sunucuda henüz açık değil')).toBeVisible();

		// turned on right here, with Server › Disks' own quota card in a dialog
		const off = page.getByTestId('disk-limit-quota-off');
		await off.getByRole('button', { name: 'Disk sınırlarını aç…' }).click();
		const card = page.getByTestId('quota-dialog').getByTestId('quota-card');
		await expect(card).toContainText('Kapalı');
		await card.getByRole('button', { name: 'Disk sınırlarını aç…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('/etc/fstab');
		await confirm.getByRole('button', { name: 'Disk sınırlarını aç', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('user quota is on for /');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`/apps/${id}\\?tab=settings`));
		// on now: the offer is gone and the typed limit is still in the field
		await expect(off).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expectNoOverflow(page);

		await limit.fill('200');
		await page.getByRole('combobox', { name: 'Birim' }).click();
		await page.getByRole('option', { name: 'MB', exact: true }).click();
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`Full disk ${project(t)} ayarları kaydedildi`)).toBeVisible();
		await page.reload();
		await expect(limit).toHaveValue('200');
		await expect(page.getByRole('combobox', { name: 'Birim' })).toHaveText('MB');
		// below what the app already takes (190 MB of 200): allowed, but said
		await limit.fill('100');
		await expect(page.getByTestId('app-settings-disk-limit-warning')).toContainText(
			'bu sınırla yeni dosya yazamaz'
		);

		await page.goto(`/apps/${id}`);
		const disk = page.getByTestId('app-disk');
		await expect(disk).toContainText('190 MB / 200 MB');
		await expect(disk).toContainText('Disk sınırının %95');
		expect(auditActions()).toContain('server.quotaEnable');
	}
);
