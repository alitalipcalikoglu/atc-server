// Form actions and data of Backups › Backup service.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { DEPOT_KEEP_DAYS, DEPOT_QUIET_DAYS, type DepotView } from '#lib/depot.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { getDb } from '#lib/server/db/index.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { statusFor } from '#lib/server/docker/docker-actions.js';
import { shownContainers } from '#lib/server/docker/docker.js';
import { needsDocker } from '#lib/server/docker/needs-docker.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { DEPOT_STACK } from '#lib/shared/depot-stack.js';
import { typedDomain } from '#lib/server/caddy/site-schema.js';
import { isDomain } from '#lib/store.js';
import {
	addClient,
	codeOf,
	containersOf,
	depotAddress,
	depotSite,
	depotState,
	depotWorkRunning,
	DomainTaken,
	editClient,
	FolderRefused,
	installDepot,
	removeClient,
	removeDepot,
	switchDepot
} from './service.js';
import { getClient, getDepot, leaves, listClients } from './store.js';
import { lookAtClients } from './watch.js';

const AREA = 'depot';

/** What is said under one field of the form. */
const refused = (field: string, err: Error) => ({
	error: err.message,
	fieldErrors: { [field]: err.message }
});

export async function depotView(event: Pick<RequestEvent, 'cookies'>): Promise<DepotView> {
	const s = getDepot();
	const docker = await statusFor(event).catch(() => null);
	const rows = listClients();
	const containers =
		s?.enabled && docker?.running && !depotWorkRunning()
			? await shownContainers().catch(() => null)
			: null;
	return {
		dockerReady: docker ? docker.installed && docker.running : null,
		dns: dnsSettings() !== null,
		service: s
			? {
					state: depotState(
						s.enabled,
						containers,
						containersOf(rows.filter((c) => !leaves(c)).length)
					),
					enabled: s.enabled,
					// where they are, not the folder that was chosen for it
					folder: `${s.folder}/${DEPOT_STACK}`,
					address: depotAddress(),
					siteId: depotSite()?.id ?? null,
					leaving: s.leaving === true && !depotWorkRunning()
				}
			: null,
		clients: rows.map((c) => ({
			user: c.user,
			name: c.name,
			keepDays: c.keepDays,
			maxBytes: c.maxBytes,
			quietDays: c.quietDays,
			usedBytes: c.usedBytes,
			lastBackupAt: c.lastBackupAt,
			leaving: leaves(c) && !depotWorkRunning()
		}))
	};
}

const flag = z.enum(['true', 'false']);

export async function depotInstallAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'depotInstall';
	const p = await parseForm(
		event.request,
		z
			.object({
				folder: z.string().trim().max(400),
				domain: z.string().max(253).transform(typedDomain),
				https: flag,
				dns: flag.default('false')
			})
			.strict()
	);
	if (!p.data) return invalid(kind, m.error_form_invalid(), p.fieldErrors);
	const { folder, domain, https, dns } = p.data;
	const errors: Record<string, string> = {};
	if (!/^\/[^/]/.test(folder) || /\/\.\.?(\/|$)|\/\//.test(folder))
		errors.folder = m.backup_error_folder();
	if (!isDomain(domain)) errors.domain = m.depot_error_domain();
	if (Object.keys(errors).length) return invalid(kind, m.error_form_invalid(), errors);
	const missing = await needsDocker(kind);
	if (missing) return missing;
	return guarded(
		event,
		AREA,
		kind,
		domain,
		async () => {
			const job = await installDepot({
				folder: folder.replace(/\/+$/, ''),
				domain,
				https: https === 'true',
				dns: dns === 'true'
			});
			return { jobId: job.id };
		},
		{ folder },
		(err) =>
			err instanceof DomainTaken
				? refused('domain', err)
				: err instanceof FolderRefused
					? refused('folder', err)
					: null
	);
}

