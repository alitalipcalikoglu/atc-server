// The apps of the store, for real: each is installed by the panel's own code with the images of the
// version before (older-images.ts), answers at its page, is updated to today's with a backup before it, gets a file of its data back out of that backup, and leaves
// nothing behind when it is removed. Left out of the other real tests: the images of all of them are
// tens of gigabytes. `ATC_STORE_APPS=memos,gotify` names the ones to try, `1/8` a part of them all:
//   sudo env PATH="$PATH" ATC_STORE_APPS=1/8 npx vitest run --config vitest.real.config.ts
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/index.js';
import { docker, needs, quietly, type State } from './lib.js';
import { olderCompose } from './older-images.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/agent/client.js')>();
	const { checkoutAgent, withoutCaddy } = await import('./lib.js');
	return { ...actual, agent: withoutCaddy(await checkoutAgent(), []) };
});

/** While set, the store hands out this file for the app under test. */
const older = vi.hoisted(() => ({ compose: null as string | null }));
vi.mock('#lib/server/store/templates.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/store/templates.js')>();
	return {
		...actual,
		findTemplate: (...args: Parameters<typeof actual.findTemplate>) => {
			const found = actual.findTemplate(...args);
			return found && older.compose !== null
				? { ...found, template: { ...found.template, compose: older.compose } }
				: found;
		}
	};
});

import { agent } from '#lib/server/agent/client.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { lastRun, listRestores } from '#lib/server/backup/backup-runs.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { site, storeInstall } from '#lib/server/db/schema.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { setInstallAddress, visitWait } from '#lib/server/store/address.js';
import { getInstall, installTemplate, removeInstall } from '#lib/server/store/store.js';
import { builtinTemplates } from '#lib/server/store/templates.js';
import { updateInstall } from '#lib/server/store/update.js';
import type { StoreTemplate } from '#lib/store.js';

const wanted = process.env.ATC_STORE_APPS ?? '';
const ready = process.getuid?.() === 0 && wanted !== '';
needs(ready, 'store-apps: skipped, it needs root, Docker and ATC_STORE_APPS');

function chosen(): StoreTemplate[] {
	const all = [...builtinTemplates()].sort((a, b) => a.id.localeCompare(b.id));
	const part = /^(\d+)\/(\d+)$/.exec(wanted);
	if (part) return all.filter((_, i) => i % Number(part[2]) === Number(part[1]) - 1);
	const names = wanted.split(',').filter(Boolean);
	expect(names.filter((n) => !all.some((t) => t.id === n))).toEqual([]);
	return all.filter((t) => names.includes(t.id));
}

const TAG = randomBytes(3).toString('hex');
const lines: string[] = [];
const run = (job: Job) => follow(job, (l) => lines.push(l));
let base = '';
let db: Db;
let repo: BackupRepo;

const of = (stack: string, kind: 'container' | 'volume' | 'network'): string[] =>
	docker(
		...(kind === 'container' ? ['ps', '-a'] : [kind, 'ls']),
		'-q',
		'--filter',
		`label=com.docker.compose.project=${stack}`
	)
		.split('\n')
		.filter(Boolean);

/** What a required question without a default is answered with. */
const SAMPLES: Partial<Record<string, string>> = {
	email: 'a@example.com',
	domain: 'mail.example.com'
};
const isDir = (path: string): boolean =>
	statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
/** Whether a volume holds the files of PostgreSQL or MariaDB (PostgreSQL 18 puts them deeper). */
const isDatabase = (dir: string): boolean =>
	readdirSync(dir, { recursive: true }).some((f) => /(^|\/)(PG_VERSION|ibdata1)$/.test(String(f)));

/** Asks the PostgreSQL or MariaDB of the app, as the app does; null: it has none. */
function sql(stack: string, statement: string): string | null {
	for (const id of of(stack, 'container')) {
		const env = docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', id);
		const has = (key: string): boolean => new RegExp(`^${key}=`, 'm').test(env);
		// (an app is often given the same names as its database: the second word is the image's own)
		const client =
			has('POSTGRES_USER') && has('PGDATA')
				? 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qtAc "$0"'
				: has('MARIADB_USER') && has('MARIADB_VERSION')
					? 'MYSQL_PWD="$MARIADB_PASSWORD" mariadb -u"$MARIADB_USER" "$MARIADB_DATABASE" -NBe "$0"'
					: has('MYSQL_USER') && has('MYSQL_VERSION')
						? 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u"$MYSQL_USER" "$MYSQL_DATABASE" -NBe "$0"'
						: null;
		if (client) return docker('exec', id, 'sh', '-c', client, statement).trim();
	}
	return null;
}
const MARK = 'atc_store_test';

