// Starts the panel or the agent again when one of them hangs. systemd starts a process again that
// ended (Restart=always); one that is still there but answers nothing (a call that waits for a dead
// disk, a loop without end) it leaves alone, and on a server nobody looks at, management, backups
// and scheduled work stood still until somebody came.
//
// Run every minute by atc-watchdog.timer, as a process of its own so that it depends on neither of
// the two. Each is asked something small; after MISSES minutes in a row without an answer its main
// process is ended, and systemd starts the unit again. Only a question that was taken and then not
// answered counts: a process that does not listen yet is starting (the panel moves its database
// before it listens, which may take long), and one that is not running was stopped by somebody.
// Node's own modules only: this file runs as it is, from the release folder.
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createConnection } from 'node:net';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Minutes in a row without an answer before the process is ended. */
export const MISSES = 3;
/** How long an answer may take; the panel answers in milliseconds, also under load. */
export const ANSWER_MS = 10_000;
/** A unit that started less than this ago is left alone: it may still be coming up. */
export const SETTLE_SEC = 120;

/**
 * 'answered', 'silent' (listens, no answer in time) or 'closed' (not listening, refused, gone).
 * @typedef {'answered' | 'silent' | 'closed'} Answer
 * @typedef {{ active: boolean, uptimeSec: number }} UnitLook
 * @typedef {{ unit: string, ask: () => Promise<Answer> }} Target
 * @typedef {{
 *   stateFile: string,
 *   lastFile: string,
 *   settleSec?: number,
 *   unitLook?: (unit: string) => Promise<UnitLook>,
 *   kill?: (unit: string) => Promise<{ ok: boolean }>,
 * }} RoundOptions
 */

/**
 * What a connection that failed says. The queue of a listening socket is full when its process
 * accepts nothing any more (EAGAIN on a Unix socket, no answer at all over TCP): that is the hang
 * under traffic, and it was taken for "not listening".
 * @param {NodeJS.ErrnoException} err
 * @returns {Answer}
 */
const failed = (err) => (err.code === 'EAGAIN' || err.code === 'ETIMEDOUT' ? 'silent' : 'closed');

/**
 * @param {string} socketPath
 * @returns {Promise<Answer>}
 */
export function askAgent(socketPath, ms = ANSWER_MS) {
	return new Promise((resolve) => {
		/** @param {Answer} result */
		const done = (result) => {
			clearTimeout(timer);
			sock.destroy();
			resolve(result);
		};
		const sock = createConnection(socketPath);
		const timer = setTimeout(() => done('silent'), ms);
		sock.once('connect', () => {
			sock.write(`${JSON.stringify({ id: 'watchdog', op: 'agent.ping', params: {} })}\n`);
		});
		// any line is an answer: it is the event loop that is asked, not the op
		sock.once('data', () => done('answered'));
		sock.once('error', (err) => done(failed(err)));
		sock.once('close', () => done('closed'));
	});
}

/**
 * The same for the panel: any HTTP answer of its health address counts, whatever it says.
 * @param {number | string} at its port, or the path of its socket
 * @returns {Promise<Answer>}
 */
export function askPanel(at, ms = ANSWER_MS) {
	return new Promise((resolve) => {
		let taken = false;
		/** @param {Answer} result */
		const done = (result) => {
			clearTimeout(timer);
			req.destroy();
			resolve(result);
		};
		const req = http.get(
			{
				...(typeof at === 'string' ? { socketPath: at } : { host: '127.0.0.1', port: at }),
				path: '/api/health',
				agent: false,
				headers: { host: '127.0.0.1', connection: 'close' }
			},
			(res) => {
				res.resume();
				done('answered');
			}
		);
		const timer = setTimeout(() => done('silent'), ms);
		req.once('socket', (socket) => {
			if (socket.connecting) socket.once('connect', () => (taken = true));
			else taken = true;
		});
		req.once('error', (err) => done(taken ? 'silent' : failed(err)));
	});
}

/**
 * What to do with one unit after one look. `state`: how often in a row it was silent before.
 * A unit that is not running, that only just started or that does not listen is no miss, and what
 * was counted before is forgotten: only minutes in a row make a hang.
 * @param {number} misses
 * @param {UnitLook & { answer: Answer }} look
 * @returns {{ misses: number, restart: boolean }}
 */
export function decide(misses, look, settleSec = SETTLE_SEC) {
	if (!look.active || look.uptimeSec < settleSec || look.answer !== 'silent')
		return { misses: 0, restart: false };
	const now = misses + 1;
	return now >= MISSES ? { misses: 0, restart: true } : { misses: now, restart: false };
}

