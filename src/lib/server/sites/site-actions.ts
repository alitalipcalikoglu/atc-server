// Form-action bodies shared by /sites and /sites/[id]: parse, mutate the `site` row, push the whole
// Caddy config, audit. A Caddy rejection (or a failed provisioning) restores the previous row, so the
// database never describes a config the proxy refused.
import { changedSince } from '#lib/server/platform/revision.js';
import { goneTo } from '#lib/server/platform/gone.js';
import { needNameHere, PanelNameError } from '#lib/server/panel/panel-dns.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { clearLeftover, freeSiteName, noteLeftover } from '#lib/server/sites/site-leftovers.js';
import { dropDeploys } from '#lib/server/apps/deploy-records.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { deleteJobKind, deployRunning, startDeploy } from '#lib/server/apps/deploy-jobs.js';
import { pointAtServer, removeServerRecords } from '#lib/server/dns/records.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { handOver, JobConflictError, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { firstCerts, removeUnusedCerts, renewCert, tlsDomains } from '#lib/server/sites/certs.js';
import {
	guarded as runGuarded,
	invalid as refused,
	refusedAs,
	startAudited,
	type Outcome
} from '#lib/server/platform/action-kit.js';
import { domainSchema } from '#lib/server/caddy/site-schema.js';
import { panelDomainInput, setPanelDomain } from '#lib/server/panel/panel-domain.js';
import { panelRouting } from '#lib/server/panel/panel-routing.js';
import { CANONICAL_CHOICES } from '#lib/site-rules.js';
import { provisionSite, siteDir, siteSource } from '#lib/server/sites/site-deploy.js';
import { mirrorDir, removeMirror, siteMirrorId } from '#lib/server/git/git-access.js';
import { buildHome, removeBuilder } from '#lib/server/sites/site-build.js';
import { removeGone } from '#lib/server/host/remove-files.js';
import { dropHook } from '#lib/server/apps/deploy-hooks.js';
import { applyCaddy, caddyAfterUndo } from '#lib/server/caddy/load.js';
import {
	createSite,
	siteIdFor,
	deleteSite,
	putSiteBack,
	getSite,
	PANEL_TARGET,
	setSiteEnabled,
	setSiteTls,
	siteInput,
	SiteError,
	slugSchema,
	siteRevision,
	updateSite
} from '#lib/server/sites/sites.js';
import { parseDomains } from '#lib/server/sites/site-rows.js';
import {
	checkContainer,
	probeSite,
	resolveContainerSites
} from '#lib/server/sites/container-sites.js';
import { clearVisits } from '#lib/server/sites/visits.js';
import { watchSite } from '#lib/server/uptime/checks.js';
import * as m from '#lib/paraglide/messages.js';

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
		try {
			if (row.kind === 'static') await provisionSite(row);
			if (row.kind === 'container') await resolveContainerSites();
			await applyCaddy();
		} catch (err) {
			putSiteBack(id, undefined, row);
			caddyAfterUndo(err);
			await freeSiteName(id).catch(() => undefined);
			throw err;
		}
		clearLeftover(id);
		// asked for in the dialog: each domain is pointed here; one that cannot be is reported, the
		// site stays
		const dns = read.dns ? await pointDomains(parseDomains(getSite(id)!)) : null;
		if (read.watch) watchSite(id);
		return { id, warning: await containerWarning(id), dns };
	});
}

/** Deletes the records of each domain that point here; one that fails comes back with its reason. */
async function dropRecords(
	domains: readonly string[],
	emit: (line: string) => void
): Promise<{ removed: string[]; failed: { domain: string; error: string }[] }> {
	const removed: string[] = [];
	const failed: { domain: string; error: string }[] = [];
	for (const domain of domains)
		try {
			if ((await removeServerRecords(domain)) > 0) removed.push(domain);
		} catch (err) {
			failed.push({ domain, error: errMessage(err) });
			emit(m.sites_delete_dns_failed({ domain, error: errMessage(err) }));
		}
	if (removed.length) emit(m.sites_delete_dns_done({ domains: removed.join(', ') }));
	return { removed, failed };
}

