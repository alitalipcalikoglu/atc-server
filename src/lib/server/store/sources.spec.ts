import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { notificationEvent, storeTemplate } from '#lib/server/db/schema.js';
import { findTemplate } from '#lib/server/store/templates.js';
import { FAKE_COMPOSE, FAKE_IMAGE, FAKE_REPO, FAKE_REVISION, fakeSources } from './fake-source.js';
import {
	draftFromSource,
	getOwnTemplate,
	imageCompose,
	ImportError,
	rowPending,
	rowSource,
	saveOwnTemplate,
	SourceError,
	templateProblem
} from './sources.js';
import {
	applyPending,
	checkTemplateSource,
	checkTemplateSources,
	nextFields,
	pendingRules
} from './source-updates.js';
import { SourceFetchError } from './source.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
beforeEach(() => {
	db = testDb();
});

const describe_ = (address: string) => ({ en: `From ${address}.`, tr: `${address} kaynağından.` });
const deps = fakeSources();

/** Imports the fake repository and stores it as the editor would. */
async function imported() {
	const draft = await draftFromSource(FAKE_REPO, describe_, deps, db);
	saveOwnTemplate(draft.template, null, db, draft.source);
	return draft;
}

describe('importing a template', () => {
	it('makes a reviewable template of a repository: questions, web port, source', async () => {
		const { template, source } = await draftFromSource(FAKE_REPO, describe_, deps, db);
		expect(template).toMatchObject({
			id: 'notes',
			name: 'Notes',
			category: 'other',
			version: '1.0.0',
			website: FAKE_REPO,
			web: { service: 'notes', port: 80, domain: 'optional' },
			description: { en: `From ${FAKE_REPO}.`, tr: `${FAKE_REPO} kaynağından.` }
		});
		expect(template.fields.map((f) => [f.key, f.type, f.default ?? null])).toEqual([
			['NOTES_TITLE', 'text', 'Notes'],
			['NOTES_SECRET', 'password', null]
		]);
		expect(template.compose).not.toContain('container_name');
		expect(templateProblem(template)).toBeNull();
		expect(source).toEqual({
			kind: 'git',
			repo: FAKE_REPO,
			branch: 'main',
			path: 'compose.yaml',
			revision: FAKE_REVISION
		});
		// a second import of the same name gets a free id
		saveOwnTemplate(template, null, db, source);
		expect((await draftFromSource(FAKE_REPO, describe_, deps, db)).template.id).toBe('notes-2');
	});

	it('makes a compose file for an image from what its registry says', async () => {
		const { template, source } = await draftFromSource(FAKE_IMAGE, describe_, deps, db);
		expect(source).toEqual({ kind: 'image', image: FAKE_IMAGE });
		expect(template.web).toEqual({ service: 'board', port: 8080, domain: 'optional' });
		expect(template.compose).toBe(
			`services:\n  board:\n    image: ${FAKE_IMAGE}\n    restart: unless-stopped\n    expose:\n      - '8080'\n    volumes:\n      - board:/var/lib/board\nvolumes:\n  board:\n`
		);
		expect(
			imageCompose('x/y', 'y', {
				supported: true,
				architectures: [],
				ports: [{ port: 53, proto: 'udp' }],
				volumes: ['/data', '/srv/data']
			}).compose
		).toContain(
			"    ports:\n      - '53:53/udp'\n    volumes:\n      - data:/data\n      - data-2:/srv/data"
		);
	});

	// regression: FreshRSS publishes its port in another file; the template had no web service
	it('takes the web port from the image when the file publishes none', async () => {
		const noPorts = {
			...deps,
			read: () =>
				Promise.resolve({
					revision: 'a'.repeat(40),
					compose: `services:\n  rss:\n    image: ${FAKE_IMAGE}\n    volumes:\n      - data:/d\nvolumes:\n  data:\n`
				})
		};
		const { template } = await draftFromSource(FAKE_REPO, describe_, noPorts, db);
		expect(template.web).toEqual({ service: 'rss', port: 8080, domain: 'optional' });
		expect(template.compose).toContain("      - data:/d\n    expose:\n      - '8080'\nvolumes:");
		expect(templateProblem(template)).toBeNull();
	});

	it('says why a source cannot be a template', async () => {
		const reason = (input: string, d = deps) =>
			draftFromSource(input, describe_, d, db).then(
				() => null,
				(e: unknown) => (e instanceof ImportError ? e.reason : e)
			);
		expect(await reason('http://example.com/x')).toEqual({ code: 'address' });
		expect(await reason('https://github.com/nobody/nothing')).toMatchObject({
			code: 'fetch',
			fetch: 'not_found'
		});
		expect(await reason('ghcr.io/nobody/nothing:1')).toMatchObject({ code: 'image' });
		const building = {
			...deps,
			read: () =>
				Promise.resolve({ revision: 'a'.repeat(40), compose: 'services:\n  a:\n    build: .\n' })
		};
		expect(await reason(FAKE_REPO, building)).toEqual({
			code: 'compose',
			problems: [{ code: 'build', service: 'a' }]
		});
		const arm = {
			...deps,
			image: () =>
				Promise.resolve({ supported: false, architectures: ['amd64'], ports: [], volumes: [] })
		};
		expect(await reason(FAKE_IMAGE, arm)).toEqual({ code: 'arch', architectures: ['amd64'] });
	});
});

