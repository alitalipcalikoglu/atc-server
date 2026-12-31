import * as m from '#lib/paraglide/messages.js';
import { updateQuestions } from '#lib/server/store/install-views.js';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import { notificationEvent, stack, storeInstall } from '#lib/server/db/schema.js';
import {
	addressKeys,
	answerProblems,
	fillIn,
	newerVersion,
	ownTemplateView,
	STORE_PAGE_SIZE,
	TEMPLATE_STARTER,
	templateSchema,
	type StoreTemplate
} from '#lib/store.js';
import {
	allTemplates,
	builtinCount,
	builtinTemplates,
	findTemplate,
	searchStore
} from '#lib/server/store/templates.js';
import { checkStoreUpdates, composeImages } from '#lib/server/store/image-check.js';
import {
	editedByHand,
	fileHash,
	installState,
	readValues,
	stillWanted,
	getInstall,
	StoreError
} from '#lib/server/store/store.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { readShape } from '#lib/server/store/web-target.js';
import { pageWait } from '#lib/server/store/page-answers.js';
import {
	pinsAgain,
	recoverInstall,
	recoverStoreUpdates,
	updateInstall
} from '#lib/server/store/update.js';
import { type UpdateSteps } from '#lib/server/store/update-steps.js';
import {
	generateSecret,
	envFile,
	openAnswers,
	panelValues,
	resolveAnswers,
	setInFile
} from '#lib/server/store/answers.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import {
	cancelJob,
	follow,
	listJobs,
	resetJobs,
	startAnyJob as startJob,
	type Job
} from '#lib/server/platform/jobs.js';
import { pinImages } from '#lib/server/docker/compose-pins.js';
import { removeOwnTemplate, saveOwnTemplate, SourceError, templateProblem } from './sources.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
beforeEach(() => {
	db = testDb();
});

const tpl = (over: Partial<StoreTemplate> = {}): StoreTemplate =>
	templateSchema.parse({
		id: 'demo',
		name: 'Demo',
		description: 'A demo app.',
		category: 'other',
		version: '1.0.0',
		fields: [
			{ key: 'ADMIN_PASSWORD', label: 'Password', type: 'password', generate: true },
			{ key: 'ADMIN_USER', label: 'User', type: 'text', required: true, default: 'admin' }
		],
		web: { service: 'web', port: 80 },
		compose: 'services:\n  web:\n    image: nginx:1\n',
		...over
	});

describe('built-in templates', () => {
	it('all ship valid, with their web service among the compose services', () => {
		// the README and the store page name the number
		expect(readFileSync('README.md', 'utf8')).toContain(`| ${builtinCount()} hazır uygulama (`);
		expect(readFileSync('docs/magaza.md', 'utf8')).toContain(`${builtinCount()} şablon gelir`);
		expect(builtinTemplates()).toHaveLength(builtinCount());
		for (const t of builtinTemplates()) {
			expect(templateProblem(t), t.id).toBeNull();
			// no host bind mounts and no host ports: data in named volumes, web through a site
			expect(t.compose, t.id).not.toMatch(/^\s+- \/|^\s+ports:/m);
			for (const f of t.fields)
				expect(t.compose.includes(`\${${f.key}}`), `${t.id} uses ${f.key}`).toBe(true);
		}
		expect(builtinTemplates().map((t) => t.id)).toEqual(
			expect.arrayContaining(['wordpress', 'nextcloud', 'n8n', 'grafana', 'ghost', 'vaultwarden'])
		);
		for (const t of builtinTemplates()) {
			// the web port is declared, so a site finds it even when the image does not expose it
			if (t.web) expect(t.compose, t.id).toContain(`- '${t.web.port}'`);
			// an app that needs its domain reads it; one that reads it without needing it copes with ''
			if (t.web?.domain === 'required') expect(t.compose, t.id).toMatch(/\$\{ATC_(URL|DOMAIN)\}/);
		}
	});

	// regression: some opened to everybody with a password their documentation prints, or let the
	// first visitor become the administrator
	it('says which built-in apps a stranger could take over', () => {
		const said =
			/right away|password password|password umami|MyPassword|no password at first|no sign-in|first account|first page|setup wizard|create the (administrator|owner)|create your account|WordPress setup|owner account|Anyone who knows/i;
		const kept = new Set(['vaultwarden']); // everybody has a vault of their own, no one rules
		for (const t of builtinTemplates().filter((x) => x.web && !kept.has(x.id)))
			expect(Boolean(t.web?.unclaimed), t.id).toBe(said.test(JSON.stringify(t.notes)));
	});

	// regression: an app with a first step that ends was shown as running in part
	it('does not count a first step that ended well', () => {
		const c = (service: string, status: string, needs = '') => ({
			status,
			labels: {
				'com.docker.compose.service': service,
				'com.docker.compose.depends_on': needs
			}
		});
		const app = c('app', 'Up 2 hours', 'owner:service_completed_successfully:false,db:x:false');
		const db = c('db', 'Exited (0) 1 hour ago');
		expect(stillWanted([app, db, c('owner', 'Exited (0) 2 hours ago')])).toEqual([app, db]);
		expect(stillWanted([app, c('owner', 'Exited (1) 2 hours ago')])).toHaveLength(2);
	});

	it('the editor starter is a valid template', () => {
		const t = templateSchema.parse({
			...(JSON.parse(TEMPLATE_STARTER.app) as object),
			compose: TEMPLATE_STARTER.compose
		});
		expect(templateProblem(t)).toBeNull();
		expect(JSON.parse(ownTemplateView(t).app)).not.toHaveProperty('compose');
	});
});

