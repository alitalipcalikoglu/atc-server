// Form actions of a site's "Access and redirects" tab. Every change is loaded into Caddy at once;
// when Caddy refuses it the previous rules are put back, so a broken rule is never kept.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { clearVisits } from '#lib/server/sites/visits.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { keyedTurns } from '#lib/server/platform/turns.js';
import type { RequestEvent } from '@sveltejs/kit';
import { newGate } from '#lib/server/sites/gate.js';
import { z } from 'zod';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import {
	basicAuthInput,
	canonicalMissing,
	maintenanceMessage,
	parseAllow,
	parseCache,
	parseHeaders,
	parseLimits,
	parseOpen,
	parsePaths,
	parseRedirects,
	parseSkip,
	putRulesBack,
	readSiteRules,
	saveSiteRules,
	type LineProblem,
	type Parsed,
	type SiteRules
} from '#lib/server/sites/site-rules.js';
import { listApps } from '#lib/server/apps/apps.js';
import { applyCaddy, caddyAfterUndo } from '#lib/server/caddy/load.js';
import { getSite } from '#lib/server/sites/sites.js';
import { parseDomains } from '#lib/server/sites/site-rows.js';
import { hashSitePassword } from '#lib/server/sites/site-password.js';
import { CANONICAL_CHOICES, WAF_MODES } from '#lib/site-rules.js';
import { lookAtFilter } from '#lib/server/caddy/filter.js';
import { EMPTY_RULES } from '#lib/server/caddy/site-schema.js';
import * as m from '#lib/paraglide/messages.js';

type Outcome =
	| { kind: string; ok: true }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

const problems: Record<LineProblem, () => string> = {
	format: m.siterules_problem_format,
	path: m.siterules_problem_path,
	path_prefix: m.siterules_problem_path_prefix,
	upstream: m.siterules_problem_upstream,
	panel: m.siterules_problem_panel,
	app: m.siterules_problem_app,
	cache_path: m.siterules_problem_cache_path,
	open_path: m.siterules_problem_open_path,
	duration: m.siterules_problem_duration,
	duplicate: m.siterules_problem_duplicate,
	target: m.siterules_problem_target,
	status: m.siterules_problem_status,
	address: m.siterules_problem_address,
	header_name: m.siterules_problem_header_name,
	header_value: m.siterules_problem_header_value,
	header_reserved: m.siterules_problem_header_reserved,
	header_twice: m.siterules_problem_header_twice,
	limit: m.siterules_problem_limit,
	rule: m.siterules_problem_rule,
	too_many: m.siterules_problem_too_many
};

export const lineError = (p: Extract<Parsed<unknown>, { ok: false }>): string =>
	m.siterules_line_error({ line: p.line, problem: problems[p.problem]() });

const fail = (kind: string, fieldErrors?: Record<string, string>): Outcome => ({
	kind,
	ok: false,
	error: m.sites_error_invalid(),
	fieldErrors
});

/**
 * The saves of a site's rules, one at a time. A second save used to read the rules while the first
 * still waited for Caddy: when the first was refused it wrote back the whole set it had read and
 * the second's change was gone, or the refused rule stayed inside what the second had read.
 */
const ruleTurns = keyedTurns();

/** Saves the changed rules, loads Caddy, puts the old rules back when Caddy refuses. */
function apply(
	event: RequestEvent,
	kind: string,
	change: (rules: SiteRules) => SiteRules,
	detail?: Record<string, unknown>
): Promise<Outcome> {
	requireSudo(event);
	return ruleTurns.inTurn(event.params.id ?? '', () => applyNow(event, kind, change, detail));
}

async function applyNow(
	event: RequestEvent,
	kind: string,
	change: (rules: SiteRules) => SiteRules,
	detail?: Record<string, unknown>
): Promise<Outcome> {
	const row = getSite(event.params.id ?? '');
	if (!row) return fail(kind);
	const before = readSiteRules(row);
	// nothing is written over rules that cannot be read: what they were would be lost for good
	if (!before) return { kind, ok: false, error: m.siterules_unreadable_save() };
	const actor = signedIn(event).username;
	saveSiteRules(row.id, change(before));
	const written = getSite(row.id)?.rules;
	try {
		await applyCaddy();
	} catch (err) {
		// only what this save wrote is taken back, never what somebody wrote after it
		if (getSite(row.id)?.rules === written) saveSiteRules(row.id, before);
		caddyAfterUndo(err);
		const error = errMessage(err);
		audit(actor, `sites.rules.${kind}.failed`, row.id, { error }, event.getClientAddress());
		return { kind, ok: false, error: m.sites_error_caddy({ error }) };
	}
	audit(actor, `sites.rules.${kind}`, row.id, detail, event.getClientAddress());
	return { kind, ok: true };
}