type Page = { status: number; to: string };
/** The answer of its page, asked as Caddy asks for it: under its own name, over https. */
async function page(t: StoreTemplate, stack: string, domain: string): Promise<Page> {
	const id = docker(
		'ps',
		'-q',
		'--filter',
		`label=com.docker.compose.project=${stack}`,
		'--filter',
		`label=com.docker.compose.service=${t.web!.service}`
	);
	if (!id) return { status: 0, to: '' };
	const ip = docker(
		'inspect',
		'-f',
		'{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
		id
	).split(' ')[0];
	// (`fetch` writes a Host of its own)
	return new Promise<Page>((done, fail) =>
		request(
			{
				host: ip,
				port: t.web!.port,
				headers: {
					host: domain,
					'x-forwarded-host': domain,
					'x-forwarded-proto': 'https',
					'x-forwarded-for': '203.0.113.9'
				},
				timeout: 20_000
			},
			(res) => {
				res.destroy();
				done({ status: res.statusCode ?? 0, to: res.headers.location ?? '' });
			}
		)
			.on('timeout', () => fail(new Error('no answer')))
			.on('error', fail)
			.end()
	);
}
/** Its page opens, and no part of it is one that keeps falling over. */
async function works(
	t: StoreTemplate,
	stack: string,
	domain = `${t.id}.example.com`
): Promise<void> {
	await vi.waitFor(
		async () => {
			const { status, to } = await page(t, stack, domain);
			// one that sends its visitors on sends them to where it is now
			if (/^https?:/.test(to)) expect(to).toContain(domain);
			// signing in first is an answer too
			expect([200, 301, 302, 303, 307, 308, 401]).toContain(status);
		},
		{ timeout: 8 * 60_000, interval: 3000 }
	);
	// a first step the others wait for has ended, and well
	const states = () =>
		of(stack, 'container')
			.map((id) =>
				docker(
					'inspect',
					'-f',
					'{{.Name}} {{.State.Status}} {{.RestartCount}} {{.HostConfig.RestartPolicy.Name}} {{.State.ExitCode}}',
					id
				)
			)
			.filter((s) => !s.endsWith(' exited 0 no 0'));
	const before = states();
	await new Promise((done) => setTimeout(done, 10_000));
	expect(states()).toEqual(before);
	expect(before.filter((s) => !s.includes(' running '))).toEqual([]);
}

const STEPS = ['install', 'update', 'address', 'restore', 'remove'] as const;
/** The version behind the name of an image; its digest where it has none. */
const versionOf = (image: string): string => /[:@]([^:@/]+)$/.exec(image)?.[1] ?? image;
const nameOf = (image: string): string =>
	image
		.replace(/[:@][^:@/]+$/, '')
		.split('/')
		.at(-1) ?? image;
