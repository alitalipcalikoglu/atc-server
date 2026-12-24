// Names of store categories and sources in the panel's language.
import * as m from '#lib/paraglide/messages.js';
import type { ComposeFinding, StoreCategory, StoreItem } from '#lib/store.js';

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

export const sourceLabel = (i: Pick<StoreItem, 'source'>): string =>
	i.source === 'builtin' ? m.store_source_builtin() : m.store_source_custom();

/** One sentence per finding of the compose review, naming the service. */
export const findingLabels: Record<
	ComposeFinding['code'],
	(p: { service: string; detail: string }) => string
> = {
	root: m.store_review_root,
	image_user: m.store_review_image_user,
	privileged: m.store_review_privileged,
	host_network: m.store_review_host_network,
	host_pid: m.store_review_host_pid,
	host_ipc: m.store_review_host_ipc,
	host_userns: m.store_review_host_userns,
	cap_add: m.store_review_cap_add,
	devices: m.store_review_devices,
	security_opt: m.store_review_security_opt,
	docker_socket: m.store_review_docker_socket,
	host_path: m.store_review_host_path,
	project_path: m.store_review_project_path,
	refused: m.store_review_setting_refused,
	unreadable: m.store_review_unreadable,
	outside: m.store_review_outside,
	image_tag: m.store_review_image_tag
};
