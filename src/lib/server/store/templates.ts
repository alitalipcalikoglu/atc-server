// The templates of the store: read from the panel and the added sources, searched, and what each one looks like in the list.
import { appName } from '#lib/brand.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { storeInstall, storeTemplate } from '#lib/server/db/schema.js';
import { getSetting } from '#lib/server/settings.js';
import { envFile, panelValues, resolveAnswers } from '#lib/server/store/answers.js';
import { learnReview, reviewOf as reviewOfFile } from '#lib/server/store/compose-review.js';
import {
	localText,
	STORE_CATEGORIES,
	STORE_PAGE_SIZE,
	type StoreCategory,
	type StoreItem,
	type StorePage,
	type StoreSource,
	type StoreTemplate,
	templateSchema
} from '#lib/store.js';
import { sql } from 'drizzle-orm';

const builtinJson = import.meta.glob<Record<string, unknown>>('./builtin/*/app.json', {
	eager: true,
	import: 'default'
});
const builtinCompose = import.meta.glob<string>('./builtin/*/compose.yaml', {
	eager: true,
	query: '?raw',
	import: 'default'
});

let builtin: StoreTemplate[] | null = null;
/** The templates that ship with the panel; a broken one fails the unit test, not the page. */
export function builtinTemplates(): StoreTemplate[] {
	builtin ??= Object.entries(builtinJson).flatMap(([path, json]) => {
		const compose = builtinCompose[path.replace(/app\.json$/, 'compose.yaml')];
		const r = templateSchema.safeParse({ ...json, compose });
		return r.success ? [r.data] : [];
	});
	return builtin;
}
export const builtinCount = (): number => Object.keys(builtinJson).length;

/** The built-in templates go by the app name set in the general settings. */
const brandName = (db: Db): string => appName(getSetting('app_name', db));

export type SourcedTemplate = { source: StoreSource; sourceName: string; template: StoreTemplate };

type Parsed = { key: string; list: SourcedTemplate[]; byRef: Map<string, SourcedTemplate> };
/** Parsed and checked templates per database, until an own template changes. */
const parsedCache = new WeakMap<Db, Parsed>();

/** What the cached list was built from: the own templates' count and last change. */
function sourcesKey(db: Db): string {
	const own = db
		.select({ n: sql<number>`count(*)`, at: sql<string | null>`max(${storeTemplate.updatedAt})` })
		.from(storeTemplate)
		.get();
	return JSON.stringify([own?.n ?? 0, own?.at ?? null]);
}

function parsed(db: Db): Parsed {
	const key = sourcesKey(db);
	const hit = parsedCache.get(db);
	if (hit?.key === key) return hit;
	const list: SourcedTemplate[] = builtinTemplates().map((template) => ({
		source: 'builtin',
		sourceName: '',
		template
	}));
	for (const r of db.select().from(storeTemplate).all()) {
		const t = templateSchema.safeParse(JSON.parse(r.template));
		if (t.success) list.push({ source: 'custom', sourceName: '', template: t.data });
	}
	const byRef = new Map(list.map((t) => [templateRef(t.source, t.template.id), t]));
	const fresh = { key, list, byRef };
	parsedCache.set(db, fresh);
	return fresh;
}

/** Every template of every source, built-in first. */
export function allTemplates(db: Db = getDb(), builtinName = brandName(db)): SourcedTemplate[] {
	return parsed(db).list.map((t) =>
		t.source === 'builtin' ? { ...t, sourceName: builtinName } : t
	);
}

export const templateRef = (source: StoreSource, id: string): string => `${source}/${id}`;

/** One template by its reference, without listing the others. */
export function findTemplate(ref: string, db: Db = getDb()): SourcedTemplate | undefined {
	return parsed(db).byRef.get(ref);
}

/** The built-in templates are reviewed with the panel; an own or imported one is shown its review. */
export const reviewOf = (source: StoreSource, t: Pick<StoreTemplate, 'compose'>) =>
	source === 'custom' ? reviewOfFile(t.compose) : [];

/** How long a page waits for the agent's reviews; the rest are made by the next page that asks. */
const REVIEW_WAIT_MS = 2500;
/**
 * Has the agent review the own templates among `list` that it has not reviewed yet, with made-up
 * answers in place of the ones an install would ask for. A failure leaves the reading of the text.
 */
export async function learnReviews(
	list: Pick<SourcedTemplate, 'source' | 'template'>[]
): Promise<void> {
	const all = (async () => {
		for (const { source, template: t } of list) {
			if (source !== 'custom') continue;
			const env = envFile({
				...resolveAnswers(t, {}).values,
				...panelValues('review', t.web ? 'review.example' : null)
			});
			await learnReview(t.compose, env).catch(() => undefined);
		}
	})();
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([all, new Promise((done) => (timer = setTimeout(done, REVIEW_WAIT_MS)))]);
	clearTimeout(timer);
}

function itemOf(
	{ source, sourceName, template: t }: SourcedTemplate,
	locale: string,
	installed: number
): StoreItem {
	return {
		ref: templateRef(source, t.id),
		source,
		sourceName,
		id: t.id,
		name: t.name,
		description: localText(t.description, locale),
		category: t.category,
		version: t.version,
		color: t.color,
		website: t.website ?? null,
		fields: t.fields,
		hasWeb: Boolean(t.web),
		domainRequired: t.web?.domain === 'required',
		httpsRequired: t.web?.https === 'required',
		unclaimed: t.web?.unclaimed ?? null,
		installed,
		review: reviewOf(source, t)
	};
}

function installCounts(db: Db): Map<string, number> {
	const counts = new Map<string, number>();
	for (const i of db.select().from(storeInstall).all()) {
		const ref = templateRef(i.source as StoreSource, i.templateId);
		counts.set(ref, (counts.get(ref) ?? 0) + 1);
	}
	return counts;
}

export type StoreQuery = { q: string; category: StoreCategory | null; page: number };

/** One page of the store, searched and filtered on the server: only that page is sent. */
export function searchStore(
	locale: string,
	{ q, category, page }: StoreQuery,
	db: Db = getDb(),
	builtinName = brandName(db)
): StorePage {
	const list = parsed(db).list;
	const categories = STORE_CATEGORIES.filter((c) => list.some((t) => t.template.category === c));
	const needle = q.trim().toLocaleLowerCase(locale);
	const hits = list.filter(
		({ template: t }) =>
			(category === null || t.category === category) &&
			(needle === '' ||
				`${t.id} ${t.name} ${localText(t.description, locale)}`
					.toLocaleLowerCase(locale)
					.includes(needle))
	);
	const pages = Math.max(1, Math.ceil(hits.length / STORE_PAGE_SIZE));
	const at = Math.min(Math.max(1, page), pages);
	const counts = installCounts(db);
	const items = hits
		.slice((at - 1) * STORE_PAGE_SIZE, at * STORE_PAGE_SIZE)
		.map((t) =>
			itemOf(
				t.source === 'builtin' ? { ...t, sourceName: builtinName } : t,
				locale,
				counts.get(templateRef(t.source, t.template.id)) ?? 0
			)
		);
	return { items, total: hits.length, all: list.length, page: at, pages, categories };
}

/** One template as the store shows it; undefined when its source has it no more. */
export function storeItem(ref: string, locale: string, db: Db = getDb()): StoreItem | undefined {
	const t = findTemplate(ref, db);
	return t && itemOf(t, locale, installCounts(db).get(ref) ?? 0);
}
