// Runs inside the 1 GB system of memory.sh. `memory.mjs before` sets up what a small server hosts
// and five backup repositories; `memory.mjs load` (after the limit) lists them all, makes a backup,
// builds an image, signs in and visits the application at once, round after round for MINUTES. The
// kernel must not have ended anything for memory, no service may have failed, the application must
// have gone on answering, and what is held at rest between the rounds must not climb: memory,
// processes, open files, the write-ahead log. `memory.mjs update` then updates the panel as the agent
// does, to the same source under the next version: the build runs inside the limit, beside all that.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { restGrowth } from '../lib/heap-floor.mjs';
import { unitsGrown } from '../lib/held-memory.mjs';
import { must, sh, until } from './kit.mjs';
import { action, job, page, run, shows, upload } from './panel.mjs';
import {
	APP_P95_MS,
	MB,
	cgroup,
	event,
	restarts,
	visitor,
	visitors,
	signIns,
	heldNow,
	afterRest,
	programs,
	added,
	liveHeaps,
	atRest
} from './memory/watch.mjs';
import { tight, update } from './memory/update.mjs';

const PASSWORD = 'Os-test-2026-panel';
const node = '/opt/atc-server/runtime/node/bin/node';
const RESTIC = '/opt/atc-server/bin/restic';
const HOSTED = '/srv/apps/hosted';
const REPOS = 5;
const SNAPSHOTS = 150;
const MINUTES = Number(process.env.MINUTES ?? 0);
/** Live objects of the panel or the agent: what grows here is a leak. */
const LIVE_GROWTH_MB = 10;
/** Rounds that fill what is kept for good, before the first look at what is held. */
const WARM_UP = 3;
/** A long run looks again this often: a leak goes on climbing, what Node keeps for itself does not. */
const REST_EVERY_MS = 30 * 60_000;
/** What may stay more after the last rounds than after the first ones. */
const GROWTH = { memoryMb: 40, processes: 20, panelFiles: 20, agentFiles: 20, walMb: 32 };
/**
 * What a service may hold more of its own memory at the last long rest than at the one it is judged from. The
 * panel's and the agent's own work is the same in every round; pm2 and Docker hold what the test
 * makes them do (the hosted application, the image it builds) and are shown, not judged.
 */
const UNIT_GROWTH_MB = { 'atc-panel': 15, 'atc-agent': 15, caddy: 15 };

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
				where: 'folder',
				path: `/srv/os-memory-repo-${i}`,
				name: `repo${i}`,
				password: PASSWORD,
				confirm: PASSWORD
			});
		// data of the application, so that a backup has something to read
		mkdirSync(`${HOSTED}/shared`, { recursive: true });
		writeFileSync(`${HOSTED}/shared/kept`, randomBytes(200 * MB));
	}
};

let rounds = 0;
/** Work on the backups by hand: a long run meets the backup of the night, and the panel refuses a second. */
async function backupJob(path, fields) {
	for (let left = 60; ; left--) {
		try {
			return await job((await action(path, fields)).jobId);
		} catch (e) {
			if (left === 0 || !/"reason":"conflict"/.test(e.message)) throw e;
			await sleep(5000);
		}
	}
}

async function round(repos) {
	const listed = repos.map((r) =>
		until(
			async () => {
				const p = await page(`/backups?tab=snapshots&repo=${r.id}`);
				if (p.snapshotsError) throw new Error(p.snapshotsError);
				return p.snapshotPages.total >= (r.name.startsWith('repo') ? SNAPSHOTS : 0) && !p.pending;
			},
			`${r.name} is not listed`,
			240_000
		)
	);
	const build = new Promise((done, fail) => {
		const args = ['build', '-q', '--no-cache', '-t', 'os-memory', '-'];
		const child = execFile('docker', args, (e, _out, err) => (e ? fail(new Error(err)) : done()));
		child.stdin.end(
			'FROM busybox:1.36\nRUN dd if=/dev/urandom bs=1M count=300 2>/dev/null | sha256sum\nRUN dd if=/dev/zero of=/big bs=1M count=200\n'
		);
	});
	// something new to save each time
	writeFileSync(`${HOSTED}/shared/big`, randomBytes(30 * MB));
	const backup = backupJob('/backups?/run', { repos: repos[0].id });
	await Promise.all([...listed, signIns(), build, backup]);
	// a server keeps its images and the plan its backups; this one would fill the disk under the test
	// (it did, once, and with it the server the test ran on)
	sh('docker image prune -f; docker builder prune -af');
	if (++rounds % 10 === 0)
		await backupJob('/backups?/deleteAllSnapshots', { repo: repos[0].id, filter: 'all' });
	const left = Number(sh('df -B1 --output=avail / | tail -1')) / MB;
	must(left > 4096, `only ${Math.round(left)} MB are left on the disk under this test`);
}

