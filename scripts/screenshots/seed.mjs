// Runs inside the throw-away system of run.sh: fills the panel with sample content, through the panel.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { sh } from '../os-test/kit.mjs';
import { action, job, page, run, shows } from '../os-test/panel.mjs';
import { ACCOUNT } from './account.mjs';

const site = (name, domains, fields) =>
	action('/sites?/create', { name, domains, tls: 'none', ...fields });

const APPS = [
	['Blog', 'blog.example.com', 'withastro/blog-tutorial-demo', 'complete', 'Astro'],
	['Randevu', 'randevu.example.com', 'render-examples/sveltekit', 'main', 'SvelteKit'],
	['API', 'api.example.com', 'render-examples/express-hello-world', 'main', 'Hello from Render']
];
const DATABASES = [
	['Blog verisi', 'postgres'],
	['Randevular', 'mariadb'],
	['Oturumlar', 'redis']
];
/** Something to look at on the Data pages: two tables, one of them leading to the other. */
const TABLES = `
	create table customers (
		id serial primary key, name text not null, email text not null unique,
		city text, created_at timestamptz not null default now()
	);
	create table orders (
		id serial primary key, customer_id integer not null references customers(id),
		total numeric(10,2) not null, status text not null, created_at timestamptz not null default now()
	);
	insert into customers (name, email, city, created_at)
		select 'Örnek Müşteri ' || n, 'musteri' || n || '@example.com',
			(array['İstanbul','Ankara','İzmir','Bursa','Antalya'])[1 + n % 5], now() - n * interval '7 hours'
		from generate_series(1, 240) n;
	insert into orders (customer_id, total, status, created_at)
		select 1 + n % 240, 40 + (n * 37) % 900, (array['yeni','hazırlanıyor','gönderildi'])[1 + n % 3],
			now() - n * interval '3 hours'
		from generate_series(1, 900) n;
	analyze;`;
const STACK = `services:
  web:
    image: nginx:alpine
    restart: unless-stopped
    volumes: ["icerik:/usr/share/nginx/html"]
  cache:
    image: redis:8-alpine
    restart: unless-stopped
volumes:
  icerik:
`;

/** The static sample site, for the VPN rule. */
let introSite = '';

const server = async () => {
	await action('/server?/timezone', { timezone: 'Europe/Istanbul' });
	const shown = { zone: 'Europe/Istanbul', dateStyle: 'dmy', clock: '24' };
	await action('/settings?/saveDateTime', shown);
	await action('/security?/firewall', { active: 'true' });
	// turning it on is on trial: kept, or it is off again before the pictures are taken
	await action('/security?/keepChange', { area: 'firewall' });
	for (const port of ['80', '443'])
		await action('/security?/addRule', { action: 'allow', port, proto: 'tcp' });
	await job((await action('/security?/f2bInstall')).jobId);
};

