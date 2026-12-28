// The pages and tabs of the panel as the search window lists them. The names are the same messages
// the pages use; search-pages.spec.ts compares the list with the tabs the pages really have.
import { tabLabels as backups } from '#lib/backup-labels.js';
import { tabLabels as notifications } from '#lib/notification-labels.js';
import { tabLabels as security } from '#lib/security-labels.js';
import * as m from '#lib/paraglide/messages.js';

type Label = () => string;
type PageEntry = { path: string; label: Label; tabs?: Record<string, Label> };

/** In the order of the menu. */
export const SEARCH_PAGES: readonly PageEntry[] = [
	{ path: '/', label: m.nav_panel },
	// the two windows, at the addresses that open them
	{ path: '/terminal', label: m.nav_terminal },
	{ path: '/files', label: m.nav_files },
	{
		path: '/server',
		label: m.nav_server,
		tabs: {
			overview: m.server_tab_overview,
			disks: m.server_tab_disks,
			tasks: m.server_tab_tasks,
			vpn: m.server_tab_vpn,
			services: m.nav_services,
			journal: m.services_tab_journal,
			settings: m.server_tab_settings
		}
	},
	{ path: '/servers', label: m.nav_servers },
	{
		path: '/sites',
		label: m.nav_sites,
		tabs: {
			sites: m.sites_tab_sites,
			certificates: m.sites_tab_certificates,
			panel: m.sites_tab_panel,
			proxy: m.sites_tab_proxy
		}
	},
	{ path: '/uptime', label: m.nav_uptime },
	{
		path: '/apps',
		label: m.nav_apps,
		tabs: {
			apps: m.apps_tab_apps,
			accounts: m.apps_tab_accounts,
			runtimes: m.apps_tab_runtimes
		}
	},
	{
		path: '/docker',
		label: m.nav_docker,
		tabs: {
			containers: m.docker_tab_containers,
			images: m.docker_tab_images,
			volumes: m.docker_tab_volumes,
			networks: m.docker_tab_networks,
			stacks: m.docker_tab_stacks,
			settings: m.docker_tab_settings
		}
	},
	{
		path: '/store',
		label: m.nav_store,
		tabs: {
			catalog: m.store_tab_catalog,
			installed: m.store_tab_installed,
			templates: m.store_tab_templates
		}
	},
	{ path: '/databases', label: m.nav_databases },
	{
		path: '/mail',
		label: m.nav_mail,
		tabs: {
			accounts: m.mail_tab_accounts,
			aliases: m.mail_tab_aliases,
			domains: m.mail_tab_domains,
			dns: m.mail_tab_dns,
			sending: m.mail_tab_sending,
			score: m.mail_tab_score,
			server: m.mail_tab_server
		}
	},
	{ path: '/security', label: m.nav_security, tabs: security },
	{ path: '/backups', label: m.nav_backups, tabs: backups },
	{ path: '/notifications', label: m.nav_notifications, tabs: notifications },
	{
		path: '/settings',
		label: m.nav_settings,
		tabs: {
			general: m.settings_tab_general,
			account: m.settings_tab_account,
			security: m.settings_tab_security,
			users: m.settings_tab_users,
			maintenance: m.settings_tab_maintenance,
			dependencies: m.settings_tab_dependencies,
			updates: m.settings_tab_updates,
			dns: m.settings_tab_dns,
			api: m.settings_tab_api,
			audit: m.settings_tab_audit
		}
	}
];

export const SEARCH_KINDS = ['page', 'site', 'app', 'container', 'stack', 'database'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];
/** `detail` is searched too: a site's domains, a container's image. */
export type SearchItem = { kind: SearchKind; name: string; detail: string; path: string };

/** A page, then each of its tabs as "Page › Tab". */
export const pageItems = (): SearchItem[] =>
	SEARCH_PAGES.flatMap(({ path, label, tabs }) => [
		{ kind: 'page' as const, name: label(), detail: '', path },
		...Object.entries(tabs ?? {})
			// the first tab is the page itself
			.slice(1)
			.map(([tab, name]) => ({
				kind: 'page' as const,
				name: name(),
				detail: label(),
				path: `${path}?tab=${tab}`
			}))
	]);

import { foldText } from '#lib/fold.js';
export { foldText };

/**
 * The items that hold every word typed, those whose name starts with the text first; the order is
 * otherwise kept.
 */
export function searchItems(items: readonly SearchItem[], query: string, max = 50): SearchItem[] {
	const text = foldText(query.trim());
	if (!text) return items.slice(0, max);
	const words = text.split(/\s+/);
	const rank = (i: SearchItem): number => {
		const name = foldText(i.name);
		if (!words.every((w) => name.includes(w) || foldText(i.detail).includes(w))) return -1;
		return name.startsWith(text) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
	};
	return items
		.map((item) => ({ item, rank: rank(item) }))
		.filter((x) => x.rank >= 0)
		.sort((a, b) => a.rank - b.rank)
		.slice(0, max)
		.map((x) => x.item);
}
