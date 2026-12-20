// Runs a Node app in several processes that share its port, as the app's own account.
// pm2's cluster mode starts every worker as root and changes the account only after Node has read the
// app's options and variables; here pm2 starts this file as the account and no step runs as root.
//   cluster-runner.mjs <script> [args…]
// ATC_CLUSTER_INSTANCES, ATC_CLUSTER_NODE_ARGS (JSON), ATC_CLUSTER_MAX_BYTES come from the agent.
// SIGHUP replaces the workers one after another, each only when its successor is ready.
import cluster from 'node:cluster';
import { readFileSync } from 'node:fs';

const { ATC_CLUSTER_INSTANCES, ATC_CLUSTER_NODE_ARGS, ATC_CLUSTER_MAX_BYTES } = process.env;
for (const k of Object.keys(process.env)) if (k.startsWith('ATC_CLUSTER_')) delete process.env[k];
const instances = Math.max(1, Number(ATC_CLUSTER_INSTANCES) || 1);
const maxBytes = Number(ATC_CLUSTER_MAX_BYTES) || 0;
const [exec, ...args] = process.argv.slice(2);

/** A worker counts as ready when it listens, or after this long (an app without a port never does). */
const READY_MS = 10_000;
const RETRY_MS = 2000;
const DRAIN_MS = 5000;
const STOP_MS = 30_000;

cluster.setupPrimary({ exec, args, execArgv: JSON.parse(ATC_CLUSTER_NODE_ARGS || '[]') });

/** slot number -> the worker that serves it; a worker in no slot is on its way out (or in) */
const slots = new Map();
const ready = new Set();
let stopping = false;

const alive = () => Object.keys(cluster.workers).length;

function stop(signal) {
	stopping = true;
	if (alive() === 0) process.exit(0);
	for (const w of Object.values(cluster.workers)) w?.process.kill(signal);
}

/** Starts a worker for a slot; resolves with whether it became ready. */
function launch(slot) {
	const worker = cluster.fork({ NODE_APP_INSTANCE: String(slot) });
	const up = new Promise((done) => {
		const ok = () => {
			ready.add(worker);
			done(true);
		};
		const timer = setTimeout(ok, READY_MS);
		worker.once('listening', ok);
		worker.once('exit', () => {
			clearTimeout(timer);
			done(false);
		});
	});
	worker.on('error', (e) => console.error(`instance ${slot}: ${e.message}`));
	worker.once('exit', (code, signal) => {
		const wasReady = ready.delete(worker);
		if (stopping) {
			if (alive() === 0) process.exit(0);
			return;
		}
		if (slots.get(slot) !== worker) return;
		console.error(`instance ${slot} ended (${signal ?? code})`);
		slots.delete(slot);
		// nobody serves any more: pm2 counts this end, reports it and starts the app again
		if (ready.size === 0) process.exit(code ?? 1);
		setTimeout(() => stopping || slots.has(slot) || fill(slot), wasReady ? 0 : RETRY_MS);
	});
	return { worker, up };
}

const fill = (slot) => slots.set(slot, launch(slot).worker);

/** Puts a new worker in the slot; the old one goes on when the new one does not come up. */
async function replace(slot) {
	const old = slots.get(slot);
	const { worker, up } = launch(slot);
	if (!(await up)) {
		console.error(`instance ${slot} not replaced: the new one ended`);
		return false;
	}
	// the old one ended meanwhile and its successor was started: one of the two is enough
	const now = slots.get(slot);
	slots.set(slot, worker);
	for (const w of new Set([old, now])) if (w && !w.isDead()) await retire(w);
	return true;
}

/** No new connections, time for the answers under way, then the end pm2 would give it. */
async function retire(worker) {
	ready.delete(worker);
	if (worker.isConnected()) {
		const closed = new Promise((done) => worker.once('disconnect', done));
		worker.disconnect();
		await Promise.race([closed, new Promise((done) => setTimeout(done, DRAIN_MS))]);
	}
	if (worker.isDead()) return;
	worker.process.kill('SIGINT');
	setTimeout(() => worker.isDead() || worker.process.kill('SIGKILL'), STOP_MS).unref();
}

let turn = Promise.resolve();
const inTurn = (work) =>
	(turn = turn
		.then(() => (stopping ? undefined : work()))
		.catch((e) => console.error(`instances not replaced: ${e.message}`)));

process.on('SIGHUP', () =>
	inTurn(async () => {
		for (let slot = 0; slot < instances; slot++) if (!(await replace(slot))) return;
	})
);
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

const rssOf = (pid) => {
	try {
		return Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]) * 1024;
	} catch {
		return 0;
	}
};
if (maxBytes > 0)
	setInterval(() => {
		for (const [slot, w] of slots) {
			if (!(rssOf(w.process.pid) > maxBytes)) continue;
			void inTurn(() => {
				if (slots.get(slot) !== w) return;
				console.error(`instance ${slot} is over its memory limit and is replaced`);
				return replace(slot);
			});
		}
	}, 30_000).unref();

for (let slot = 0; slot < instances; slot++) fill(slot);
