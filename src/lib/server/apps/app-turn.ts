// Who may change the processes of an app now, and where its visitors are sent: the last part of a
// deploy, a start, a stop, a removal, a restore, or the look after its stand-in. One of them at a
// time for each app. What a turn does itself, a deploy inside a restore included, is part of it.
import type { agent } from '#lib/server/agent/client.js';
import { appOfProcess } from '#lib/server/apps/app-names.js';
import { fake } from '#lib/server/fake.js';
import { log } from '#lib/server/log.js';
import { keyedTurns } from '#lib/server/platform/turns.js';
import type { OpName, OpParams, OpResult } from '#lib/shared/agent/ops.js';

const turns = keyedTurns();
/** Whether somebody has the processes of the app, or waits for them. */
export const appBusy = turns.busy;
/** A turn that is taken in the middle of longer work: the build of a deploy needs none. */
export const appTurnLater = turns.later;
export const inAppTurn = turns.inTurn;

/**
 * What each pm2 operation is to the processes of an app. `turn`: it changes them, so it is asked for
 * through `changeProcess` only (app-turn.spec.ts reads the sources for others). `all`: it is about
 * every app at once and has its own condition. `list`: it only makes the list that was read old.
 */
export const PM2_OPS: Record<
	Extract<OpName, `pm2.${string}`>,
	'turn' | 'all' | 'list' | 'reads'
> = {
	'pm2.start': 'turn',
	'pm2.action': 'turn',
	'pm2.renew': 'all',
	'pm2.flush': 'list',
	'pm2.save': 'reads',
	'pm2.list': 'reads',
	'pm2.describe': 'reads',
	'pm2.env': 'reads',
	'pm2.logs': 'reads',
	'pm2.follow': 'reads'
};

/**
 * Starts, stops or removes a process. Four releases in a row had to find one more place that did so
 * without the turn of its app (audit 2026-12-26): that is an error in a test, and written down on a
 * server, where the app is better served than refused.
 */
export function changeProcess<O extends 'pm2.start' | 'pm2.action'>(
	a: Pick<typeof agent, 'call'>,
	op: O,
	params: OpParams<O> & { name: string }
): Promise<OpResult<O>> {
	const id = appOfProcess(params.name);
	if (id && !turns.mine(id)) {
		const err = new Error(`${op} ${params.name}: not in the turn of its app`);
		if (process.env.VITEST || fake()) return Promise.reject(err);
		log.error({ err, app: id }, 'a process is changed outside the turn of its app');
	}
	// a start waits for the process to come up
	return a.call(op, params, { timeoutMs: op === 'pm2.start' ? 120_000 : 60_000 });
}
