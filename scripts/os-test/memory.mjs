// Runs inside the 1 GB system of memory.sh. `memory.mjs before` sets up what a small server hosts
// and five backup repositories; `memory.mjs load` (after the limit) lists them all, makes a backup,
// builds an image, signs in and visits the application at once. The kernel must not have ended
// anything for memory, no service may have failed, and the application must have gone on answering.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { action, job, must, page, run, sh, shows, sleep, until, upload, visit } from './panel.mjs';

const PASSWORD = 'Os-test-2026-panel';
const node = '/opt/atc-server/runtime/node/bin/node';
const RESTIC = '/opt/atc-server/bin/restic';
const REPOS = 5;
const SNAPSHOTS = 150;
const APP_P95_MS = 1000;
const UNITS = ['atc-agent', 'atc-panel', 'pm2-root', 'caddy', 'docker'];
const MB = 1024 * 1024;

const cgroup = (file) => readFileSync(`/sys/fs/cgroup/${file}`, 'utf8').trim();
const event = (name) => Number(new RegExp(`^${name} (\\d+)`, 'm').exec(cgroup('memory.events'))[1]);
const restarts = () => UNITS.map((u) => `${u}:${sh(`systemctl show -P NRestarts ${u}`)}`).join(' ');

const before = {
	setup: async () => {
		const out = sh(
			`cd /opt/atc-server/current && ${node} scripts/setup.mjs --print-setup-token; cat /var/lib/atc-server/setup-token`
		);
		await action('/setup?/token', { token: out.split('\n').at(-1).trim() });
		await action('/setup?/account', { username: 'ostest', password: PASSWORD, confirm: PASSWORD });
	},
	docker: async () => {
		if (sh('command -v docker || true') === '')
			await job((await action('/docker?/install')).jobId, 900_000);
		sh('docker pull -q busybox:1.36');
	},
	'an application and a database': async () => {
		const dir = '/root/os-memory';
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			`${dir}/package.json`,
			JSON.stringify({ name: 'hosted', version: '1.0.0', scripts: { start: 'node server.js' } })
		);
		writeFileSync(
			`${dir}/server.js`,
			`const data = require('crypto').randomBytes(3e6);
require('http').createServer((q, r) => r.end('hosted ' + require('crypto').createHash('sha256').update(data).digest('hex'))).listen(process.env.PORT);`
		);
		sh(`command -v zip || apt-get install -y -qq zip; cd ${dir} && zip -qr ../hosted.zip .`);
		await action('/apps?/create', { name: 'hosted', sourceKind: 'archive' });
		await upload('/api/apps/hosted/archive?name=a.zip', '/root/hosted.zip');
		const fields = { name: 'hosted', domains: 'hosted.test', tls: 'none' };
		await action('/sites?/create', { ...fields, kind: 'app', appId: 'hosted' });
		await shows('hosted.test', 'hosted');
		const { jobId } = await action('/databases?/create', { name: 'os-pg', engine: 'postgres' });
		await job(jobId);
	},
	'five repositories': async () => {
		if (!(await page('/backups')).installed) await job((await action('/backups?/install')).jobId);
		// many long paths in each snapshot: the lists are big, the data is not
		const paths = Array.from({ length: 30 }, (_, i) => `/srv/os-memory/${'d'.repeat(150)}/x${i}`);
		for (const p of paths) {
			mkdirSync(p, { recursive: true });
			writeFileSync(`${p}/f`, p);
		}
		const first = '/srv/os-memory-repo-0';
		const restic = (...args) =>
			execFileSync(RESTIC, ['-r', first, ...args], {
				stdio: 'pipe',
				env: { ...process.env, HOME: '/root', RESTIC_PASSWORD: PASSWORD }
			});
		restic('init');
		for (let i = 0; i < SNAPSHOTS; i++) restic('backup', '-q', '--no-scan', ...paths);
		for (let i = 1; i < REPOS; i++) sh(`cp -a ${first} /srv/os-memory-repo-${i}`);
		for (let i = 0; i < REPOS; i++)
			await action('/backups?/connect', {
				path: `/srv/os-memory-repo-${i}`,
				name: `repo${i}`,
				password: PASSWORD
			});
		sh('mkdir -p /srv/os-memory-data && head -c 200M /dev/urandom > /srv/os-memory-data/big');
	}
};

