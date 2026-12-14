import { dbStateKey, type DbStateKey } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';

const labels: Record<DbStateKey, () => string> = {
	running: m.db_state_running,
	stopped: m.db_state_stopped,
	missing: m.db_state_missing
};
/** Badge text for the Docker state of a database container (null = no container). */
export const dbStateLabel = (state: string | null): string => labels[dbStateKey(state)]();
