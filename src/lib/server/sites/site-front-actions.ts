// Form-action bodies of what stands in front of the sites: certificates the owner uploads and the
// proxies whose word on the visitor's address is believed. Every change is loaded into Caddy at once
// and taken back when Caddy refuses it.
import { errMessage } from '#lib/server/platform/error-text.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import {
	caddyOptions,
	MAX_HEADER_NAMES,
	parseHeaderNames,
	saveCaddyOptions,
	type CaddyOptions,
	type HeaderNamesProblem
} from '#lib/server/caddy/options.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import type { Db } from '#lib/server/db/index.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { parseAllow } from '#lib/server/sites/site-rules.js';
import { lineError } from '#lib/server/sites/site-rules-actions.js';
import { applyCaddy, caddyAfterUndo, lookForProxies } from '#lib/server/caddy/load.js';
import { lookAtNames } from '#lib/server/sites/names.js';
import {
	ClientCaError,
	proxySettings,
	readClientCa,
	refreshCloudflareRanges,
	saveProxySettings,
	type ProxySettings
} from '#lib/server/sites/trusted-proxies.js';
import { CLOUDFLARE_MODES, type ClientCaProblem } from '#lib/cloudflare.js';
import {
	addUploadedCert,
	CertInputError,
	readPair,
	type CertProblem
} from '#lib/server/sites/uploaded-certs.js';
import * as m from '#lib/paraglide/messages.js';

const problems: Record<CertProblem, () => string> = {
	cert: m.certs_upload_error_cert,
	key: m.certs_upload_error_key,
	key_encrypted: m.certs_upload_error_key_encrypted,
	mismatch: m.certs_upload_error_mismatch,
	expired: m.certs_upload_error_expired,
	not_yet: m.certs_upload_error_not_yet,
	names: m.certs_upload_error_names,
	chain: m.certs_upload_error_chain,
	chain_expired: m.certs_upload_error_chain_expired
};
const KEY_PROBLEMS: readonly CertProblem[] = ['key', 'key_encrypted', 'mismatch'];

export async function uploadCertAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ cert: z.string().max(60_000), key: z.string().max(20_000) }).strict()
	);
	if (!parsed.data) return invalid('uploadCert', m.sites_error_invalid());
	const input = parsed.data;
	try {
		const { names } = readPair(input.cert, input.key);
		const r = await guarded(event, 'sites', 'cert_upload', names.join(', '), () =>
			addUploadedCert(input, applyCaddy)
		);
		return r.ok ? r : { ...r, error: m.sites_error_caddy({ error: r.error }) };
	} catch (e) {
		if (!(e instanceof CertInputError)) throw e;
		const field = KEY_PROBLEMS.includes(e.problem) ? 'key' : 'cert';
		return invalid('uploadCert', m.sites_error_invalid(), { [field]: problems[e.problem]() });
	}
}

/** One change of the trusted proxies at a time: each starts from what the one before left. */
const proxyTurn = oneAtATime();

/**
 * Changes the trusted proxies and loads them; a change Caddy refuses is taken back. In turn, so a
 * change never starts from settings another one is about to replace, and taken back only while
 * the settings are still the ones it wrote.
 */
export function changeProxies(
	change: (now: ProxySettings) => ProxySettings,
	apply: () => Promise<unknown> = () => applyCaddy(),
	db?: Db
): Promise<ProxySettings> {
	return proxyTurn(async () => {
		const before = proxySettings(db);
		const next = change(before);
		saveProxySettings(next, db);
		try {
			await apply();
		} catch (e) {
			if (JSON.stringify(proxySettings(db)) === JSON.stringify(next)) saveProxySettings(before, db);
			caddyAfterUndo(e, apply);
			throw new Error(m.sites_error_caddy({ error: errMessage(e) }), { cause: e });
		}
		return next;
	});
}

async function saveProxies(
	event: RequestEvent,
	kind: string,
	change: (now: ProxySettings) => ProxySettings,
	apply?: () => Promise<unknown>
): Promise<Outcome> {
	const next = change(proxySettings());
	return guarded(
		event,
		'sites',
		kind,
		`cloudflare: ${next.cloudflare === 'auto' ? 'auto' : next.cloudflare ? 'on' : 'off'}`,
		async () => void (await changeProxies(change, apply)),
		{ ranges: next.ranges, certificate: next.clientCa ? 'required' : 'not required' }
	);
}

const caProblems: Record<ClientCaProblem, () => string> = {
	none: m.sites_proxy_ca_error_none,
	key: m.sites_proxy_ca_error_key,
	invalid: m.sites_proxy_ca_error_invalid,
	not_ca: m.sites_proxy_ca_error_not_ca,
	expired: m.sites_proxy_ca_error_expired,
	many: m.sites_proxy_ca_error_many
};

