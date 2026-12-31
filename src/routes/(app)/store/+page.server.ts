import { requireSudo } from '#lib/server/auth/guard.js';
import { REFRESH } from '#lib/refresh.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { statusFor } from '#lib/server/docker/docker-actions.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import {
	storeAddressAction,
	storeInstallAction,
	storeRecoverAction,
	storeRemoveAction,
	storeUpdateAction,
	templateApplyAction,
	templateCheckAction,
	templateImportAction,
	templateRemoveAction,
	templateSaveAction
} from '#lib/server/store/actions.js';
import { pendingRules } from '#lib/server/store/source-updates.js';
import { listOwnTemplates, rowPending, rowSource } from '#lib/server/store/sources.js';
import { allTemplates, learnReviews, searchStore } from '#lib/server/store/templates.js';
import { installViews } from '#lib/server/store/install-views.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { STORE_CATEGORIES, STORE_TABS, ownTemplateView, type StoreTab } from '#lib/store.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.store);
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
	// the agent's review of the own templates, made once for each file; the reading of the text
	// stands in for one it has not made yet
	if (tab !== 'templates') await learnReviews(allTemplates());
	// null: Docker was not heard from, which is neither "installed" nor "not installed"
	const docker = tab === 'catalog' ? await statusFor(event).catch(() => null) : null;
	return {
		tab,
		dockerInstalled: docker ? docker.installed : null,
		dockerReady: docker?.installed === true && docker.running,
		catalog: tab === 'catalog' ? searchStore(getLocale(), query) : null,
		stacks: tab === 'catalog' ? listStacks().map((s) => s.name) : [],
		dnsReady: tab !== 'templates' && dnsSettings() !== null,
		installs: tab === 'installed' ? await installViews() : null,
		backupRepos: tab === 'installed' ? listRepos().length : 0,
		templates:
			tab === 'templates'
				? listOwnTemplates().map(({ row, template }) =>
						ownTemplateView(template, rowSource(row), rowPending(row), pendingRules(row))
					)
				: null
	};
};

export const actions: Actions = {
	install: storeInstallAction,
	update: storeUpdateAction,
	address: storeAddressAction,
	recover: storeRecoverAction,
	remove: storeRemoveAction,
	templateSave: templateSaveAction,
	templateRemove: templateRemoveAction,
	templateImport: templateImportAction,
	templateCheck: templateCheckAction,
	templateApply: templateApplyAction
};