describe.skipIf(!ready)('the apps of the store', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), 'atc-real-test-store-'));
		// no Caddy here: nothing answers at the address itself
		visitWait.tries = 1;
		state.dataDir = `${base}/data`;
		state.appKey = randomBytes(32).toString('base64');
		db = createDb(`${state.dataDir}/panel.db`);
		runMigrations(db);
		state.db = db;
		if (!(await agent.call('restic.status', {})).installed) await agent.call('restic.install', {});
		quietly(() => docker('network', 'create', 'atc'));
		({ repo } = await connectRepo(
			{ kind: 'local', path: `${base}/repo`, password: 'store-password' },
			'',
			{ db }
		));
	});
	afterEach((ctx) => {
		if (ctx.task.result?.state === 'fail') console.log(lines.slice(-60).join('\n'));
		lines.length = 0;
		older.compose = null;
		for (const id of docker('ps', '-aq', '--filter', `name=^/${TAG}-`)
			.split('\n')
			.filter(Boolean)) {
			console.log(docker('inspect', '-f', '{{.Name}} {{.State.Status}}', id));
			quietly(() => console.log(docker('logs', '--tail', '25', id)));
			quietly(() => docker('rm', '-f', id));
		}
		// the disk of one machine does not hold the images of all of them
		if (process.env.ATC_THROWAWAY === '1')
			quietly(() => docker('system', 'prune', '-af', '--volumes'));
	});
	afterAll(() => {
		if (base) rmSync(base, { recursive: true, force: true });
	});

	/** What the app of the test came through, for the page of the run. */
	let came: Partial<Record<(typeof STEPS)[number], string>> = {};
	const summary = process.env.GITHUB_STEP_SUMMARY;
	beforeAll(() => {
		if (summary)
			appendFileSync(
				summary,
				`| app (${process.arch}) | version | ${STEPS.join(' | ')} |\n|---|---|${'---|'.repeat(STEPS.length)}\n`
			);
	});
	it.each(ready ? chosen() : [])('$id', async (t) => {
		came = {};
		onTestFinished(() => {
			if (!summary) return;
			const cells = STEPS.map((s) => came[s] ?? 'FAILED or not reached');
			appendFileSync(summary, `| ${[t.id, t.version, ...cells].join(' | ')} |\n`);
		});
		const stack = `${TAG}-${t.id}`;
		// as the form sends them: every question, the ones left alone with what they came with
		const answers = Object.fromEntries(
			t.fields.map((f) => [f.key, f.default ?? (f.required ? (SAMPLES[f.type] ?? 'Deneme') : '')])
		);
		const before = await olderCompose(t.compose);
		console.log(
			t.id,
			before.changed.map((c) => `${c.from} -> ${c.to}`).join(', ') || 'no version before found'
		);
		older.compose = before.compose;
		const installed = await installTemplate(
			{ ref: `builtin/${t.id}`, stack, domain: `${t.id}.example.com`, https: true, answers },
			'tr',
			db
		);
		await run(installed.job);
		await works(t, stack);
		// no word of the notes is left open
		expect(installed.notes).not.toContain('${');
		came.install = 'ok';

		// a file in a volume that is copied; one of a database comes back from its dump, without it
		const mark = of(stack, 'volume')
			.map((v) => docker('volume', 'inspect', '-f', '{{.Mountpoint}}', v))
			.filter((dir) => !isDatabase(dir))
			.slice(0, 1)
			// where the app keeps what is its owner's: Nextcloud clears the rest of its folder of all
			// that is not its own at an update
			.map((dir) => join(dir, isDir(join(dir, 'data')) ? 'data' : '', '.atc-mark'));
		for (const file of mark) writeFileSync(file, t.id);
		// and a row of its database, which only the dump brings back
		const rows =
			sql(stack, `create table ${MARK} (word varchar(60))`) !== null &&
			sql(stack, `insert into ${MARK} values ('${t.id}')`) !== null;

		// an update to the images of today
		older.compose = null;
		db.update(storeInstall).set({ version: '0.1' }).where(eq(storeInstall.stack, stack)).run();
		await run(updateInstall(getInstall(stack, db)!, true, db));
		expect(getInstall(stack, db)?.version).toBe(t.version);
		await works(t, stack);
		const images = of(stack, 'container').map((id) =>
			docker('inspect', '-f', '{{.Config.Image}}', id)
		);
		for (const { from, to } of before.changed) {
			expect(images).toContain(to);
			expect(images).not.toContain(from);
		}
		// the same images written once more is no upgrade: the page of the run says which it was
		came.update =
			before.changed
				.map(({ from, to }) => `${nameOf(from)} ${versionOf(from)} → ${versionOf(to)}`)
				.join('<br>') || 'SAME VERSION, no upgrade: no older image found';

		for (const file of mark) {
			expect(readFileSync(file, 'utf8')).toBe(t.id);
			rmSync(file);
		}
		if (rows) {
			expect(sql(stack, `select word from ${MARK}`)).toBe(t.id);
			sql(stack, `drop table ${MARK}`);
		}
		// another address, and back again. regression: Nextcloud refused the one it was not installed with
		if (/\$\{ATC_(URL|DOMAIN)\}/.test(t.compose)) {
			for (const domain of [`moved-${t.id}.example.com`, `${t.id}.example.com`]) {
				const row = getInstall(stack, db)!;
				db.update(site)
					.set({ domains: JSON.stringify([domain]) })
					.where(eq(site.id, row.siteId!))
					.run();
				await run((await setInstallAddress(row, { domain, https: true }, db)).job);
				await works(t, stack, domain);
			}
			came.address = 'ok';
		} else came.address = 'asks for none';
		if (of(stack, 'volume').length > 0) {
			const saved = lastRun('files', db, repo.id)!;
			await run(restoreFiles(repo, saved.snapshotId!, [], { db }));
			await run(
				restoreItem(
					listRestores(db)[0],
					{ kind: 'docker', id: sourceTag({ kind: 'stack', name: stack }) },
					'test',
					{ db }
				)
			);
			expect(mark.filter((file) => !existsSync(file))).toEqual([]);
			await works(t, stack);
			if (rows) expect(sql(stack, `select word from ${MARK}`)).toBe(t.id);
			came.restore = 'ok';
		} else came.restore = 'keeps no data';

		await run(removeInstall(getInstall(stack, db)!, true, db));
		for (const kind of ['container', 'volume', 'network'] as const)
			expect(of(stack, kind), kind).toEqual([]);
		expect(getInstall(stack, db)).toBeUndefined();
		came.remove = 'ok';
	});
});