await run({
	setup: async () => {
		const token = sh('cat /var/lib/atc-server/setup-token');
		await action('/setup?/token', { token });
		await action('/setup?/account', { ...ACCOUNT, confirm: ACCOUNT.password });
	},
	server,
	site: async () => {
		const { id } = await site('Tanıtım', 'example.com, www.example.com', { kind: 'static' });
		introSite = id;
		const url = 'https://github.com/mdn/beginner-html-site-styled.git';
		await action(`/sites/${id}?/source`, { url, branch: 'main' });
		await job((await action(`/sites/${id}?/deploy`)).jobId);
		await shows('example.com', 'Mozilla');
		// a few access rules for the access tab picture
		await action(`/sites/${id}?/rulesRedirects`, {
			canonical: 'www',
			redirects: '/eski-sayfa /yeni-sayfa 301\n/blog/* https://blog.example.com 302'
		});
		await action(`/sites/${id}?/rulesHeaders`, {
			headers: 'X-Frame-Options: DENY\nReferrer-Policy: strict-origin-when-cross-origin'
		});
	},
	...Object.fromEntries(
		APPS.map(([name, domain, repo, branch, text]) => [
			name,
			async () => {
				const { id } = await action('/apps?/create', {
					name,
					sourceKind: 'git',
					url: `https://github.com/${repo}.git`,
					branch
				});
				await action(`/apps/${id}?/env`, { env: `PUBLIC_URL=https://${domain}` });
				await job((await action(`/apps/${id}?/deploy`)).jobId, 1_500_000);
				await site(name, domain, { kind: 'app', appId: id });
				await shows(domain, text);
			}
		])
	),
	// WireGuard with a few devices; one port and an internal tool only through the VPN
	vpn: async () => {
		await job((await action('/server?/vpnInstall')).jobId);
		await action('/server?/vpnSetup', {
			port: '51820',
			subnet: '10.88.0.0/24',
			// a public address: a domain that does not resolve is refused (devices could not reach it)
			endpoint: '1.2.3.4',
			dns: 'true'
		});
		for (const name of ['Dizüstü', 'Telefon', 'Ofis'])
			await action('/server?/vpnDeviceAdd', { name });
		const rule = { target: '', devices: 'all' };
		await action('/server?/vpnRuleSave', { ...rule, kind: 'port', port: '9090', proto: 'tcp' });
		if (introSite)
			await action('/server?/vpnRuleSave', { ...rule, kind: 'site', target: introSite });
	},
	// two REST API keys for the API tab; their tokens are not kept
	api: async () => {
		await action('/settings?/apiKeyCreate', {
			name: 'Dağıtım betiği',
			expires: '90',
			allowIps: '203.0.113.0/24',
			scope_apps: 'write',
			scope_jobs: 'read'
		});
		await action('/settings?/apiKeyCreate', {
			name: 'İzleme',
			expires: 'never',
			allowIps: '',
			scope_server: 'read',
			scope_docker: 'read'
		});
	},
	docker: async () => {
		if (!(await page('/docker')).status?.running)
			await job((await action('/docker?/install')).jobId);
	},
	...Object.fromEntries(
		DATABASES.map(([name, engine]) => [
			name,
			async () => {
				const { id, jobId } = await action('/databases?/create', { name, engine });
				await job(jobId);
				if (engine === 'postgres')
					execFileSync(
						'docker',
						[
							...['exec', '-i', sh(`docker ps -q --filter name=${id}`), 'sh', '-c'],
							'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
						],
						{ input: TABLES }
					);
				await job((await action(`/databases/${id}?/dump`, { id })).jobId);
			}
		])
	),
	// the store: one built-in app installed (no domain), one own template, and one imported from a
	// public repository a version behind, so its new version waits for review
	store: async () => {
		await action('/store?/templateSave', {
			previous: '',
			app: JSON.stringify({
				id: 'ic-wiki',
				name: 'İç wiki',
				description: { en: 'The team wiki.', tr: 'Ekibin wikisi.' },
				category: 'cms',
				version: '1.0.0',
				color: '#7c3aed',
				fields: [
					{ key: 'TITLE', label: { en: 'Title', tr: 'Başlık' }, type: 'text', default: 'Wiki' }
				],
				web: { service: 'web', port: 80 }
			}),
			compose:
				'services:\n  web:\n    image: nginx:1-alpine\n    environment:\n      TITLE: ${TITLE}\n'
		});
		const draft = await action('/store?/templateImport', {
			address: 'https://github.com/louislam/uptime-kuma'
		});
		const source = { ...JSON.parse(draft.source), revision: '0'.repeat(40) };
		await action('/store?/templateSave', {
			previous: '',
			app: draft.app,
			compose: draft.compose.replace(/(image: [^\s:]+):[\w.-]+/, '$1:1'),
			source: JSON.stringify(source)
		});
		await action('/store?/templateCheck', { id: JSON.parse(draft.app).id });
		await job(
			(
				await action('/store?/install', {
					ref: 'builtin/grafana',
					stack: 'grafana',
					domain: '',
					field_ADMIN_USER: 'admin',
					field_ADMIN_PASSWORD: ''
				})
			).jobId
		);
	},
	stack: async () => {
		await job((await action('/docker?/createStack', { name: 'vitrin', compose: STACK })).jobId);
		const container = { container: 'vitrin/web', containerPort: '80' };
		await site('Vitrin', 'vitrin.example.com', { kind: 'container', ...container });
		await shows('vitrin.example.com', 'nginx');
	},
	// an app built from the Dockerfile of a public repository
	image: async () => {
		await job(
			(
				await action('/docker?/createImage', {
					name: 'karsilama',
					sourceKind: 'git',
					url: 'https://github.com/docker/welcome-to-docker',
					branch: 'main',
					folder: '',
					dockerfile: '',
					port: '3000'
				})
			).jobId
		);
	},
	backup: async () => {
		if (!(await page('/backups')).installed) await job((await action('/backups?/install')).jobId);
		const [repo] = (await page('/backups?tab=repository')).repos;
		await job((await action('/backups?/run', { repos: repo.id })).jobId);
		await action('/backups?/planFlag', { flag: 'enabled', value: 'true' });
		const { snapshots } = await page('/backups?tab=snapshots');
		const files = snapshots.find((s) => s.tags.includes('files'));
		await job((await action('/backups?/restore', { repo: repo.id, snapshot: files.id })).jobId);
	},
	// a day of sample load, so that the charts are not empty
	metrics: async () => {
		const require = createRequire('/opt/atc-server/current/package.json');
		const db = require('better-sqlite3')('/var/lib/atc-server/panel.db');
		const total = 4 * 1024 ** 3;
		const add = db.prepare(`insert into metric_sample (at, bucket, cpu_pct, mem_used, mem_total,
			swap_used, load1, net_rx, net_tx, disk_read, disk_write, processes)
			values (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`);
		const noise = () => randomBytes(1)[0] / 255;
		const fill = (bucket, stepMs, count) => {
			for (let i = count; i > 0; i--) {
				const at = Date.now() - i * stepMs;
				const day = (1 + Math.sin((at / 86_400_000) * 2 * Math.PI)) / 2;
				const cpu = 6 + day * 18 + noise() * 9;
				const net = 40_000 + day * 300_000 + noise() * 120_000;
				add.run(
					new Date(at).toISOString(),
					bucket,
					cpu,
					Math.round(total * (0.42 + day * 0.08 + noise() * 0.01)),
					total,
					cpu / 40,
					Math.round(net),
					Math.round(net * 2.4),
					Math.round(noise() * 200_000),
					Math.round(100_000 + noise() * 400_000),
					Math.round(140 + day * 20)
				);
			}
		};
		db.transaction(() => {
			db.exec('delete from metric_sample');
			fill('raw', 5000, 1440);
			fill('1m', 60_000, 2880);
			fill('15m', 900_000, 2880);
		})();
		db.close();
	},
	// a day of app and container CPU and memory (minutes) and a week of quarter hours
	usage: async () => {
		const require = createRequire('/opt/atc-server/current/package.json');
		const db = require('better-sqlite3')('/var/lib/atc-server/panel.db');
		const targets = [
			...db
				.prepare('select id from app')
				.all()
				.map(({ id }) => ['app', id]),
			...execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' })
				.split('\n')
				.filter(Boolean)
				.map((name) => ['container', name])
		];
		const add = db.prepare(
			'insert into usage_sample (kind, target, bucket, at, cpu_pct, mem_bytes) values (?, ?, ?, ?, ?, ?)'
		);
		const now = Date.now();
		const fill = ([kind, id], n, bucket, stepMs, count) => {
			for (let i = count; i > 0; i--) {
				const at = Math.floor((now - i * stepMs) / stepMs) * stepMs;
				const day = (1 + Math.sin((at / 86_400_000) * 2 * Math.PI)) / 2;
				const noise = randomBytes(1)[0] / 255;
				const cpu = 0.5 + day * (4 + n * 3) + noise * 2;
				const mem = (70 + n * 45 + day * 20 + noise * 6) * 1024 * 1024;
				add.run(kind, id, bucket, new Date(at).toISOString(), cpu, Math.round(mem));
			}
		};
		db.transaction(() => {
			db.exec('delete from usage_sample');
			for (const [n, target] of targets.entries()) {
				fill(target, n, '1m', 60_000, 1440);
				fill(target, n, '15m', 900_000, 672);
			}
		})();
		db.close();
	},
	// a month of uptime checks (the sample domains do not resolve, so the real ones would all fail)
	uptime: async () => {
		const require = createRequire('/opt/atc-server/current/package.json');
		const db = require('better-sqlite3')('/var/lib/atc-server/panel.db');
		// nothing is monitored on its own: the sample sites and apps are added as the user would,
		// plus one public address
		const insert = db.prepare(
			`insert or ignore into uptime_check (id, target_kind, target_id, name, url, target_on, created_at)
			values (?, ?, ?, ?, ?, 1, ?)`
		);
		const created = new Date().toISOString();
		for (const s of db.prepare('select id, name, domains, tls from site').all())
			insert.run(
				`seed-site-${s.id}`,
				'site',
				s.id,
				s.name,
				`${s.tls === 'none' ? 'http' : 'https'}://${JSON.parse(s.domains)[0]}/`,
				created
			);
		for (const a of db.prepare('select id, name, port, health_path from app').all())
			insert.run(
				`seed-app-${a.id}`,
				'app',
				a.id,
				a.name,
				`http://127.0.0.1:${a.port}${a.health_path ?? '/'}`,
				created
			);
		insert.run(
			'seed-url-status',
			'url',
			'',
			'Durum sayfası',
			'https://status.example.com/',
			created
		);
		const checks = db.prepare('select id from uptime_check').all();
		const add = db.prepare(
			'insert into uptime_sample (check_id, at, ok, ms, status) values (?, ?, ?, ?, ?)'
		);
		const now = Date.now();
		db.transaction(() => {
			db.exec('delete from uptime_sample');
			for (const [n, { id }] of checks.entries()) {
				const base = 60 + n * 35;
				for (let i = 2880; i > 0; i--) {
					const at = now - i * 900_000;
					// one short outage of the second check, two days ago
					const ok = !(n === 1 && i >= 192 && i < 196);
					const ms = Math.round(base + (randomBytes(1)[0] / 255) * base * 0.8);
					add.run(id, new Date(at).toISOString(), ok ? 1 : 0, ok ? ms : 10_000, ok ? 200 : null);
				}
			}
			db.prepare(
				`update uptime_check set state = 'up', failures = 0, interval_min = 15, last_at = ?,
				last_ms = 92, last_status = 200, last_error = null, since = ?`
			).run(new Date(now).toISOString(), new Date(now - 47 * 3_600_000).toISOString());
		})();
		db.close();
	}
});
