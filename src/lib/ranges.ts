// Time periods of every chart and uptime figure: one set of labels for the whole panel.
import * as m from '#lib/paraglide/messages.js';

export type TimeRange = '1h' | '24h' | '7d' | '30d' | '90d' | '365d';
export const rangeLabels: Record<TimeRange, () => string> = {
	'1h': m.server_range_1h,
	'24h': m.server_range_24h,
	'7d': m.server_range_7d,
	'30d': m.server_range_30d,
	'90d': m.server_range_90d,
	'365d': m.server_range_365d
};
export const rangeOptions = <R extends TimeRange>(ranges: readonly R[]) =>
	ranges.map((value) => ({ value, label: rangeLabels[value]() }));