/** The application's answers, ten a second, until stopped. */
function visitor() {
	const times = [];
	let failed = 0;
	let going = true;
	const loop = (async () => {
		while (going) {
			const t = performance.now();
			const r = await visit('hosted.test').catch(() => null);
			if (r?.status === 200 && r.body.startsWith('hosted')) times.push(performance.now() - t);
			else failed++;
			await sleep(100);
		}
	})();
	return async () => {
		going = false;
		await loop;
		times.sort((a, b) => a - b);
		return { n: times.length, failed, p95: times[Math.floor((times.length - 1) * 0.95)] };
	};
}

const load = {
	'everything at once in 1 GB': async () => {
		await until(() => page('/').then((p) => p.username), 'the panel does not answer', 180_000);
		await shows('hosted.test', 'hosted', '/', 180_000);
		const { repos } = await page('/backups?tab=repository');
		must(repos.length >= REPOS, `only ${repos.length} repositories`);
		const kills = event('oom_kill');
		const were = restarts();
		const calm = visitor();
		await sleep(5000);
		const quiet = await calm();
		const idle = Number(cgroup('memory.current'));

		const busy = visitor();
		let most = 0;
		const watch = setInterval(() => {
			const stat = cgroup('memory.stat');
			const of = (k) => Number(new RegExp(`^${k} (\\d+)`, 'm').exec(stat)?.[1] ?? 0);
			// what cannot be taken back: the page cache can
			// (older kernels name the parts of their own share only)
			const own = of('kernel') || of('slab_unreclaimable') + of('kernel_stack') + of('pagetables');
			most = Math.max(most, of('anon') + of('shmem') + own);
		}, 100);
		const lists = repos.map((r) =>
			until(
				async () =>
					(await page(`/backups?tab=snapshots&repo=${r.id}`)).snapshotPages.total >= 1 ||
					r.isDefault,
				`${r.name} is not listed`,
				240_000
			)
		);
		const wrong = Array.from({ length: 8 }, () =>
			action('/login', { username: 'nobody', password: randomBytes(8).toString('hex') }).catch(
				() => 0
			)
		);
		const build = new Promise((done, fail) => {
			const args = ['build', '-q', '--no-cache', '-t', 'os-memory', '-'];
			const child = execFile('docker', args, (e, _out, err) => (e ? fail(new Error(err)) : done()));
			child.stdin.end(
				'FROM busybox:1.36\nRUN dd if=/dev/urandom bs=1M count=300 2>/dev/null | sha256sum\nRUN dd if=/dev/zero of=/big bs=1M count=200\n'
			);
		});
		const backup = action('/backups?/run', { repos: repos[0].id }).then((r) => job(r.jobId));
		try {
			await Promise.all([...lists, ...wrong, build, backup]);
		} finally {
			clearInterval(watch);
		}
		const app = await busy();
		const note = `limit ${Math.round(Number(cgroup('memory.max')) / MB)} MB, idle ${Math.round(idle / MB)} MB with cache, at most ${Math.round(most / MB)} MB that cannot be taken back; application p95 ${quiet.p95.toFixed(0)} → ${app.p95.toFixed(0)} ms (${app.n})`;
		must(event('oom_kill') === kills, `the kernel ended something for memory: ${note}`);
		must(restarts() === were, `a service failed: ${were} → ${restarts()}; ${note}`);
		must(app.failed === 0, `the application did not answer ${app.failed} times; ${note}`);
		must(app.p95 < APP_P95_MS, `the application was held up; ${note}`);
		return note;
	}
};

await run(process.argv[2] === 'load' ? load : before);
