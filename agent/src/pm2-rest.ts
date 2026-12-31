// pm2 at rest: stopped while no app runs under it, and started again before the first one.
import { exec } from './exec.ts';
import { log } from './log.ts';
import { oneAtATime } from './one-at-a-time.ts';
import { forgetStarts } from './os/units.ts';
import {
	atRest,
	call,
	cb2,
	type Description,
	PM2_HOME,
	PM2_REST_MARK,
	PM2_UNIT,
	resetConnection,
	unitActive
} from './pm2-client.ts';
import { savedCount } from './pm2-saved.ts';
import { rm, writeFile } from 'node:fs/promises';

const PM2_RELEASE_RECORD = '/opt/atc-server/pm2-release';

export type RestDeps = {
	marked: () => Promise<boolean>;
	active: () => Promise<boolean>;
	/** How many processes pm2 holds, stopped ones and its modules included. */
	count: () => Promise<number>;
	mark: () => Promise<void>;
	unmark: () => Promise<void>;
	stop: () => Promise<void>;
	start: () => Promise<void>;
};

/** Stops pm2 when it holds nothing. Whether it was stopped. */
export async function restIfEmpty(d: RestDeps): Promise<boolean> {
	if (!(await d.active()) || (await d.count()) > 0) return false;
	await d.mark();
	try {
		await d.stop();
	} catch (err) {
		// still running: it must come back at the next boot
		await d.unmark();
		throw err;
	}
	return true;
}

/** Before an app is started: pm2 back from its rest. */
export async function wake(d: RestDeps): Promise<void> {
	if (!(await d.marked())) return;
	await d.unmark();
	if (!(await d.active())) await d.start();
}

/** Starting an app and stopping pm2 for having none: one at a time. */
export const inTurn = <T>(fn: () => Promise<T>): Promise<T> => oneAtATime('pm2-start', fn);

export const restDeps: RestDeps = {
	marked: atRest,
	active: () => unitActive(),
	// What pm2 holds now, or was to bring back: a daemon that came up without its apps (a start
	// that failed, a list read too early) holds none, and was put to rest with apps saved for it.
	count: async () =>
		Math.max(
			(await call('list', (a) => cb2<Description[]>((cb) => a.list(cb)))).length,
			await savedCount(PM2_HOME)
		),
	mark: () => writeFile(PM2_REST_MARK, '', { mode: 0o644 }),
	unmark: () => rm(PM2_REST_MARK, { force: true }),
	stop: async () => {
		resetConnection();
		await exec('systemctl', ['stop', PM2_UNIT], { timeoutMs: 60_000 });
		// no daemon runs from a release any more: that release need not be kept for it
		await rm(PM2_RELEASE_RECORD, { force: true });
	},
	start: async () => {
		await forgetStarts(PM2_UNIT);
		await exec('systemctl', ['start', PM2_UNIT], { timeoutMs: 180_000 });
	}
};

/** Puts pm2 to rest if it holds nothing; a failure is written down and changes nothing. */
export const restPm2 = (): Promise<boolean> =>
	inTurn(() => restIfEmpty(restDeps)).then(
		(rested) => {
			if (rested) log.info('pm2 holds no process: stopped until an app is started');
			return rested;
		},
		(err: unknown) => {
			log.warn({ err }, 'pm2 could not be put to rest');
			return false;
		}
	);