/** From here on a connection from Cloudflare must show a certificate of the pasted authority. */
export async function proxyClientCaAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ ca: z.string().max(32_768) }).strict());
	if (!parsed.data) return invalid('proxyClientCa', m.sites_error_invalid());
	try {
		const { pem } = readClientCa(parsed.data.ca);
		const r = await saveProxies(event, 'proxy_client_ca', (now) => ({ ...now, clientCa: pem }));
		// whom the certificate is asked of is Cloudflare's list: the current one follows
		if (r.ok)
			void refreshCloudflareRanges()
				.then((changed) => (changed ? applyCaddy() : undefined))
				.catch(() => undefined);
		return r;
	} catch (e) {
		if (!(e instanceof ClientCaError)) throw e;
		return invalid('proxyClientCa', m.sites_error_invalid(), { ca: caProblems[e.problem]() });
	}
}

export async function proxyClientCaRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return saveProxies(event, 'proxy_client_ca_remove', ({ cloudflare, ranges }) => ({
		cloudflare,
		ranges
	}));
}

export async function proxyCloudflareAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ mode: z.enum(CLOUDFLARE_MODES) }).strict()
	);
	if (!parsed.data) return invalid('proxyCloudflare', m.sites_error_invalid());
	const { mode } = parsed.data;
	const cloudflare = mode === 'auto' ? 'auto' : mode === 'on';
	const r = await saveProxies(
		event,
		'proxy_cloudflare',
		(now) => ({ ...now, cloudflare }),
		// "auto" is settled before Caddy is loaded: what the page shows next is what counts
		async () => {
			if (cloudflare === 'auto') await lookAtNames();
			await applyCaddy();
		}
	);
	// the list built into the panel may be old: the current one follows, without the page waiting
	if (r.ok && cloudflare !== false)
		void refreshCloudflareRanges()
			.then((changed) => (changed ? applyCaddy() : undefined))
			.catch(() => undefined);
	return r;
}

/** "Yenile" of the card: the names are looked up now instead of at the next half hour. */
export async function proxyLookAction(): Promise<Outcome> {
	try {
		await lookForProxies();
		return { kind: 'proxyLook', ok: true };
	} catch (e) {
		return { kind: 'proxyLook', ok: false, error: m.sites_error_caddy({ error: errMessage(e) }) };
	}
}

/** One change of Caddy's own settings at a time; a change Caddy refuses is taken back. */
const optionsTurn = oneAtATime();
function changeOptions(
	event: RequestEvent,
	kind: string,
	target: string,
	change: (now: CaddyOptions) => CaddyOptions
): Promise<Outcome> {
	return guarded(event, 'sites', kind, target, () =>
		optionsTurn(async () => {
			const before = caddyOptions();
			const next = change(before);
			saveCaddyOptions(next);
			try {
				await applyCaddy();
			} catch (e) {
				if (JSON.stringify(caddyOptions()) === JSON.stringify(next)) saveCaddyOptions(before);
				caddyAfterUndo(e);
				throw new Error(m.sites_error_caddy({ error: errMessage(e) }), { cause: e });
			}
		})
	);
}

/** The address the certificate authorities get; empty takes it away. */
export async function caddyEmailAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ email: z.union([z.literal(''), z.email().max(254)]) }).strict()
	);
	if (!parsed.data)
		return invalid('caddyEmail', m.sites_error_invalid(), { email: m.sites_caddy_email_error() });
	const email = parsed.data.email.toLowerCase();
	return changeOptions(event, 'caddy_email', email ? 'set' : 'removed', ({ headers }) => ({
		headers,
		...(email ? { email } : {})
	}));
}

const headerNameProblems: Record<HeaderNamesProblem, (p: { name: string }) => string> = {
	name: m.sites_caddy_headers_error_name,
	plain: m.sites_caddy_headers_error_plain,
	too_many: () => m.sites_caddy_headers_error_many({ max: MAX_HEADER_NAMES })
};

/** The request headers with `_` or `.` in their names that reach the sites. */
export async function caddyHeadersAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ headers: z.string().max(5000) }).strict()
	);
	if (!parsed.data) return invalid('caddyHeaders', m.sites_error_invalid());
	const names = parseHeaderNames(parsed.data.headers);
	if (!names.ok)
		return invalid('caddyHeaders', m.sites_error_invalid(), {
			headers: headerNameProblems[names.problem]({ name: names.name })
		});
	return changeOptions(event, 'caddy_headers', names.value.join(', ') || 'none', (now) => ({
		...now,
		headers: names.value
	}));
}

export async function proxyRangesAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ ranges: z.string().max(20_000) }).strict()
	);
	if (!parsed.data) return invalid('proxyRanges', m.sites_error_invalid());
	const ranges = parseAllow(parsed.data.ranges);
	if (!ranges.ok)
		return invalid('proxyRanges', m.sites_error_invalid(), { ranges: lineError(ranges) });
	// a network this wide would let every visitor write their own address
	if (ranges.value.some((r) => /\/[0-7]$/.test(r)))
		return invalid('proxyRanges', m.sites_error_invalid(), { ranges: m.sites_proxy_error_wide() });
	return saveProxies(event, 'proxy_ranges', (now) => ({ ...now, ranges: ranges.value }));
}