async function clearLog(event: RequestEvent, kind: string, gone: boolean): Promise<Outcome> {
	try {
		await clearVisits(event.params.id ?? '', gone);
		return { kind, ok: true };
	} catch (err) {
		return { kind, ok: false, error: m.sitelog_clear_failed({ error: errText(err) }) };
	}
}

async function resetNow(event: RequestEvent): Promise<Outcome> {
	const row = getSite(event.params.id ?? '');
	if (!row) return fail('reset');
	if (readSiteRules(row) !== null)
		return { kind: 'reset', ok: false, error: m.siterules_reset_readable() };
	const actor = signedIn(event).username;
	const kept = row.rules;
	saveSiteRules(row.id, EMPTY_RULES);
	try {
		await applyCaddy();
	} catch (err) {
		// as it was: still closed, and still there to be looked at
		putRulesBack(row.id, kept);
		caddyAfterUndo(err);
		const error = errMessage(err);
		audit(actor, 'sites.rules.reset.failed', row.id, { error }, event.getClientAddress());
		return { kind: 'reset', ok: false, error: m.sites_error_caddy({ error }) };
	}
	audit(actor, 'sites.rules.reset', row.id, undefined, event.getClientAddress());
	return { kind: 'reset', ok: true };
}

/**
 * What needs the panel's own build of Caddy is saved only once that runs: saved before, the page
 * would show a protection that is not there. Taking it away is always possible.
 */
async function withFilter(
	event: RequestEvent,
	kind: string,
	needed: boolean,
	save: () => Promise<Outcome>
): Promise<Outcome> {
	requireSudo(event);
	if (needed && !(await lookAtFilter().catch(() => null)))
		return { kind, ok: false, error: m.siteshield_not_installed() };
	return save();
}