const load = {
	'everything at once in 1 GB': async () => {
		await until(() => page('/').then((p) => p.username), 'the panel does not answer', 180_000);
		await shows('hosted.test', 'hosted', '/', 180_000);
		const { repos } = await page('/backups?tab=repository');
		must(repos.length >= REPOS, `only ${repos.length} repositories`);
		must(!repos[0].name.startsWith('repo'), 'the first repository is one of the big ones');
		const kills = event('oom_kill');
		const were = restarts();
		const calm = visitor();
		await sleep(5000);
		const quiet = await calm();

		const busy = visitor();
		let most = 0;
		const watch = setInterval(() => (most = Math.max(most, heldNow())), 100);
		let app;
		const rests = [];
		const calms = [];
		const heaps = [];
		let first = {};
		let nextRest = Infinity;
		let end = Date.now() + MINUTES * 60_000;
		try {
			do {
				await round(repos);
				rests.push(await atRest());
				must(event('oom_kill') === kills, `round ${rests.length}: the kernel ended something`);
				must(restarts() === were, `round ${rests.length}: ${were} → ${restarts()}`);
				if (MINUTES > 0 && rests.length === WARM_UP) {
					calms.push(await afterRest());
					heaps.push(await liveHeaps());
					first = programs();
					end = Date.now() + MINUTES * 60_000;
					nextRest = Date.now() + REST_EVERY_MS;
				} else if (Date.now() > nextRest && Date.now() < end) {
					calms.push(await afterRest());
					heaps.push(await liveHeaps());
					nextRest = Date.now() + REST_EVERY_MS;
				}
			} while (Date.now() < end || (MINUTES > 0 && rests.length < WARM_UP));
			if (MINUTES > 0) calms.push(await afterRest());
			if (MINUTES > 0) {
				heaps.push(await liveHeaps());
				const more = added(first, programs());
				console.log(`     programs added: ${more.join('; ') || 'none'}`);
			}
		} finally {
			clearInterval(watch);
			// also after a failure: left going, it held this test open and filled the log for hours
			app = await busy();
			for (const [i, r] of rests.entries())
				if (i < WARM_UP || i % 10 === 9 || i === rests.length - 1)
					console.log(
						`     round ${i + 1}: ${Object.entries(r)
							.map(([k, v]) => `${k} ${Math.round(v)}`)
							.join(', ')}`
					);
		}
		// a long run is judged from its second long rest on: until then Node fills what it keeps for
		// itself (the panel: 69, 88, 89 MB at the rests of an hour), after it only a leak goes on
		const from = calms[calms.length > 2 ? 1 : 0];
		// Docker keeps something of every image this test has it build (20 MB after 1100 of them): its
		// part is taken off, or six hours of rounds passed for a leak
		const kept = (c) => (c ? c.memoryMb - (c.units.docker ?? 0) : 0);
		const grown = Object.keys(GROWTH).map((k) => [
			k,
			k === 'memoryMb' ? kept(calms.at(-1)) - kept(from) : restGrowth(rests.map((r) => r[k]))
		]);
		const grew = grown.map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${Math.round(v)}`).join(', ');
		const note = `limit ${Math.round(Number(cgroup('memory.max')) / MB)} MB, at most ${Math.round(most / MB)} MB that cannot be taken back; ${rests.length} rounds, ${visitors} sign-ins checked${MINUTES > 0 ? `; at rest ${grew}` : ''}; application p95 ${quiet.p95.toFixed(0)} → ${app.p95.toFixed(0)} ms (${app.n})`;
		must(app.failed === 0, `the application did not answer ${app.failed} times; ${note}`);
		must(app.p95 < APP_P95_MS, `the application was held up; ${note}`);
		const over = grown.filter(([k, v]) => v > GROWTH[k]).map(([k]) => k);
		for (const name of Object.keys(heaps[0] ?? {})) {
			const more = heaps.at(-1)[name].live - heaps[0][name].live;
			must(
				more < LIVE_GROWTH_MB,
				`${name} holds ${Math.round(more)} MB more live objects; ${note}`
			);
		}
		must(over.length === 0, `kept climbing: ${over.join(', ')}; ${note}`);
		// each service by itself: the total hid which one grew, and Docker's share is this test's own work
		if (calms.length > 1) {
			const grewMost = unitsGrown(from.units, calms.at(-1).units, UNIT_GROWTH_MB);
			must(
				grewMost.length === 0,
				`${grewMost.map(([u, mb, limit]) => `${u} holds ${Math.round(mb)} MB more of its own memory (limit ${limit})`).join('; ')}; ${note}`
			);
		}
		return note;
	}
};

await run({ load, tight, update }[process.argv[2]] ?? before);
