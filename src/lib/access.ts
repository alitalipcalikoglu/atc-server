// What an account that may only look reaches. An administrator may do everything; for a read-only
// account every address of the panel is written down here, and one that is not is closed to it.
// The panel's own guard (server/auth/access.ts) asks this list before a page or an endpoint runs;
// the menu, the tabs and the links ask the same one, so that none of them offers a closed door.
// Closed on purpose: the terminal, files, logs, environment values, the data of a database and
// everything that is a setting, because each of them holds passwords or leads to them.

import type { PageRule } from './page-rule.js';

export const ROLES = ['admin', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export type Rule =
	/** Needs no sign-in, or checks who asks by itself (a signed call, an API key). */
	| 'open'
	/** Administrators only. */
	| 'admin'
	| (PageRule & {
			/** The form actions it may post: those of its own account. */
			actions?: readonly string[];
			/** The methods of an endpoint it may use besides reading. */
			writes?: readonly string[];
	  });

/** Actions on the signed-in person's own account (Settings › Account and Sign-in security). */
export const OWN_ACCOUNT_ACTIONS = [
	'changeUsername',
	'changePassword',
	'totpBegin',
	'totpEnable',
	'totpDisable',
	'regenerateCodes',
	'passkeyAdd',
	'passkeyRemove',
	'revokeSession',
	'revokeOthers'
] as const;

/** By the route's id, as SvelteKit names it. */
export const ACCESS: Readonly<Record<string, Rule>> = {
	'/(app)': {},
	'/(app)/server': { tabs: ['overview', 'disks', 'services'] },
	'/(app)/server/services/[name]': 'admin',
	'/(app)/servers': {},
	'/(app)/sites': { tabs: ['sites', 'certificates'] },
	'/(app)/sites/[id]': 'admin',
	'/(app)/uptime': {},
	'/(app)/apps': { tabs: ['apps'] },
	'/(app)/apps/[id]': { tabs: ['overview', 'releases'], closedQuery: ['release'] },
	'/(app)/docker': { tabs: ['containers', 'images', 'volumes', 'networks', 'stacks'] },
	'/(app)/docker/[id]': { tabs: ['overview'], closedQuery: ['edit'] },
	'/(app)/docker/apps/[name]': { tabs: ['releases'] },
	'/(app)/store': 'admin',
	'/(app)/databases': {},
	'/(app)/databases/[id]': { tabs: ['overview', 'dumps'] },
	'/(app)/mail': 'admin',
	'/(app)/security': 'admin',
	'/(app)/backups': { tabs: ['overview'] },
	'/(app)/backups/restores/[id]': 'admin',
	'/(app)/notifications': { tabs: ['events'] },
	'/(app)/settings': { tabs: ['account', 'security'], actions: OWN_ACCOUNT_ACTIONS },
	'/(app)/files': 'admin',
	'/(app)/terminal': 'admin',

	'/(auth)/login': 'open',
	'/(auth)/login/totp': 'open',
	'/(auth)/login/passkey': 'open',
	'/(auth)/logout': 'open',
	'/(auth)/setup': 'open',
	'/(auth)/invite': 'open',
	'/theme': 'open',
	'/offline': 'open',
	'/manifest.webmanifest': 'open',
	'/hooks/deploy/[id]': 'open',
	'/hooks/guard/[id]': 'open',
	'/api/health': 'open',
	'/api/v1/[...path]': 'open',

	'/api/account/passkey': {},
	'/api/apps/[id]/usage': {},
	'/api/caddy/root-cert': {},
	'/api/disk-use': {},
	'/api/docker/containers/[name]/usage': {},
	'/api/live': {},
	// reads the data of a card again; nothing changes
	'/api/refresh': { writes: ['POST'] },
	'/api/stats/history': {},
	'/api/stats/stream': {},
	'/api/store/[stack]': 'admin',
	'/api/uptime/[id]': {},
	'/api/servers': {},
	'/api/servers/[id]/[kind]': 'admin',

	'/api/apps/[id]/archive': 'admin',
	'/api/apps/[id]/logs/stream': 'admin',
	'/api/apps/[id]/runtime-env': 'admin',
	'/api/audit/export': 'admin',
	'/api/backups/pausable': 'admin',
	'/api/backups/runs/[id]/log': 'admin',
	'/api/backups/runs/[id]/problems': 'admin',
	'/api/backups/schedule': 'admin',
	'/api/databases/[id]/dumps': 'admin',
	'/api/databases/[id]/dumps/[dumpId]': 'admin',
	'/api/databases/[id]/export': 'admin',
	'/api/databases/[id]/row': 'admin',
	'/api/databases/versions': 'admin',
	'/api/databases/offered': 'admin',
	'/api/deploys/[id]/log': 'admin',
	'/api/docker/[id]/logs/stream': 'admin',
	'/api/docker/image-config': 'admin',
	'/api/docker/networks': 'admin',
	'/api/docker/prune': 'admin',
	'/api/docker/prune/volumes': 'admin',
	'/api/docker/search': 'admin',
	'/api/docker/stacks/[name]/compose': 'admin',
	'/api/docker/stacks/[name]/data': 'admin',
	'/api/docker/tags': 'admin',
	'/api/docker/volumes': 'admin',
	'/api/files/download': 'admin',
	'/api/files/list': 'admin',
	'/api/files/places': 'admin',
	'/api/files/read': 'admin',
	'/api/files/upload': 'admin',
	'/api/files/view': 'admin',
	'/api/git/branches': 'admin',
	'/api/git/device/[id]': 'admin',
	'/api/git/repos': 'admin',
	'/api/home/[part]': 'admin',
	'/api/jobs': 'admin',
	'/api/jobs/[id]/cancel': 'admin',
	'/api/jobs/[id]/stream': 'admin',
	'/api/journal/stream': 'admin',
	'/api/mail/dns': 'admin',
	'/api/mail/dns/removal': 'admin',
	'/api/push': 'admin',
	'/api/search': 'admin',
	'/api/security/bans': 'admin',
	'/api/sites/[id]/archive': 'admin',
	'/api/sites/[id]/dns': 'admin',
	'/api/tasks/[id]/runs': 'admin',
	'/api/terminal/auth': 'admin',
	'/api/terminal/env': 'admin',
	'/api/terminal/opened': 'admin',
	'/api/terminal/resumed': 'admin',
	'/api/terminal/sessions': 'admin',
	'/api/updates/[id]': 'admin'
};

/** The rule of a route for a read-only account; one nobody wrote down is closed. */
export const ruleOf = (route: string | null): Rule =>
	(route !== null && Object.hasOwn(ACCESS, route) && ACCESS[route]) || 'admin';

/**
 * The pages a read-only account opens, for its menu, tabs and links. It goes to the browser of such
 * an account only: every page of the panel would carry the whole list otherwise.
 */
export const openPages = (): Record<string, PageRule> =>
	Object.fromEntries(
		Object.entries(ACCESS).flatMap(([route, rule]) =>
			route.startsWith('/(app)') && typeof rule === 'object'
				? [[route, { tabs: rule.tabs, closedQuery: rule.closedQuery }]]
				: []
		)
	);
