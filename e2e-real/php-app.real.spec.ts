// Apps on PHP, with the real packages, pm2 and nginx: a version is installed from its repository and
// leaves no service running, two apps answer beside each other and neither reads the other's
// files, Composer and the settings of the app work, a release goes back, and a removed version takes
// its packages along. Everything it makes is removed at the end, also on failure.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { needs, PANEL_ENV, type State } from './lib.js';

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

import { agent } from '#lib/server/agent/client.js';
import { createApp, getApp } from '#lib/server/apps/apps.js';
import { destroyApp, provisionApp } from '#lib/server/apps/app-account.js';
import { appInput, PHP_RECIPE } from '#lib/server/apps/app-input.js';
import { frontHeader, phpFront } from '#lib/server/apps/php-front.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import type { DeployOptions, DeployOutcome } from '#lib/server/apps/deploy-context.js';
import { installWordpress, wordpressInput } from '#lib/server/apps/wordpress.js';
import { destroyDatabase } from '#lib/server/databases/containers.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { lastRun, listRestores } from '#lib/server/backup/backup-runs.js';
import { runBackup } from '#lib/server/backup/backups.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';
import { scopeOf } from '#lib/server/backup/restore-scope.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import { INSTALL_DIR } from '#lib/shared/paths.js';
import type { PhpVersion } from '#lib/shared/php.js';

const ready = process.getuid?.() === 0 && existsSync(`${INSTALL_DIR}/php-server.sh`);
needs(ready, 'php-app.real: skipped, it needs root and an installed panel');

/** Every one of them on every system: scripts/os-test/php.sh. */
const VERSION = (process.env.ATC_PHP_VERSION || '8.4') as PhpVersion;
const node =
	['/opt/atc-server/runtime/node/bin/node', '/usr/local/bin/node'].find((f) => existsSync(f)) ?? '';
const lines: string[] = [];
const ids: string[] = [];
let base = '';
let before: string[] = [];

const sh = (cmd: string): string =>
	execFileSync('sh', ['-c', `${cmd} 2>&1 || true`], { encoding: 'utf8' }).trim();
/** The packages of PHP and nginx on this machine. */
const packages = (): string[] =>
	sh("dpkg-query -W -f '${db:Status-Abbrev} ${Package}\\n' 'php*' 'nginx*'")
		.split('\n')
		.flatMap((line) => /^(?!un)\S+\s+((?:php|nginx)\S*)$/.exec(line)?.[1] ?? []);
/** One app from the files of its folder; answers what the deploy came to. */
function deploy(id: string, files: Record<string, string>): Promise<DeployOutcome> {
	const from = mkdtempSync(join(base, 'files-'));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(from, name)), { recursive: true });
		writeFileSync(join(from, name), text);
	}
	const archivePath = `${from}.tar.gz`;
	execFileSync('tar', ['-czf', archivePath, '-C', from, '.']);
	return run(id, { kind: 'archive', archivePath });
}
const run = (id: string, over: Pick<DeployOptions, 'kind' | 'archivePath' | 'releaseDir'>) =>
	runDeploy(
		getApp(id, state.db!)!,
		{ actor: 'test', emit: (l) => lines.push(l), ...over },
		// this checkout's Node may be in a home folder the app cannot enter
		{ db: state.db!, nodeExec: node, settleMs: 1000, saveDatabases: never }
	);
const never = () => Promise.resolve({ dumps: [], files: [], folder: null });
const get = (id: string, path: string, init?: RequestInit) =>
	fetch(`http://127.0.0.1:${getApp(id, state.db!)!.port}${path}`, init);

