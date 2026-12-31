// Form-action bodies shared by /sites and /sites/[id]: parse, mutate the `site` row, push the whole
// Caddy config, audit. A Caddy rejection (or a failed provisioning) restores the previous row, so the
// database never describes a config the proxy refused.
import { type DnsDrop, removeSite } from '#lib/server/sites/site-remove.js';
import * as m from '#lib/paraglide/messages.js';
import { deleteJobKind, deployRunning, startDeploy } from '#lib/server/apps/deploy-jobs.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { caddyOrUndo, loadOrUndo } from '#lib/server/caddy/load-or-undo.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { domainSchema } from '#lib/server/caddy/site-schema.js';
import {
	type Outcome,
	invalid as refused,
	refusedAs,
	guarded as runGuarded,
	startAudited
} from '#lib/server/platform/action-kit.js';
import { errText } from '#lib/server/platform/error-text.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { goneTo } from '#lib/server/platform/gone.js';
import { handOver, runningJob } from '#lib/server/platform/jobs.js';
import { changedSince } from '#lib/server/platform/revision.js';
import { firstCerts, removeUnusedCerts, renewCert, tlsDomains } from '#lib/server/sites/certs.js';
import {
	checkContainer,
	probeSite,
	resolveContainerSites
} from '#lib/server/sites/container-sites.js';
import { provisionSite, siteDir, siteSource } from '#lib/server/sites/site-deploy.js';
import { pointDomains } from '#lib/server/sites/site-dns.js';
import { clearLeftover, freeSiteName, noteLeftover } from '#lib/server/sites/site-leftovers.js';
import { parseDomains } from '#lib/server/sites/site-rows.js';
import {
	createSite,
	getSite,
	PANEL_TARGET,
	putSiteBack,
	setSiteEnabled,
	setSiteTls,
	SiteError,
	siteIdFor,
	siteInput,
	siteRevision,
	slugSchema,
	updateSite
} from '#lib/server/sites/sites.js';
import { watchSite } from '#lib/server/uptime/checks.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

export type SiteOutcome = Outcome;

const FIELDS = new Set([
	'id',
	'name',
	'domains',
	'kind',
	'upstream',
	'appId',
	'container',
	'containerPort',
	'tls',
	'spa',
	'upstreamVerify',
	'dns',
	'watch',
	'seen'
]);

const fieldMessage: Record<string, () => string> = {
	name: m.sites_error_name,
	domains: m.sites_error_domains,
	upstream: m.sites_error_upstream,
	appId: m.sites_error_app,
	container: m.sites_error_container,
	containerPort: m.sites_error_container_port
};

const invalid = (kind: string, fieldErrors: Record<string, string> = {}): SiteOutcome => ({
	kind,
	ok: false,
	error: m.sites_error_invalid(),
	fieldErrors
});

function fieldFailure(err: SiteError) {
	const message =
		err.field === 'domains'
			? m.sites_error_domain_taken({ domains: err.message })
			: err.message === PANEL_TARGET
				? m.sites_error_panel()
				: (fieldMessage[err.field]?.() ?? err.message);
	return { error: message, fieldErrors: { [err.field]: message } };
}

async function readSiteForm(event: RequestEvent, kind: string) {
	const parsed = await parseForm(event.request, z.record(z.string(), z.string().max(10_000)));
	if (!parsed.data) return { ok: false as const, outcome: invalid(kind) };
	const raw = parsed.data;
	if (Object.keys(raw).some((k) => !FIELDS.has(k)))
		return { ok: false as const, outcome: invalid(kind) };
	const { id, dns, watch, seen, ...rest } = raw;
	const { upstreamVerify, ...fields } = rest;
	const result = siteInput.safeParse({
		...fields,
		spa: rest.spa === '1',
		...(upstreamVerify === undefined ? {} : { upstreamVerify: upstreamVerify === '1' })
	});
	if (!result.success) {
		const fieldErrors: Record<string, string> = {};
		for (const issue of result.error.issues) {
			const key = String(issue.path[0] ?? '_form');
			fieldErrors[key] ??=
				issue.message === PANEL_TARGET
					? m.sites_error_panel()
					: (fieldMessage[key]?.() ?? m.sites_error_invalid());
		}
		return { ok: false as const, outcome: invalid(kind, fieldErrors) };
	}
	return {
		ok: true as const,
		id,
		seen,
		input: result.data,
		dns: dns === '1',
		watch: watch === '1'
	};
}

