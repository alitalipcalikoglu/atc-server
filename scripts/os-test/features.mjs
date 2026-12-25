// Runs inside a throw-away system (run.sh) after exercise.mjs: uses the features of the panel for
// real, through the panel. `features.mjs before` sets everything up, `features.mjs after` looks at it
// again after a restart of the whole system.
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { call, guardPorts } from './agent.mjs';
import { fromHere, fromOutside } from './outside.mjs';
import {
	action,
	hasCookie,
	job,
	must,
	origin,
	page,
	read,
	run,
	sh,
	shows,
	until,
	upload,
	visit
} from './panel.mjs';

const PASSWORD = 'Os-test-2026-panel';
const SITE_PASSWORD = 'Open-sesame-26';
const basic = (password, user = 'guest') =>
	`Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const node = '/opt/atc-server/runtime/node/bin/node';

/** The form fields the "Depoyu incele" suggestions fill in, as the create dialog posts them. */
function suggested(seen) {
	if (!seen.profile) throw new Error(`inspect: ${seen.reason}`);
	const fields = {};
	if (seen.node?.version) fields.nodeVersion = seen.node.version;
	const env = seen.profile.env
		.map((v) => [v.key, v.secret ? randomBytes(24).toString('hex') : v.example])
		.filter(([, value]) => value !== '');
	if (env.length) fields.env = env.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n');
	if (seen.profile.sharedPaths.length)
		fields.sharedPaths = seen.profile.sharedPaths.map((x) => x.path).join('\n');
	return fields;
}

/** Public projects, installed as they are: a wrong page is as bad as none. */
const PROJECTS = [
	{
		id: 'git-express',
		repo: 'https://github.com/render-examples/express-hello-world.git',
		branch: 'main',
		text: 'Hello from Render'
	},
	{
		id: 'git-sveltekit',
		repo: 'https://github.com/render-examples/sveltekit.git',
		branch: 'main',
		text: 'SvelteKit'
	},
	{
		id: 'git-next',
		repo: 'https://github.com/render-examples/nextjs-hello-world.git',
		branch: 'main',
		text: 'Hello World.'
	},
	{
		id: 'git-pnpm',
		repo: 'https://github.com/antfu/vitesse-nuxt.git',
		branch: 'main',
		text: 'Vitesse'
	},
	{
		id: 'git-astro',
		repo: 'https://github.com/withastro/blog-tutorial-demo.git',
		branch: 'complete',
		text: 'Astro'
	}
];
const GITEA = {
	host: 'gitea.test',
	port: 3443,
	projects: [
		{ id: 'gitea-mono', repo: 'mono', fields: { rootDir: 'apps/web' }, text: 'monorepo web' },
		{ id: 'gitea-sub', repo: 'sub', fields: { submodules: '1' }, text: 'from the private library' },
		{ id: 'gitea-lfs', repo: 'lfs', fields: {}, text: 'served from LFS' },
		{
			id: 'gitea-py',
			repo: 'py',
			fields: { startMode: 'command', startCommand: 'python3 -m http.server $PORT' },
			text: 'python here'
		}
	]
};
const STATIC = {
	repo: 'https://github.com/mdn/beginner-html-site-styled.git',
	branch: 'main',
	text: 'Mozilla is cool'
};

function zip(name, files) {
	const dir = `/root/os-test/${name}`;
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(dirname(`${dir}/${file}`), { recursive: true });
		writeFileSync(`${dir}/${file}`, text);
	}
	rmSync(`${dir}.zip`, { force: true });
	sh(`cd ${dir} && zip -qr ../${name}.zip .`);
	return `${dir}.zip`;
}
const appZip = (version) =>
	zip(`app-${version}`, {
		'package.json': JSON.stringify({
			name: 'os-test',
			version: '1.0.0',
			scripts: {
				start: 'node server.js',
				build: "node -e \"require('fs').writeFileSync('built', 'yes')\""
			},
			dependencies: { 'is-odd': '3.0.1' }
		}),
		'server.js': `const odd = require('is-odd');
require('http').createServer((q, r) => r.end(['${version}', process.env.GREETING, odd(3), require('fs').existsSync('built')].join(' '))).listen(process.env.PORT);`
	});
const releases = async (path) =>
	(await page(`${path}?tab=releases`)).releases.filter((d) => d.status === 'ok');
const site = (name, fields) =>
	action('/sites?/create', { name, domains: `${name}.test`, tls: 'none', ...fields });

const ENGINES = {
	postgres: {
		write: (c, d, v) =>
			`docker exec ${c} psql -U ${d.dbUser} -d ${d.dbName} -qc "create table if not exists t(v text); truncate t; insert into t values ('${v}')"`,
		read: (c, d) => `docker exec ${c} psql -U ${d.dbUser} -d ${d.dbName} -Atc "select v from t"`
	},
	mariadb: {
		write: (c, d, v) =>
			`docker exec ${c} sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" ${d.dbName} -e "create table if not exists t(v text); delete from t; insert into t values (\\"${v}\\")"'`,
		read: (c, d) =>
			`docker exec ${c} sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" ${d.dbName} -Ne "select v from t"'`
	},
	redis: { cli: 'redis-cli' },
	valkey: { cli: 'valkey-cli' }
};
const password = async (id) => (await page(`/databases/${id}`)).connection.password;
async function data(id) {
	const { database } = await page(`/databases/${id}`);
	const c = database.containerName;
	const e = ENGINES[database.engine];
	if (!e.cli)
		return { write: (v) => sh(e.write(c, database, v)), read: () => sh(e.read(c, database)) };
	const cli = `docker exec -e REDISCLI_AUTH='${await password(id)}' ${c} ${e.cli}`;
	return { write: (v) => sh(`${cli} set t ${v}`), read: () => sh(`${cli} get t`) };
}
const answers = async (id, value) => {
	const d = await data(id);
	await until(() => d.read() === value, `${id} does not hold "${value}"`, 90_000);
};
const dumps = async (id) => (await page(`/databases/${id}?tab=dumps`)).dumps;