describe('answers', () => {
	it('checks required, typed and quoted answers', () => {
		const t = tpl({
			fields: [
				{ key: 'A', label: 'A', type: 'text', required: true, generate: false },
				{ key: 'P', label: 'P', type: 'password', required: true, generate: true },
				{ key: 'D', label: 'D', type: 'domain', required: false, generate: false },
				{ key: 'N', label: 'N', type: 'port', required: false, generate: false },
				{
					key: 'S',
					label: 'S',
					type: 'select',
					required: false,
					generate: false,
					options: [{ value: 'x', label: 'X' }]
				}
			]
		});
		expect(answerProblems(t, {})).toEqual({ A: 'required' });
		expect(answerProblems(t, { A: "it's", D: 'nope', N: '70000', S: 'y' })).toEqual({
			D: 'invalid',
			N: 'invalid',
			S: 'invalid'
		});
		expect(answerProblems(t, { A: 'ok', D: 'app.example.com', N: '8080', S: 'x' })).toEqual({});
	});

	// regression: a password with a / or an @ installed an app that never reached its database
	it('takes no password an address of the app would be cut short by', () => {
		const key = (name: string) =>
			({ key: name, label: name, type: 'password', required: false, generate: true }) as const;
		const t = tpl({
			compose: `services:
  web:
    environment:
      DATABASE_URL: postgres://app:\${DB}@db:5432/app
      REDIS_URL: "redis://:\${CACHE:-x}@cache:6379"
      ADMIN: \${ADMIN}
      SITE: https://example.test/?a=\${ADMIN}&b=c@d
`,
			fields: ['DB', 'CACHE', 'ADMIN'].map(key)
		});
		const all = (v: string) => answerProblems(t, { DB: v, CACHE: v, ADMIN: v });
		for (const bad of ['a/b', 'a@b', 'a b', 'a#b', 'a%b', 'pärola'])
			expect(all(bad), bad).toEqual({ DB: 'address', CACHE: 'address' });
		expect(all('Good_one-1.~')).toEqual({});
		expect(all(generateSecret())).toEqual({});
		expect([...addressKeys('  REDISCLI_AUTH: ${CACHE}\n')]).toEqual(['CACHE']);
	});

	// what is asked of the owner is what the templates need, found without a list to keep
	it('finds them in the templates of the store', () => {
		const of = (id: string) => [
			...addressKeys(readFileSync(`src/lib/server/store/builtin/${id}/compose.yaml`, 'utf8'))
		];
		expect(of('docmost').sort()).toEqual(['CACHE_PASSWORD', 'DB_PASSWORD']);
		expect(of('nextcloud')).toEqual(['CACHE_PASSWORD']);
		expect(of('miniflux')).toEqual(['DB_PASSWORD']);
	});

	it('fills defaults, makes empty generated passwords and keeps earlier answers', () => {
		const t = tpl();
		const first = resolveAnswers(t, { ADMIN_USER: '' });
		expect(first.values.ADMIN_USER).toBe('admin');
		expect(first.values.ADMIN_PASSWORD).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(first.generated).toEqual(['ADMIN_PASSWORD']);
		const again = resolveAnswers(t, {}, first.values);
		expect(again.values).toEqual(first.values);
		expect(again.generated).toEqual([]);
	});

	it('writes the .env literally and adds the panel keys', () => {
		expect(envFile({ A: 'p$ss w"rd', ...panelValues('blog', 'blog.example.com') })).toBe(
			"A='p$ss w\"rd'\nATC_STACK='blog'\nATC_DOMAIN='blog.example.com'\nATC_URL='https://blog.example.com'\nATC_HTTPS='true'\n"
		);
		expect(panelValues('x', null)).toEqual({
			ATC_STACK: 'x',
			ATC_DOMAIN: '',
			ATC_URL: '',
			ATC_HTTPS: 'false'
		});
		// a site without HTTPS gives the app a plain address
		expect(panelValues('x', 'a.example.com', false)).toMatchObject({
			ATC_URL: 'http://a.example.com',
			ATC_HTTPS: 'false'
		});
	});

	it('fills notes and compares versions numerically', () => {
		expect(
			fillIn('Sign in as ${USER} at ${ATC_URL}; ${MISSING}', {
				USER: 'admin',
				ATC_URL: 'https://a.b'
			})
		).toBe('Sign in as admin at https://a.b; ${MISSING}');
		expect(newerVersion('1.10.0', '1.9.3')).toBe(true);
		expect(newerVersion('1.0', '1.0.0')).toBe(false);
		expect(newerVersion('1.0.0', '1.0.1')).toBe(false);
	});

	it('refuses a panel key as a field and a generated non-password', () => {
		expect(() =>
			tpl({ fields: [{ key: 'ATC_URL', label: 'x', type: 'text' }] as never })
		).toThrow();
		expect(() =>
			tpl({ fields: [{ key: 'X', label: 'x', type: 'text', generate: true }] as never })
		).toThrow();
	});
});

describe('own templates', () => {
	it('saves own templates, renames them and refuses a taken id', () => {
		saveOwnTemplate(tpl({ id: 'mine' }), null, db);
		saveOwnTemplate(tpl({ id: 'other' }), null, db);
		saveOwnTemplate(tpl({ id: 'mine-2', version: '1.1.0' }), 'mine', db);
		const own = allTemplates(db).filter((t) => t.source === 'custom');
		expect(own.map((t) => t.template.id).sort()).toEqual(['mine-2', 'other']);
		expect(() => saveOwnTemplate(tpl({ id: 'other' }), 'mine-2', db)).toThrow(SourceError);
	});
});