/** Points every domain at this server; the ones that fail come back with the provider's reason. */
export async function pointDomains(
	domains: readonly string[]
): Promise<{ pointed: string[]; failed: { domain: string; error: string }[] }> {
	const pointed: string[] = [];
	const failed: { domain: string; error: string }[] = [];
	for (const domain of domains)
		try {
			await pointAtServer(domain);
			pointed.push(domain);
		} catch (err) {
			failed.push({ domain, error: errMessage(err) });
		}
	return { pointed, failed };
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
		try {
			if (row.kind === 'static' && previous?.kind !== 'static') await provisionSite(row);
			if (row.kind === 'container') await resolveContainerSites();
			await applyCaddy();
		} catch (err) {
			putSiteBack(id.data, previous, row);
			caddyAfterUndo(err);
			throw err;
		}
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
		try {
			await applyCaddy();
		} catch (err) {
			putSiteBack(id, previous, written);
			caddyAfterUndo(err);
			throw err;
		}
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
		try {
			await applyCaddy();
			return on ? { jobId: firstCerts(previous).id } : undefined;
		} catch (err) {
			putSiteBack(id, previous, written);
			caddyAfterUndo(err);
			throw err;
		}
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
	let dnsDrop: Awaited<ReturnType<typeof dropRecords>> | null = null;
	const previous = getSite(parsed.data.id);
	if (!previous) return invalid('delete');
	// a deploy still writes the site's next release: deleting under it leaves a half
	if (deployRunning('site', previous.id))
		return { kind: 'delete', ok: false, error: m.sites_delete_busy() };
	if (runningJob(deleteJobKind('site', previous.id)))
		return { kind: 'delete', ok: false, error: m.sites_delete_running() };
	return guarded(event, 'delete', previous.id, async () => ({
		...(await handOver(
			startJob(
				deleteJobKind('site', previous.id),
				async (emit, signal) => {
					emit(`removing ${previous.id} from Caddy`);
					// written down before the record goes: a stop or a restart from here on leaves
					// files that the next start of the panel removes
					noteLeftover(previous.id);
					const putBack = deleteSite(previous.id);
					try {
						await applyCaddy();
					} catch (err) {
						// put back unless a site of that name was made meanwhile
						putBack();
						caddyAfterUndo(err);
						clearLeftover(previous.id);
						throw err;
					}
					// the site is gone for good now: its deploy records and their logs go with it, or a
					// site made under the same name later would show them as its own history
					dropDeploys('site', previous.id);
					await dropHook('site', previous.id, siteSource(previous));
					// asked for in the confirm: the records pointing here go; a failure is only reported
					if (dropDns) dnsDrop = await dropRecords(parseDomains(previous), emit);
					// The files go last: a refused config keeps the site and its releases. A proxy or app site
					// may have been static before, so this does not depend on the kind; most have no directory.
					// The record is gone by now, so what cannot be deleted is said by name: the job ends
					// as failed, and the folder can be deleted from the Files page.
					const left = async (path: string, work: Promise<void>) =>
						work.catch((err: unknown) => {
							if (signal.aborted) throw err;
							throw new Error(
								`the site is removed, but ${path} could not be deleted and is still on the disk: ${errMessage(err)}`
							);
						});
					await left(`/var/log/caddy/site-${previous.id}.log`, clearVisits(previous.id, true));
					await left(
						mirrorDir(siteMirrorId(previous.id)),
						removeMirror(siteMirrorId(previous.id), agent)
					);
					await left(buildHome(previous.id), removeBuilder(previous.id, agent));
					emit(`deleting ${siteDir(previous.id)}`);
					await left(
						siteDir(previous.id),
						removeGone(agent, siteDir(previous.id), {
							recursive: true,
							timeoutMs: UNLIMITED_MS,
							signal
						})
					);
					clearLeftover(previous.id);
				},
				{ exclusive: true, cancellable: true }
			)
		)),
		// finished in time: the page says what happened to the records; otherwise the job log does
		dnsDrop
	}));
}

