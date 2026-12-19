// Names of store categories and sources in the panel's language.
import * as m from '#lib/paraglide/messages.js';
import type { StoreCategory, StoreItem } from '#lib/store.js';

export const categoryLabels: Record<StoreCategory, () => string> = {
	cms: m.store_category_cms,
	files: m.store_category_files,
	automation: m.store_category_automation,
	monitoring: m.store_category_monitoring,
	development: m.store_category_development,
	security: m.store_category_security,
	analytics: m.store_category_analytics,
	productivity: m.store_category_productivity,
	media: m.store_category_media,
	communication: m.store_category_communication,
	other: m.store_category_other
};

export const sourceLabel = (i: Pick<StoreItem, 'source' | 'sourceName'>): string =>
	i.source === 'builtin'
		? m.store_source_builtin()
		: i.source === 'custom'
			? m.store_source_custom()
			: m.store_source_catalog({ name: i.sourceName });