/** What the visitor would meet on a site just bound to a container; null when all is well. */
async function containerWarning(id: string): Promise<string | null> {
	const row = getSite(id);
	if (row?.kind !== 'container') return null;
	if (!row.upstream) return m.sites_container_warn_stopped({ name: row.container ?? '' });
	const domains = parseDomains(row);
	const answer = await probeSite(row.upstream, domains, row.tls === 'auto');
	if (answer.kind === 'silent')
		return m.sites_container_warn_silent({ port: row.containerPort ?? 0 });
	if (answer.kind === 'redirect')
		return m.sites_container_warn_redirect({
			to: answer.to,
			address: `${row.tls === 'auto' ? 'https' : 'http'}://${domains[0]}`
		});
	return null;
}

const guarded = (
	event: RequestEvent,
	kind: string,
	target: string,
	work: Parameters<typeof runGuarded>[4]
): Promise<SiteOutcome> =>
	runGuarded(event, 'sites', kind, target, work, undefined, (err) =>
		err instanceof SiteError
			? fieldFailure(err)
			: { error: m.sites_error_caddy({ error: errText(err) }) }
	);

export async function createSiteAction(event: RequestEvent): Promise<SiteOutcome> {
	requireSudo(event);
	const read = await readSiteForm(event, 'create');
	if (!read.ok) return read.outcome;
	const input = read.input;
	let id = '';
	return guarded(event, 'create', input.name, async () => {
		if (input.kind === 'container') await checkContainer(input.container, input.containerPort);
		// files a deleted site of this name left behind go before the new site takes the name
		const next = siteIdFor(input.name);
		await freeSiteName(next).catch((err: unknown) => {
			throw new Error(m.sites_error_leftover({ path: siteDir(next), error: errText(err) }), {
				cause: err
			});
		});
		const row = createSite(input);
		id = row.id;
		// written down until the site is there: a refused one leaves no folder behind
		noteLeftover(id);
		const load = async () => {
			if (row.kind === 'static') await provisionSite(row);
			if (row.kind === 'container') await resolveContainerSites();
			await applyCaddy();
		};
		await loadOrUndo(() => putSiteBack(id, undefined, row), load).catch(async (err: unknown) => {
			await freeSiteName(id).catch(() => undefined);
			throw err;
		});
		clearLeftover(id);
		// asked for in the dialog: each domain is pointed here; one that cannot be is reported, the
		// site stays
		const dns = read.dns ? await pointDomains(parseDomains(getSite(id)!)) : null;
		if (read.watch) watchSite(id);
		return { id, warning: await containerWarning(id), dns };
	});
}

export async function updateSiteAction(event: RequestEvent): Promise<SiteOutcome> {
	requireSudo(event);
	const read = await readSiteForm(event, 'update');
	if (!read.ok) return read.outcome;
	const input = read.input;
	const id = slugSchema.safeParse(read.id);
	if (!id.success) return invalid('update');
	const previous = getSite(id.data);
	if (previous && changedSince(read.seen, siteRevision(previous)))
		return { ...invalid('update'), error: m.form_changed_meanwhile() };
	return guarded(event, 'update', id.data, async () => {
		// a container that is gone for now may stay chosen
		if (input.kind === 'container')
			await checkContainer(
				input.container,
				input.containerPort,
				input.container === previous?.container
			);
		const row = updateSite(id.data, input);
		await loadOrUndo(
			() => putSiteBack(id.data, previous, row),
			async () => {
				if (row.kind === 'static' && previous?.kind !== 'static') await provisionSite(row);
				if (row.kind === 'container') await resolveContainerSites();
				await applyCaddy();
			}
		);
		// visitors came over http until now: as with the switch, HTTPS goes off again when the issuer
		// refuses. A new name of a site that has HTTPS already closes nothing for the others
		const follow = row.enabled && row.tls === 'auto' && previous?.tls === 'none';
		return {
			warning: await containerWarning(id.data),
			...(follow ? { jobId: firstCerts(row).id } : {})
		};
	});
}

