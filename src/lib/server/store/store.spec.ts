import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { notificationEvent, stack, storeCatalog, storeInstall } from '#lib/server/db/schema.js';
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
	composeImages,
	envFile,
	findTemplate,
	panelValues,
	resolveAnswers,
	searchStore
} from './store.js';
import {
	addCatalog,
	loadCatalog,
	parseCatalog,
	refreshCatalog,
	removeOwnTemplate,
	saveOwnTemplate,
	sha256Hex,
	SourceError,
	templateProblem
} from './sources.js';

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

describe('catalogs and own templates', () => {
	const catalog = (templates: unknown[]) => JSON.stringify({ name: 'Team', templates });

	it('keeps the valid templates of a catalog and counts the rest', () => {
		const good = tpl({ id: 'good' });
		const wrongWeb = { ...tpl({ id: 'web' }), web: { service: 'nope', port: 80 } };
		const r = parseCatalog(catalog([good, wrongWeb, { id: 'BAD' }, good]));
		expect(r.templates.map((t) => t.id)).toEqual(['good']);
		expect(r.skipped).toBe(3);
		expect(() => parseCatalog('nope')).toThrow(SourceError);
	});

	it('checks a pinned digest before reading the file', () => {
		const text = catalog([tpl()]);
		expect(loadCatalog(text, sha256Hex(text).toUpperCase()).templates).toHaveLength(1);
		expect(() => loadCatalog(text, 'a'.repeat(64))).toThrow(/SHA-256/);
	});

	it('adds, refreshes and lists catalog templates; a failed refresh keeps the last ones', async () => {
		let text = catalog([tpl({ id: 'one' })]);
		const { row } = await addCatalog('https://example.com/c.json', null, db, () =>
			Promise.resolve(text)
		);
		expect(allTemplates(db).filter((t) => t.source === `catalog:${row.id}`)).toHaveLength(1);
		text = catalog([tpl({ id: 'one' }), tpl({ id: 'two' })]);
		expect(await refreshCatalog(row, db, () => Promise.resolve(text))).toEqual({
			templates: 2,
			skipped: 0
		});
		await expect(
			refreshCatalog(row, db, () => Promise.reject(new SourceError('fetch', 'HTTP 500')))
		).rejects.toThrow();
		const stored = db.select().from(storeCatalog).get()!;
		expect(stored.error).toBe('HTTP 500');
		expect(JSON.parse(stored.templates)).toHaveLength(2);
		await expect(
			addCatalog('https://example.com/c.json', null, db, () => Promise.resolve(text))
		).rejects.toThrow(/exists/);
	});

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
		const refresh = () => Promise.resolve();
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
});
