// The stand-in of an app during a deploy without a gap: the new release runs next to the live one on
// a port of its own, is checked there, and gets the visitors while the app's own process is started
// anew on the app's port. The app ends up as after any deploy (same process name, same port), unless
// neither release answers there: then the stand-in keeps the visitors (standby-tend.ts).
import { pm2Name } from '#lib/server/apps/app-names.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { releasePort, resumeSetAside, setAsideFor } from '#lib/server/host/host-ports.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';

/** Its pm2 name counts as the app's own, so removing or stopping the app takes it along. */
export const standbyName = (appId: string): string => `${pm2Name(appId)}:atc-standby`;

/**
 * Where the visitors of an app are sent now instead of its own port. Of a deploy at work in memory
 * only: a panel that starts anew writes Caddy's configuration without it, and the stand-in is
 * removed with the cut deploy (deploy-recovery.ts). One that is kept is in the settings too.
 */
const serving = new Map<string, number>();
export const standbyPort = (appId: string): number | undefined => serving.get(appId);

/** Sends the visitors of the app to `port`, or back to its own; the map follows only what Caddy took. */
export async function routeApp(
	appId: string,
	port: number | null,
	apply: () => Promise<unknown>
): Promise<void> {
	const before = serving.get(appId);
	if (port === null) serving.delete(appId);
	else serving.set(appId, port);
	try {
		await apply();
	} catch (e) {
		if (before === undefined) serving.delete(appId);
		else serving.set(appId, before);
		throw e;
	}
}

/** The stand-ins that keep the visitors, by app, with the release each runs from. */
export const keptStandbys = (db: Db = getDb()): Record<string, { port: number; dir: string }> =>
	getSetting('standbys', db) ?? {};

/** The app does not answer on its own port: its stand-in stays, over a restart of the panel too. */
export function keepStandby(appId: string, dir: string, db: Db = getDb()): void {
	const port = serving.get(appId);
	if (port !== undefined)
		setSetting('standbys', { ...keptStandbys(db), [appId]: { port, dir } }, db);
}

/** The stand-in is gone: its port is free again. */
export function forgetStandby(appId: string, db: Db = getDb()): void {
	serving.delete(appId);
	releasePort(appId, db);
	unkeep(appId, db);
}

/** The visitors are with the app again; the process and its port may be there for a while yet. */
export function unkeep(appId: string, db: Db = getDb()): void {
	const { [appId]: known, ...others } = keptStandbys(db);
	if (!known) return;
	if (Object.keys(others).length) setSetting('standbys', others, db);
	else deleteSetting('standbys', db);
}

/**
 * Boot, before Caddy's configuration and the rules of the VPN are written: the kept ones have the
 * visitors still, and every port set aside stays as closed as it was (standby-tend.ts frees it).
 */
export function resumeStandbys(db: Db = getDb()): number {
	resumeSetAside(db);
	const kept = Object.entries(keptStandbys(db));
	for (const [appId, { port }] of kept) {
		serving.set(appId, port);
		setAsideFor(appId, port, db);
	}
	return kept.length;
}
