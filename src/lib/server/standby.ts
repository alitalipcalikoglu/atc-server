// The stand-in of an app during a deploy without a gap: the new release runs next to the live one on
// a port of its own, is checked there, and gets the visitors while the app's own process is started
// anew on the app's port. The app ends up as after any deploy (same process name, same port).
import { allocatePort, pm2Name } from '#lib/server/apps.js';
import { appPorts, busyPorts } from '#lib/server/host-ports.js';

/** Its pm2 name counts as the app's own, so removing or stopping the app takes it along. */
export const standbyName = (appId: string): string => `${pm2Name(appId)}:atc-standby`;

/**
 * Where the visitors of an app are sent now instead of its own port. In memory only: a panel that
 * starts anew writes Caddy's configuration without it, and the stand-in is removed with the cut
 * deploy (deploy-recovery.ts).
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

/** A port no app, and nothing else on the server, uses. */
export async function freeAppPort(): Promise<number> {
	const taken = [...appPorts(), ...serving.values()];
	return allocatePort([...taken, ...(await busyPorts(taken))]);
}
