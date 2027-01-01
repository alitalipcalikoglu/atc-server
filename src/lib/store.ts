// App store templates: one schema for the built-in ones and the admin's own, shared by the
// server (install) and the template editor (preview). A template is `app.json` (what to ask, which
// service serves the web) plus a compose file that reads the answers as `${KEY}` from the stack's
// `.env`. The panel adds ATC_DOMAIN and ATC_URL (empty without a site) and ATC_HTTPS (true or false).
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { HOST_NAME } from '#lib/shared/domain.js';

export const STORE_CATEGORIES = [
	'cms',
	'files',
	'automation',
	'monitoring',
	'development',
	'security',
	'analytics',
	'productivity',
	'media',
	'communication',
	'other'
] as const;
export type StoreCategory = (typeof STORE_CATEGORIES)[number];

export const FIELD_TYPES = ['text', 'password', 'email', 'domain', 'port', 'select'] as const;

/** Keys the panel sets itself; a template may read them but not ask for them. */
export const PANEL_KEYS = ['ATC_DOMAIN', 'ATC_URL', 'ATC_HTTPS', 'ATC_STACK'] as const;

export const STORE_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** Compose reads names in small letters as well. */
export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** A text in the panel's languages; English is the fallback. */
const text = (max: number) =>
	z.union([
		z.string().trim().min(1).max(max),
		z.object({ en: z.string().trim().min(1).max(max), tr: z.string().trim().min(1).max(max) })
	]);
export type StoreText = z.infer<ReturnType<typeof text>>;
export const localText = (t: StoreText | undefined, locale: string): string =>
	t === undefined ? '' : typeof t === 'string' ? t : locale === 'tr' ? t.tr : t.en;

const field = z
	.object({
		key: z
			.string()
			.regex(ENV_KEY)
			.refine((k) => !(PANEL_KEYS as readonly string[]).includes(k), {
				error: () => m.store_issue_reserved()
			}),
		label: text(60),
		help: text(300).optional(),
		type: z.enum(FIELD_TYPES),
		required: z.boolean().default(false),
		default: z.string().max(500).optional(),
		/** For passwords: made at install when left empty (random, URL-safe). */
		generate: z.boolean().default(false),
		options: z
			.array(z.object({ value: z.string().min(1).max(100), label: text(60) }).strict())
			.max(50)
			.optional()
	})
	.strict()
	.superRefine((f, ctx) => {
		if (f.type === 'select' && !f.options?.length)
			ctx.addIssue({ code: 'custom', message: m.store_issue_select_options(), path: ['options'] });
		if (f.generate && f.type !== 'password')
			ctx.addIssue({ code: 'custom', message: m.store_issue_generate(), path: ['generate'] });
	});
export type StoreField = z.infer<typeof field>;

export const templateSchema = z
	.object({
		id: z.string().regex(STORE_ID),
		name: z.string().trim().min(1).max(60),
		description: text(300),
		category: z.enum(STORE_CATEGORIES),
		/** The template's own version; a higher one offers an update to installed copies. */
		version: z.string().regex(/^\d+(\.\d+){0,2}$/),
		/** Tile colour behind the first letter of the name. */
		color: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.default('#475569'),
		website: z
			.string()
			.url()
			.refine((u) => u.startsWith('https://'), { error: () => m.store_issue_https() })
			.optional(),
		fields: z.array(field).max(30).default([]),
		/** The service and port a site shows; without it the app gets no site. */
		web: z
			.object({
				service: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
				port: z.number().int().min(1).max(65535),
				/** `required`: the app only works at its own domain (it builds its links from it). */
				domain: z.enum(['optional', 'required']).default('optional'),
				/** `required`: browsers do not run the app at a plain http address (Web Crypto). */
				https: z.literal('required').optional(),
				/**
				 * Whoever opens a new one first can take it over (`first`: a first account, a password
				 * everybody knows), or it never asks who somebody is (`always`). The site then opens to the
				 * administrator alone at first (`gate` of the site's rules).
				 */
				unclaimed: z.enum(['first', 'always']).optional()
			})
			.strict()
			.optional(),
		/** Shown after the install, with `${KEY}` replaced by the answers that are not passwords. */
		notes: text(2000).optional(),
		compose: z
			.string()
			.min(10)
			.max(64 * 1024)
	})
	.strict()
	.superRefine((t, ctx) => {
		const keys = t.fields.map((f) => f.key);
		if (new Set(keys).size !== keys.length)
			ctx.addIssue({ code: 'custom', message: m.store_issue_repeat(), path: ['fields'] });
	});