describe('store listing', () => {
	it('searches, filters and pages on the server, sending one page only', () => {
		for (let i = 0; i < 40; i++)
			saveOwnTemplate(tpl({ id: `own-${i}`, name: `Own ${i}`, category: 'other' }), null, db);
		const all = builtinCount() + 40;
		const first = searchStore('tr', { q: '', category: null, page: 1 }, db);
		expect(first).toMatchObject({ all, total: all, page: 1 });
		expect(first.items).toHaveLength(STORE_PAGE_SIZE);
		expect(first.pages).toBe(Math.ceil(all / STORE_PAGE_SIZE));
		const last = searchStore('tr', { q: '', category: null, page: 999 }, db);
		expect(last.page).toBe(first.pages); // past the end shows the last page
		const other = searchStore('tr', { q: '', category: 'other', page: 1 }, db);
		expect(other.items.every((i) => i.category === 'other')).toBe(true);
		expect(other.total).toBeGreaterThanOrEqual(40);
		const hit = searchStore('tr', { q: 'GHOST', category: null, page: 1 }, db);
		expect(hit.items.map((i) => i.id)).toEqual(['ghost']);
		expect(hit.categories).toContain('other');
		expect(searchStore('tr', { q: 'nothing-like-this', category: null, page: 1 }, db).total).toBe(
			0
		);
	});

	it('finds one template by reference and sees changes to the sources at once', () => {
		expect(findTemplate('builtin/ghost', db)?.template.name).toBe('Ghost');
		expect(findTemplate('custom/mine', db)).toBeUndefined();
		saveOwnTemplate(tpl({ id: 'mine' }), null, db);
		expect(findTemplate('custom/mine', db)?.template.id).toBe('mine');
		removeOwnTemplate('mine', db);
		expect(findTemplate('custom/mine', db)).toBeUndefined();
	});
});

