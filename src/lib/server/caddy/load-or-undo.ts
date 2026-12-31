// A change that is saved and then loaded into Caddy: refused, it is taken back.
import * as m from '#lib/paraglide/messages.js';
import { SaidError } from '#lib/server/platform/action-kit.js';
import { errMessage } from '#lib/shared/error-message.js';
import { applyCaddy, caddyAfterUndo } from '#lib/server/caddy/load.js';

/**
 * Loads what was just saved; when that fails `undo` takes the change back and the error goes on to
 * the caller. Only a refusal says that Caddy runs on with the old config: after any other failure
 * the records of before are loaded once more (`caddyAfterUndo`, by `apply`).
 * `load`: what belongs to the load besides Caddy itself, when there is something.
 */
export async function loadOrUndo<T>(
	undo: () => void,
	load: () => Promise<T>,
	apply?: () => Promise<unknown>
): Promise<T> {
	try {
		return await load();
	} catch (err) {
		undo();
		caddyAfterUndo(err, apply);
		throw err;
	}
}

/** The same for a change that is in force with Caddy's config alone. */
export const caddyOrUndo = (undo: () => void): Promise<unknown> =>
	loadOrUndo(undo, () => applyCaddy());

/** Says that it was Caddy that did not take the change. */
export const refusedByCaddy = (e: unknown): never => {
	throw new SaidError(m.sites_error_caddy({ error: errMessage(e) }), { cause: e });
};