export type StoreTemplate = z.infer<typeof templateSchema>;

/**
 * The fields whose value the compose file puts into an address (`postgres://user:${KEY}@db`): a
 * character that means something there would cut the password short, and the app would not start.
 */
export function addressKeys(compose: string): Set<string> {
	const keys = new Set<string>();
	for (const [, account] of compose.matchAll(/[a-z][a-z0-9+.-]*:\/\/([^\s"'/@]*)@/gi))
		for (const [, key] of (account ?? '').matchAll(/\$\{([A-Za-z_]\w*)[^}]*\}/g))
			if (key) keys.add(key);
	// the servers of Redis read theirs from a line of settings, where a space or a # ends it
	for (const [, key] of compose.matchAll(/REDISCLI_AUTH["']?\s*[:=]\s*["']?\$\{([A-Za-z_]\w*)/g))
		if (key) keys.add(key);
	return keys;
}
/** What stands for itself in an address (RFC 3986, unreserved). */
const PLAIN = /^[A-Za-z0-9._~-]+$/;
export type AnswerProblem = 'required' | 'invalid' | 'address';

/** The answers the install form posts, checked against the template's fields. */
export function answerProblems(
	t: Pick<StoreTemplate, 'fields' | 'compose'>,
	answers: Record<string, string>
): Record<string, AnswerProblem> {
	const out: Record<string, AnswerProblem> = {};
	const inAddress = addressKeys(t.compose);
	for (const f of t.fields) {
		const v = (answers[f.key] ?? '').trim();
		if (v === '') {
			if (f.required && !(f.type === 'password' && f.generate)) out[f.key] = 'required';
			continue;
		}
		if (/[\r\n]/.test(v) || v.length > 500) out[f.key] = 'invalid';
		else if (inAddress.has(f.key) && !PLAIN.test(v)) out[f.key] = 'address';
		else if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) out[f.key] = 'invalid';
		else if (f.type === 'domain' && !isDomain(v)) out[f.key] = 'invalid';
		else if (f.type === 'port' && !(/^\d{1,5}$/.test(v) && +v >= 1 && +v <= 65535))
			out[f.key] = 'invalid';
		else if (f.type === 'select' && !f.options?.some((o) => o.value === v)) out[f.key] = 'invalid';
	}
	return out;
}

/** In the form it is kept in (`typedDomain` of the server makes that of what was typed). */
export const isDomain = (v: string): boolean => HOST_NAME.test(v.toLowerCase());

/** `${KEY}` in text with the given values; unknown keys stay as they are. */
export const fillIn = (s: string, values: Record<string, string>): string =>
	s.replace(/\$\{([A-Za-z_]\w*)\}/g, (all, k: string) => values[k] ?? all);

/** The next version of an own template: 1.2 becomes 1.2.1. */
export const nextVersion = (v: string): string => {
	const p = v.split('.').map(Number);
	while (p.length < 3) p.push(0);
	p[2] += 1;
	return p.join('.');
};

/** A larger dotted version, numerically: 1.10 > 1.9. */
export function newerVersion(a: string, b: string): boolean {
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d !== 0) return d > 0;
	}
	return false;
}

export type StoreSource = 'builtin' | 'custom';

/**
 * What a compose file asks of the server that an admin should see before installing it. `blocked`:
 * the agent refuses the file because of it (root-equivalent); the others are allowed but worth
 * knowing (a container running as root, a folder of the server mounted into it).
 */
export type ComposeFinding = {
	code:
		| 'root'
		| 'image_user'
		| 'privileged'
		| 'host_network'
		| 'host_pid'
		| 'host_ipc'
		| 'host_userns'
		| 'cap_add'
		| 'devices'
		| 'security_opt'
		| 'docker_socket'
		| 'host_path'
		| 'project_path'
		/** A setting the agent refuses that has no line of its own; `detail` names it. */
		| 'refused'
		/** A part that could not be read before the install; `detail` says what. */
		| 'unreadable'
		/** A volume or network of another project. */
		| 'outside'
		/** Images named by a tag, not pinned by digest. */
		| 'image_tag';
	service: string;
	/** The capabilities, the mounted path… */
	detail: string;
	blocked: boolean;
};

/** What the store page shows about a template. */
export type StoreItem = {
	/** Unique across sources: `<source>/<id>`. */
	ref: string;
	source: StoreSource;
	sourceName: string;
	id: string;
	name: string;
	description: string;
	category: StoreCategory;
	version: string;
	color: string;
	website: string | null;
	fields: StoreField[];
	hasWeb: boolean;
	domainRequired: boolean;
	httpsRequired: boolean;
	/** See `web.unclaimed` of a template. */
	unclaimed: 'first' | 'always' | null;
	installed: number;
	/** Security review of an own template's compose file; built-in ones are reviewed with the panel. */
	review: ComposeFinding[];
};

/** Templates on one page of the store. */
export const STORE_PAGE_SIZE = 24;

/** One page of the store as the server searched and filtered it. */
export type StorePage = {
	items: StoreItem[];
	/** Matches over all pages. */
	total: number;
	/** Templates in the store, before search and filter. */
	all: number;
	page: number;
	pages: number;
	/** Categories that have at least one template. */
	categories: StoreCategory[];
};

/**
 * `busy`: a job of the store works on it (an install still fetches its images). `partial`: a container
 * is missing or stands still. `starting`, `unhealthy`: all of them run, and what a health check says.
 * `unknown`: Docker did not answer, which says nothing about the app.
 */
export type StoreInstallState =
	| 'running'
	| 'partial'
	| 'starting'
	| 'unhealthy'
	| 'stopped'
	| 'busy'
	/** A change of it did not end and was not taken back yet. */
	| 'unfinished'
	| 'unknown';

export type StoreInstallView = {
	stack: string;
	ref: string;
	name: string;
	color: string;
	version: string;
	/** The template's version now, when it is newer than the installed one. */
	update: string | null;
	/** The registry has newer images for the same tags (daily check). */
	imageUpdate: boolean;
	/** The template is gone from its source. */
	orphan: boolean;
	state: StoreInstallState;
	site: { id: string; domain: string; https: boolean } | null;
	/** What the new version asks and the answers given so far do not hold; the update waits for them. */
	asks: StoreField[];
	/** The app has pages of its own; `offer`: the domain of a site made for it by hand, or empty. */
	web: { httpsRequired: boolean; offer: string; unclaimed: StoreItem['unclaimed'] } | null;
	/** The domain or HTTPS of its site changed since its address was written into the app. */
	addressOld: boolean;
	/** A failed update left its images pinned to the ones from before. */
	pinned: boolean;
	installedAt: string;
	/** What did not end: an update, or a change of its address. */
	unfinished: 'update' | 'address' | null;
	/** Its compose file is not the one the panel wrote: what the template says may not hold. */
	changed: boolean;
	/** Security review of the compose file an update would write (own templates). */
	review: ComposeFinding[];
	/**
	 * The compose file was edited by hand since the panel wrote it, and a new version would replace
	 * it: the file as it is and the one it would become. Null: not edited, or no new version.
	 */
	edited: { before: string; after: string } | null;
};

type StoreAnswer = { at: string; ok: boolean; status: number | null };
/** How an installed app stands, each thing by itself. */
export type StoreFacts = {
	running: number;
	meant: number;
	healthy: number;
	unhealthy: number;
	starting: number;
	/** Its page, asked from this server; null: it has none. */
	page: StoreAnswer | null;
	/** Each of its addresses, asked of the web server here; none: it has none, or they are closed. */
	sites: (StoreAnswer & {
		/** Whether a browser trusts its certificate; null: plain HTTP, or no answer. */
		trusted: boolean | null;
		/** Where the name leads: to this server, elsewhere, nowhere; null: nobody could tell. */
		dns: 'here' | 'elsewhere' | 'none' | null;
	})[];
};

export const STORE_TABS = ['catalog', 'installed', 'templates'] as const;
export type StoreTab = (typeof STORE_TABS)[number];

/** Where an own template was imported from: what is followed there, and the version taken. */
export const templateSourceSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('image'), image: z.string().min(1).max(300) }).strict(),
	z
		.object({
			kind: z.literal('git'),
			repo: z.string().startsWith('https://').max(500),
			branch: z.string().min(1).max(200),
			path: z.string().min(1).max(300),
			/** What `branch` names; left out by older panels: a branch, or a tag when there is none. */
			ref: z.enum(['heads', 'tags']).optional(),
			revision: z.string().regex(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/)
		})
		.strict(),
	z
		.object({
			kind: z.literal('url'),
			url: z.string().startsWith('https://').max(500),
			revision: z.string().regex(/^[0-9a-f]{64}$/)
		})
		.strict()
]);
export type TemplateSource = z.infer<typeof templateSourceSchema>;

