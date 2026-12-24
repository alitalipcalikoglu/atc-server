// The parts of the panel home that only a window shows: asked for when that window opens
// (GET /api/home/<part>), not with every visit of the page.
export const HOME_PARTS = ['caddy', 'updates', 'panel'] as const;
export type HomePart = (typeof HOME_PARTS)[number];