const STACK = `services:
  web:
    image: nginx:alpine
    restart: unless-stopped
    ports: ["127.0.0.1:8099:80"]
    volumes: ["content:/usr/share/nginx/html"]
  cache:
    image: redis:8-alpine
    restart: unless-stopped
volumes:
  content:
`;
const stackPage = () => sh('curl -fsS http://127.0.0.1:8099/');

const before = {
	setup: async () => {
		const out = sh(
			`cd /opt/atc-server/current && ${node} scripts/setup.mjs --print-setup-token; cat /var/lib/atc-server/setup-token`
		);
		await action('/setup?/token', { token: out.split('\n').at(-1).trim() });
		await action('/setup?/account', { username: 'ostest', password: PASSWORD, confirm: PASSWORD });
		must((await page('/')).username, 'not signed in after the setup');
	},
	'static site (zip)': async () => {
		const { id } = await site('zip-site', { kind: 'static' });
		for (const v of ['first', 'second'])
			await upload(
				`/api/sites/${id}/archive?name=s.zip`,
				zip(`site-${v}`, {
					'index.html': `<h1>${v}</h1>`,
					// what comes along with a project folder
					'.env.local': 'KEY=secret',
					'.npmrc': '//registry.npmjs.org/:_authToken=secret',
					'a/.htpasswd': 'admin:secret',
					'a/page.html': 'a page',
					'.well-known/security.txt': 'Contact: mailto:security@example.test',
					'.well-known/.key': 'secret'
				})
			);
		await shows('zip-site.test', 'second');
		// audit 2026-12-23: only `.git` and `.env` were hidden; asked of the real Caddy
		for (const path of [
			'/.env.local',
			'/.npmrc',
			'/a/.htpasswd',
			'/%2eenv.local',
			'/a/../.npmrc',
			'//.npmrc',
			'/a/%2Ehtpasswd',
			'/.well-known/.key'
		]) {
			const got = await visit('zip-site.test', path);
			must(got.status === 404 && !got.body.includes('secret'), `${path} is given out`);
		}
		await shows('zip-site.test', 'a page', '/a/page.html');
		await shows('zip-site.test', 'Contact:', '/.well-known/security.txt');
		const old = (await releases(`/sites/${id}`)).at(-1);
		await job((await action(`/sites/${id}?/rollback`, { releaseDir: old.releaseDir })).jobId);
		await shows('zip-site.test', 'first');
		await action('/sites?/toggle', { id, enabled: '0' });
		must(
			!(await visit('zip-site.test')).body.includes('first'),
			'a switched-off site still answers'
		);
		await action('/sites?/toggle', { id, enabled: '1' });
		await shows('zip-site.test', 'first');
	},
	// audit 2026-12-23: Caddy checked the password of a site itself: a hash of up to 46 MiB for every
	// guess, as many at once as came, and nothing ever locked. A few hundred guesses took the memory
	// of the server, and with Caddy went every site. The panel checks it now; asked of the real ones.
	'a site with a password': async () => {
		const { id } = await site('locked-site', { kind: 'static' });
		await upload(
			`/api/sites/${id}/archive?name=s.zip`,
			zip('locked', { 'index.html': 'behind the password' })
		);
		await shows('locked-site.test', 'behind the password');
		await action(`/sites/${id}?/rulesAuth`, { user: 'guest', password: SITE_PASSWORD });
		const ask = (password, headers = {}) =>
			visit('locked-site.test', '/?page=2', {
				...(password === null ? {} : { authorization: basic(password) }),
				...headers
			});
		const none = await until(async () => {
			const r = await ask(null);
			return r.status === 401 && r;
		}, 'the site is still open to everybody');
		must(
			/^Basic realm=/.test(none.headers['www-authenticate'] ?? ''),
			'the browser is not asked for a name and password'
		);
		must(!none.headers['set-cookie'], 'a cookie of the panel went to the visitor of a site');
		const open = await ask(SITE_PASSWORD);
		must(
			open.status === 200 && open.body.includes('behind the password'),
			`the right password: HTTP ${open.status}`
		);
		must(
			(await ask(SITE_PASSWORD, { authorization: basic(SITE_PASSWORD, 'other') })).status === 401,
			'another name got in'
		);
		must(
			!/http_basic|"authentication"/.test(sh('cat /etc/caddy/atc.json')),
			'Caddy still checks passwords itself'
		);

		// the way in to everything comes back after a crash, and has a ceiling
		must(sh('systemctl show caddy -p Restart --value') === 'on-failure', 'Caddy is started once');
		must(sh('systemctl show caddy -p MemoryMax --value') !== 'infinity', 'Caddy has no ceiling');
		// the main process alone, by its number: `systemctl kill` also signals the unit's other
		// processes and failed on one system ("Failed to send signal SIGKILL to auxiliary processes:
		// Input/output error", tag run of v1.62.7), which left the cases after it without Caddy
		sh('kill -KILL "$(systemctl show caddy -p MainPID --value)"');
		// (the first run of this case asked for a text no site has)
		await shows('zip-site.test', 'first', '/', 30_000);
		must(Number(sh('systemctl show caddy -p NRestarts --value')) >= 1, 'not started again');

		// guesses from two hundred addresses at once (the server behind a proxy that names them):
		// one hash at a time, the rest is told to come back; Caddy stays small and the neighbour quick
		const caddyMb = () => Number(sh('systemctl show caddy -p MemoryCurrent --value')) / 2 ** 20;
		await action('/sites?/proxyRanges', { ranges: '127.0.0.1' });
		try {
			await until(
				async () =>
					(await ask(SITE_PASSWORD, { 'x-forwarded-for': '198.51.100.250' })).status === 200,
				'the proxy in front is not believed'
			);
			const before = caddyMb();
			let slowest = 0;
			let peak = before;
			let flooding = true;
			const neighbour = (async () => {
				while (flooding) {
					const t = Date.now();
					const r = await visit('zip-site.test');
					must(r.status === 200, `the neighbour answers HTTP ${r.status} during the flood`);
					slowest = Math.max(slowest, Date.now() - t);
					peak = Math.max(peak, caddyMb());
					await new Promise((done) => setTimeout(done, 50));
				}
			})();
			const flood = await Promise.all(
				Array.from({ length: 200 }, (_, i) =>
					ask(`guess-${i}`, { 'x-forwarded-for': `198.51.100.${i}` })
				)
			);
			flooding = false;
			await neighbour;
			const count = (status) => flood.filter((r) => r.status === status).length;
			const said = `401: ${count(401)}, 503: ${count(503)}, of ${flood.length}`;
			must(count(200) === 0, 'a guess got in');
			must(count(401) + count(503) === flood.length, `other answers than 401 and 503 (${said})`);
			must(count(401) >= 1 && count(401) <= 60, `guesses that were hashed: ${said}`);
			must(count(503) >= 100, `guesses that were told to come back: ${said}`);
			must(
				flood.filter((r) => r.status === 503).every((r) => r.headers['retry-after']),
				'not told when to come back'
			);
			must(peak - before < 150, `Caddy grew by ${Math.round(peak - before)} MB`);
			must(slowest < 1000, `the neighbour took ${slowest} ms during the flood`);
			// whoever is in already is not held up, and the right password still opens
			must(
				(await ask(SITE_PASSWORD, { 'x-forwarded-for': '198.51.100.251' })).status === 200,
				'the right password after the flood'
			);

			// one address that goes on guessing is refused unseen, the right password included
			let last;
			for (let i = 0; i < 10; i++)
				last = await ask(`again-${i}`, { 'x-forwarded-for': '203.0.113.9' });
			must(last.status === 429 && Number(last.headers['retry-after']) > 800, `HTTP ${last.status}`);
			must(
				(await ask(SITE_PASSWORD, { 'x-forwarded-for': '203.0.113.9' })).status === 429,
				'a locked address got in'
			);
			must(
				(await ask(SITE_PASSWORD, { 'x-forwarded-for': '203.0.113.10' })).status === 200,
				'the lock of one address keeps another out'
			);
			// an address written by the visitor in front of the proxy's is not believed
			must(
				(await ask(SITE_PASSWORD, { 'x-forwarded-for': '198.51.100.99, 203.0.113.9' })).status ===
					429,
				'a visitor chose their own address'
			);
		} finally {
			await action('/sites?/proxyRanges', { ranges: '' });
		}
	},
	'static site (GitHub)': async () => {
		const { id } = await site('git-site', { kind: 'static' });
		await action(`/sites/${id}?/source`, { url: STATIC.repo, branch: STATIC.branch });
		await job((await action(`/sites/${id}?/deploy`)).jobId);
		await shows('git-site.test', STATIC.text);
	},
	'app (zip)': async () => {
		const { id } = await action('/apps?/create', { name: 'zip-app', sourceKind: 'archive' });
		await action(`/apps/${id}?/env`, { env: 'GREETING=merhaba' });
		for (const v of ['v1', 'v2']) await upload(`/api/apps/${id}/archive?name=a.zip`, appZip(v));
		// audit 2026-12-23: the archive waited in a folder of the app's own, where the app's account
		// could change it for a link before root opened it
		const waits = '/var/cache/atc-server/deploy-uploads';
		must(
			sh(`stat -c '%a %U' ${waits} ${waits}/app-${id} | sort -u`) === '700 root',
			"the folder uploaded archives wait in is not root's alone"
		);
		must(sh(`ls -A ${waits}/app-${id}`) === '', 'an archive stayed behind after its deploy');
		// `|| true`: without the folder `ls` fails, which is what is wanted here
		must(
			sh(`ls -d /srv/apps/${id}/uploads 2>/dev/null || true`) === '',
			'the app has an uploads folder'
		);
		await site('zip-app', { kind: 'app', appId: id });
		await shows('zip-app.test', 'v2 merhaba true true');
		const old = (await releases(`/apps/${id}`)).at(-1);
		await job((await action(`/apps/${id}?/rollback`, { releaseDir: old.releaseDir })).jobId);
		await shows('zip-app.test', 'v1 merhaba true true');
		await action('/apps?/process', { id, action: 'stop' });
		must((await visit('zip-app.test')).status >= 500, 'a stopped app still answers');
		await action('/apps?/process', { id, action: 'start' });
		await shows('zip-app.test', 'v1 merhaba');
	},
	...Object.fromEntries(
		PROJECTS.map((p) => [
			p.id,
			async () => {
				// as a person would: read the repository first and take what it suggests, nothing else
				const source = { sourceKind: 'git', url: p.repo, branch: p.branch };
				const seen = await action('/apps?/inspect', source);
				const { id } = await action('/apps?/create', {
					name: p.id,
					...source,
					...suggested(seen)
				});
				const { jobId } = await action(`/apps/${id}?/deploy`);
				await job(jobId, 1_500_000);
				await site(p.id, { kind: 'app', appId: id });
				await shows(`${p.id}.test`, p.text);
				return `${p.repo.replace('https://github.com/', '')} ${(await releases(`/apps/${id}`))[0].commit?.slice(0, 8) ?? ''}`;
			}
		])
	),
	...Object.fromEntries(
		Object.keys(ENGINES).map((engine) => [
			engine,
			async () => {
				const { id, jobId } = await action('/databases?/create', { name: `os-${engine}`, engine });
				await job(jobId);
				const d = await data(id);
				await until(() => (d.write('kept'), true), `${engine} takes no data`, 90_000);
				await job((await action(`/databases/${id}?/dump`, { id })).jobId);
				d.write('lost');
				const dump = (await dumps(id)).find((x) => x.status === 'ok');
				await job((await action(`/databases/${id}?/restore`, { id, dumpId: dump.id })).jobId);
				await answers(id, 'kept');
			}
		])
	),
	// a Git server of one's own: Gitea on https with the company's own certificate authority, the
	// account added in the panel, and projects only it can give: a monorepo, a private submodule, LFS
	'own git server': async () => {
		const token = sh(
			`bash /src/scripts/os-test/gitea.sh ${GITEA.host} ${GITEA.port} /root/os-gitea`
		)
			.split('\n')
			.at(-1);
		// the panel reads the authorities of the system at its start
		sh('systemctl restart atc-panel');
		await until(() => page('/').then((p) => p.username), 'the panel does not answer', 120_000);
		await action('/apps?/addAccount', {
			provider: 'gitea',
			baseUrl: `https://${GITEA.host}:${GITEA.port}`,
			token
		});
		const account = (await page('/apps?tab=accounts')).accounts.find(
			(a) => a.baseUrl === `https://${GITEA.host}:${GITEA.port}`
		);
		must(account?.login === 'os', 'the Gitea account was not added');
		for (const p of GITEA.projects) {
			const { id } = await action('/apps?/create', {
				name: p.id,
				sourceKind: 'account',
				accountId: account.id,
				repo: `os/${p.repo}`,
				branch: 'main',
				...p.fields
			});
			await job((await action(`/apps/${id}?/deploy`)).jobId, 900_000);
			await site(p.id, { kind: 'app', appId: id });
			await shows(`${p.id}.test`, p.text);
		}
		// the apps have their copies: the server goes, so nothing of it is left at the end
		sh('docker rm -fv os-gitea');
	},
	'docker stack': async () => {
		const { jobId } = await action('/docker?/createStack', { name: 'os-stack', compose: STACK });
		if (jobId) await job(jobId);
		await until(() => stackPage().includes('nginx'), 'the stack does not answer');
		sh(`docker exec os-stack-web-1 sh -c 'echo kept > /usr/share/nginx/html/index.html'`);
		for (const verb of ['down', 'up', 'restart'])
			await job((await action('/docker?/stackVerb', { name: 'os-stack', verb })).jobId);
		await until(() => stackPage() === 'kept', 'the volume lost its data');
	},
	// audit 2026-12-23: a published port that names no address was open on every address of the
	// server, past the firewall, while the installation said such ports stay inside
	'ports of a stack': async () => {
		const compose = `services:
  web:
    image: nginx:alpine
    ports: ["18080:80", "0.0.0.0:18081:80"]
`;
		const { jobId } = await action('/docker?/createStack', { name: 'os-ports', compose });
		if (jobId) await job(jobId);
		await until(() => fromHere(18080) === '200', 'the port without an address does not answer');
		must(fromOutside(18080) === '000', 'a port without an address is open to the outside');
		// whoever writes 0.0.0.0 means it
		await until(() => fromOutside(18081) === '200', 'the port for every address is closed');
		must(
			sh('docker port os-ports-web-1 80/tcp').split('\n').sort().join() ===
				'0.0.0.0:18081,127.0.0.1:18080',
			`published as: ${sh('docker port os-ports-web-1 80/tcp')}`
		);
		await job(
			(await action('/docker?/deleteStack', { name: 'os-ports', removeVolumes: '1' })).jobId
		);
	},
	'site on a container': async () => {
		// no published port: the panel has to find the address, also after the container got a new one
		const bare = STACK.replace(/ +ports:.*\n/, '');
		const { jobId } = await action('/docker?/createStack', { name: 'os-inner', compose: bare });
		await job(jobId);
		await site('stack-site', { kind: 'container', container: 'os-inner/web', containerPort: '80' });
		await shows('stack-site.test', 'nginx');
		const verb = async (v) =>
			job((await action('/docker?/stackVerb', { name: 'os-inner', verb: v })).jobId);
		await verb('down');
		must((await visit('stack-site.test')).status === 503, 'a stopped container still answers');
		await verb('up');
		await shows('stack-site.test', 'nginx');
		await verb('update');
		// changed behind the panel's back
		sh('docker rm -f os-inner-web-1');
		await until(async () => (await visit('stack-site.test')).status === 503, 'not noticed');
		await verb('up');
		await shows('stack-site.test', 'nginx');
	},
	backup: async () => {
		if (!(await page('/backups')).installed) await job((await action('/backups?/install')).jobId);
		const [repo] = (await page('/backups?tab=repository')).repos;
		const pg = await data('os-postgres');
		pg.write('in the backup');
		await job((await action('/backups?/run', { repos: repo.id })).jobId);
		const { snapshots } = await until(async () => {
			const p = await page('/backups?tab=snapshots');
			return p.snapshots?.length >= 5 && p;
		}, 'the files and four databases are not all in the repository');
		const files = snapshots.find((s) => s.tags.includes('files'));
		await job((await action('/backups?/restore', { repo: repo.id, snapshot: files.id })).jobId);
		const at = (await page('/backups?tab=snapshots')).restores[0].log.split('\n')[0];
		sh(
			`diff -r /etc/atc-server ${at}/etc/atc-server && cmp /etc/caddy/Caddyfile ${at}/etc/caddy/Caddyfile`
		);
		must(
			sh(`head -c 15 ${at}/var/lib/atc-server/backup/panel.db`) === 'SQLite format 3',
			'no panel database'
		);
		pg.write('after the backup');
		const db = snapshots.find((s) => s.tags.includes('db:os-postgres'));
		const pull = { repo: repo.id, snapshot: db.id, databaseId: 'os-postgres' };
		await job((await action('/backups?/pullDump', pull)).jobId);
		const dump = (await dumps('os-postgres')).find((d) => d.file.startsWith('restic-'));
		await job(
			(await action('/databases/os-postgres?/restore', { id: 'os-postgres', dumpId: dump.id }))
				.jobId
		);
		await answers('os-postgres', 'in the backup');
		await job((await action('/backups?/check', { repos: repo.id })).jobId);
	},
	'restore in place': async () => {
		const [opened] = (await page('/backups?tab=snapshots')).restores;
		const contents = `/backups/restores/${opened.id}`;
		const { items } = await page(contents);
		const blocked = items.filter((i) => i.blocked);
		must(blocked.length === 0, `cannot be restored: ${JSON.stringify(blocked)}`);
		const place = async (kind, id) =>
			job((await action(`${contents}?/place`, { kind, id })).jobId, 900_000);

		// things that changed since
		const zipSite = items.find((i) => i.kind === 'site' && i.name === 'zip-site').id;
		await upload(
			`/api/sites/${zipSite}/archive?name=s.zip`,
			zip('site-later', { 'index.html': 'later' })
		);
		await shows('zip-site.test', 'later');
		await place('site', zipSite);
		await shows('zip-site.test', 'first');
		(await data('os-mariadb')).write('later');
		await place('database', 'os-mariadb');
		await answers('os-mariadb', 'kept');
		sh(`docker exec os-stack-web-1 sh -c 'echo later > /usr/share/nginx/html/index.html'`);
		await place('docker', 'stack:os-stack');
		await until(() => stackPage() === 'kept', 'the stack does not show what was in the backup');

		// things that are gone, with the sites that led to them
		const { sites } = await page('/sites');
		for (const name of ['zip-app', 'stack-site'])
			await action('/sites?/delete', { id: sites.find((x) => x.name === name).id });
		await action('/apps?/delete', { id: 'zip-app' });
		await place('app', 'zip-app');
		await shows('zip-app.test', 'v1 merhaba true true', '/', 120_000);
		const gone = { name: 'os-inner', removeVolumes: '1' };
		await job((await action('/docker?/deleteStack', gone)).jobId);
		await place('docker', 'stack:os-inner');
		await shows('stack-site.test', 'nginx');
		for (const e of ['postgres', 'valkey']) {
			await action(`/databases/os-${e}?/delete`, { id: `os-${e}` });
			await place('database', `os-${e}`);
		}
		await answers('os-postgres', 'in the backup');
		await answers('os-valkey', 'kept');
		const left = sh(
			'ls -d /var/lib/docker/atc-restore-* /srv/*/*.before-* /srv/*/*.restoring-* 2>/dev/null || true'
		);
		must(left === '', `left behind: ${left}`);
	},
	// audit 2026-12-23: Node's archives name an ordinary account (1001) as the owner of their files
	// and tar run by root kept it: that account owned the program the root agent runs
	"programs are root's": async () => {
		must(
			sh('ls /opt/atc-server/runtimes') !== '',
			'no app got a Node version: nothing was looked at'
		);
		must(notRoots() === '', `not root's: ${notRoots()}`);
		// as an installation made before the fix left them: the agent's next start puts it right
		sh('chown -R 1001:1001 /opt/atc-server/runtimes/node-* /opt/atc-server/runtime/node-*');
	}
};
/** What under the installation is not root's; nothing when all is. */
const notRoots = () => sh('find /opt/atc-server -xdev ! -user root -print | head -5');

