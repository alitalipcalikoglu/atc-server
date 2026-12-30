// Page actions and data of the Uptime page.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { readReason, renderText } from '#lib/server/notify/text.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { listApps } from '#lib/server/apps/apps.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { audit } from '#lib/server/platform/audit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import {
	appUrl,
	checkInput,
	createCheck,
	deleteCheck,
	newCheckInput,
	newCheckProblem,
	siteUrl,
	getCheck,
	listChecks,
	setCheckEnabled,
	syncChecks,
	updateCheck,
	editUrlProblem
} from '#lib/server/uptime/checks.js';
import { runCheck } from '#lib/server/uptime/probe.js';
import { unseenIn, uptimePercentsKept, forgetPercents } from '#lib/server/uptime/history.js';
import type { UptimeTargets, UptimeView } from '#lib/uptime.js';
import * as m from '#lib/paraglide/messages.js';

/** Every check with the name of what it watches and its uptime, by name. */
export function uptimeViews(): UptimeView[] {
	syncChecks();
	const targets = new Map<string, string>([
		...listSites().map((s) => [`site:${s.id}`, s.name] as const),
		...listApps().map((a) => [`app:${a.id}`, a.name] as const)
	]);
	const percents = uptimePercentsKept();
	const unseen = unseenIn('24h');
	return listChecks()
		.map((c) => ({
			id: c.id,
			kind: c.targetKind,
			name: c.name || c.url,
			target:
				c.targetKind === 'url' ? null : (targets.get(`${c.targetKind}:${c.targetId}`) ?? null),
			url: c.url,
			urlCustom: c.urlCustom,
			enabled: c.enabled,
			targetOn: c.targetOn,
			state: c.state,
			since: c.since,
			lastAt: c.lastAt,
			lastMs: c.lastMs,
			lastError: readReason(c.lastError),
			interval: c.intervalMin,
			downAfter: c.downAfter,
			timeoutSec: Math.round(c.timeoutMs / 1000),
			expectStatus: c.expectStatus,
			keyword: c.keyword,
			percent: percents.get(c.id) ?? { '24h': null, '7d': null, '30d': null },
			unmeasuredMs: unseen.get(c.id)?.unmeasured ?? 0,
			historyFrom: c.historyFrom,
			unmeasuredNow: c.lastAt !== null && c.measuredAt !== c.lastAt && c.lastError !== null
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** What a new check can watch: the sites and the apps of this server. */
export function uptimeTargets(): UptimeTargets {
	const sites = listSites();
	const watched = new Set(
		listChecks().flatMap((c) => (c.targetKind === 'site' ? [c.targetId] : []))
	);
	return {
		unwatched: sites.filter((s) => s.enabled && !watched.has(s.id)).map((s) => s.name),
		sites: sites.map((s) => ({ id: s.id, name: s.name, url: siteUrl(s) })),
		apps: listApps().map((a) => ({ id: a.id, name: a.name, url: appUrl(a) }))
	};
}

/**
 * What a read-only account is shown: a watched address may carry a key of its own, and so may the
 * health path of an app. The addresses to choose from belong to the form, which it does not have.
 */
export function readerUptime<C extends { url: string; name: string; keyword: string | null }>(
	checks: readonly C[],
	{ unwatched }: UptimeTargets
): { checks: C[]; targets: UptimeTargets } {
	return {
		checks: checks.map((c) => {
			const url = c.url.split('?')[0] ?? '';
			return { ...c, keyword: null, url, name: c.name === c.url ? url : c.name };
		}),
		targets: { unwatched, sites: [], apps: [] }
	};
}

type Outcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

const idOnly = z.object({ id: z.string().max(140) }).strict();
const log = (event: RequestEvent, action: string, id: string, detail?: Record<string, unknown>) =>
	audit(signedIn(event).username, `uptime.${action}`, id, detail, event.getClientAddress());

export async function monitorSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, checkInput);
	if (!parsed.data)
		return {
			kind: 'monitorSave',
			ok: false,
			error: m.uptime_error_invalid(),
			fieldErrors: Object.fromEntries(
				Object.keys(parsed.fieldErrors).map((k) => [k, m.uptime_error_field()])
			)
		};
	const row = getCheck(parsed.data.id);
	if (!row) return { kind: 'monitorSave', ok: false, error: m.uptime_error_gone() };
	const problem = editUrlProblem(row, parsed.data.url);
	if (problem)
		return {
			kind: 'monitorSave',
			ok: false,
			error: m.uptime_error_invalid(),
			fieldErrors: {
				url:
					problem === 'invalid'
						? m.uptime_error_url()
						: row.targetKind === 'app'
							? m.uptime_error_host_app()
							: m.uptime_error_host_site()
			}
		};
	updateCheck(parsed.data);
	log(event, 'save', row.id, { url: parsed.data.url, interval: parsed.data.interval });
	return { kind: 'monitorSave', ok: true };
}

export async function monitorRunAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, idOnly);
	const row = parsed.data ? getCheck(parsed.data.id) : undefined;
	if (!row) return { kind: 'monitorRun', ok: false, error: m.uptime_error_gone() };
	const result = await runCheck(row);
	// the sample it wrote is in the figures of the page that loads next
	forgetPercents();
	return {
		kind: 'monitorRun',
		ok: true,
		up: result.ok,
		unmeasured: result.unmeasured === true,
		ms: result.ms,
		error: result.error && renderText(result.error)
	};
}

export async function monitorToggleAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: z.string().max(140), on: z.enum(['true', 'false']) }).strict()
	);
	const row = parsed.data ? getCheck(parsed.data.id) : undefined;
	if (!row || !parsed.data)
		return { kind: 'monitorToggle', ok: false, error: m.uptime_error_gone() };
	const on = parsed.data.on === 'true';
	setCheckEnabled(row.id, on);
	log(event, on ? 'enable' : 'disable', row.id);
	return { kind: 'monitorToggle', ok: true, on };
}

const fieldErrors = (keys: string[]): Record<string, string> =>
	Object.fromEntries(keys.map((k) => [k, m.uptime_error_field()]));

export async function monitorCreateAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, newCheckInput);
	if (!parsed.data)
		return {
			kind: 'monitorCreate',
			ok: false,
			error: m.uptime_error_invalid(),
			fieldErrors: fieldErrors(Object.keys(parsed.fieldErrors))
		};
	const input = parsed.data;
	const problem = newCheckProblem(input);
	if (problem)
		return {
			kind: 'monitorCreate',
			ok: false,
			error: m.uptime_error_invalid(),
			fieldErrors:
				problem === 'target'
					? { target: m.uptime_error_target() }
					: {
							url:
								problem === 'invalid'
									? m.uptime_error_url()
									: input.kind === 'app'
										? m.uptime_error_host_app()
										: m.uptime_error_host_site()
						}
		};
	const id = createCheck(input);
	log(event, 'create', id, { kind: input.kind, target: input.target, url: input.url });
	return { kind: 'monitorCreate', ok: true, id, name: getCheck(id)?.name ?? '' };
}

export async function monitorDeleteAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, idOnly);
	if (!parsed.data || !deleteCheck(parsed.data.id))
		return { kind: 'monitorDelete', ok: false, error: m.uptime_error_gone() };
	log(event, 'delete', parsed.data.id);
	return { kind: 'monitorDelete', ok: true };
}