export async function toggleSiteAction(event: RequestEvent): Promise<SiteOutcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: slugSchema, enabled: z.enum(['0', '1']) }).strict()
	);
	if (!parsed.data) return invalid('toggle');
	const { id, enabled } = parsed.data;
	const previous = getSite(id);
	if (!previous) return invalid('toggle');
	return guarded(event, enabled === '1' ? 'enable' : 'disable', id, async () => {
		setSiteEnabled(id, enabled === '1');
		const written = getSite(id);
		await caddyOrUndo(() => putSiteBack(id, previous, written));
	});
}

/** Switches HTTPS of one site; switching it on goes on as a job that follows the certificate. */
export async function httpsAction(event: RequestEvent): Promise<SiteOutcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: slugSchema, value: z.enum(['0', '1']) }).strict()
	);
	if (!parsed.data) return invalid('https');
	const { id, value } = parsed.data;
	const on = value === '1';
	const previous = getSite(id);
	if (!previous || (on && !previous.enabled)) return invalid('https');
	return guarded(event, on ? 'https_on' : 'https_off', id, async () => {
		setSiteTls(id, on ? 'auto' : 'none');
		const written = getSite(id);
		return loadOrUndo(
			() => putSiteBack(id, previous, written),
			async () => {
				await applyCaddy();
				return on ? { jobId: firstCerts(previous).id } : undefined;
			}
		);
	});
}

export async function deleteSiteAction(event: RequestEvent): Promise<SiteOutcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: slugSchema, dns: z.enum(['0', '1']).optional() }).strict()
	);
	if (!parsed.data) return invalid('delete');
	const dropDns = parsed.data.dns === '1';
	let dnsDrop: DnsDrop | null = null;
	const previous = getSite(parsed.data.id);
	if (!previous) return invalid('delete');
	// a deploy still writes the site's next release: deleting under it leaves a half
	if (deployRunning('site', previous.id))
		return { kind: 'delete', ok: false, error: m.sites_delete_busy() };
	if (runningJob(deleteJobKind('site', previous.id)))
		return { kind: 'delete', ok: false, error: m.sites_delete_running() };
	return guarded(event, 'delete', previous.id, async () => ({
		...(await handOver(removeSite(previous, dropDns, (r) => (dnsDrop = r)))),
		// finished in time: the page says what happened to the records; otherwise the job log does
		dnsDrop
	}));
}

/** Replaces the certificate of a served domain as a job (Caddy waits for the issuer). */
export async function renewCertAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ domain: domainSchema }).strict());
	const domain = parsed.data?.domain;
	if (!domain || !tlsDomains().some((d) => d.domain === domain))
		return refused('renewCert', m.sites_error_invalid());
	return startAudited(
		event,
		'sites',
		'cert_renew',
		domain,
		() => renewCert(domain),
		m.certs_error_running()
	);
}

/** Deletes one unused certificate (`id`) or all of them (empty). */
export async function removeCertsAction(event: RequestEvent): Promise<SiteOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: z.string().max(400) }).strict());
	if (!parsed.data) return invalid('removeCerts');
	const { id } = parsed.data;
	return guarded(event, 'cert_remove', id || '*', async () => ({
		count: await removeUnusedCerts(id || undefined)
	}));
}

/** The static site of the page: only such a one has deploys and releases. */
export function ownStaticSite(id: string | undefined) {
	const row = getSite(id ?? '');
	if (!row || row.kind !== 'static') goneTo('/sites');
	return row;
}

export function startSiteDeploy(
	event: RequestEvent,
	kind: 'git' | 'rollback',
	releaseDir?: string
): SiteOutcome {
	const row = ownStaticSite(event.params.id);
	const started = startAudited(
		event,
		'site',
		`deploy.${kind}`,
		row.id,
		() => startDeploy('site', row.id, { kind, actor: signedIn(event).username, releaseDir }),
		m.sites_deploy_running(),
		{},
		{ releaseDir }
	);
	return { ...started, kind };
}

/** Deploys a static site from its Git source: the button of its page, and the API. */
export function deploySiteAction(event: RequestEvent): SiteOutcome {
	requireSudo(event);
	const row = ownStaticSite(event.params.id);
	if (siteSource(row)?.kind !== 'git')
		return refusedAs('conflict', 'git', m.sites_deploy_no_source());
	return startSiteDeploy(event, 'git');
}
