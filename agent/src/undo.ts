// Changes on trial (src/lib/shared/undo.ts): the state from before a change is written down, a
// timer of systemd is set, and unless somebody keeps the change in time the earlier state is put
// back. The timer runs this program a second time (`--undo <area>`), so it needs no agent that is
// up: one that crashed, hangs or is being updated does not leave the server shut. After a restart
// of the server the timer is gone and the agent, as it starts, does what is due or sets it again.
import { youngerThan } from '../../src/lib/shared/age.ts';
import { errMessage } from '../../src/lib/shared/error-message.ts';
import { writeDurable } from './os/system-file.ts';
import { mkdir, readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { exec } from './exec.ts';
import { log } from './log.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import {
	UNDO_AREAS,
	UNDO_MINUTES,
	type UndoArea,
	type UndoDone,
	type Undone,
	type UndoWaiting
} from '../../src/lib/shared/undo.ts';

const dir = (): string => process.env.ATC_UNDO_DIR ?? '/var/lib/atc-server/undo';
/** Tests and scripts/os-test wait seconds, not minutes. */
const wait = (area: UndoArea): number =>
	(Number(process.env.ATC_UNDO_SECONDS) || UNDO_MINUTES[area] * 60) * 1000;

type Waiting = UndoWaiting & { area: UndoArea; restore: unknown };
/** `told`: the panel has announced it; the pages of the area go on showing it for a day. */
type Done = UndoDone & { told?: boolean };
const SHOWN_MS = 24 * 3600_000;
/** One that took a record and did not finish in this time is taken to have ended on the way. */
const TAKEN_MS = 3 * 60_000;
/** `waiting`: the change on trial. `undoing`: taken by whoever puts it back. `done`: the outcome. */
const file = (area: UndoArea, kind: 'waiting' | 'undoing' | 'done'): string =>
	`${dir()}/${area}.${kind}.json`;

async function read<T>(path: string): Promise<T | null> {
	try {
		return JSON.parse(await readFile(path, 'utf8')) as T;
	} catch {
		// not there, or cut off while it was written: it names nothing
		return null;
	}
}
async function write(path: string, value: unknown): Promise<void> {
	await mkdir(dir(), { recursive: true, mode: 0o700 });
	// the state from before may hold what only root reads (the rules of the firewall)
	await writeDurable(path, JSON.stringify(value), { mode: 0o600 });
}

/** What went with the change, if the area can name it. */
type Lost = Pick<UndoDone, 'gone'> | void;
/** How the earlier state of an area is put back; each area says so where its changes are made. */
const restorers = new Map<UndoArea, (restore: unknown) => Promise<Lost>>();
/** What is left to do once the administrator keeps the change (`onKept`). */
const finishers = new Map<UndoArea, (restore: unknown) => Promise<void>>();
type Of<R, T = void> = (state: R) => Promise<T>;
export function onUndo<R>(area: UndoArea, restore: Of<R, Lost>, onKept?: Of<R>): void {
	restorers.set(area, restore as Of<unknown, Lost>);
	if (onKept) finishers.set(area, onKept as Of<unknown>);
}

export type UndoTimers = {
	/** Runs `--undo <area>` once, that many seconds from now, in place of what was set before. */
	start(area: UndoArea, seconds: number): Promise<void>;
	stop(area: UndoArea): Promise<void>;
};
const unit = (area: UndoArea): string => `atc-undo-${area}`;
/**
 * The process of the timer gets what the agent itself was started with: a unit of systemd begins
 * with next to nothing. Names only; nothing the agent is given this way is a secret.
 */
const passedOn = (): string[] =>
	Object.entries(process.env)
		.filter(([name]) => /^(ATC_[A-Z0-9_]+|LOG_LEVEL|PATH|LANG)$/.test(name))
		.map(([name, value]) => `--setenv=${name}=${value ?? ''}`);
const systemd: UndoTimers = {
	async start(area, seconds) {
		await systemd.stop(area);
		await exec(
			'systemd-run',
			[
				`--unit=${unit(area)}`,
				`--on-active=${Math.max(1, Math.ceil(seconds))}`,
				'--timer-property=AccuracySec=1s',
				'--collect',
				'--quiet',
				...passedOn(),
				`--description=ATC Server: the earlier ${area} settings come back unless the change is kept`,
				'--',
				process.execPath,
				...process.execArgv,
				resolve(process.argv[1] ?? ''),
				'--undo',
				area
			],
			{ timeoutMs: 30_000 }
		);
	},
	async stop(area) {
		// the timer alone: the service it starts may be the very process that is asking
		await exec('systemctl', ['stop', `${unit(area)}.timer`], {
			timeoutMs: 30_000,
			okCodes: [0, 5]
		}).catch(() => undefined);
		await exec('systemctl', ['reset-failed', `${unit(area)}.timer`, `${unit(area)}.service`], {
			timeoutMs: 30_000,
			okCodes: [0, 1, 5]
		}).catch(() => undefined);
	}
};
let timers: UndoTimers = systemd;
/** Tests: timers of their own; null puts systemd's back. */
export const setUndoTimers = (own: UndoTimers | null): void => void (timers = own ?? systemd);

