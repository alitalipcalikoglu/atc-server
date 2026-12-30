// Runs inside the 1 GB system of memory.sh. `memory.mjs before` sets up what a small server hosts
// and five backup repositories; `memory.mjs load` (after the limit) lists them all, makes a backup,
// builds an image, signs in and visits the application at once, round after round for MINUTES. The
// kernel must not have ended anything for memory, no service may have failed, the application must
// have gone on answering, and what is held at rest between the rounds must not climb: memory,
// processes, open files, the write-ahead log. `memory.mjs update` then updates the panel as the agent
// does, to the same source under the next version: the build runs inside the limit, beside all that.
import { setTimeout as sleep } from 'node:timers/promises';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { PROXY_HEADER, proxyToken } from '../../server/client-address.mjs';
import { nodeHeap } from './node-heap.mjs';
import { restGrowth } from '../lib/heap-floor.mjs';
import { anonOf, held, unitsGrown } from '../lib/held-memory.mjs';
import { must, sh, until } from './kit.mjs';
import { ORIGIN, action, job, page, run, shows, upload, visit } from './panel.mjs';

const PASSWORD = 'Os-test-2026-panel';
const node = '/opt/atc-server/runtime/node/bin/node';
const RESTIC = '/opt/atc-server/bin/restic';
const HOSTED = '/srv/apps/hosted';
const REPOS = 5;
const SNAPSHOTS = 150;
const APP_P95_MS = 1000;
const MINUTES = Number(process.env.MINUTES ?? 0);
/** Live objects of the panel or the agent: what grows here is a leak. */
const LIVE_GROWTH_MB = 10;
const SIGN_INS = 12;
/** Rounds that fill what is kept for good, before the first look at what is held. */
const WARM_UP = 3;
const REST_S = 240;
/** A long run looks again this often: a leak goes on climbing, what Node keeps for itself does not. */
const REST_EVERY_MS = 30 * 60_000;
/** What may stay more after the last rounds than after the first ones. */
const GROWTH = { memoryMb: 40, processes: 20, panelFiles: 20, agentFiles: 20, walMb: 32 };
const UNITS = ['atc-agent', 'atc-panel', 'pm2-root', 'caddy', 'docker'];
/**
 * What a service may hold more of its own memory at the last long rest than at the one it is judged from. The
 * panel's and the agent's own work is the same in every round; pm2 and Docker hold what the test
 * makes them do (the hosted application, the image it builds) and are shown, not judged.
 */
const UNIT_GROWTH_MB = { 'atc-panel': 15, 'atc-agent': 15, caddy: 15 };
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

