// The stand-in: the new release beside the live one on a port of its own, so that a deploy has no gap.
import { setTimeout as sleep } from 'node:timers/promises';
import { deleteProcess } from '#lib/server/apps/app-account.js';
import { releaseChecks } from '#lib/server/apps/deploy-checks.js';
import type { DeployDeps, StepContext } from '#lib/server/apps/deploy-context.js';
import { makeStarter } from '#lib/server/apps/deploy-start.js';
import {
	forgetStandby,
	routeApp,
	standbyName,
	standbyPort,
	unkeep
} from '#lib/server/apps/standby.js';
import type { Db } from '#lib/server/db/index.js';
import { isSetAside, releasePort } from '#lib/server/host/host-ports.js';
import { retried } from '#lib/server/platform/retry.js';
import { errMessage } from '#lib/shared/error-message.js';

export type StandbyDeps = Pick<DeployDeps, 'agent' | 'route' | 'drainMs' | 'guard'> & { db?: Db };
export const standbyDefaults: Pick<DeployDeps, 'route' | 'drainMs' | 'guard'> = {
	route: async (appId, port) => {
		const { applyCaddy, caddyAfterUndo } = await import('#lib/server/caddy/load.js');
		// the port rules of the VPN are set by `guard`, before anything listens there
		const apply = () => applyCaddy(undefined, undefined, { vpn: false });
		await routeApp(appId, port, apply).catch((err: unknown) => {
			// the answer may have been lost after Caddy took it: the visitors would go to a port where
			// nothing listens any more
			caddyAfterUndo(err, apply);
			throw err;
		});
	},
	guard: async (appId, db) => (await import('#lib/server/vpn/apply.js')).guardStandby(appId, db),
	drainMs: 5000
};

/**
 * Takes the process away; its port is free, and its rules go, once it is really gone. False when it
 * may be there still: the port stays set aside, and standby-tend.ts tries again.
 */
export async function removeStandby(
	id: string,
	d: StandbyDeps,
	emit: (line: string) => void
): Promise<boolean> {
	try {
		await deleteProcess(standbyName(id), d.agent);
	} catch (e) {
		emit(`!! ${errMessage(e)}`);
		return false;
	}
	forgetStandby(id, d.db);
	const left = await d.guard(id, d.db);
	if (left) emit(`-- the rules of the VPN: ${left}`);
	return true;
}

/**
 * Sends the visitors back to the app's own port and takes the stand-in away; nothing to do without
 * one. Also for one that outlived the panel: the web server may still lead to it. Never throws: false when Caddy did not take the change, or the process is there still. In the
 * first case the stand-in stays, as removing it would be the gap, and the next deploy or restart of
 * the app tries again.
 */
export async function endStandby(
	id: string,
	d: StandbyDeps,
	emit: (line: string) => void
): Promise<boolean> {
	if (standbyPort(id) === undefined && !isSetAside(id)) return true;
	const name = standbyName(id);
	try {
		await retried(() => d.route(id, null));
	} catch (e) {
		emit(`!! the web server did not take the way back (${errMessage(e)}): ${name} stays`);
		return false;
	}
	// a panel that starts anew must not send them back to it, whatever becomes of the process
	unkeep(id, d.db);
	emit('-- the visitors are on the port of the app');
	await sleep(d.drainMs);
	return removeStandby(id, d, emit);
}

/**
 * Starts the release beside the live one, checks it there and sends the visitors to it. Throws when
 * the release does not work: the live one was not touched by then. Without a health check, with more
 * than one process or when Caddy does not take the change, the deploy goes on in place.
 */
export async function standIn(
	{ row, opts, d, emit, nodeBin, runSteps }: StepContext,
	releaseDir: string,
	rootOf: (releaseDir: string) => string
): Promise<void> {
	if (!row.healthPath)
		return emit('-- no health check: started in place, not beside the live release');
	// One an earlier deploy left still has the visitors: they stay there while the app is started on
	// its own port, which may not answer now (that is why it was left)
	if (standbyPort(row.id) !== undefined)
		return emit('-- the visitors stay with the stand-in of an earlier deploy: started in place');
	const { verifyStarted, verifyListener, checkHealth } = releaseChecks(row, d, emit);
	const remove = (): Promise<boolean> => removeStandby(row.id, d, emit);
	const giveUpPort = async (): Promise<void> => {
		releasePort(row.id, d.db);
		await d.guard(row.id, d.db);
	};
	// one an earlier deploy could not remove: its port must not lose its rules while it runs
	if (!(await endStandby(row.id, d, emit)))
		return emit('-- the stand-in of an earlier deploy is there still: started in place');
	const port = await d.freePort(row.id);
	const open = await d.guard(row.id, d.db);
	if (open) {
		emit(`-- port ${port} could not be closed like the app's own (${open}): started in place`);
		return giveUpPort();
	}
	emit(`-- beside the live release: starting the new one on port ${port}`);
	try {
		const start = makeStarter({
			row,
			agent: d.agent,
			nodeBin,
			runSteps,
			emit,
			rootOf,
			db: d.db,
			standby: port
		});
		const names = await start(releaseDir);
		if (names.length === 0) return await giveUpPort();
		await verifyStarted(names);
		await checkHealth(names, opts.signal, port);
		await verifyListener(port);
	} catch (e) {
		await remove();
		if (opts.signal?.aborted) throw e;
		throw new Error(
			`${errMessage(e)}; the new release was tried on port ${port} beside the live one: an app that does not listen on PORT, or cannot run twice, needs "deploy without a gap" switched off`,
			{ cause: e }
		);
	}
	try {
		await d.route(row.id, port);
	} catch (e) {
		emit(`-- the web server did not take the change (${errMessage(e)}): started in place`);
		await remove();
		return;
	}
	emit('-- the visitors are with the new release; the app is started anew on its own port');
	await sleep(d.drainMs);
}