/** The agent's own clock for the same moment, should systemd's timer not have been set. */
const own = new Map<UndoArea, NodeJS.Timeout>();
const OWN_LATER_MS = 15_000;
function forget(area: UndoArea): void {
	clearTimeout(own.get(area));
	own.delete(area);
}
async function setTimers(record: Waiting): Promise<void> {
	const left = Math.max(0, Date.parse(record.deadline) - Date.now());
	forget(record.area);
	own.set(record.area, setTimeout(() => void undo(record.area, true), left + OWN_LATER_MS).unref());
	await timers.start(record.area, left / 1000).catch((err: unknown) =>
		// the agent's own clock still runs; it only does not outlive the agent
		log.error({ err, area: record.area }, 'the timer that undoes an unkept change was not set')
	);
}

/** Whoever took the record may still be at it; not one dated ahead by a clock that was wrong. */
const atWork = (taken: { mtimeMs: number }): boolean =>
	youngerThan(Math.floor(taken.mtimeMs), TAKEN_MS);

/**
 * Puts a change on trial BEFORE it is made. `restore` is the state from before it, as the area's
 * `onUndo` takes it. When an earlier change still waits, its state stays the one to go back to: the
 * last state somebody kept. `cancel` is for a change that was not made after all.
 */
export async function arm(
	area: UndoArea,
	restore: unknown
): Promise<{ deadline: string; cancel(): Promise<void> }> {
	// a change made while the earlier settings are on their way back would be lost in them, and the
	// state "from before it" would be half of each
	const taken = await stat(file(area, 'undoing')).catch(() => null);
	if (taken && atWork(taken))
		throw new AgentError('busy', `the earlier ${area} settings are being put back`, {
			reason: 'undoing'
		});
	// an undo that was cut left the settings half of each: the state it was putting back stays the
	// one to go back to, and its record must not come over this change later
	const had = (await read<Waiting>(file(area, 'waiting'))) ?? (await cutShort(area));
	const now = Date.now();
	const record: Waiting = {
		area,
		armedAt: had?.armedAt ?? new Date(now).toISOString(),
		deadline: new Date(now + wait(area)).toISOString(),
		restore: had ? had.restore : restore
	};
	await write(file(area, 'waiting'), record);
	await rm(file(area, 'undoing'), { force: true });
	// a new trial: how the last one ended is history
	await rm(file(area, 'done'), { force: true });
	await setTimers(record);
	return {
		deadline: record.deadline,
		cancel: async () => {
			if (had) {
				// the earlier change still waits, with the time it had
				await write(file(area, 'waiting'), had);
				await setTimers(had);
				return;
			}
			forget(area);
			await rm(file(area, 'waiting'), { force: true });
			await timers.stop(area);
		}
	};
}

/** The administrator keeps the change. False: nothing waited (kept already, or put back by now). */
export async function keep(area: UndoArea): Promise<boolean> {
	const record = await read<Waiting>(file(area, 'waiting'));
	// who removes the record has decided: the one that puts back takes it by renaming it
	const kept = await rm(file(area, 'waiting')).then(
		() => true,
		() => false
	);
	forget(area);
	await timers.stop(area);
	if (kept) {
		log.warn({ area }, 'a change on trial was kept');
		await finishers
			.get(area)?.(record?.restore)
			.catch((err: unknown) => {
				log.warn({ err, area }, 'what was left of the earlier settings was not removed');
			});
	}
	return kept;
}

/**
 * Puts the earlier state back. With `due`, only when its time has come: the timer of a change that
 * was put on trial again since has nothing to do. Whoever takes the record does the work; the
 * timer's process and the agent may both be here.
 */
export async function undo(area: UndoArea, due: boolean): Promise<'undone' | 'failed' | 'none'> {
	const record = await read<Waiting>(file(area, 'waiting'));
	if (!record) return 'none';
	if (due && Date.parse(record.deadline) - Date.now() > 2000) return 'none';
	try {
		// the time it is taken, which a rename does not write: the one of the change would tell the next
		// start that somebody is at work on it, or that nobody is
		const now = new Date();
		await utimes(file(area, 'waiting'), now, now);
		await rename(file(area, 'waiting'), file(area, 'undoing'));
	} catch {
		return 'none';
	}
	forget(area);
	// asked for by the administrator: the timer has nothing left to do
	if (!due) await timers.stop(area);
	const done = await putBack(area, record.restore);
	// a full disk refuses the note of how it ended, not the end itself: the record that stayed was
	// taken for unfinished work at the next start, and put back over settings made since
	await write(file(area, 'done'), done).catch((err: unknown) =>
		log.error({ err, area }, 'how the undo ended could not be written down')
	);
	await rm(file(area, 'undoing'), { force: true }).catch((err: unknown) =>
		log.error({ err, area }, 'the record of an undo that ended could not be removed')
	);
	return done.ok ? 'undone' : 'failed';
}