async function make(php: object): Promise<string> {
	const row = createApp(
		appInput.parse({
			name: `atc real php ${randomBytes(3).toString('hex')}`,
			source: { kind: 'archive' },
			php: { version: VERSION, ...php },
			env: { WORD: 'a$b "c"' },
			recipe: PHP_RECIPE
		}),
		state.db!
	);
	ids.push(row.id);
	await provisionApp(row);
	return row.id;
}
const page = (version: string) => `<?php
require __DIR__ . '/../vendor/autoload.php';
session_start();
$_SESSION['n'] = ($_SESSION['n'] ?? 0) + 1;
header('content-type: application/json');
echo json_encode([
	'version' => '${version}', 'php' => PHP_VERSION, 'hello' => Demo\\Hello::word(),
	'env' => getenv('WORD'), 'memory' => ini_get('memory_limit'), 'user' => posix_getpwuid(posix_geteuid())['name'],
	'said' => $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '', 'names' => implode(' ', array_keys($_SERVER)),
	'uri' => $_SERVER['REQUEST_URI'], 'n' => $_SESSION['n'], 'https' => $_SERVER['HTTPS'] ?? '',
	'ip' => $_SERVER['REMOTE_ADDR'], 'size' => strlen(file_get_contents('php://input')),
	'wide' => isset($_GET['wide']) ? bin2hex(iconv('UTF-8', 'UTF-16', 'a')) : null,
	'other' => isset($_GET['read']) ? @file_get_contents($_GET['read']) : null,
]);`;
/** Code under names that are not run: sent as text, it would show the passwords in it. */
const NOT_RUN = ['a.PHP', 'b.phtml', 'c.phps', 'd.php5', 'e.inc', 'f.Phar'];
const project = (version: string) => ({
	'composer.json': JSON.stringify({
		require: { php: '>=7.4' },
		autoload: { 'psr-4': { 'Demo\\': 'src/' } }
	}),
	'src/Hello.php': "<?php namespace Demo; class Hello { static function word() { return 'hi'; } }",
	'public/index.php': page(version),
	'public/a.css': 'p{}',
	'public/dump.sql': 'CREATE TABLE x',
	...Object.fromEntries(
		NOT_RUN.map((name) => [`public/${name}`, "<?php $secret = 'in the code';"])
	),
	'public/wp-content/uploads/up.php': "<?php echo 'uploaded code ran';",
	'secret.txt': 'only mine'
});

