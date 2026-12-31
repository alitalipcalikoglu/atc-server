// What the 1 GB test looks at: the memory held, the programs, the answers of the application.
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { PROXY_HEADER, proxyToken } from '../../../server/client-address.mjs';
import { nodeHeap } from '../node-heap.mjs';
import { anonOf, held } from '../../lib/held-memory.mjs';
import { must, sh } from '../kit.mjs';
import { ORIGIN, visit } from '../panel.mjs';

export const APP_P95_MS = 1000;
export const SIGN_INS = 12;
export const REST_S = 240;
export const UNITS = ['atc-agent', 'atc-panel', 'pm2-root', 'caddy', 'docker'];
export const MB = 1024 * 1024;

export const cgroup = (file) => readFileSync(`/sys/fs/cgroup/${file}`, 'utf8').trim();
export const event = (name) =>
	Number(new RegExp(`^${name} (\\d+)`, 'm').exec(cgroup('memory.events'))[1]);
export const restarts = () =>
	UNITS.map((u) => `${u}:${sh(`systemctl show -P NRestarts ${u}`)}`).join(' ');

/** The application's answers, ten a second, until stopped. */
export function visitor() {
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

export const env = readFileSync('/etc/atc-server/panel.env', 'utf8');
export const vouch = proxyToken(/^APP_KEY=["']?([^"'\s]+)/m.exec(env)[1]);
export const Database = createRequire('/opt/atc-server/current/')('better-sqlite3');
export const db = new Database('/var/lib/atc-server/panel.db', { readonly: true });
export const attempts = () => db.prepare('select count(*) from login_attempt').pluck().get();
export let visitors = 0;
/**
 * Sign-ins of strangers: without the administrator's cookie (with it the panel sends the request on
 * and no password is checked), each from an address and with a name of its own, or the limits would
 * stop them. A name that is no account costs the same hash as one that is.
 */
export async function signIns() {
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
export function heldNow() {
	// not the test's own share: no server runs it
	const mine = /^RssAnon:\s+(\d+)/m.exec(readFileSync('/proc/self/status', 'utf8'));
	return held(cgroup('memory.stat')) - Number(mine[1]) * 1024;
}
/** The memory of its own each service holds now, in MB; one that is not running is left out. */
export function unitsNow() {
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
export const files = (unit) =>
	readdirSync(`/proc/${sh(`systemctl show -P MainPID ${unit}`)}/fd`).length;
/** What each group of the system holds itself, the biggest first, and what no process does. */
export function holders() {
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
export async function afterRest() {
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
export function programs() {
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
export const added = (before, now) =>
	Object.entries(now)
		.filter(([name, n]) => n > (before[name] ?? 0))
		.map(([name, n]) => `${name} +${n - (before[name] ?? 0)}`);

/** What our own Node programs really hold: live objects tell a leak from what V8 keeps for itself. */
export async function liveHeaps() {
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
export async function atRest() {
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
