import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import {
	ownTemplateView,
	TEMPLATE_STARTER,
	templateSchema,
	type StoreTemplate
} from '#lib/store.js';
import { allTemplates, builtinTemplates } from '#lib/server/store/templates.js';
import { stillWanted } from '#lib/server/store/store.js';
import { saveOwnTemplate, SourceError, templateProblem } from './sources.js';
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
		expect(readFileSync('README.md', 'utf8')).toContain(
			`| ${builtinTemplates().length} hazır uygulama (`
		);
		expect(readFileSync('docs/magaza.md', 'utf8')).toContain(
			`${builtinTemplates().length} şablon gelir`
		);
		const folders = readdirSync('src/lib/server/store/builtin', { withFileTypes: true });
		expect(builtinTemplates()).toHaveLength(folders.filter((f) => f.isDirectory()).length);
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
		const kept = new Set(['vaultwarden', 'hedgedoc']); // everybody has an account of their own, no one rules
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