describe('following the source', () => {
	it('keeps the source through edits and renames', async () => {
		const { template } = await imported();
		saveOwnTemplate({ ...template, id: 'my-notes', name: 'My notes' }, 'notes', db);
		const row = getOwnTemplate('my-notes', db)!;
		expect(rowSource(row)?.source).toMatchObject({ kind: 'git', revision: FAKE_REVISION });
	});

	it('finds nothing new at the same revision, and a commit that left the file alone', async () => {
		await imported();
		expect(await checkTemplateSource(getOwnTemplate('notes', db)!, db, deps.read)).toBe('same');
		const other = 'd'.repeat(40);
		const moved = () => Promise.resolve({ revision: other, compose: FAKE_COMPOSE });
		expect(await checkTemplateSource(getOwnTemplate('notes', db)!, db, moved)).toBe('same');
		expect(rowSource(getOwnTemplate('notes', db)!)?.source).toMatchObject({ revision: other });
		expect(rowPending(getOwnTemplate('notes', db)!)).toBeNull();
	});

	it('keeps a changed file waiting, tells once, and records a source that failed', async () => {
		await imported();
		const v2 = FAKE_COMPOSE.replace('nginx:1.27-alpine', 'nginx:1.28-alpine').replace(
			'      NOTES_TITLE',
			'      NOTES_LANG: ${NOTES_LANG:-en}\n      NOTES_TITLE'
		);
		const newer = () => Promise.resolve({ revision: 'e'.repeat(40), compose: v2 });
		expect(await checkTemplateSource(getOwnTemplate('notes', db)!, db, newer)).toBe('pending');
		expect(await checkTemplateSources(db, newer)).toBe(1);
		const pending = rowPending(getOwnTemplate('notes', db)!)!;
		expect(pending.compose).toContain('nginx:1.28-alpine');
		expect(pending.compose).not.toContain('container_name');
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.filter((e) => e.kind === 'store.update')
		).toHaveLength(1);
		// nothing changed in the template itself yet
		expect(findTemplate('custom/notes', db)!.template.compose).toContain('nginx:1.27-alpine');

		const down = () => Promise.reject(new SourceFetchError('unreachable', 'timeout'));
		expect(await checkTemplateSource(getOwnTemplate('notes', db)!, db, down)).toBe('error');
		const state = rowSource(getOwnTemplate('notes', db)!)!;
		expect(state.error).toBe('timeout');
		// a failed read keeps what was found before
		expect(rowPending(getOwnTemplate('notes', db)!)).not.toBeNull();
	});

	it('takes the waiting version on approval: new questions, next version, offered to installs', async () => {
		await imported();
		const v2 = FAKE_COMPOSE.replace(
			'      NOTES_TITLE',
			'      NOTES_LANG: ${NOTES_LANG:-en}\n      NOTES_TITLE'
		);
		await checkTemplateSource(getOwnTemplate('notes', db)!, db, () =>
			Promise.resolve({ revision: 'e'.repeat(40), compose: v2 })
		);
		// the admin had renamed a question: that stays
		const before = findTemplate('custom/notes', db)!.template;
		saveOwnTemplate(
			{
				...before,
				fields: before.fields.map((f) => (f.key === 'NOTES_TITLE' ? { ...f, label: 'Title' } : f))
			},
			'notes',
			db
		);
		// regression: another version found while the difference was being read was taken unseen
		expect(() => applyPending('notes', 'd'.repeat(40), db)).toThrow('another version');
		const t = applyPending('notes', 'e'.repeat(40), db);
		expect(t.version).toBe('1.0.1');
		expect(t.fields.map((f) => [f.key, f.label])).toEqual([
			['NOTES_TITLE', 'Title'],
			['NOTES_SECRET', 'NOTES_SECRET'],
			['NOTES_LANG', 'NOTES_LANG']
		]);
		const row = getOwnTemplate('notes', db)!;
		expect(rowPending(row)).toBeNull();
		expect(rowSource(row)?.source).toMatchObject({ revision: 'e'.repeat(40) });
		expect(() => applyPending('notes', 'e'.repeat(40), db)).toThrow(SourceError);
	});

	// regression: `:-x` in the new file, and the question kept the default of the old one
	it('lets the questions follow the file, but for what the admin wrote otherwise', async () => {
		await imported();
		const t = findTemplate('custom/notes', db)!.template;
		const has = (key: string) => t.fields.find((f) => f.key === key)!;
		const title = has('NOTES_TITLE');
		const v2 = FAKE_COMPOSE.replace(/\$\{NOTES_TITLE[^}]*\}/, '${NOTES_TITLE:-Other}');
		const { fields, rules } = nextFields(t, v2);
		expect(rules).toEqual({ added: [], changed: ['NOTES_TITLE'] });
		expect(fields.find((f) => f.key === 'NOTES_TITLE')).toMatchObject({
			...{ label: title.label, default: 'Other' }
		});
		const own = t.fields.map((f) => (f === title ? { ...f, default: 'Mine' } : f));
		expect(nextFields({ ...t, fields: own }, v2).rules.changed).toEqual([]);
		// what waits says so before it is taken
		expect(pendingRules(getOwnTemplate('notes', db)!)).toBeNull();
		await checkTemplateSource(getOwnTemplate('notes', db)!, db, () =>
			Promise.resolve({ revision: 'e'.repeat(40), compose: v2 })
		);
		expect(pendingRules(getOwnTemplate('notes', db)!)).toEqual(rules);
	});

	// regression: the new version was on record and nobody was told, now or later
	it('keeps what it found only together with the word of it', async () => {
		await imported();
		const v2 = FAKE_COMPOSE.replace('1.27-alpine', '1.28-alpine');
		db.$client.exec(
			"create trigger full before insert on notification_event begin select raise(abort, 'disk full'); end"
		);
		await checkTemplateSource(now(), db, waiting(v2)).catch(() => undefined);
		expect(rowPending(now())).toBeNull();
		db.$client.exec('drop trigger full');
		expect(await checkTemplateSource(now(), db, waiting(v2))).toBe('pending');
	});

	const waiting =
		(compose: string, revision = 'e'.repeat(40)) =>
		() =>
			Promise.resolve({ revision, compose });
	const now = () => getOwnTemplate('notes', db)!;

	// regression: a version that was withdrawn at the source kept waiting, and could be taken
	it('forgets what waited when the source is back at the version taken', async () => {
		await imported();
		const v2 = FAKE_COMPOSE.replace('1.27-alpine', '1.28-alpine');
		await checkTemplateSource(now(), db, waiting(v2));
		expect(await checkTemplateSource(now(), db, deps.read)).toBe('same');
		expect(rowPending(now())).toBeNull();
	});

	// regression: the answer was written by the name alone, over a template edited or made anew
	it('drops an answer for a template that changed while the source was read, and asks once', async () => {
		await imported();
		const v2 = FAKE_COMPOSE.replace('1.27-alpine', '1.28-alpine');
		let answer = () => {};
		let asked = 0;
		const slow = () => {
			asked++;
			return new Promise<{ revision: string; compose: string }>((done) => {
				answer = () => done({ revision: 'e'.repeat(40), compose: v2 });
			});
		};
		const looks = [checkTemplateSource(now(), db, slow), checkTemplateSource(now(), db, slow)];
		expect(asked).toBe(1);
		const { template } = findTemplate('custom/notes', db)!;
		await new Promise((r) => setTimeout(r, 5));
		saveOwnTemplate({ ...template, name: 'My notes' }, 'notes', db);
		answer();
		expect(await Promise.all(looks)).toEqual(['skipped', 'skipped']);
		expect(rowPending(now())).toBeNull();
	});

	// regression: the site went on to the port the file had before
	it('follows a port that moved in the file, and leaves one the admin chose', async () => {
		await imported();
		const v2 = FAKE_COMPOSE.replace('"8088:80"', '"8088:8080"');
		await checkTemplateSource(now(), db, waiting(v2));
		expect(applyPending('notes', 'e'.repeat(40), db).web).toMatchObject({ port: 8080 });
		const { template } = findTemplate('custom/notes', db)!;
		saveOwnTemplate({ ...template, web: { ...template.web!, port: 9000 } }, 'notes', db);
		await checkTemplateSource(now(), db, waiting(FAKE_COMPOSE, 'f'.repeat(40)));
		expect(applyPending('notes', 'f'.repeat(40), db).web).toMatchObject({ port: 9000 });
	});

	// regression: questions past the thirtieth were left out without a word
	it('makes room by questions the file has no more, else says there are too many', async () => {
		await imported();
		const ask = (names: string[]) =>
			FAKE_COMPOSE.replace(
				/ {6}NOTES_TITLE[^\n]*\n {6}NOTES_SECRET[^\n]*\n/,
				names.map((n) => `      ${n}: \${${n}:-x}\n`).join('')
			);
		const names = Array.from(
			{ length: 30 },
			(_, i) => `Q_${String.fromCharCode(65 + (i % 26))}${i}`
		);
		await checkTemplateSource(now(), db, waiting(ask(names)));
		expect(applyPending('notes', 'e'.repeat(40), db).fields.map((f) => f.key)).toEqual(names);
		await checkTemplateSource(now(), db, waiting(ask([...names, 'MORE']), 'f'.repeat(40)));
		expect(rowSource(now())?.error).toBe('too_many_fields');
	});

	it('does not follow an image: its updates are the registry digests of the installs', async () => {
		const draft = await draftFromSource(FAKE_IMAGE, describe_, deps, db);
		saveOwnTemplate(draft.template, null, db, draft.source);
		expect(await checkTemplateSource(getOwnTemplate('board', db)!, db, deps.read)).toBe('skipped');
	});
});

