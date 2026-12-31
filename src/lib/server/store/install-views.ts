// The installed apps as the store page shows them: how each stands, and what an update would ask.
import { stackWork } from '#lib/server/docker/stack-turn.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { shownContainers } from '#lib/server/docker/docker.js';
import { keptCopies } from '#lib/server/docker/stack-plan.js';
import {
	composeHashes,
	getStack,
	learnCopies,
	listStacks,
	readCompose
} from '#lib/server/docker/stacks.js';
import { mapLimit } from '#lib/shared/limit.js';
import { parseDomains } from '#lib/server/sites/site-rows.js';
import { openAnswers } from '#lib/server/store/answers.js';
import { journalOf } from '#lib/server/store/update-journal.js';
import { readShape, webOf } from '#lib/server/store/web-target.js';
import { allTemplates, findTemplate, reviewOf, templateRef } from '#lib/server/store/templates.js';
import {
	newerVersion,
	type StoreInstallView,
	type StoreSource,
	type StoreTemplate
} from '#lib/store.js';

import {
	type InstallRow,
	installState,
	listInstalls,
	looseSites,
	readValues,
	siteAddress,
	siteDomain,
	siteHttps
} from '#lib/server/store/store.js';

/** `only`: the installs asked about; without it all of them. */
export async function installViews(
	db: Db = getDb(),
	only?: (row: InstallRow) => boolean
): Promise<StoreInstallView[]> {
	const rows = listInstalls(db).filter(only ?? (() => true));
	if (rows.length === 0) return [];
	const templates = allTemplates(db);
	const containers = await shownContainers().catch(() => null);
	const stacks = new Map(listStacks(db).map((s) => [s.name, s]));
	// is the file still the one the panel wrote?
	const changed = new Set<string>();
	const edits = new Map<string, { before: string; after: string }>();
	const byRef = new Map(templates.map((x) => [templateRef(x.source, x.template.id), x.template]));
	const templateOf = (r: InstallRow) =>
		byRef.get(templateRef(r.source as StoreSource, r.templateId));
	const hashes = await composeHashes(rows.flatMap((r) => stacks.get(r.stack) ?? []));
	const other = rows.filter((r) => {
		const now = hashes.get(r.stack);
		return r.fileHash !== null && now !== undefined && now !== r.fileHash;
	});
	await mapLimit(other, 8, async (r) => {
		changed.add(r.stack);
		const t = templateOf(r);
		// only where a new version would replace it is the difference shown
		if (!t || !newerVersion(t.version, r.version)) return;
		const now = await readCompose(getStack(r.stack)).catch(() => null);
		if (now !== null) edits.set(r.stack, { before: now, after: t.compose });
	});
	return rows.map((r) => {
		const ref = templateRef(r.source as StoreSource, r.templateId);
		const t = templateOf(r);
		const own = containers?.filter((c) => c.composeProject === r.stack) ?? null;
		const update = t && newerVersion(t.version, r.version) ? t.version : null;
		const domain = siteDomain(r, db);
		const row = stacks.get(r.stack);
		const copies = keptCopies(row, own ?? []);
		if (row && own?.length && copies === null) learnCopies(row);
		const journal = journalOf(r);
		const web = t && webOf(r, t, db);
		return {
			stack: r.stack,
			ref,
			name: r.name,
			color: r.color,
			version: r.version,
			update,
			imageUpdate: r.imageUpdate,
			orphan: !t,
			state: stackWork(r.stack) ? 'busy' : journal ? 'unfinished' : installState(own, copies),
			unfinished: journal && (journal.address ? 'address' : 'update'),
			asks: t && update ? openAnswers(t, readValues(r), readShape(r)?.inAddress) : [],
			site: r.siteId && domain ? { id: r.siteId, domain, https: siteHttps(r, db) } : null,
			web: web
				? {
						httpsRequired: web.https === 'required',
						// a site made by hand for this app is offered first
						offer: domain ? '' : (looseSites(r, { web }, db).flatMap(parseDomains)[0] ?? ''),
						unclaimed: web.unclaimed ?? null
					}
				: null,
			addressOld: domain !== null && r.siteUrl !== null && r.siteUrl !== siteAddress(r, db),
			pinned: r.pinned !== null,
			installedAt: r.createdAt,
			review: t ? reviewOf(r.source as StoreSource, t) : [],
			changed: changed.has(r.stack),
			edited: edits.get(r.stack) ?? null
		};
	});
}

/** What an update of this install asks first (`openAnswers`); null: there is no new version. */
export function updateQuestions(
	row: InstallRow,
	db: Db = getDb()
): Pick<StoreTemplate, 'fields' | 'compose'> | null {
	const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
	if (!t || !newerVersion(t.version, row.version)) return null;
	return {
		fields: openAnswers(t, readValues(row), readShape(row)?.inAddress),
		compose: t.compose
	};
}