const env = readFileSync('/etc/atc-server/panel.env', 'utf8');
const vouch = proxyToken(/^APP_KEY=["']?([^"'\s]+)/m.exec(env)[1]);
const Database = createRequire('/opt/atc-server/current/')('better-sqlite3');
const db = new Database('/var/lib/atc-server/panel.db', { readonly: true });
const attempts = () => db.prepare('select count(*) from login_attempt').pluck().get();
let visitors = 0;
/**
 * Sign-ins of strangers: without the administrator's cookie (with it the panel sends the request on
 * and no password is checked), each from an address and with a name of its own, or the limits would
 * stop them. A name that is no account costs the same hash as one that is.
 */
async function signIns() {
	const before = attempts();
	await Promise.all(
		Array.from({ length: SIGN_INS }, async () => {
			const n = ++visitors;
			const res = await fetch('http://127.0.0.1:3900/login', {
				method: 'POST',
				redirect: 'manual',
				headers: {
					origin: ORIGIN,
					host: new URL(ORIGIN).host,
					accept: 'application/json',
					'x-sveltekit-action': 'true',
					'x-forwarded-for': `198.18.${n >> 8}.${n & 255}`,
					[PROXY_HEADER]: vouch
				},
				body: new URLSearchParams({
					username: `stranger${n}`,
					password: randomBytes(8).toString('hex')
				})
			});
			const body = await res.text();
			must(
				res.status === 200 && JSON.parse(body).type === 'success',
				`a sign-in was not checked: HTTP ${res.status} ${body.slice(0, 200)}`
			);
		})
	);
	const checked = attempts() - before;
	must(checked === SIGN_INS, `${checked} of ${SIGN_INS} sign-ins reached the password check`);
}

/** Memory that cannot be taken back: the page cache can. */
function heldNow() {
	// not the test's own share: no server runs it
	const mine = /^RssAnon:\s+(\d+)/m.exec(readFileSync('/proc/self/status', 'utf8'));
	return held(cgroup('memory.stat')) - Number(mine[1]) * 1024;
}
/** The memory of its own each service holds now, in MB; one that is not running is left out. */
function unitsNow() {
	const out = {};
	for (const unit of UNITS) {
		try {
			out[unit] = anonOf(cgroup(`system.slice/${unit}.service/memory.stat`)) / MB;
		} catch {
			// no cgroup: not running
		}
	}
	return out;
}
const files = (unit) => readdirSync(`/proc/${sh(`systemctl show -P MainPID ${unit}`)}/fd`).length;
/** What each group of the system holds itself, the biggest first, and what no process does. */
function holders() {
	const mb = (file, key) => {
		try {
			return Number(new RegExp(`^${key} (\\d+)`, 'm').exec(readFileSync(file, 'utf8'))[1]) / MB;
		} catch {
			return 0;
		}
	};
	const root = '/sys/fs/cgroup';
	const groups = sh(`cd ${root} && find . -mindepth 1 -name memory.stat -path '*.s*'`)
		.split('\n')
		.map((f) => f.slice(2, -'/memory.stat'.length))
		// the innermost ones: a slice would count what is in it again
		.filter((g) => /\.(service|scope)$/.test(g))
		.map((g) => [
			g
				.split('/')
				.at(-1)
				.replace(/\.service$/, '')
				.slice(0, 24),
			mb(`${root}/${g}/memory.stat`, 'anon')
		])
		.filter(([, v]) => v >= 1)
		.sort((x, y) => y[1] - x[1])
		.map(([g, v]) => `${g} ${Math.round(v)}`);
	const all = `${root}/memory.stat`;
	const rest = ['shmem', 'slab_unreclaimable', 'pagetables', 'kernel', 'percpu', 'sock'];
	return [...groups, ...rest.map((k) => `${k} ${Math.round(mb(all, k))}`)].join(', ');
}
/**
 * Memory after a long rest. Docker and Node give back what they let go of minutes later: right after
 * a round 400 MB were held where five minutes later it was 330, as after the first rounds.
 */
async function afterRest() {
	await sleep(REST_S * 1000);
	let least = Infinity;
	const units = {};
	for (let i = 0; i < 20; i++) {
		await sleep(500);
		least = Math.min(least, heldNow());
		for (const [unit, mb] of Object.entries(unitsNow()))
			units[unit] = Math.min(units[unit] ?? Infinity, mb);
	}
	const memoryMb = Math.round(least / MB);
	console.log(`     after a rest: ${memoryMb} MB (${holders()})`);
	return { memoryMb, units };
}
/** The programs of this system, by what they are, not by their number. */
function programs() {
	const seen = {};
	for (const line of sh('ps -eo args --no-headers').split('\n')) {
		if (/memory\.mjs|^ps |^\/bin\/sh -c ps/.test(line)) continue;
		const name = line
			.replace(/[0-9a-f]{12,}/g, '#')
			.replace(/\d+/g, 'N')
			.trim()
			.slice(0, 70);
		seen[name] = (seen[name] ?? 0) + 1;
	}
	return seen;
}
/** Which programs there are more of than before. */
const added = (before, now) =>
	Object.entries(now)
		.filter(([name, n]) => n > (before[name] ?? 0))
		.map(([name, n]) => `${name} +${n - (before[name] ?? 0)}`);

/** What our own Node programs really hold: live objects tell a leak from what V8 keeps for itself. */
async function liveHeaps() {
	const pids = {
		panel: sh('systemctl show -P MainPID atc-panel'),
		agent: sh('systemctl show -P MainPID atc-agent')
	};
	const out = {};
	for (const [name, pid] of Object.entries(pids)) {
		out[name] = await nodeHeap(Number(pid));
		const text = Object.entries(out[name]).map(([k, v]) => `${k} ${v}`);
		console.log(`     ${name} after a collection: ${text.join(', ')} MB`);
	}
	return out;
}

/** What is held once a round is over and its work has settled. */
async function atRest() {
	let least = Infinity;
	for (let i = 0; i < 16; i++) {
		await sleep(500);
		if (i >= 4) least = Math.min(least, heldNow());
	}
	const wal = '/var/lib/atc-server/panel.db-wal';
	return {
		memoryMb: least / MB,
		processes: Number(cgroup('pids.current')),
		panelFiles: files('atc-panel'),
		agentFiles: files('atc-agent'),
		walMb: existsSync(wal) ? statSync(wal).size / MB : 0
	};
}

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

/**
 * The same source as the next release: what an update builds on the server. `built`: as it comes from
 * GitHub, with its packages and its build (here those of the release that runs).
 */
function nextRelease(dir, built) {
	sh(`rm -rf ${dir} && cp -a ${built ? '/opt/atc-server/current/.' : '/src'} ${dir}`);
	const was = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).version;
	const [major, minor, patch] = was.split('.').map((n) => parseInt(n, 10));
	const next = `${major}.${minor}.${patch + 1}`;
	// (the lock file names the version twice, at its top)
	for (const [file, times] of [
		['package.json', 1],
		['package-lock.json', 2]
	]) {
		let left = times;
		const text = readFileSync(`${dir}/${file}`, 'utf8').replace(
			new RegExp(`"version": "${was.replaceAll('.', '\\.')}"`, 'g'),
			(found) => (left-- > 0 ? `"version": "${next}"` : found)
		);
		writeFileSync(`${dir}/${file}`, text);
	}
	if (built) {
		// the build says its version itself
		sh(`grep -rlF '${was}' ${dir}/build ${dir}/build-agent | xargs sed -i 's/${was}/${next}/g'`);
		const { version, arch } = process;
		writeFileSync(`${dir}/.prebuilt`, `${next} ${version} ${arch}\n`);
	}
	return next;
}

/** An update to the next version of the same source, started as the agent starts it. */
async function updated(id, built = false) {
	await until(() => page('/').then((p) => p.username), 'the panel does not answer', 180_000);
	await shows('hosted.test', 'hosted', '/', 180_000);
	const runs = () =>
		JSON.parse(readFileSync('/opt/atc-server/current/package.json', 'utf8')).version;
	const was = runs();
	const next = nextRelease('/root/os-update', built);
	const kills = event('oom_kill');
	const reached = event('max');
	const were = restarts();
	const busy = visitor();
	let most = 0;
	const watch = setInterval(() => (most = Math.max(most, heldNow())), 100);
	const started = Date.now();
	let app;
	try {
		// the runner of the release that runs, in a unit of its own
		sh(`cp /opt/atc-server/current/install/update.sh /run/atc-server/update-${id}.sh`);
		await promisify(execFile)(
			'systemd-run',
			[
				...['--unit', `atc-update-${id}`, '--collect', '--property=KillMode=process'],
				...['--quiet', '--wait', '/bin/bash', `/run/atc-server/update-${id}.sh`],
				...['--id', id, '--from', '/root/os-update']
			],
			{ timeout: 45 * 60_000 }
		).catch(() => null);
	} finally {
		clearInterval(watch);
		app = await busy();
	}
	const minutes = ((Date.now() - started) / 60_000).toFixed(1);
	const state = JSON.parse(readFileSync(`/run/atc-server/update-${id}.json`, 'utf8'));
	const log = sh(`tail -n 12 /var/log/atc-server/update-${id}.log || true`);
	const note = `limit ${Math.round(Number(cgroup('memory.max')) / MB)} MB, at most ${Math.round(most / MB)} MB that cannot be taken back, the limit reached ${event('max') - reached} times; ${minutes} min; ${app.n} visits, p95 ${Math.round(app.p95)} ms`;
	await until(() => page('/').then((p) => p.username), 'the panel does not answer', 180_000);
	// whatever became of the update: nothing that runs was restarted, the application went on
	must(restarts() === were, `${were} → ${restarts()}; ${note}`);
	must(app.failed === 0, `the application did not answer ${app.failed} times; ${note}`);
	must(app.p95 < APP_P95_MS, `the application was held up; ${note}`);
	return { state, log, note, was, next, runs: runs(), killed: event('oom_kill') - kills };
}

// with no swap the build does not fit (about 700 MB beside what runs): the installer must say so
// before it begins, or the kernel end the build and nothing else; the release that runs must stay
const tight = {
	'an update that does not fit in 1 GB harms nothing': async () => {
		const u = await updated('ostight');
		must(u.state.status === 'failed', `ended as ${u.state.status}; ${u.note}\n${u.log}`);
		must(u.runs === u.was, `${u.runs} runs, not ${u.was}`);
		must(
			/güncelleme başlatılmadı: \d+ MB bellek boş|derleme bellek yetmediği için sonlandırıldı/.test(
				u.log
			),
			`not said why:\n${u.log}`
		);
		return `${u.killed} of the build ended by the kernel; ${u.note}`;
	},
	// what servers get since releases come built: no room for a build is needed
	'an update to a release that came built, in 1 GB without swap': async () => {
		const u = await updated('osbuilt', true);
		must(u.state.status === 'done', `the update ended as ${u.state.status}; ${u.note}\n${u.log}`);
		must(u.runs === u.next, `${u.runs} runs, not ${u.next}`);
		must(u.killed === 0, `the kernel ended something; ${u.note}`);
		return u.note;
	}
};

// with the swap the installer adds on a server (a container cannot add its own: memory.sh gives it)
const update = {
	'an update in 1 GB with swap for the build': async () => {
		const u = await updated('osmem');
		must(u.state.status === 'done', `the update ended as ${u.state.status}; ${u.note}\n${u.log}`);
		must(u.runs === u.next, `${u.runs} runs, not ${u.next}`);
		must(u.killed === 0, `the kernel ended something; ${u.note}`);
		return u.note;
	}
};

await run({ load, tight, update }[process.argv[2]] ?? before);