/** The record of an undo that never came to its end; null when there is none or it did end. */
async function cutShort(area: UndoArea): Promise<Waiting | null> {
	const taken = await stat(file(area, 'undoing')).catch(() => null);
	if (!taken) return null;
	const done = await read<Done>(file(area, 'done'));
	// (a trial begins without the note of the one before it: a note there is about this record)
	return done && Date.parse(done.at) >= taken.mtimeMs - 1
		? null
		: read<Waiting>(file(area, 'undoing'));
}

/** The earlier state through the area's `onUndo`, a second time when the first fails. */
async function putBack(area: UndoArea, state: unknown, attempt = 1): Promise<Done> {
	try {
		const restore = restorers.get(area);
		if (!restore) throw new Error(`nothing here knows how to put ${area} back`);
		const lost = await restore(state);
		log.warn({ area }, 'a change nobody kept was undone');
		return {
			at: new Date().toISOString(),
			ok: true,
			...(lost?.gone?.length ? { gone: lost.gone } : {})
		};
	} catch (err) {
		log.error({ err, area, attempt }, 'the earlier settings could not be put back');
		if (attempt === 2)
			return {
				at: new Date().toISOString(),
				ok: false,
				error: errMessage(err).slice(0, 500)
			};
		// a lock of the firewall or a unit that is busy for a moment
		await pause(Number(process.env.ATC_UNDO_RETRY_MS ?? 5000));
		return putBack(area, state, attempt + 1);
	}
}

/** What `ssh.config` and `firewall.status` add to their answer. */
export async function undoState(
	area: UndoArea
): Promise<{ undo?: UndoWaiting; undone?: UndoDone }> {
	const [waiting, done] = await Promise.all([
		read<Waiting>(file(area, 'waiting')),
		read<Done>(file(area, 'done'))
	]);
	const shown = done && Date.now() - Date.parse(done.at) < SHOWN_MS;
	return {
		...(waiting && { undo: { deadline: waiting.deadline, armedAt: waiting.armedAt } }),
		...(done && shown && { undone: outcome(done) })
	};
}
const outcome = ({ at, ok, error, gone }: Done): UndoDone => ({
	at,
	ok,
	...(error !== undefined && { error }),
	...(gone !== undefined && { gone })
});

/** Every change that was put back and that the panel has not announced yet (`ackUndone`). */
export async function undoneNow(): Promise<Undone[]> {
	const all = await Promise.all(
		UNDO_AREAS.map(async (area) => {
			const done = await read<Done>(file(area, 'done'));
			if (!done?.told) return done && { ...outcome(done), area };
			// said and shown for its day: nothing reads it any more
			if (Date.now() - Date.parse(done.at) >= SHOWN_MS)
				await rm(file(area, 'done'), { force: true });
			return null;
		})
	);
	return all.filter((d) => d !== null);
}
/** The panel has announced how the trial ended: `agent.ping` stops naming it. */
export async function ackUndone(area: UndoArea): Promise<void> {
	const done = await read<Done>(file(area, 'done'));
	if (done && !done.told) await write(file(area, 'done'), { ...done, told: true });
}
/**
 * As the agent starts: what is due is done (a restart of the server lost the timer), what still
 * waits gets its timer again.
 */
export async function resumeUndo(): Promise<void> {
	for (const area of UNDO_AREAS) {
		const taken = await stat(file(area, 'undoing')).catch(() => null);
		if (taken && atWork(taken)) {
			// whoever took it may still be at it, or ended with the server a moment ago: looked at again
			// once it had its time, or nobody would ever finish it
			setTimeout(
				() => void resumeArea(area),
				TAKEN_MS - (Date.now() - taken.mtimeMs) + 1000
			).unref();
			continue;
		}
		await resumeArea(area);
	}
}
async function resumeArea(area: UndoArea): Promise<void> {
	// one that waits is newer than one that was taken
	if ((await cutShort(area)) && !(await read<Waiting>(file(area, 'waiting'))))
		await rename(file(area, 'undoing'), file(area, 'waiting')).catch(() => undefined);
	else await rm(file(area, 'undoing'), { force: true }).catch(() => undefined);
	const record = await read<Waiting>(file(area, 'waiting'));
	if (!record) return;
	if (Date.parse(record.deadline) <= Date.now()) await undo(area, false);
	else await setTimers(record);
}

/** `--undo <area>`: the process the timer starts. */
export async function undoMain(area: string | undefined): Promise<number> {
	const known = UNDO_AREAS.find((a) => a === area);
	if (!known) {
		log.error({ area }, 'no such area to undo');
		return 2;
	}
	return (await undo(known, true)) === 'failed' ? 1 : 0;
}
