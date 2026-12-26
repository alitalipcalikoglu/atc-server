// App resource history vocabulary shared by the server (src/lib/server/apps/app-usage.ts) and the app page.
export const USAGE_RANGES = ['1h', '24h', '7d', '30d'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