const after = {
	'panel after a restart': async () => {
		await until(() => page('/').then((p) => p.username), 'the panel does not answer');
		// pm2 with no app under it is stopped by the agent: it has no start to count then
		for (const unit of ['atc-agent', 'atc-panel', 'pm2-root'])
			must(
				['0', ''].includes(sh(`systemctl show -P NRestarts ${unit}`)),
				`${unit} failed at its first start`
			);
	},
	"programs are root's again": async () => {
		must(notRoots() === '', `the agent's start left with another owner: ${notRoots()}`);
		must(
			sh(
				'/opt/atc-server/runtime/node/bin/node /opt/atc-server/current/scripts/doctor.mjs | grep "Node dosyaları"'
			).startsWith('OK'),
			'doctor does not see it'
		);
	},
	'sites after a restart': async () => {
		await shows('zip-site.test', 'first', '/', 180_000);
		await shows('git-site.test', STATIC.text);
		// Caddy is up before the panel it asks: closed until then, never open
		const none = await visit('locked-site.test');
		must([401, 502].includes(none.status), `without the password: HTTP ${none.status}`);
		await shows('locked-site.test', 'behind the password', '/', 60_000, {
			authorization: basic(SITE_PASSWORD)
		});
		must((await visit('locked-site.test')).status === 401, 'open without its password');
	},
	'apps after a restart': async () => {
		await shows('zip-app.test', 'v1 merhaba true true', '/', 180_000);
		const down = [];
		for (const p of [...PROJECTS, ...GITEA.projects])
			await shows(`${p.id}.test`, p.text).catch(() => down.push(p.id));
		must(down.length === 0, `not answering: ${down.join(', ')}`);
	},
	'databases after a restart': async () => {
		await answers('os-postgres', 'in the backup');
		for (const e of ['mariadb', 'redis', 'valkey']) await answers(`os-${e}`, 'kept');
	},
	'stack after a restart': async () => {
		await until(() => stackPage() === 'kept', 'the stack does not answer');
		await shows('stack-site.test', 'nginx');
	},
	'pm2 moves to the active release': async () => {
		const pid = () => sh('systemctl show -P MainPID pm2-root');
		const before = pid();
		await job((await action('/settings?/updateRenewPm2')).jobId);
		must(pid() !== before, 'pm2 was not restarted');
		must(
			sh('cat /opt/atc-server/pm2-release') === sh('readlink -f /opt/atc-server/current'),
			'pm2 runs from another release'
		);
		await shows('zip-app.test', 'v1 merhaba true true');
		for (const project of PROJECTS) await shows(`${project.id}.test`, project.text);
	},
	// audit 2026-12-23: a panel without a domain had plain http and nothing else, where its session
	// cookie reaches every port of the address. Caddy's own authority signs for the address
	'HTTPS without a domain': async () => {
		const address = new URL(origin()).hostname;
		const pid = () => sh('systemctl show -P MainPID atc-panel');
		/** The panel restarts a moment after it was told to move: the next question is for the new one. */
		const restarted = async (from) => {
			await until(() => pid() !== from && pid() !== '0', 'the panel did not restart');
			await until(
				async () => (await read('/api/health')).status === 200,
				'the panel does not answer after it moved'
			);
		};
		const move = async (tls) => {
			const from = pid();
			const out = await action('/sites?/panel', { domain: '', tls });
			must(out.changed === true, `nothing moved: ${JSON.stringify(out)}`);
			await restarted(from);
			return out.origin;
		};
		const signIn = async () => {
			await action('/login', { username: 'ostest', password: PASSWORD });
			must((await page('/')).username === 'ostest', 'not signed in');
		};
		const plain = (path) =>
			sh(`curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://${address}${path}`);
		const setup = (flags) =>
			sh(`cd /opt/atc-server/current && ${node} scripts/setup.mjs ${flags} 2>&1`);

		must((await move('1')) === `https://${address}`, 'not at HTTPS under the address');
		must(origin() === `https://${address}`, `the configuration says ${origin()}`);
		// what was opened over plain http does not go on
		must((await read('/api/jobs')).status === 401, 'a session of plain http is still open');
		await signIn();
		must(hasCookie('__Host-atc_session'), 'the session cookie is not bound to the host');
		// the certificate is of Caddy's own authority, whose root the panel hands out
		const root = '/root/os-test-root.crt';
		const cert = await until(async () => {
			const r = await read('/api/caddy/root-cert');
			return r.status === 200 && r.text;
		}, 'no root certificate to download');
		must(cert.startsWith('-----BEGIN CERTIFICATE-----'), 'the download is no certificate');
		writeFileSync(root, cert);
		const secure = () =>
			sh(`curl -fsS --cacert ${root} https://${address}/api/health`).includes('"ok":true');
		await until(secure, 'no HTTPS under the address with a certificate of the own authority');
		// nothing of the panel is left on plain http, and the sites keep theirs
		must(
			plain('/login') === `308 https://${address}/login`,
			`plain http still has a page: ${plain('/login')}`
		);
		await shows('zip-site.test', 'first');
		// its certificate is nothing to renew, to warn about or to delete among those of the domains
		const { certs } = await page('/sites?tab=certificates');
		must(
			!(certs ?? []).some((c) => c.domain === address),
			'the own certificate is among the domains'
		);
		// review: every update writes the configuration again; it wrote `http://` for the address
		// while the cookies stayed marked for HTTPS, and nobody could sign in after an update
		setup('--install --yes');
		must(origin() === `https://${address}`, `an update wrote ${origin()}`);

		// and back by the panel, as it was installed
		must((await move('0')) === `http://${address}`, 'not back at plain http');
		await signIn();
		// Caddy is loaded a moment after the panel answers again
		await until(() => plain('/login').startsWith('200'), 'the panel is not back on plain http');

		// whoever cannot reach port 443 from outside is locked out of the panel: the way back that
		// the documentation names, from the server itself
		await move('1');
		await until(secure, 'no HTTPS under the address the second time');
		const from = pid();
		setup('--no-ssl --yes');
		await restarted(from);
		must(origin() === `http://${address}`, `the setup left ${origin()}`);
		await signIn();
		await until(() => plain('/login').startsWith('200'), 'the panel is not back on plain http');
		// the panel loads Caddy with the sites again when it starts
		await shows('zip-site.test', 'first');
	},
	'removing everything': async () => {
		// a quick one is over with the answer, a longer one goes on as a job
		const finished = async (done) => done.jobId && (await job(done.jobId));
		for (const name of ['os-stack', 'os-inner'])
			await job((await action('/docker?/deleteStack', { name, removeVolumes: '1' })).jobId);
		for (const s of (await page('/sites')).sites)
			await finished(await action('/sites?/delete', { id: s.id }));
		for (const a of (await page('/apps')).apps)
			await finished(await action('/apps?/delete', { id: a.id }));
		for (const d of (await page('/databases')).databases)
			await action(`/databases/${d.id}?/delete`, { id: d.id });
		const left = sh(
			'ls /srv/apps /srv/sites; docker ps -aq; docker volume ls -q; grep -c "^app-" /etc/passwd || true'
		);
		must(
			left
				.split('\n')
				.filter((l) => l && !l.startsWith('/srv'))
				.join() === '0',
			`left behind: ${left}`
		);
	},
	// audit 2026-12-23: of the commands that bring an administrator back in, only `new-key` ran on a
	// real system. The others are run as root runs them; each leaves a panel that answers.
	'the ways back in': async () => {
		const recover = `${node} /opt/atc-server/current/scripts/recover.mjs`;
		const health = () =>
			until(
				() => sh('curl -fsS -m 5 http://127.0.0.1:3900/api/health || true').includes('"ok":true'),
				'the panel does not answer after a recovery command'
			);
		for (const command of ['unlock', 'disable-2fa', 'open-access']) {
			sh(`${recover} ${command}`);
			await health();
		}
		// a command that is none changes nothing and says how the tool is used
		const wrong = sh(`${recover} open-sesame 2>&1; echo "exit $?"`);
		must(/Kullanım/.test(wrong) && /exit 1/.test(wrong), `no usage for a wrong command: ${wrong}`);
		const extra = sh(`${recover} unlock somebody 2>&1; echo "exit $?"`);
		must(/exit 1/.test(extra), `an argument too many was taken: ${extra}`);
		// each wrote its line for the audit log
		const lines = sh(
			`sqlite3 /var/lib/atc-server/panel.db "select action from audit_log where action like 'account.recover.%'" 2>/dev/null || true`
		);
		must(/account\.recover\.unlock/.test(lines) || lines === '', `no audit line: ${lines}`);
	},
	// what a new server looks like to an old backup: nothing is there and secrets have another key
	'a new encryption key': async () => {
		const key = () => sh("sed -n 's/^APP_KEY=//p' /etc/atc-server/panel.env | sha256sum");
		const before = key();
		sh(`${node} /opt/atc-server/current/scripts/recover.mjs new-key`);
		must(key() !== before, 'the key stayed');
		await until(() => page('/').then((p) => p.username), 'nobody is signed in any more');
	},
	'the whole server from a backup': async () => {
		const [opened] = (await page('/backups?tab=snapshots')).restores;
		const contents = `/backups/restores/${opened.id}`;
		const { items } = await page(contents);
		// a site waits for its app of the same backup (blockedInWhole in src/lib/restore.ts)
		const blocked = items.filter(
			(i) =>
				i.blocked &&
				!(
					i.after && items.some((x) => x.kind === i.after.kind && x.id === i.after.id && !x.blocked)
				)
		);
		must(blocked.length === 0, `cannot be restored: ${JSON.stringify(blocked)}`);
		await job((await action(`${contents}?/placeAll`)).jobId, 2_400_000);
		await shows('zip-site.test', 'first');
		await shows('git-site.test', STATIC.text);
		await shows('zip-app.test', 'v1 merhaba true true', '/', 180_000);
		for (const p of PROJECTS) await shows(`${p.id}.test`, p.text, '/', 120_000);
		await answers('os-postgres', 'in the backup');
		for (const e of ['mariadb', 'redis', 'valkey']) await answers(`os-${e}`, 'kept');
		await until(() => stackPage() === 'kept', 'the stack does not show what was in the backup');
		await shows('stack-site.test', 'nginx');
		for (const id of ['firewall', 'ssh', 'fail2ban']) {
			must(
				(await page(contents)).items.some((i) => i.kind === 'server' && i.id === id && !i.blocked),
				`no ${id} settings in the backup`
			);
			await job((await action(`${contents}?/place`, { kind: 'server', id })).jobId);
		}
		must(sh('ufw status').includes('22/tcp'), 'the firewall lost the SSH port');
		// settings from a backup that can shut somebody out wait to be kept like any other
		for (const area of ['firewall', 'ssh']) await action('/security?/keepChange', { area });
		must(
			sh('ls /var/lib/atc-server/undo 2>/dev/null | grep -c waiting || true') === '0',
			'a change still waits'
		);
	},
	// the last one: the panel is gone after it
	'taking the panel off': async () => {
		const uninstall = 'bash /opt/atc-server/current/install/uninstall.sh --yes';
		// audit 2026-12-23: a port of a container open to VPN devices only stayed closed only while
		// the agent was there to set its rules again after every start of the server
		const port = 18083;
		const closed = () => fromHere(port) === '200' && fromOutside(port) === '000';
		if (!(await call('firewall.status')).active) await call('firewall.set', { active: true });
		await call('undo.keep', { area: 'firewall' });
		await call('vpn.install');
		sh(
			`docker run -q -d --restart unless-stopped --name os-guarded -p 0.0.0.0:${port}:80 nginx:alpine`
		);
		await until(() => fromOutside(port) === '200', 'the container does not answer outside', 90_000);
		await guardPorts([port]);
		must(closed(), 'the port is open to everyone');
		// a change that still waits to be kept: the settings of now stay, nothing puts the earlier
		// ones back once nobody is there to be told
		must((await call('ssh.config.set', { port: 2222 })).undo, 'the new port is not on trial');
		must(sh('systemctl is-active atc-undo-ssh.timer || true') === 'active', 'no timer waits');
		const said = sh(uninstall);
		must(sh('systemctl is-active atc-panel || true') !== 'active', 'the panel still runs');
		must(sh('systemctl is-active atc-agent || true') !== 'active', 'the agent still runs');
		must(/SSH ayarlarındaki deneme süresi bitirildi/.test(said), `not said: ${said}`);
		must(sh('systemctl is-active atc-undo-ssh.timer || true') !== 'active', 'the timer waits on');
		must(sh('ls /var/lib/atc-server/undo | grep -c waiting || true') === '0', 'a change waits on');
		must(sh('sshd -T | grep -i "^port "') === 'port 2222', 'SSH is not on the port of now');
		must(
			sh('systemctl is-enabled atc-vpn-guards || true') === 'enabled',
			'nothing keeps the port closed after the panel'
		);
		must(closed(), 'the port opened as the panel went');
		// what a restart of the server does, and what the unit that is left makes of it
		sh('iptables -F DOCKER-USER');
		must(fromOutside(port) === '200', 'this test does not see an open port');
		sh('systemctl restart atc-vpn-guards');
		must(closed(), 'the unit that is left does not close the port');
		sh('iptables -F DOCKER-USER && systemctl restart docker');
		await until(closed, 'open after Docker started again', 120_000);
		sh('docker rm -f os-guarded');
		await shows('zip-site.test', 'first');
		// audit 2026-12-23: the panel checked the password of a site; with the panel gone Caddy does
		must(/Caddy kendisi denetler: locked-site/.test(said), `not said: ${said}`);
		await shows('locked-site.test', 'behind the password', '/', 60_000, {
			authorization: basic(SITE_PASSWORD)
		});
		must((await visit('locked-site.test')).status === 401, 'open without its password');
		must(
			(await visit('locked-site.test', '/', { authorization: basic('a guess') })).status === 401,
			'a wrong password got in'
		);
		await shows('zip-app.test', 'v1 merhaba true true');
		sh(`${uninstall} --stop-hosting`);
		must(sh('systemctl is-active pm2-root || true') !== 'active', 'the apps still run');
		must(sh('systemctl is-active caddy') === 'active', 'Caddy does not run');
		sh('test -f /var/lib/atc-server/panel.db && test -d /srv/sites/zip-site');
	}
};

// `features.mjs before|after <case>...` runs the named cases only (run.sh: CASES). A name that is in
// neither list is a mistake, not an empty run that passes
const unknown = process.argv.slice(3).filter((name) => !(name in before) && !(name in after));
if (unknown.length > 0) {
	console.log(`FAIL no such case: ${unknown.join(', ')}`);
	console.log(`cases: ${[...Object.keys(before), ...Object.keys(after)].join(' | ')}`);
	process.exit(2);
}
await run({ before, after }[process.argv[2]], ['setup', 'panel after a restart']);
