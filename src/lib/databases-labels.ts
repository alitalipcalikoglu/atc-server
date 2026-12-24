import { dbStateKey, type DbStateKey } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';

const labels: Record<DbStateKey, () => string> = {
	running: m.db_state_running,
	stopped: m.db_state_stopped,
	missing: m.db_state_missing,
	unknown: m.db_state_unknown
};
/** Badge text for the Docker state of a database container (null = no container, undefined = not read). */
export const dbStateLabel = (state: string | null | undefined): string =>
	labels[dbStateKey(state)]();
