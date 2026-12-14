import type { StatusKey } from '#lib/apps.js';
import * as m from '#lib/paraglide/messages.js';

/** Badge text per process state; shared by the list and the detail page. */
export const statusLabels: Record<StatusKey, () => string> = {
	online: m.apps_status_online,
	starting: m.apps_status_starting,
	stopping: m.apps_status_stopping,
	stopped: m.apps_status_stopped,
	errored: m.apps_status_errored,
	none: m.apps_status_none,
	unknown: m.apps_status_unknown
};