describe('image updates', () => {
	it('reads the literal images of a compose file', () => {
		expect(
			composeImages(
				"services:\n  a:\n    image: ghost:6\n  b:\n    image: 'mysql:8.4' # db\n  c:\n    image: ${IMG}\n  d:\n    image: ghost:6\n"
			)
		).toEqual(['ghost:6', 'mysql:8.4']);
	});

	it('marks an install with newer images, tells once, and ignores a registry that failed', async () => {
		const at = new Date().toISOString();
		db.insert(stack).values({ name: 'blog', dir: '/x/blog', createdAt: at, updatedAt: at }).run();
		db.insert(storeInstall)
			.values({
				stack: 'blog',
				source: 'builtin',
				templateId: 'ghost',
				name: 'Ghost',
				color: '#000000',
				version: '1.0.0',
				valuesEnc: 'x',
				createdAt: at,
				updatedAt: at
			})
			.run();
		const asked: string[][] = [];
		let newer = true;
		const ask = (images: string[]) => {
			asked.push(images);
			return Promise.resolve({
				images: images.map((image) => ({
					image,
					local: 'sha256:a',
					remote: 'sha256:b',
					update: newer && image.startsWith('ghost'),
					error: null
				}))
			});
		};
		const refresh = () => Promise.resolve(0);
		expect(await checkStoreUpdates(db, new Date(), refresh, ask)).toEqual({
			checked: 1,
			updates: 1
		});
		expect(asked[0]).toEqual(['ghost:6', 'mysql:8.4']);
		expect(db.select().from(storeInstall).get()!.imageUpdate).toBe(true);
		await checkStoreUpdates(db, new Date(), refresh, ask);
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.filter((e) => e.kind === 'store.update')
		).toHaveLength(1);
		// a registry that did not answer leaves the mark as it was
		const failing = (images: string[]) =>
			Promise.resolve({
				images: images.map((image) => ({
					image,
					local: null,
					remote: null,
					update: false,
					error: 'timeout'
				}))
			});
		await checkStoreUpdates(db, new Date(), refresh, failing);
		expect(db.select().from(storeInstall).get()!.imageUpdate).toBe(true);
		newer = false;
		await checkStoreUpdates(db, new Date(), refresh, ask);
		expect(db.select().from(storeInstall).get()!.imageUpdate).toBe(false);
	});

	// regression: another app's update brought the image of the tag, and this one was said to
	// be current while it ran the old one
	it('compares what the app runs, not what the tag names here', async () => {
		const at = new Date().toISOString();
		const [old, now] = ['a', 'b'].map((c) => `sha256:${c.repeat(64)}`);
		for (const [name, images] of [
			['runs-old', null],
			['runs-new', null],
			['recorded-old', JSON.stringify({ ghost: `ghost@${old}` })]
		] as const) {
			db.insert(stack)
				.values({ name, dir: `/x/${name}`, createdAt: at, updatedAt: at })
				.run();
			db.insert(storeInstall)
				.values({
					stack: name,
					source: 'builtin',
					templateId: 'ghost',
					name: 'Ghost',
					color: '#000000',
					version: '1.0.0',
					valuesEnc: 'x',
					images,
					createdAt: at,
					updatedAt: at
				})
				.run();
		}
		const ask = (images: string[]) =>
			Promise.resolve({
				images: images.map((image) => ({
					image,
					local: now,
					remote: now,
					update: false,
					error: null
				}))
			});
		await checkStoreUpdates(
			db,
			new Date(),
			() => Promise.resolve(0),
			ask,
			() =>
				Promise.resolve(
					new Map([
						['runs-old', { ghost: [old] }],
						// an image known under two digests is current when one of them is the registry's
						['runs-new', { ghost: [old, now] }]
					])
				)
		);
		const marked = (name: string) => getInstall(name, db)?.imageUpdate;
		expect([marked('runs-old'), marked('runs-new'), marked('recorded-old')]).toEqual([
			true,
			false,
			true
		]);
	});

	// the daily check asked the registry again for every install that used the same image
	it('asks about an image several installs share once', async () => {
		const at = new Date().toISOString();
		for (const name of ['blog-a', 'blog-b']) {
			db.insert(stack)
				.values({ name, dir: `/x/${name}`, createdAt: at, updatedAt: at })
				.run();
			db.insert(storeInstall)
				.values({
					stack: name,
					source: 'builtin',
					templateId: 'ghost',
					name: 'Ghost',
					color: '#000000',
					version: '1.0.0',
					valuesEnc: 'x',
					createdAt: at,
					updatedAt: at
				})
				.run();
		}
		const asked: string[] = [];
		const ask = (images: string[]) => {
			asked.push(...images);
			return Promise.resolve({
				images: images.map((image) => ({
					image,
					local: 'sha256:a',
					remote: 'sha256:a',
					update: false,
					error: null
				}))
			});
		};
		const r = await checkStoreUpdates(db, new Date(), () => Promise.resolve(0), ask);
		expect(r.checked).toBeGreaterThanOrEqual(2);
		expect(asked.filter((i) => i === 'ghost:6')).toHaveLength(1);
	});

	// regression: an engine that did not answer showed every app as stopped, one that failed its
	// health check as running, and a service whose container was gone was not missed
	it('tells how an app stands by all its containers', () => {
		const c = (service: string, status: string, state = 'running') => ({
			...{ state, status },
			labels: { 'com.docker.compose.service': service }
		});
		const web = c('web', 'Up 2 hours');
		Object.assign(web.labels, {
			'com.docker.compose.depends_on': 'job:service_completed_successfully:false'
		});
		expect(installState(null, null)).toBe('unknown');
		expect(installState([], { web: 1 })).toBe('stopped');
		expect(installState([web], null)).toBe('running');
		expect(installState([web], { web: 1, db: 1 })).toBe('partial');
		expect(
			installState([web, c('job', 'Exited (0) 2 hours ago', 'exited')], { web: 1, job: 1 })
		).toBe('running');
		expect(installState([web, c('db', 'Up 2 hours (unhealthy)')], null)).toBe('unhealthy');
		expect(installState([web, c('db', 'Up 3 seconds (health: starting)')], null)).toBe('starting');
	});

	// regression: a copy that had ended well made the service "partly running" for ever
	it('counts a copy whose work is over as there', () => {
		const c = (service: string, status: string, state: string, wait = '') => ({
			...{ state, status },
			labels: {
				'com.docker.compose.service': service,
				'com.docker.compose.depends_on': wait
			}
		});
		const all = [
			c('web', 'Up 2 hours', 'running', 'job:service_completed_successfully:false'),
			c('job', 'Exited (0) 2 hours ago', 'exited'),
			c('job', 'Exited (0) 2 hours ago', 'exited')
		];
		expect(installState(all, { web: 1, job: 2 })).toBe('running');
		expect(installState(all, { web: 1, job: 3 })).toBe('partial');
	});

	// regression: `KEY=''` is a value to Compose: `${KEY-default}` gave nothing
	it('leaves an open answer out where the file tells empty from not set', () => {
		const file = 'a: ${A-x}\nb: ${B:-x}\nc: ${C+x}\nd: $D';
		expect(setInFile(file, { A: '', B: '', C: '', D: '' })).toEqual({ B: '', D: '' });
		expect(setInFile(file, { A: '1', C: '2' })).toEqual({ A: '1', C: '2' });
	});

	// regression: a password with a slash went into the address of a database the new version writes
	it('asks again for a value the new version newly writes into an address', () => {
		const t = tpl({
			compose: 'services:\n  web:\n    image: x\n    command: pg://u:${ADMIN_PASSWORD}@db\n'
		});
		const had = { ADMIN_PASSWORD: 'a/b@c', ADMIN_USER: 'admin' };
		const asks = (inAddress?: string[]) => openAnswers(t, had, inAddress).map((f) => f.key);
		expect(asks([])).toEqual(['ADMIN_PASSWORD']);
		expect(asks(['ADMIN_PASSWORD'])).toEqual([]);
		// not known of an older install: what ran until now runs on
		expect(asks()).toEqual([]);
	});

	// regression: a quote in the default of an imported file ended the value in the .env, and what
	// followed was read as a line of its own
	it('writes every value into the .env as one value', () => {
		expect(envFile({ A: 'a$b"c', B: 'it\'s "$X" \\', C: "x'\nEVIL='1" })).toBe(
			'A=\'a$b"c\'\nB="it\'s \\"\\$X\\" \\\\"\nC="x\'\\nEVIL=\'1"\n'
		);
	});

	describe('update of an install', () => {
		const D = `sha256:${'a'.repeat(64)}`;
		const NOW = 'services:\n  ghost:\n    image: ghost:5\n';
		const install = (over: Partial<typeof storeInstall.$inferInsert> = {}) => {
			const at = new Date().toISOString();
			db.insert(stack).values({ name: 'blog', dir: '/x/blog', createdAt: at, updatedAt: at }).run();
			db.insert(storeInstall)
				.values({
					stack: 'blog',
					source: 'builtin',
					templateId: 'ghost',
					name: 'Ghost',
					color: '#000000',
					version: '0.1.0',
					valuesEnc: encryptSecret('{"DB_PASSWORD":"kept"}'),
					createdAt: at,
					updatedAt: at,
					...over
				})
				.run();
			return db.select().from(storeInstall).get()!;
		};
		const saved = () => db.select().from(storeInstall).get()!;
		const job = (fail?: string) =>
			startJob(`t-${Math.random()}`, () =>
				fail ? Promise.reject(new Error(fail)) : Promise.resolve({ ok: true })
			);
		/** `fails`: the starts that fail, in order (the first is the update, the second the way back). */
		const steps = (over: Partial<UpdateSteps> = {}, fails: (string | undefined)[] = []) => {
			const did: string[] = [];
			let runs = 0;
			const s: UpdateSteps = {
				backup: () => (did.push('backup'), job()),
				current: () => Promise.resolve({ compose: NOW, env: "A='1'\n" }),
				pins: () => Promise.resolve({ ghost: `ghost@${D}` }),
				prepare: () => (did.push('prepare'), Promise.resolve()),
				keep: (compose) => (
					did.push(`keep ${compose.split('image: ')[1]?.trim()}`),
					Promise.resolve()
				),
				write: (compose, env) => (
					did.push(`write ${compose.split('image: ')[1]?.trim()} ${env.trim()}`),
					Promise.resolve()
				),
				run: (verb) => (did.push(verb), job(fails[runs++])),
				resolved: () => Promise.resolve(null),
				...over
			};
			return { s, did };
		};
		const end = (j: ReturnType<typeof updateInstall>) => follow(j, () => undefined);

		// regression: a question the new version asks was never asked, and the app started without it
		it('does not begin while the new version waits for an answer', async () => {
			resetJobs();
			const t = findTemplate('builtin/ghost', db)!.template;
			const asked = { key: 'NEW_ONE', label: 'New', type: 'text', required: true } as const;
			t.fields.push({ ...asked, generate: false });
			try {
				const row = install();
				const { s, did } = steps();
				expect(updateQuestions(row, db)?.fields.map((f) => f.key)).toContain('NEW_ONE');
				expect(() => updateInstall(row, false, db, s)).toThrow('NEW_ONE');
				expect(did).toEqual([]);
				expect(saved().pendingUpdate).toBeNull();
				await end(updateInstall(row, false, db, s, { answers: { NEW_ONE: 'yes' } }));
				expect(did.join('\n')).toContain("NEW_ONE='yes'");
				expect(readValues(saved()).NEW_ONE).toBe('yes');
			} finally {
				t.fields.pop();
			}
		});

		// regression: a password the new version wants was made up, written down and shown to nobody
		it('does not begin with a password it would have to make up', () => {
			resetJobs();
			const t = findTemplate('builtin/ghost', db)!.template;
			const made = { key: 'NEW_SECRET', label: 'New', type: 'password' } as const;
			t.fields.push({ ...made, required: false, generate: true });
			try {
				const row = install();
				expect(updateQuestions(row, db)?.fields.at(-1)).toMatchObject({
					...{ key: 'NEW_SECRET', required: true, generate: false }
				});
				expect(() => updateInstall(row, false, db, steps().s)).toThrow('NEW_SECRET');
			} finally {
				t.fields.pop();
			}
		});

		// regression: with the running images unread, the ones of the record stood in for them
		it('changes nothing when the images that run cannot be read', async () => {
			resetJobs();
			pinsAgain.pauseMs = 1;
			const { s, did } = steps({ pins: () => Promise.reject(new Error('busy')) });
			const row = install({ images: JSON.stringify({ ghost: `ghost@${D}` }) });
			await expect(end(updateInstall(row, false, db, s))).rejects.toThrow(
				m.store_update_pins_unread({ why: 'busy' })
			);
			expect(did).toEqual([]);
			expect(saved().pendingUpdate).toBeNull();
		});

		// regression: the update wrote over the way back of an address change that had not ended
		it('is refused while a change of the address waits to be taken back', () => {
			resetJobs();
			const address = { siteId: null, made: 'x' };
			const row = install({
				pendingUpdate: encryptSecret(
					JSON.stringify({ version: '0.1.0', compose: NOW, env: '', pins: {}, at: '', address })
				)
			});
			expect(() => updateInstall(row, false, db, steps().s)).toThrow(StoreError);
			expect(saved().pendingUpdate).toBe(row.pendingUpdate);
		});

		describe('a version whose page is somewhere else', () => {
			const at = (port: number, name = 'blog') =>
				createSite(
					siteInput.parse({
						...{ name: `${name}-${port}`, domains: `${name}-${port}.example.com` },
						...{ kind: 'container', container: 'blog/ghost', containerPort: port }
					}),
					db
				);
			const shape = JSON.stringify({ web: { service: 'ghost', port: 1111 }, inAddress: [] });
			const target = findTemplate('builtin/ghost', testDb())!.template.web!;

			// regression: the site went on to the old port: installed, and nobody reached it
			it('takes the sites of its page along, after the start, and no other', async () => {
				resetJobs();
				const own = at(1111);
				at(2222);
				const moves: unknown[] = [];
				const { s, did } = steps({
					move: (move, back) => (did.push('move'), moves.push([move, back]), Promise.resolve())
				});
				await end(updateInstall(install({ siteId: own.id, shape }), false, db, s));
				const to = { service: target.service, port: target.port };
				const from = { service: 'ghost', port: 1111 };
				expect(moves).toEqual([[{ from, to, sites: [own.id] }, false]]);
				expect(did.slice(-2)).toEqual(['up', 'move']);
				expect(readShape(saved())?.web).toEqual(to);
			});

			// regression: the sites went on to a page the new version does not have
			it('is refused when the new version has no page and a site leads to the old one', async () => {
				resetJobs();
				createSite(
					siteInput.parse({
						...{ name: 'old', domains: 'blog-1111.example.com', kind: 'container' },
						...{ container: 'blog/old', containerPort: 1111 }
					}),
					db
				);
				const old = JSON.stringify({ web: { service: 'old', port: 1111 }, inAddress: [] });
				const t = findTemplate('builtin/ghost', db)!.template;
				const web = t.web;
				t.web = undefined;
				try {
					const { s, did } = steps();
					await expect(end(updateInstall(install({ shape: old }), false, db, s))).rejects.toThrow(
						'blog-1111.example.com'
					);
					expect(did).toEqual([]);
					expect(saved().pendingUpdate).toBeNull();
				} finally {
					t.web = web;
				}
			});

			it('gives them back with the version, and asks the page of each where it is', async () => {
				Object.assign(pageWait, { ms: 20, everyMs: 5 });
				resetJobs();
				const own = at(1111);
				const moves: boolean[] = [];
				const asked: (number | undefined)[] = [];
				const { s } = steps({
					move: (_, back) => (moves.push(back), Promise.resolve()),
					answers: (web) => (
						asked.push(web?.port),
						Promise.resolve({ ok: web?.port === 1111, status: 200 })
					)
				});
				const job = updateInstall(install({ siteId: own.id, shape }), false, db, s);
				await expect(end(job)).rejects.toThrow('0.1.0');
				expect(moves).toEqual([false, true]);
				expect(asked[0]).toBe(1111);
				expect(new Set(asked.slice(1))).toEqual(new Set([target.port]));
			});
		});

		// regression: the app answered inside, its site did not, and that was a success
		it('goes back when visitors reached it before the update and do not after', async () => {
			Object.assign(pageWait, { ms: 20, everyMs: 5 });
			resetJobs();
			let n = 0;
			const { s } = steps({
				visit: () => {
					const of = (domain: string, ok: boolean) => ({
						...{ domain, tls: false, trusted: null },
						...{ ok, status: ok ? 200 : 502 }
					});
					// regression: the first address alone was looked at, and the other one was broken
					return Promise.resolve([of('a.example.com', true), of('b.example.com', n++ === 0)]);
				}
			});
			await expect(end(updateInstall(install(), false, db, s))).rejects.toThrow('502');
			expect(saved().version).toBe('0.1.0');
		});

		// regression: one look right after the start found Docker busy, and the exact way back was gone
		it('asks again for the digests of what it started', async () => {
			resetJobs();
			pinsAgain.pauseMs = 1;
			let n = 0;
			const pins = () =>
				n++ === 1 ? Promise.reject(new Error('busy')) : Promise.resolve({ ghost: `ghost@${D}` });
			await end(updateInstall(install(), false, db, steps({ pins }).s));
			expect(JSON.parse(saved().images!)).toEqual({ ghost: `ghost@${D}` });
		});

		// regression: the backup before it stops the app now; one that was still starting then counted
		// as a page that never answered, and a broken version as a good one
		it('looks at the page before the backup touches the app', async () => {
			Object.assign(pageWait, { ms: 20, everyMs: 5 });
			resetJobs();
			let touched = false;
			const { s } = steps({
				backup: () => ((touched = true), job()),
				answers: () => Promise.resolve({ ok: !touched, status: touched ? 502 : 200 })
			});
			await expect(end(updateInstall(install(), true, db, s))).rejects.toThrow('502');
			expect(saved().version).toBe('0.1.0');
		});

		// an incomplete backup "looked successful" and the update went ahead on it
		it('does not start when the backup before it did not end complete', async () => {
			resetJobs();
			const row = install();
			const { s, did } = steps({
				backup: () => (did.push('backup'), job('backup failed: local (docker blog/db)'))
			});
			await expect(end(updateInstall(row, true, db, s))).rejects.toThrow(
				'backup not complete, nothing was changed: backup failed: local (docker blog/db)'
			);
			expect(did).toEqual(['backup']);
			expect(saved().version).toBe('0.1.0');
		});

		// regression: the images came after the file was written, and nothing was kept of it
		it('brings the new images first, keeps the replaced files and then writes and starts', async () => {
			resetJobs();
			const { s, did } = steps();
			await end(updateInstall(install(), false, db, s));
			expect(did[0]).toBe('prepare');
			expect(did[1]).toBe('keep ghost:5');
			expect(did[2]).toMatch(/^write /);
			expect(did.slice(3)).toEqual(['up']);
		});

		// regression: a new version that ran and answered every page with an error counted as installed
		it('goes back when the page answered before the update and does not after', async () => {
			Object.assign(pageWait, { ms: 20, everyMs: 5 });
			const page = (...codes: number[]) => {
				let n = 0;
				return () => {
					const status = codes[Math.min(n++, codes.length - 1)];
					return Promise.resolve({ ok: status < 500, status });
				};
			};
			resetJobs();
			const bad = steps({ answers: page(200, 502) });
			await expect(end(updateInstall(install(), false, db, bad.s))).rejects.toThrow('502');
			expect(bad.did.filter((d) => d === 'up')).toHaveLength(2);
			expect(saved().version).toBe('0.1.0');
			// one that did not answer before says nothing about the new version
			resetJobs();
			const mute = steps({ answers: page(502) });
			await end(updateInstall(saved(), false, db, mute.s, { overwrite: true }));
			expect(saved().version).not.toBe('0.1.0');
		});

		// a failed update left the new compose file and half-pulled images behind
		it('rolls back to the previous files and images by digest when the update fails', async () => {
			resetJobs();
			const row = install();
			const { s, did } = steps({}, ['web keeps starting and ending']);
			await expect(end(updateInstall(row, false, db, s))).rejects.toThrow(
				m.store_update_undone({ version: '0.1.0', why: 'web keeps starting and ending' })
			);
			expect(did[3]).toBe('up');
			// the old file, with the image it ran pinned, and the old .env
			expect(did.slice(4)).toEqual([`write ghost@${D} A='1'`, 'up']);
			expect(saved().version).toBe('0.1.0');
			expect(saved().pendingUpdate).toBeNull();
			// the file on the disk is the pinned one: it is not taken for an edit by hand next time
			expect(editedByHand(saved(), NOW.replace('ghost:5', `ghost@${D}`))).toBe(false);
		});

		// regression: a service written on one line (`ghost: *base`) kept its tag on the way back, and
		// started the version whose update had just failed
		it('starts nothing on the way back when an image cannot be pinned', async () => {
			resetJobs();
			const { s, did } = steps(
				{
					current: () =>
						Promise.resolve({
							compose: 'x-base: &base\n  image: ghost:5\nservices:\n  ghost: *base\n',
							env: ''
						})
				},
				['start failed']
			);
			await expect(end(updateInstall(install(), false, db, s))).rejects.toThrow(
				'images not pinned: ghost'
			);
			expect(did.slice(4)).toEqual([]);
		});

		// regression: what the line reader missed, compose's own reading of the file finds
		it('starts nothing on the way back when compose would not run the pinned images', async () => {
			resetJobs();
			const { s, did } = steps({ resolved: () => Promise.resolve({ ghost: 'ghost:5' }) }, [
				'start failed'
			]);
			await expect(end(updateInstall(install(), false, db, s))).rejects.toThrow(
				'images not pinned: ghost'
			);
			expect(did.filter((d) => d === 'up')).toHaveLength(1);
		});

		it('says so when the way back fails as well, and keeps what it needs to try again', async () => {
			resetJobs();
			const { s } = steps({}, ['engine gone', 'engine gone']);
			await expect(end(updateInstall(install(), false, db, s))).rejects.toThrow(
				m.store_update_lost({ why: 'engine gone', back: 'engine gone' })
			);
			expect(saved().pendingUpdate).not.toBeNull();
		});

		it('writes down the digests and the file of the new version', async () => {
			resetJobs();
			const { s } = steps();
			await end(updateInstall(install(), true, db, s));
			const row = saved();
			expect(row.version).not.toBe('0.1.0');
			expect(JSON.parse(row.images!)).toEqual({ ghost: `ghost@${D}` });
			expect(row.fileHash).toBe(fileHash(findTemplate('builtin/ghost', db)!.template.compose));
			expect(row.pendingUpdate).toBeNull();
		});

		// regression: newer images of the same version rewrote the file from the template
		it('leaves the file alone when only the images are newer', async () => {
			resetJobs();
			const version = findTemplate('builtin/ghost', db)!.template.version;
			const { s, did } = steps();
			await end(updateInstall(install({ version, fileHash: 'not-this-file' }), false, db, s));
			expect(did).toEqual(['update']);
			expect(saved().fileHash).toBe('not-this-file');
		});

		// regression: "Update…" ran on the pinned file, brought nothing, and said it was done
		it('follows the tags again after a failed update had pinned the images', async () => {
			resetJobs();
			const { version } = findTemplate('builtin/ghost', db)!.template;
			install({ version, fileHash: fileHash(NOW), imageUpdate: true });
			const disk = { compose: NOW, env: "A='1'\n" };
			const kept: Partial<UpdateSteps> = {
				current: () => Promise.resolve({ ...disk }),
				write: (compose, env) => (Object.assign(disk, { compose, env }), Promise.resolve())
			};
			const bad = steps(kept, ['no start']);
			await expect(end(updateInstall(saved(), false, db, bad.s))).rejects.toThrow(
				m.store_update_undone({ version, why: '' }).slice(0, 40)
			);
			expect(disk.compose).toBe(NOW.replace('ghost:5', `ghost@${D}`));
			expect(saved().imageUpdate).toBe(true);
			// given up while the images come: the pins are back
			resetJobs();
			const slow = steps({
				...kept,
				run: () =>
					startJob(
						'slow',
						(_e, signal) =>
							new Promise((_d, no) =>
								signal.addEventListener('abort', () => no(new Error('cancelled')))
							),
						{ cancellable: true }
					)
			});
			const j = updateInstall(saved(), false, db, slow.s);
			await vi.waitFor(() => expect(disk.compose).toBe(NOW));
			cancelJob(j.id);
			cancelJob(listJobs().find((x) => x.kind === 'slow')!.id);
			await expect(end(j)).rejects.toThrow();
			expect(disk.compose).toContain(D);
			expect(saved().pinned).not.toBeNull();
			// the next one brings the images of the tags
			resetJobs();
			const good = steps(kept);
			await end(updateInstall(saved(), false, db, good.s));
			expect(good.did).toEqual(['update']);
			expect(disk.compose).toBe(NOW);
			expect(saved()).toMatchObject({ pinned: null, imageUpdate: false });
			expect(editedByHand(saved(), NOW)).toBe(false);
		});

		it('finds the pins of an update that failed before the panel kept their lines', async () => {
			resetJobs();
			const t = findTemplate('builtin/ghost', db)!.template;
			const pins = { ghost: `ghost@${D}` };
			const compose = pinImages(t.compose, pins).yaml;
			install({ version: t.version, fileHash: fileHash(compose) });
			const { s, did } = steps({ current: () => Promise.resolve({ compose, env: '' }) });
			await end(updateInstall(saved(), false, db, s));
			expect(did.at(-1)).toBe('update');
			expect(did[0]).toMatch(/^write ghost:6/);
			expect(editedByHand(saved(), t.compose)).toBe(false);
		});

		it('still knows a file as edited by hand after a failed update', async () => {
			resetJobs();
			const { version } = findTemplate('builtin/ghost', db)!.template;
			install({ version, fileHash: 'of-the-template' });
			const { s } = steps({}, ['no start']);
			await expect(end(updateInstall(saved(), false, db, s))).rejects.toThrow(
				m.store_update_undone({ version, why: '' }).slice(0, 40)
			);
			expect(saved().fileHash).toBe('of-the-template');
			expect(saved().pinned).not.toBeNull();
		});

		// regression: a file edited by hand was replaced without a word
		it('does not replace a file edited by hand until the admin has seen it', async () => {
			resetJobs();
			const row = install({ fileHash: fileHash('services: {}\n') });
			const { s, did } = steps();
			await expect(end(updateInstall(row, false, db, s))).rejects.toThrow(/elle değiştirilmiş/);
			expect(did).toEqual([]);
			expect(saved().pendingUpdate).toBeNull();
			resetJobs();
			await end(updateInstall(row, false, db, s, { overwrite: true }));
			expect(did).toContain('keep ghost:5');
			// a file that is the one the panel wrote asks nothing
			expect(editedByHand({ fileHash: fileHash(NOW) }, NOW)).toBe(false);
			expect(editedByHand({ fileHash: null }, NOW)).toBe(false);
		});

		// regression: a store update could not be stopped, whatever it waited for
		it('can be given up while the images come, and has changed nothing then', async () => {
			resetJobs();
			const { s, did } = steps({
				prepare: (_c, _e, _emit, signal) =>
					new Promise((_done, fail) =>
						signal.addEventListener('abort', () => fail(new Error('cancelled')))
					)
			});
			const j = updateInstall(install(), false, db, s);
			expect(j.cancellable).toBe(true);
			await new Promise((r) => setTimeout(r, 20));
			expect(cancelJob(j.id)).toBe(true);
			await expect(end(j)).rejects.toThrow();
			expect(did).toEqual([]);
			expect(saved().pendingUpdate).toBeNull();
			expect(saved().version).toBe('0.1.0');
		});

		// regression: a stop heard while the way back was written down came after the files had
		// changed, and was taken for one that changed nothing: a failed update kept the new files
		it('is not stopped any more once its way back is written down', async () => {
			resetJobs();
			const under: { job?: Job } = {};
			const { s, did } = steps({
				move: () => {
					did.push(`stopped ${cancelJob(under.job?.id ?? '')}`);
					return Promise.resolve();
				},
				write: (compose) =>
					compose === NOW ? Promise.resolve() : Promise.reject(new Error('disk full'))
			});
			const web = { from: { service: 'a', port: 1 }, to: { service: 'b', port: 2 }, sites: [] };
			const row = install({
				pendingUpdate: encryptSecret(
					JSON.stringify({ version: '0.1.0', compose: NOW, env: '', pins: {}, at: '', web })
				)
			});
			const job = updateInstall(row, false, db, s);
			under.job = job;
			await expect(end(job)).rejects.toThrow(/disk full/);
			expect(did).toContain('stopped false');
			// it went back, and says so: no "nothing was changed"
			expect(saved().pendingUpdate).toBeNull();
			expect(job.error).toContain('0.1.0');
		});

		it('cannot be stopped any more once the files change', async () => {
			resetJobs();
			let open = (): void => undefined;
			const { s } = steps({
				write: () => new Promise<void>((done) => (open = done))
			});
			const j = updateInstall(install(), false, db, s);
			await vi.waitFor(() => expect(j.cancellable).toBe(false));
			expect(cancelJob(j.id)).toBe(false);
			// what the way back needs is on the disk before the first file is written
			const journal = JSON.parse(decryptSecret(saved().pendingUpdate!)) as { compose: string };
			expect(journal.compose).toBe(NOW);
			open();
			await end(j);
		});

		// regression: a second try took the half-new state for "the previous version"
		it('goes back to the version from before the first try, not to what a cut one left', async () => {
			resetJobs();
			const first = {
				version: '0.1.0',
				compose: 'services:\n  ghost:\n    image: ghost:4\n',
				env: "A='old'\n",
				pins: { ghost: `ghost@sha256:${'b'.repeat(64)}` },
				at: '2026-12-01T00:00:00.000Z'
			};
			const row = install({ pendingUpdate: encryptSecret(JSON.stringify(first)) });
			const { s, did } = steps({}, ['start failed']);
			await expect(end(updateInstall(row, false, db, s))).rejects.toThrow(/0\.1\.0/);
			expect(did.slice(4)).toEqual([`write ghost@sha256:${'b'.repeat(64)} A='old'`, 'up']);
		});

		// regression: a panel that ended half way through an update left the stack as it was
		it('is put back at the next start of the panel, and the admin is told', async () => {
			resetJobs();
			const journal = {
				version: '0.1.0',
				compose: NOW,
				env: "A='1'\n",
				pins: { ghost: `ghost@${D}` },
				at: '2026-12-01T00:00:00.000Z'
			};
			install({ pendingUpdate: encryptSecret(JSON.stringify(journal)) });
			const { s, did } = steps();
			const jobs = recoverStoreUpdates(db, () => s);
			expect(jobs).toHaveLength(1);
			await end(jobs[0]);
			expect(did).toEqual([`write ghost@${D} A='1'`, 'up']);
			expect(saved().pendingUpdate).toBeNull();
			expect(saved().version).toBe('0.1.0');
			const told = db.select().from(notificationEvent).all();
			expect(told.map((e) => [e.kind, e.severity])).toEqual([['store.update', 'warning']]);
			// nothing to put back: nothing is started
			resetJobs();
			expect(recoverStoreUpdates(db, () => s)).toEqual([]);
			expect(recoverInstall(saved(), db, () => s)).toBeNull();
		});

		// regression: an app that was back counted as not put back when the word of it was not taken
		it('is put back also when nobody can be told', async () => {
			resetJobs();
			const journal = { version: '0.1.0', compose: NOW, env: '', pins: {}, at: '' };
			install({ pendingUpdate: encryptSecret(JSON.stringify(journal)) });
			db.$client.exec(
				"create trigger mute before insert on notification_event begin select raise(abort, 'full'); end"
			);
			try {
				await end(recoverStoreUpdates(db, () => steps().s, { tries: 1, pauseMs: 1 })[0]);
			} finally {
				db.$client.exec('drop trigger mute');
			}
			expect(saved().pendingUpdate).toBeNull();
		});

		it('keeps its record when it cannot be put back, and says that too', async () => {
			resetJobs();
			const journal = { version: '0.1.0', compose: NOW, env: '', pins: {}, at: '' };
			install({ pendingUpdate: encryptSecret(JSON.stringify(journal)) });
			const { s } = steps({}, ['engine gone']);
			const twice = { tries: 2, pauseMs: 1 };
			// regression: tried once, at a moment when Docker may not answer yet
			const flaky = steps({}, ['engine gone']);
			const { s: works } = steps();
			let asked = 0;
			const jobs = recoverStoreUpdates(db, () => (asked++ ? works : flaky.s), twice);
			await end(jobs[0]);
			expect(saved().pendingUpdate).toBeNull();
			db.delete(notificationEvent).run();
			resetJobs();
			db.update(storeInstall)
				.set({ pendingUpdate: encryptSecret(JSON.stringify(journal)) })
				.run();
			await expect(
				end(recoverStoreUpdates(db, () => s, { tries: 1, pauseMs: 1 })[0])
			).rejects.toThrow('engine gone');
			expect(saved().pendingUpdate).not.toBeNull();
			expect(db.select().from(notificationEvent).all()[0]?.severity).toBe('critical');
		});
	});
});
