import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { notificationEvent, stack, storeInstall } from '#lib/server/db/schema.js';
import {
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
	checkStoreUpdates,
	storeWorkRunning,
	composeImages,
	envFile,
	findTemplate,
	panelValues,
	resolveAnswers,
	searchStore,
	updateInstall,
	type UpdateSteps
} from './store.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { follow, resetJobs, startJob } from '#lib/server/jobs.js';
import { removeOwnTemplate, saveOwnTemplate, SourceError, templateProblem } from './sources.js';

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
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
		expect(builtinCount()).toBeGreaterThanOrEqual(6);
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
			A: 'quote',
			D: 'invalid',
			N: 'invalid',
			S: 'invalid'
		});
		expect(answerProblems(t, { A: 'ok', D: 'app.example.com', N: '8080', S: 'x' })).toEqual({});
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
			"A='p$ss w\"rd'\nATC_STACK='blog'\nATC_DOMAIN='blog.example.com'\nATC_URL='https://blog.example.com'\n"
		);
		expect(panelValues('x', null)).toEqual({ ATC_STACK: 'x', ATC_DOMAIN: '', ATC_URL: '' });
		// a site without HTTPS gives the app a plain address
		expect(panelValues('x', 'a.example.com', false).ATC_URL).toBe('http://a.example.com');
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

	// removing a store app while it was still installing deleted its rows and files under the job
	it('names an install, update or stack job still at work on a stack', async () => {
		const { resetJobs, startJob } = await import('#lib/server/jobs.js');
		resetJobs();
		let finish = (): void => undefined;
		const open = new Promise<void>((r) => (finish = r));
		startJob('store.update:blog', () => open);
		expect(storeWorkRunning('blog')).toBeDefined();
		expect(storeWorkRunning('shop')).toBeUndefined();
		finish();
		await new Promise((r) => setTimeout(r, 0));
		expect(storeWorkRunning('blog')).toBeUndefined();
		resetJobs();
	});

	describe('update of an install', () => {
		const D = `sha256:${'a'.repeat(64)}`;
		const install = () => {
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
					valuesEnc: encryptSecret('{}'),
					createdAt: at,
					updatedAt: at
				})
				.run();
			return db.select().from(storeInstall).get()!;
		};
		const job = (fail?: string) =>
			startJob(`t-${Math.random()}`, () =>
				fail ? Promise.reject(new Error(fail)) : Promise.resolve({ ok: true })
			);
		const steps = (over: Partial<UpdateSteps> = {}) => {
			const did: string[] = [];
			const s: UpdateSteps = {
				backup: () => (did.push('backup'), job()),
				current: () =>
					Promise.resolve({ compose: 'services:\n  ghost:\n    image: ghost:5\n', env: "A='1'\n" }),
				pins: () => Promise.resolve({ ghost: `ghost@${D}` }),
				write: (compose, env) => (
					did.push(`write ${compose.split('image: ')[1]?.trim()} ${env.trim()}`),
					Promise.resolve()
				),
				run: (verb) => (did.push(verb), job()),
				resolved: () => Promise.resolve(null),
				...over
			};
			return { s, did };
		};
		const end = (j: ReturnType<typeof updateInstall>) => follow(j, () => undefined);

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
			expect(db.select().from(storeInstall).get()?.version).toBe('0.1.0');
		});

		// a failed update left the new compose file and half-pulled images behind
		it('rolls back to the previous files and images by digest when the update fails', async () => {
			resetJobs();
			const row = install();
			const { s, did } = steps({
				run: (verb) => (did.push(verb), job(verb === 'update' ? 'pull failed' : undefined))
			});
			await expect(end(updateInstall(row, false, db, s))).rejects.toThrow(
				'update failed and was rolled back to 0.1.0 with its previous images: pull failed'
			);
			expect(did[1]).toBe('update');
			// the old file, with the image it ran pinned, and the old .env
			expect(did.slice(2)).toEqual([`write ghost@${D} A='1'`, 'up']);
			expect(db.select().from(storeInstall).get()?.version).toBe('0.1.0');
		});

		// review: a service written on one line (`ghost: *base`) kept its tag on the way back, and
		// started the version whose update had just failed
		it('starts nothing on the way back when an image cannot be pinned', async () => {
			resetJobs();
			const { s, did } = steps({
				current: () =>
					Promise.resolve({
						compose: 'x-base: &base\n  image: ghost:5\nservices:\n  ghost: *base\n',
						env: ''
					}),
				run: (verb) => (did.push(verb), job(verb === 'update' ? 'pull failed' : undefined))
			});
			await expect(end(updateInstall(install(), false, db, s))).rejects.toThrow(
				'the rollback failed too: images not pinned: ghost'
			);
			expect(did.slice(2)).toEqual([]);
		});

		// review: what the line reader missed, compose's own reading of the file finds
		it('starts nothing on the way back when compose would not run the pinned images', async () => {
			resetJobs();
			const { s, did } = steps({
				resolved: () => Promise.resolve({ ghost: 'ghost:5' }),
				run: (verb) => (did.push(verb), job(verb === 'update' ? 'pull failed' : undefined))
			});
			await expect(end(updateInstall(install(), false, db, s))).rejects.toThrow(
				'the rollback failed too: images not pinned: ghost'
			);
			expect(did.at(-1)).not.toBe('up');
		});

		it('says so when the way back fails as well', async () => {
			resetJobs();
			const { s } = steps({ run: () => job('engine gone') });
			await expect(end(updateInstall(install(), false, db, s))).rejects.toThrow(
				'update failed (engine gone) and the rollback failed too: engine gone'
			);
		});

		it('writes down the digests of the new version', async () => {
			resetJobs();
			const { s } = steps();
			await end(updateInstall(install(), true, db, s));
			const row = db.select().from(storeInstall).get()!;
			expect(row.version).not.toBe('0.1.0');
			expect(JSON.parse(row.images!)).toEqual({ ghost: `ghost@${D}` });
		});
	});
});
