// What the windows of the panel home show. The page prepared all of it on every visit and every
// live reload: Caddy's service details, the whole list of waiting packages, the release list with
// its notes (audit 2026-12-23). The page keeps the numbers; a window asks for its part when it
// opens, and shows the same component with the same data as the page it stands for.
import type { HomePart } from '#lib/home-parts.js';
import { getService, type ServiceDetail } from '#lib/server/host/system.js';
import { systemUpdatesView, type SystemUpdatesView } from '#lib/server/host/system-updates-view.js';
import { loadUpdates } from '#lib/server/panel/update-view.js';

export const CADDY_UNIT = 'caddy.service';

export type HomeParts = {
	/** The setup card's Caddy window: the service as its own page shows it. */
	caddy: { name: string; service: ServiceDetail };
	/** The updates window: the Services › Updates part. */
	updates: SystemUpdatesView | null;
	/** The version update window: the Settings › Updates status part. */
	panel: Awaited<ReturnType<typeof loadUpdates>>;
};

const READ: { [P in HomePart]: () => Promise<HomeParts[P]> } = {
	caddy: async () => ({ name: CADDY_UNIT, service: await getService(CADDY_UNIT) }),
	updates: () => systemUpdatesView(),
	panel: () => loadUpdates()
};

export const homePart = <P extends HomePart>(part: P): Promise<HomeParts[P]> => READ[part]();
