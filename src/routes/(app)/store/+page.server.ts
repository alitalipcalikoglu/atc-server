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
import { installViews, searchStore } from '#lib/server/store/store.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { STORE_CATEGORIES, STORE_TABS, ownTemplateView, type StoreTab } from '#lib/store.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const t = event.url.searchParams.get('tab');
	const tab: StoreTab = STORE_TABS.find((x) => x === t) ?? 'catalog';
	const params = event.url.searchParams;
	const c = params.get('category');
	const query = {
		q: (params.get('q') ?? '').slice(0, 100),
		category: STORE_CATEGORIES.find((x) => x === c) ?? null,
		page: Math.max(1, Math.min(10_000, Number.parseInt(params.get('page') ?? '1', 10) || 1))
	};
	return {
		tab,
		catalog: tab === 'catalog' ? searchStore(getLocale(), query) : null,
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
