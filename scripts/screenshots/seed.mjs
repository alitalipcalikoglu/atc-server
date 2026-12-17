// Runs inside the throw-away system of run.sh: fills the panel with sample content, through the panel.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { action, job, page, run, sh, shows } from '../os-test/panel.mjs';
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

const server = async () => {
	await action('/server?/timezone', { timezone: 'Europe/Istanbul' });
	const shown = { zone: 'Europe/Istanbul', dateStyle: 'dmy', clock: '24' };
	await action('/settings?/saveDateTime', shown);
	await action('/security?/firewall', { active: 'true' });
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
		const url = 'https://github.com/mdn/beginner-html-site-styled.git';
		await action(`/sites/${id}?/source`, { url, branch: 'main' });
		await job((await action(`/sites/${id}?/deploy`)).jobId);
		await shows('example.com', 'Mozilla');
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
				await job((await action(`/databases/${id}?/dump`, { id })).jobId);
			}
		])
	),
	stack: async () => {
		await job((await action('/docker?/createStack', { name: 'vitrin', compose: STACK })).jobId);
		const container = { container: 'vitrin/web', containerPort: '80' };
		await site('Vitrin', 'vitrin.example.com', { kind: 'container', ...container });
		await shows('vitrin.example.com', 'nginx');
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
	}
});