describe.skipIf(!ready)('apps on PHP, on a real server', () => {
	beforeAll(() => {
		before = packages();
		base = mkdtempSync(join(tmpdir(), 'atc-real-php-'));
		const db = createDb(`${base}/panel.db`);
		runMigrations(db);
		// the key of the installed panel, whose settings the backup takes along
		const env = readFileSync(PANEL_ENV, 'utf8');
		const appKey = /^APP_KEY="?([^"\n]+)/m.exec(env)![1];
		Object.assign(state, { dataDir: base, appKey, db });
	});
	afterAll(async () => {
		for (const id of ids) {
			const row = getApp(id, state.db!);
			if (row) await destroyApp(row, state.db!).catch((e: unknown) => console.warn(e));
		}
		await agent.call('php.remove', { version: VERSION }).catch((e: unknown) => console.warn(e));
		rmSync(base, { recursive: true, force: true });
	});

	it('installs a version, and nothing of it runs as a service', async () => {
		const said: string[] = [];
		const { release } = await agent.call(
			'php.install',
			{ version: VERSION },
			{ onEvent: (_e, d) => said.push(JSON.stringify(d)) }
		);
		expect(release, said.join('\n')).toContain(`${VERSION}.`);
		expect((await agent.call('php.list', {})).versions).toEqual([{ version: VERSION, release }]);
		for (const unit of ['nginx', `php${VERSION}-fpm`])
			expect(sh(`systemctl is-active ${unit}`), unit).toBe('inactive');
		const extensions = sh(`php${VERSION} -m`).toLowerCase().split('\n');
		for (const name of ['gd', 'intl', 'mbstring', 'pdo_mysql', 'pdo_pgsql', 'redis', 'zip'])
			expect(extensions).toContain(name);
	});

	let shop = '';
	let first: string | null = null;
	it('deploys a Composer project and answers with its settings', async () => {
		shop = await make({ dir: 'public', memory: 96, upload: 3 });
		const out = await deploy(shop, project('one'));
		expect(out.status, lines.join('\n')).toBe('ok');
		first = out.releaseDir;
		const got = (await (await get(shop, '/any/page?x=1')).json()) as Record<string, unknown>;
		expect(got).toMatchObject({
			version: 'one',
			hello: 'hi',
			env: 'a$b "c"',
			memory: '96M',
			user: getApp(shop, state.db!)!.user,
			uri: '/any/page?x=1',
			n: 1
		});
		const proxied = await get(shop, '/', {
			headers: {
				[frontHeader(phpFront(shop))]: '203.0.113.9',
				'x-forwarded-for': '203.0.113.9',
				'x-forwarded-proto': 'https'
			}
		});
		const visitor = (await proxied.json()) as Record<string, string>;
		expect(visitor).toMatchObject({ ip: '203.0.113.9', said: '203.0.113.9', https: 'on' });
		expect(visitor.names).not.toMatch(/ATC/);
		// regression: another program of this server says the same without the word
		const forged = await get(shop, '/', {
			headers: { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' }
		});
		expect(await forged.json()).toMatchObject({ ip: '127.0.0.1', said: '', https: '' });
		// regression: with another ending, or another case of it, the code itself was sent
		for (const name of NOT_RUN)
			expect(await (await get(shop, `/${name}`)).text(), name).not.toContain('secret');
		// regression: a path behind the name ran what somebody had uploaded
		for (const path of ['up.php', 'up.php/x', 'up.PHP/x.css'])
			expect(await (await get(shop, `/wp-content/uploads/${path}`)).text(), path).not.toContain(
				'code ran'
			);
		expect((await get(shop, '/a.css')).headers.get('content-type')).toBe('text/css');
		expect((await get(shop, '/.env')).status).toBe(404);
		// the file is kept back, an address of the app with the same ending is not
		expect(await (await get(shop, '/dump.sql')).text()).not.toContain('CREATE');
		expect(await (await get(shop, '/api/open.yaml')).json()).toMatchObject({ version: 'one' });
		const send = (mb: number) =>
			get(shop, '/', { method: 'POST', body: 'x'.repeat(mb * 1024 * 1024) });
		expect(((await (await send(2)).json()) as { size: number }).size).toBe(2 * 1024 * 1024);
		expect((await send(5)).status).toBe(413);
		// regression: the query of a request nginx turned down stood in the log of the app
		const big = { method: 'POST', body: 'x'.repeat(5 * 1024 * 1024) };
		expect((await get(shop, '/turned/down?token=not-for-the-log', big)).status).toBe(413);
		const logs = `${getApp(shop, state.db!)!.dir}/logs`;
		const logged = () => sh(`cat ${logs}/*.log`);
		await expect.poll(logged, { timeout: 5000 }).toContain('/turned/down');
		expect(logged()).not.toContain('not-for-the-log');
	});

	it('keeps two apps apart', async () => {
		const blog = await make({ dir: 'public' });
		expect((await deploy(blog, project('blog'))).status, lines.join('\n')).toBe('ok');
		const secret = `${first}/secret.txt`;
		const read = async (id: string) =>
			(
				(await (await get(id, `/?read=${encodeURIComponent(secret)}`)).json()) as {
					other: unknown;
				}
			).other;
		expect(await read(shop)).toBe('only mine');
		expect(await read(blog)).toBe(false);
		// a link inside its own folder does not lead there either
		const { user, currentRelease } = getApp(blog, state.db!)!;
		sh(`runuser -u ${user} -- ln -s ${secret} ${currentRelease}/public/link.txt`);
		expect(await (await get(blog, '/link.txt')).text()).not.toContain('only mine');
		const sockets = sh(`runuser -u ${user} -- ls ${getApp(shop, state.db!)!.dir}/.php`);
		expect(sockets).toMatch(/Permission denied/);
	});

	// regression: only the program of PHP was looked at; a fixed extension, library or nginx was not used
	// until somebody restarted the app
	it('starts anew once a file it runs from was replaced, whichever it is', async () => {
		const folder = `${getApp(shop, state.db!)!.dir}/.php`;
		const script = () => sh(`pgrep -of 'php-server.sh ${VERSION} .*${folder}'`);
		const under = (name: string) => sh(`pgrep -P ${script()} -x '${name}.*' | head -1`);
		const file = (pid: string, part: RegExp) =>
			readFileSync(`/proc/${pid}/maps`, 'utf8')
				.split('\n')
				.map((l) => l.split(' ').at(-1)!)
				.find((f) => part.test(f))!;
		/** The process that answers pages. */
		const worker = (name: string) => sh(`pgrep -P ${under(name)} | head -1`);
		// as dpkg does it: a new file under the name
		const anew = (path: string) => sh(`cp -p ${path} ${path}.new && mv ${path}.new ${path}`);
		const reinstall = () =>
			sh(
				`DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall --no-install-recommends php${VERSION}-intl`
			);
		const parts: [string, RegExp, 'package' | 'worker' | null][] = [
			// a real update of a package
			['php-fpm', /\/intl\.so$/, 'package'],
			// regression: what a page alone had asked for was not looked at
			['php-fpm', /\/gconv\/UTF-16\.so$/, 'worker'],
			// the nginx of Ubuntu 22.04 is built on the first PCRE
			['nginx', /\/libpcre(2-8)?\.so/, null]
		];
		for (const [name, part, how] of parts) {
			const was = script();
			if (how === 'worker') {
				expect((await (await get(shop, '/?wide=1')).json()) as object).toMatchObject({
					wide: expect.stringMatching(/^fffe|^feff/) as string
				});
				expect(file(under(name), part)).toBeUndefined();
			}
			const path = file(how === 'worker' ? worker(name) : under(name), part);
			expect(path, name).toMatch(/^\/usr\//);
			const said = how === 'package' ? reinstall() : anew(path);
			expect(
				file(how === 'worker' ? worker(name) : under(name), /\(deleted\)$/),
				said
			).toBeDefined();
			// the look half an hour from now, at once
			sh(`pkill -x sleep -P "$(pgrep -P ${was} -f php-server.sh)"`);
			await expect.poll(script, { timeout: 40_000 }).not.toBe(was);
			await expect
				.poll(
					() =>
						get(shop, '/').then(
							(r) => r.status,
							() => 0
						),
					{ timeout: 40_000 }
				)
				.toBe(200);
			expect(readFileSync(`/proc/${under(name)}/maps`, 'utf8')).not.toMatch(/\.so\S* \(deleted\)/);
		}
	}, 180_000);

	it('keeps the sessions over a deploy and goes back to the release before', async () => {
		const cookie = (await get(shop, '/')).headers.get('set-cookie')!.split(';')[0];
		const seen = async () =>
			(await (await get(shop, '/', { headers: { cookie } })).json()) as Record<string, unknown>;
		expect((await deploy(shop, project('two'))).status, lines.join('\n')).toBe('ok');
		expect(await seen()).toMatchObject({ version: 'two', n: 2 });
		expect((await run(shop, { kind: 'rollback', releaseDir: first ?? undefined })).status).toBe(
			'ok'
		);
		expect(await seen()).toMatchObject({ version: 'one', n: 3 });
	});

	it('comes back from a backup with its files and its settings of then', async () => {
		const db = state.db!;
		if (!(await agent.call('restic.status', {})).installed) await agent.call('restic.install', {});
		const { repo } = await connectRepo(
			{ kind: 'local', path: `${base}/repo`, password: 'php-password' },
			'',
			{ db }
		);
		const said: string[] = [];
		const wait = (job: Job) =>
			follow(job, (line) => said.push(line)).catch((e: unknown) => {
				throw new Error(said.join('\n'), { cause: e });
			});
		const scope = await scopeOf([{ kind: 'app', id: shop }], { db, a: agent });
		await wait(runBackup('manual', { db, repoIds: [repo.id], for: 'restore', scope }));
		const { currentRelease, php } = getApp(shop, db)!;
		writeFileSync(`${currentRelease}/public/index.php`, '<?php echo "broken";');
		db.update(app)
			.set({ php: php!.replace('"memory":96', '"memory":64') })
			.where(eq(app.id, shop))
			.run();
		await wait(restoreFiles(repo, lastRun('files', db, repo.id)!.snapshotId!, [], { db }));
		await wait(restoreItem(listRestores(db)[0], { kind: 'app', id: shop }, 'test', { db }));
		expect(await (await get(shop, '/')).json()).toMatchObject({ version: 'one', memory: '96M' });
	});

	it('installs WordPress with its database, closed to whoever comes first', async () => {
		const { id, job } = await installWordpress(
			wordpressInput.parse({
				name: `atc real wp ${randomBytes(3).toString('hex')}`,
				phpVersion: VERSION,
				adminUser: 'boss',
				adminEmail: 'boss@example.com',
				adminPassword: 'a long "password" & more'
			}),
			'test'
		);
		ids.push(id);
		const said: string[] = [];
		await follow(job, (line) => said.push(line)).catch((e: unknown) => {
			throw new Error(said.join('\n'), { cause: e });
		});
		const db = getDatabase(id);
		expect(db?.engine).toBe('mariadb');
		expect(await (await get(id, '/')).text()).toContain('atc real wp');
		expect(await (await get(id, '/wp-admin/install.php')).text()).toContain('wp-login.php');
		const enter = (pwd: string) =>
			get(id, '/wp-login.php', {
				method: 'POST',
				redirect: 'manual',
				headers: { cookie: 'wordpress_test_cookie=WP%20Cookie%20check' },
				body: new URLSearchParams({ log: 'boss', pwd, testcookie: '1' })
			});
		expect((await enter('wrong')).status).toBe(200);
		expect((await enter('a long "password" & more')).status).toBe(302);
		// the address is the visitor's own, over https as well
		const page = await fetch(`http://127.0.0.1:${getApp(id, state.db!)!.port}/wp-login.php`, {
			headers: { [frontHeader(phpFront(id))]: '203.0.113.9', 'x-forwarded-proto': 'https' }
		});
		expect(await page.text()).toContain('action="https://127.0.0.1');
		// what WordPress changes of itself lies outside the releases
		const { user, dir } = getApp(id, state.db!)!;
		expect(sh(`runuser -u ${user} -- touch ${dir}/shared/wordpress/wp-content/x && echo yes`)).toBe(
			'yes'
		);
		await destroyDatabase(db!, { removeVolume: true });
	});

	it('takes the packages of a removed version along', async () => {
		for (const id of ids.splice(0)) await destroyApp(getApp(id, state.db!)!, state.db!);
		await agent.call('php.remove', { version: VERSION });
		// regression: a version the panel had not installed was removed with whatever was there
		await expect(agent.call('php.remove', { version: VERSION })).rejects.toThrow('not installed');
		expect(existsSync('/etc/apt/apt.conf.d/52atc-php')).toBe(false);
		expect((await agent.call('php.list', {})).versions).toEqual([]);
		expect(existsSync(`/usr/sbin/php-fpm${VERSION}`)).toBe(false);
		expect(existsSync('/etc/apt/sources.list.d/atc-php.sources')).toBe(false);
		// what the server had of its own is left
		expect(packages().filter((name) => !before.includes(name))).toEqual([]);
		// (a server may have a PHP-FPM of the administrator, as the machines of CI do: root's and
		// www-data's; those of an app run as its own user)
		expect(sh('ps -eo user:32,comm | awk \'/php-fpm/ && $1 != "root" && $1 != "www-data"\'')).toBe(
			''
		);
	});
});