/** @type {(cmd: string, args: string[]) => Promise<{ ok: boolean, stdout: string }>} */
const run = (cmd, args) =>
	new Promise((resolve) =>
		execFile(
			cmd,
			args,
			{ timeout: 30_000, env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C' } },
			(err, stdout) => resolve({ ok: !err, stdout: String(stdout ?? '') })
		)
	);

/**
 * Whether the unit runs, and for how long.
 * @param {string} unit
 * @param {typeof run} ask
 * @returns {Promise<UnitLook>}
 */
export async function unitLook(unit, ask = run) {
	const shown = await ask('systemctl', [
		'show',
		'-p',
		'ActiveState,SubState,ActiveEnterTimestampMonotonic',
		'--',
		unit
	]);
	/** @param {string} name */
	const field = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(shown.stdout)?.[1] ?? '';
	const active = field('ActiveState') === 'active' && field('SubState') === 'running';
	const since = Number(field('ActiveEnterTimestampMonotonic')) / 1e6;
	// the clock systemd stamps with: in a container `/proc/uptime` can be the container's own, and a
	// unit then counted as just started for as long as the machine had run before it
	const up = Number(process.hrtime.bigint()) / 1e9;
	return { active, uptimeSec: active && since > 0 ? Math.max(0, up - since) : 0 };
}

/** @type {(file: string) => Promise<Record<string, unknown>>} */
const readJson = async (file) => {
	try {
		const value = JSON.parse(await readFile(file, 'utf8'));
		return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
	} catch {
		return {};
	}
};
/** @type {(file: string, value: Record<string, unknown>) => Promise<void>} */
const writeJson = async (file, value) => {
	await mkdir(dirname(file), { recursive: true, mode: 0o755 });
	await writeFile(file, JSON.stringify(value), { mode: 0o644 });
};

/**
 * One round over the given units. `stateFile` holds the counts between the rounds, `lastFile` when
 * each unit was last ended from here (the agent reads it to name the reason of a restart).
 * @param {Target[]} targets
 * @param {RoundOptions} o
 * @returns {Promise<string[]>} the units that were ended
 */
export async function round(targets, o) {
	const state = await readJson(o.stateFile);
	/** @type {Record<string, number>} */
	const next = {};
	/** @type {string[]} */
	const ended = [];
	for (const t of targets) {
		const look = await (o.unitLook ?? unitLook)(t.unit);
		// asked only where the answer would count
		const settle = o.settleSec ?? SETTLE_SEC;
		const answer = look.active && look.uptimeSec >= settle ? await t.ask() : 'closed';
		const d = decide(Number(state[t.unit]) || 0, { ...look, answer }, settle);
		if (d.misses > 0) next[t.unit] = d.misses;
		if (!d.restart) continue;
		// its main process only: what the agent started (terminals, builds) is not what hangs, and
		// SIGKILL because a process that answers nothing does not handle SIGTERM either
		const kill = await (
			o.kill ??
			((/** @type {string} */ unit) =>
				run('systemctl', ['kill', '--kill-who=main', '--signal=SIGKILL', '--', unit]))
		)(t.unit);
		ended.push(t.unit);
		console.log(
			`${t.unit} did not answer for ${MISSES} minutes: its process was ended${kill.ok ? '' : ' (the signal could not be sent)'}, systemd starts it again`
		);
	}
	await writeJson(o.stateFile, next);
	if (ended.length > 0) {
		const last = await readJson(o.lastFile);
		for (const unit of ended) last[unit] = new Date().toISOString();
		await writeJson(o.lastFile, last);
	}
	return ended;
}

export const STATE_FILE = '/run/atc-watchdog/misses.json';
export const LAST_FILE = '/run/atc-watchdog/last.json';

async function main() {
	const env = process.env;
	const panelEnv = await readFile(env.ATC_PANEL_ENV ?? '/etc/atc-server/panel.env', 'utf8').catch(
		() => ''
	);
	const port = Number(/^PORT=(\d+)$/m.exec(panelEnv)?.[1] ?? 3900);
	// its own socket when the running release has one (server/listen.mjs)
	const own = env.ATC_PANEL_SOCKET ?? '/run/atc-panel/panel.sock';
	const socket = env.ATC_AGENT_SOCKET ?? '/run/atc-server/agent.sock';
	await round(
		[
			{ unit: env.ATC_AGENT_UNIT ?? 'atc-agent.service', ask: () => askAgent(socket) },
			{
				unit: env.ATC_PANEL_UNIT ?? 'atc-panel.service',
				ask: () => askPanel(existsSync(own) ? own : port)
			}
		],
		{
			stateFile: env.ATC_WATCHDOG_STATE ?? STATE_FILE,
			lastFile: env.ATC_WATCHDOG_LAST ?? LAST_FILE
		}
	);
}

// the unit starts it through the link `current`, and Node names a module by where it really is:
// compared as given the two never matched, and no round was ever made
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
	await main();
