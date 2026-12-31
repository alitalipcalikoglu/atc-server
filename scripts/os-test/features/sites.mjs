// Before the restart: the first visit, and sites of every kind.
import { setTimeout as sleep } from 'node:timers/promises';
import { must, sh, until, zip } from '../kit.mjs';
import { action, job, page, shows, site, upload, visit } from '../panel.mjs';
import { PASSWORD, SITE_PASSWORD, basic, node, STATIC, releases } from './shared.mjs';

export const sites = {
	setup: async () => {
		// this script can run several times on one system (disaster.sh)
		if (
			await page('/').then(
				(p) => p.username,
				() => null
			)
		)
			return;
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
				zip(`/root/os-test/site-${v}`, {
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
		// before: only `.git` and `.env` were hidden; asked of the real Caddy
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
	// before: Caddy checked the password of a site itself: a hash of up to 46 MiB for every
	// guess, as many at once as came, and nothing ever locked. A few hundred guesses took the memory
	// of the server, and with Caddy went every site. The panel checks it now; asked of the real ones.
	'a site with a password': async () => {
		const { id } = await site('locked-site', { kind: 'static' });
		await upload(
			`/api/sites/${id}/archive?name=s.zip`,
			zip('/root/os-test/locked', { 'index.html': 'behind the password' })
		);
		await shows('locked-site.test', 'behind the password');
		await action(`/sites/${id}?/rulesAuth`, {
			user: 'guest',
			password: SITE_PASSWORD,
			confirm: SITE_PASSWORD
		});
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
					await sleep(50);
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
	}
};
