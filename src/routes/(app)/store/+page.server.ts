import { requireSudo } from '#lib/server/auth/guard.js';
import { listRepos } from '#lib/server/backup-repos.js';
import { listStacks } from '#lib/server/stacks.js';
import {
	catalogAddAction,
	catalogRefreshAction,
	catalogRemoveAction,
	storeInstallAction,
	storeRemoveAction,
	storeUpdateAction,
	templateRemoveAction,
	templateSaveAction
} from '#lib/server/store/actions.js';
import { catalogView, listCatalogs, listOwnTemplates } from '#lib/server/store/sources.js';
import { installViews, storeItems } from '#lib/server/store/store.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { STORE_TABS, ownTemplateView, type StoreTab } from '#lib/store.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const t = event.url.searchParams.get('tab');
	const tab: StoreTab = STORE_TABS.find((x) => x === t) ?? 'catalog';
	return {
		tab,
		items: tab === 'catalog' ? storeItems(getLocale()) : null,
		stacks: tab === 'catalog' ? listStacks().map((s) => s.name) : [],
		installs: tab === 'installed' ? await installViews() : null,
		backupRepos: tab === 'installed' ? listRepos().length : 0,
		templates:
			tab === 'templates'
				? listOwnTemplates().map(({ template }) => ownTemplateView(template))
				: null,
		catalogs: tab === 'catalogs' ? listCatalogs().map(catalogView) : null
	};
};

export const actions: Actions = {
	install: storeInstallAction,
	update: storeUpdateAction,
	remove: storeRemoveAction,
	catalogAdd: catalogAddAction,
	catalogRefresh: catalogRefreshAction,
	catalogRemove: catalogRemoveAction,
	templateSave: templateSaveAction,
	templateRemove: templateRemoveAction
};
