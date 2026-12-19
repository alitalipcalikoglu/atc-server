// Page actions and data of Sites › Monitoring.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { listApps } from '#lib/server/apps.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { audit } from '#lib/server/audit.js';
import { parseForm } from '#lib/server/forms.js';
import { listSites } from '#lib/server/sites.js';
import {
	checkInput,
	getCheck,
	listChecks,
	runCheck,
	setCheckEnabled,
	syncChecks,
	updateCheck,
	uptimePercents,
	urlProblem
} from '#lib/server/uptime.js';
import type { UptimeView } from '#lib/uptime.js';
import * as m from '#lib/paraglide/messages.js';

/** Every check with its target's name and uptime, sites first, then by name. */
export function uptimeViews(): UptimeView[] {
	syncChecks();
	const names = new Map<string, string>([
		...listSites().map((s) => [`site:${s.id}`, s.name] as const),
		...listApps().map((a) => [`app:${a.id}`, a.name] as const)
	]);
	const percents = uptimePercents();
	return listChecks()
		.map((c) => ({
			id: c.id,
			kind: c.targetKind,
			name: names.get(c.id) ?? c.targetId,
			url: c.url,
			enabled: c.enabled,
			targetOn: c.targetOn,
			state: c.state,
			since: c.since,
			lastAt: c.lastAt,
			lastMs: c.lastMs,
			lastError: c.lastError,
			interval: c.intervalMin,
			timeoutSec: Math.round(c.timeoutMs / 1000),
			expectStatus: c.expectStatus,
			keyword: c.keyword,
			percent: percents.get(c.id) ?? { '24h': null, '7d': null, '30d': null }
		}))
		.sort((a, b) => a.kind.localeCompare(b.kind) * -1 || a.name.localeCompare(b.name));
}

type Outcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

const idOnly = z.object({ id: z.string().max(140) }).strict();
const log = (event: RequestEvent, action: string, id: string, detail?: Record<string, unknown>) =>
	audit(event.locals.user!.username, `uptime.${action}`, id, detail, event.getClientAddress());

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
	const problem = urlProblem(row, parsed.data.url);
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
	return { kind: 'monitorRun', ok: true, up: result.ok, ms: result.ms, error: result.error };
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