export function siteRulesActions() {
	return {
		rulesLimits: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z.object({ limits: z.string().max(12_000) }).strict()
			);
			if (!parsed.data) return fail('limits');
			const limits = parseLimits(parsed.data.limits);
			if (!limits.ok) return fail('limits', { limits: lineError(limits) });
			return withFilter(event, 'limits', limits.value.length > 0, () =>
				apply(event, 'limits', (r) => ({ ...r, limits: limits.value }), {
					limits: limits.value.map((l) => `${l.path} ${l.events}/${l.seconds}s`)
				})
			);
		},

		rulesWaf: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z
					.object({
						mode: z.enum(WAF_MODES),
						skip: z.string().max(4000),
						open: z.string().max(12_000)
					})
					.strict()
			);
			if (!parsed.data) return fail('waf');
			const { mode } = parsed.data;
			const skip = parseSkip(parsed.data.skip);
			if (!skip.ok) return fail('waf', { skip: lineError(skip) });
			const open = parseOpen(parsed.data.open);
			if (!open.ok) return fail('waf', { open: lineError(open) });
			const waf = { mode, skip: skip.value, open: open.value };
			return withFilter(event, 'waf', mode !== 'off', () =>
				apply(event, 'waf', (r) => ({ ...r, waf }), waf)
			);
		},

		/**
		 * The way out for rules that cannot be read: all of them go, the site opens as one without
		 * rules. Only for such a site; readable rules are changed one by one.
		 */
		rulesReset: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const parsed = await parseForm(event.request, z.object({}).strict());
			if (!parsed.data) return fail('reset');
			return ruleTurns.inTurn(event.params.id ?? '', () => resetNow(event));
		},

		rulesRedirects: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z
					.object({
						canonical: z.enum(CANONICAL_CHOICES),
						// shown for sites with automatic HTTPS only: without it the saved choice stays
						https: z.enum(['0', '1']).optional(),
						redirects: z.string().max(60_000)
					})
					.strict()
			);
			if (!parsed.data) return fail('redirects');
			const row = getSite(event.params.id ?? '');
			if (row && canonicalMissing(parseDomains(row), parsed.data.canonical))
				return fail('redirects', { canonical: m.siterules_canonical_missing() });
			const redirects = parseRedirects(parsed.data.redirects);
			if (!redirects.ok) return fail('redirects', { redirects: lineError(redirects) });
			return apply(
				event,
				'redirects',
				(r) => ({
					...r,
					canonical: parsed.data.canonical,
					https: parsed.data.https ? parsed.data.https === '1' : r.https,
					redirects: redirects.value
				}),
				{
					canonical: parsed.data.canonical,
					...(parsed.data.https ? { https: parsed.data.https === '1' } : {}),
					redirects: redirects.value.length
				}
			);
		},

		rulesAuth: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				basicAuthInput.extend({ confirm: z.string().max(200) }).strict()
			);
			if (!parsed.data)
				return fail('auth', {
					...(parsed.fieldErrors.user ? { user: m.siterules_auth_user_error() } : {}),
					...(parsed.fieldErrors.password ? { password: m.siterules_auth_password_error() } : {})
				});
			const { user, password, confirm } = parsed.data;
			if (password !== confirm) return fail('auth', { confirm: m.account_password_mismatch() });
			const hash = await hashSitePassword(password);
			return apply(event, 'auth', (r) => ({ ...r, auth: { user, hash } }), { user });
		},

		rulesAuthClear: (event: RequestEvent): Promise<Outcome> =>
			apply(event, 'auth.clear', (r) => ({ ...r, auth: null })),

		rulesAllow: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z.object({ allow: z.string().max(20_000) }).strict()
			);
			if (!parsed.data) return fail('allow');
			const allow = parseAllow(parsed.data.allow);
			if (!allow.ok) return fail('allow', { allow: lineError(allow) });
			return apply(event, 'allow', (r) => ({ ...r, allow: allow.value }), {
				networks: allow.value
			});
		},

		rulesMaintenance: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(event.request, z.object({ on: z.enum(['0', '1']) }).strict());
			if (!parsed.data) return fail('maintenance');
			const on = parsed.data.on === '1';
			return apply(event, on ? 'maintenance.on' : 'maintenance.off', (r) => ({
				...r,
				maintenance: { ...r.maintenance, on }
			}));
		},

		rulesMaintenanceText: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z.object({ message: maintenanceMessage }).strict()
			);
			if (!parsed.data) return fail('maintenance.text', { message: m.siterules_message_error() });
			const message = parsed.data.message;
			return apply(event, 'maintenance.text', (r) => ({
				...r,
				maintenance: { ...r.maintenance, message }
			}));
		},

		rulesPaths: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z.object({ paths: z.string().max(40_000) }).strict()
			);
			if (!parsed.data) return fail('paths');
			const paths = parsePaths(
				parsed.data.paths,
				listApps().map((a) => a.id)
			);
			if (!paths.ok) return fail('paths', { paths: lineError(paths) });
			return apply(event, 'paths', (r) => ({ ...r, paths: paths.value }), {
				paths: paths.value.map((p) => `${p.path} ${p.to}`)
			});
		},

		rulesCache: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z.object({ cache: z.string().max(40_000) }).strict()
			);
			if (!parsed.data) return fail('cache');
			const cache = parseCache(parsed.data.cache);
			if (!cache.ok) return fail('cache', { cache: lineError(cache) });
			return apply(event, 'cache', (r) => ({ ...r, cache: cache.value }), {
				rules: cache.value.map((c) => `${c.match.join(' ')} ${c.seconds}`)
			});
		},

		rulesPurge: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(event.request, z.object({ on: z.enum(['0', '1']) }).strict());
			if (!parsed.data) return fail('purge');
			const on = parsed.data.on === '1';
			return apply(event, on ? 'purge.on' : 'purge.off', (r) => ({ ...r, purge: on }));
		},

		/** The site opens to everybody. It is closed again by no action: maintenance does that. */
		gateOff: (event: RequestEvent): Promise<Outcome> =>
			apply(event, 'gate.off', (r) => ({ ...r, gate: null, gateUntil: null })),
		gateNew: (event: RequestEvent): Promise<Outcome> =>
			apply(event, 'gate.new', (r) => (r.gate ? { ...r, ...newGate() } : r)),

		/** Turning the log off removes what it holds: nothing would throw it away any more. */
		rulesLog: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(event.request, z.object({ on: z.enum(['0', '1']) }).strict());
			if (!parsed.data) return fail('log');
			const on = parsed.data.on === '1';
			const outcome = await apply(event, on ? 'log.on' : 'log.off', (r) => ({ ...r, log: on }));
			return outcome.ok && !on ? clearLog(event, 'log.off', true) : outcome;
		},

		rulesLogQuery: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(event.request, z.object({ on: z.enum(['0', '1']) }).strict());
			if (!parsed.data) return fail('logQuery');
			const on = parsed.data.on === '1';
			return apply(event, on ? 'logQuery.on' : 'logQuery.off', (r) => ({ ...r, logQuery: on }));
		},

		logClear: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const id = getSite(event.params.id ?? '')?.id;
			if (!id) return fail('log.clear');
			const outcome = await clearLog(event, 'log.clear', false);
			if (outcome.ok)
				audit(signedIn(event).username, 'sites.log.clear', id, undefined, event.getClientAddress());
			return outcome;
		},

		rulesHeaders: async (event: RequestEvent): Promise<Outcome> => {
			const parsed = await parseForm(
				event.request,
				z.object({ headers: z.string().max(40_000) }).strict()
			);
			if (!parsed.data) return fail('headers');
			const headers = parseHeaders(parsed.data.headers);
			if (!headers.ok) return fail('headers', { headers: lineError(headers) });
			return apply(event, 'headers', (r) => ({ ...r, headers: headers.value }), {
				names: headers.value.map((h) => h.name)
			});
		}
	};
}