const GB = 1024 ** 3;
const clientShape = {
	name: z.string().trim().min(1).max(60),
	keepDays: z.coerce.number().refine((v) => (DEPOT_KEEP_DAYS as readonly number[]).includes(v)),
	quietDays: z.coerce.number().refine((v) => (DEPOT_QUIET_DAYS as readonly number[]).includes(v)),
	max: z.string().trim().max(12),
	maxUnit: z.enum(['MB', 'GB'])
};
const userField = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);

/** Under a gigabyte a limit is a mistake: the first backup of a panel alone may not fit. */
const MIN_BYTES = GB;
/** Null: no limit; undefined: not a size that can be kept to. */
function limitOf(value: string, unit: 'MB' | 'GB'): number | null | undefined {
	if (value === '') return null;
	const bytes = Number(value) * (unit === 'GB' ? GB : 1024 ** 2);
	return Number.isSafeInteger(bytes) && bytes >= MIN_BYTES ? bytes : undefined;
}

type ClientForm = z.output<z.ZodObject<typeof clientShape>>;
const limitsOf = (d: ClientForm, maxBytes: number | null) => ({
	name: d.name,
	keepDays: d.keepDays,
	quietDays: d.quietDays,
	maxBytes
});

export async function depotAddAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'depotAdd';
	const p = await parseForm(event.request, z.object(clientShape).strict());
	if (!p.data) return invalid(kind, m.error_form_invalid(), p.fieldErrors);
	const maxBytes = limitOf(p.data.max, p.data.maxUnit);
	if (maxBytes === undefined)
		return invalid(kind, m.error_form_invalid(), { max: m.depot_error_max() });
	const limits = limitsOf(p.data, maxBytes);
	return guarded(event, AREA, kind, limits.name, async () => {
		const { job, user } = await addClient(limits);
		return { jobId: job.id, user };
	});
}

export async function depotEditAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'depotEdit';
	const p = await parseForm(event.request, z.object({ ...clientShape, user: userField }).strict());
	if (!p.data) return invalid(kind, m.error_form_invalid(), p.fieldErrors);
	const { user } = p.data;
	const maxBytes = limitOf(p.data.max, p.data.maxUnit);
	if (maxBytes === undefined)
		return invalid(kind, m.error_form_invalid(), { max: m.depot_error_max() });
	const limits = limitsOf(p.data, maxBytes);
	return guarded(event, AREA, kind, user, () => {
		const job = editClient(user, limits);
		return job ? { jobId: job.id } : {};
	});
}

export async function depotRemoveClientAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'depotRemoveClient';
	const p = await parseForm(
		event.request,
		z.object({ user: userField, removeData: flag }).strict()
	);
	if (!p.data) return invalid(kind, m.error_form_invalid());
	const { user } = p.data;
	const data = p.data.removeData === 'true';
	return startAudited(
		event,
		AREA,
		kind,
		user,
		() => removeClient(user, data),
		m.depot_error_busy(),
		{},
		{ data }
	);
}

/** The code is a way in: every time it is shown is written down. */
export async function depotCodeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'depotCode';
	const p = await parseForm(event.request, z.object({ user: userField }).strict());
	const c = p.data && getClient(p.data.user, getDb());
	if (!c || leaves(c)) return invalid(kind, m.depot_error_client_gone());
	return guarded(event, AREA, kind, c.user, () => ({ code: codeOf(c) }));
}

export async function depotLookAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, AREA, 'depotLook', 'depot', () => lookAtClients());
}

export async function depotSwitchAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'depotSwitch';
	const p = await parseForm(event.request, z.object({ on: flag }).strict());
	if (!p.data) return invalid(kind, m.error_form_invalid());
	const on = p.data.on === 'true';
	return startAudited(
		event,
		AREA,
		kind,
		on ? 'on' : 'off',
		() => switchDepot(on),
		m.depot_error_busy()
	);
}

export async function depotRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'depotRemove';
	const p = await parseForm(event.request, z.object({ removeData: flag }).strict());
	if (!p.data) return invalid(kind, m.error_form_invalid());
	const data = p.data.removeData === 'true';
	return startAudited(
		event,
		AREA,
		kind,
		'depot',
		() => removeDepot(data),
		m.depot_error_busy(),
		{},
		{ data }
	);
}