describe('catalogs going away (migration 0035)', () => {
	let dir = '';
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('keeps a catalog template an app was installed from as an own template', () => {
		dir = mkdtempSync(join(tmpdir(), 'atc-mig-'));
		const folder = join(dir, 'drizzle');
		cpSync('drizzle', folder, { recursive: true });
		const journal = JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8')) as {
			entries: { tag: string }[];
		};
		const full = structuredClone(journal);
		// the database as it was before 0035: later migrations are not there yet either (drizzle
		// never runs a migration older than the last one applied)
		journal.entries = journal.entries.filter((e) => e.tag < '0035_');
		writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
		const old = createDb(':memory:');
		runMigrations(old, folder);
		const at = '2026-12-01T00:00:00.000Z';
		const tpl = (id: string) => ({
			id,
			name: id,
			description: 'x',
			category: 'other',
			version: '1.0.0',
			color: '#000000',
			fields: [],
			compose: 'services:\n  a:\n    image: nginx\n'
		});
		old.run(
			sql`insert into stack (name, dir, created_at, updated_at) values ('used', '/x', ${at}, ${at})`
		);
		old.run(
			sql`insert into store_catalog (id, name, url, templates, created_at) values ('c1', 'Team', 'https://e.test/c.json', ${JSON.stringify([tpl('used'), tpl('unused')])}, ${at})`
		);
		old.run(
			sql`insert into store_install (stack, source, template_id, name, color, version, values_enc, created_at, updated_at) values ('used', 'catalog:c1', 'used', 'used', '#000000', '1.0.0', 'x', ${at}, ${at})`
		);
		writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(full));
		runMigrations(old, folder);
		expect(
			old
				.select()
				.from(storeTemplate)
				.all()
				.map((r) => r.id)
		).toEqual(['used']);
		expect(findTemplate('custom/used', old)?.template.id).toBe('used');
		const install = old.all<{ source: string }>(sql`select source from store_install`);
		expect(install).toEqual([{ source: 'custom' }]);
		expect(
			old.all(sql`select name from sqlite_master where type = 'table' and name = 'store_catalog'`)
		).toEqual([]);
	});
});
