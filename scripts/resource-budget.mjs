// Measures what the panel and the agent take from the server they manage, on an installed system:
// memory (the services' cgroups: their own memory, children included, and the main process RSS),
// CPU over a quiet window (the minute tasks included) and the database size. Compares the result with
// scripts/resource-budget.json and fails naming each item over its limit.
//   node scripts/resource-budget.mjs [--seconds 120] [--json]
// Needs root (cgroup files, the database file) and a running installation. A service started less
// than a minute ago is waited for first: its start-up is not idle.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settleWait } from './lib/settle.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const limits = JSON.parse(readFileSync(join(here, 'resource-budget.json'), 'utf8'));
const arg = (name, fallback) => {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : fallback;
};
const seconds = Number(arg('--seconds', '120'));
const UNITS = { panel: 'atc-panel', agent: 'atc-agent' };
/**
 * What the product installs beside its own two services. Measured and shown, with no limit: how
 * much they take depends on what the server hosts, but a server with nothing on it pays for them
 * too, and the figures used to leave them out (audit 2026-12-23).
 */
const OTHERS = ['pm2-root', 'caddy'];
const tryRead = (fn) => {
	try {
		const n = fn();
		return Number.isFinite(n) ? n : null;
	} catch {
		return null;
	}
};
const MB = 1024 * 1024;

const cgroup = (unit) => `/sys/fs/cgroup/system.slice/${unit}.service`;
const read = (path) => readFileSync(path, 'utf8');
const field = (text, key) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(text)?.[1] ?? NaN);
const mainPid = (unit) =>
	Number(
		read(`${cgroup(unit)}/cgroup.procs`)
			.trim()
			.split('\n')[0]
	);
const rss = (pid) =>
	field(read(`/proc/${pid}/status`).replace(/:\s+/g, ' ').replace(/ kB/g, ''), 'VmRSS') * 1024;
const cpuUsec = (unit) => field(read(`${cgroup(unit)}/cpu.stat`), 'usage_usec');
const anon = (unit) => field(read(`${cgroup(unit)}/memory.stat`), 'anon');

function dbBytes() {
	const env = read('/etc/atc-server/panel.env');
	const path = /^DATABASE_URL=(.+)$/m.exec(env)?.[1]?.trim() ?? '/var/lib/atc-server/panel.db';
	return ['', '-wal'].reduce((n, s) => {
		try {
			return n + statSync(path + s).size;
		} catch {
			return n;
		}
	}, 0);
}

/** Seconds since the unit became active. */
const age = (unit) => {
	const since = Number(
		execFileSync('systemctl', ['show', '-p', 'ActiveEnterTimestampMonotonic', '--value', unit], {
			encoding: 'utf8'
		}).trim()
	);
	return Number(read('/proc/uptime').split(' ')[0]) - since / 1e6;
};
const wait = settleWait(Object.values(UNITS).map(age));
if (wait > 0) {
	// stderr: `--json` keeps stdout for the result
	console.error(`waiting ${wait} s for the services to settle after their start`);
	await new Promise((r) => setTimeout(r, wait * 1000));
}

const start = Object.fromEntries(Object.entries(UNITS).map(([k, u]) => [k, cpuUsec(u)]));
const otherStart = Object.fromEntries(OTHERS.map((u) => [u, tryRead(() => cpuUsec(u))]));
const peak = { panel: 0, agent: 0 };
// Commands the agent started: an idle agent that starts one every few seconds (a status asked by
// spawning, a watcher that restarts) shows here and in no unit's memory. The agent counts them
// itself (`agent.ping`); the server's own count would be that of everything it hosts.
const AGENT_SOCKET = process.env.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const agentSpawned = () =>
	new Promise((done) => {
		const sock = createConnection(AGENT_SOCKET);
		let buf = '';
		const end = (v) => {
			clearTimeout(timer);
			sock.destroy();
			done(v);
		};
		const timer = setTimeout(() => end(null), 5000);
		sock.on('error', () => end(null));
		sock.on('data', (d) => {
			buf += d;
			if (!buf.includes('\n')) return;
			try {
				end(JSON.parse(buf.split('\n')[0])?.result?.spawned ?? null);
			} catch {
				end(null);
			}
		});
		sock.on('connect', () =>
			sock.write(JSON.stringify({ id: 'budget', op: 'agent.ping', params: {} }) + '\n')
		);
	});
const spawnedStart = await agentSpawned();
const t0 = Date.now();
while (Date.now() - t0 < seconds * 1000) {
	for (const [k, u] of Object.entries(UNITS)) peak[k] = Math.max(peak[k], anon(u));
	await new Promise((r) => setTimeout(r, 2000));
}
const elapsed = (Date.now() - t0) * 1000;
const result = {};
for (const [k, u] of Object.entries(UNITS))
	result[k] = {
		memoryMb: Math.round((peak[k] / MB) * 10) / 10,
		rssMb: Math.round((rss(mainPid(u)) / MB) * 10) / 10,
		cpuPercent: Math.round(((cpuUsec(u) - start[k]) / elapsed) * 1000) / 10
	};
result.databaseMb = Math.round((dbBytes() / MB) * 10) / 10;
// an agent from before the count says nothing: left out, never zero
const spawnedEnd = await agentSpawned();
if (spawnedStart !== null && spawnedEnd !== null)
	result.agent.spawnsPerMinute =
		Math.round(((spawnedEnd - spawnedStart) / (elapsed / 6e7)) * 10) / 10;
// a unit that is not running (no Docker, no apps) has no cgroup: left out
result.others = {};
for (const u of OTHERS) {
	const [memory, cpu] = [tryRead(() => anon(u)), tryRead(() => cpuUsec(u))];
	if (memory === null || cpu === null || otherStart[u] === null) continue;
	result.others[u] = {
		memoryMb: Math.round((memory / MB) * 10) / 10,
		cpuPercent: Math.round(((cpu - otherStart[u]) / elapsed) * 1000) / 10
	};
}

const over = [];
for (const k of Object.keys(UNITS))
	for (const [m, limit] of Object.entries(limits[k]))
		if (result[k][m] > limit) over.push(`${k}.${m} ${result[k][m]} > ${limit}`);
if (result.databaseMb > limits.databaseMb)
	over.push(`databaseMb ${result.databaseMb} > ${limits.databaseMb}`);

// the overages go with the numbers: a comparison tells over a budget from a run that broke off
if (process.argv.includes('--json')) console.log(JSON.stringify({ ...result, over }));
else {
	for (const k of Object.keys(UNITS))
		console.log(
			`${k.padEnd(6)} memory ${result[k].memoryMb} MB (rss ${result[k].rssMb} MB)  cpu ${result[k].cpuPercent}% over ${seconds} s`
		);
	for (const [u, r] of Object.entries(result.others))
		console.log(`also   ${u}: memory ${r.memoryMb} MB  cpu ${r.cpuPercent}% (no limit)`);
	console.log(`db     ${result.databaseMb} MB`);
	if (result.agent.spawnsPerMinute !== undefined)
		console.log(`agent  starts ${result.agent.spawnsPerMinute} commands a minute`);
}
if (over.length) {
	console.error(`over budget: ${over.join('; ')}`);
	process.exit(1);
}
console.log('BUDGET: ok');