export type PanelOutcome =
	| { kind: 'panel'; ok: true; origin: string; changed: boolean; saved: boolean }
	| {
			kind: 'panel';
			ok: false;
			error: string;
			fieldErrors?: Record<string, string>;
			/** The name does not lead here: the form offers to change the address all the same. */
			nameElsewhere?: boolean;
	  };

/** Changes the panel's own address; the restart follows ~1.5 s later, so the page shows a countdown. */
export async function panelDomainAction(event: RequestEvent): Promise<PanelOutcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				domain: z.string().trim().max(253),
				tls: z.enum(['0', '1']),
				// shown with HTTPS only: without it the saved choice stays
				https: z.enum(['0', '1']).optional(),
				// shown with a domain only: without it the saved choice stays
				canonical: z.enum(CANONICAL_CHOICES).optional(),
				anyway: z.enum(['0', '1']).optional()
			})
			.strict()
	);
	if (!parsed.data) return { kind: 'panel', ok: false, error: m.sites_error_invalid() };
	const input = panelDomainInput.safeParse({
		domain: parsed.data.domain.toLowerCase(),
		tls: parsed.data.tls === '1',
		https: parsed.data.https ? parsed.data.https === '1' : panelRouting().https,
		canonical: parsed.data.canonical ?? panelRouting().canonical
	});
	if (!input.success) {
		const message = m.sites_panel_error_domain();
		return { kind: 'panel', ok: false, error: message, fieldErrors: { domain: message } };
	}
	const actor = signedIn(event).username;
	try {
		const r = await setPanelDomain(input.data, {
			host: event.request.headers.get('host'),
			...(parsed.data.anyway === '1' ? {} : { leadsHere: needNameHere })
		});
		audit(
			actor,
			'sites.panel_domain',
			input.data.domain || '-',
			{ tls: input.data.tls, https: input.data.https, canonical: input.data.canonical },
			event.getClientAddress()
		);
		return { kind: 'panel', ok: true, ...r };
	} catch (err) {
		if (err instanceof PanelNameError)
			return {
				kind: 'panel',
				ok: false,
				error: err.message,
				fieldErrors: { domain: m.panel_domain_check() },
				nameElsewhere: true
			};
		audit(
			actor,
			'sites.panel_domain.failed',
			input.data.domain || '-',
			{ error: errMessage(err) },
			event.getClientAddress()
		);
		if (err instanceof SiteError) {
			const message = m.sites_panel_error_conflict();
			return { kind: 'panel', ok: false, error: message, fieldErrors: { domain: message } };
		}
		return { kind: 'panel', ok: false, error: m.sites_error_caddy({ error: errText(err) }) };
	}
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
	const actor = signedIn(event).username;
	try {
		const job = startDeploy('site', row.id, { kind, actor, releaseDir });
		audit(
			actor,
			`site.deploy.${kind}`,
			row.id,
			{ job: job.id, releaseDir },
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: job.id };
	} catch (err) {
		if (err instanceof JobConflictError)
			return { kind, ok: false, error: m.sites_deploy_running(), reason: 'conflict' };
		return { kind, ok: false, error: errText(err) };
	}
}

/** Deploys a static site from its Git source: the button of its page, and the API. */
export function deploySiteAction(event: RequestEvent): SiteOutcome {
	requireSudo(event);
	const row = ownStaticSite(event.params.id);
	if (siteSource(row)?.kind !== 'git')
		return refusedAs('conflict', 'git', m.sites_deploy_no_source());
	return startSiteDeploy(event, 'git');
}