/** The `source` column: the source, when it was last read and what went wrong then. */
export type TemplateSourceState = {
	source: TemplateSource;
	checkedAt: string | null;
	error: string | null;
};
/** The `pending` column: a newer compose file found at the source, not taken yet. */
export type PendingSource = {
	revision: string;
	compose: string;
	web: { service: string; port: number } | null;
	foundAt: string;
};

/** The address a source is shown and opened at. */
export const sourceAddress = (s: TemplateSource): string =>
	s.kind === 'image' ? s.image : s.kind === 'url' ? s.url : `${s.repo} · ${s.branch} · ${s.path}`;

/** What the version waiting at the source changes in the questions, by their keys. */
export type PendingRules = { added: string[]; changed: string[] };

/** An own template as the editor shows it: `app.json` without the compose file, and the file. */
export type OwnTemplateView = {
	rules: PendingRules | null;
	id: string;
	name: string;
	version: string;
	color: string;
	category: StoreCategory;
	app: string;
	compose: string;
	source: TemplateSourceState | null;
	pending: PendingSource | null;
};
export function ownTemplateView(
	t: StoreTemplate,
	source: TemplateSourceState | null = null,
	pending: PendingSource | null = null,
	rules: PendingRules | null = null
): OwnTemplateView {
	const { compose, ...app } = t;
	return {
		source,
		pending,
		rules,
		id: t.id,
		name: t.name,
		version: t.version,
		color: t.color,
		category: t.category,
		app: JSON.stringify(app, null, '\t'),
		compose
	};
}

/** What a new own template starts from. */
export const TEMPLATE_STARTER = {
	app: JSON.stringify(
		{
			id: 'my-app',
			name: 'My app',
			description: { en: 'What it does.', tr: 'Ne işe yarar.' },
			category: 'other',
			version: '1.0.0',
			color: '#2563eb',
			fields: [
				{
					key: 'ADMIN_PASSWORD',
					label: { en: 'Administrator password', tr: 'Yönetici parolası' },
					type: 'password',
					generate: true
				}
			],
			web: { service: 'web', port: 80 },
			notes: { en: 'Open ${ATC_URL}.', tr: '${ATC_URL} adresini açın.' }
		},
		null,
		'\t'
	),
	compose: `services:
  web:
    image: nginx:1
    restart: unless-stopped
    environment:
      ADMIN_PASSWORD: \${ADMIN_PASSWORD}
    volumes:
      - data:/usr/share/nginx/html
volumes:
  data:
`
};
