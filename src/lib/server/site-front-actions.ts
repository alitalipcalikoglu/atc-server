// Form-action bodies of what stands in front of the sites: certificates the owner uploads and the
// proxies whose word on the visitor's address is believed. Every change is loaded into Caddy at once
// and taken back when Caddy refuses it.
import { errMessage } from '#lib/server/error-text.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { guarded, invalid, type Outcome } from '#lib/server/action-kit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/forms.js';
import type { Db } from '#lib/server/db/index.js';
import { oneAtATime } from '#lib/server/one-at-a-time.js';
import { parseAllow } from '#lib/server/site-rules.js';
import { lineError } from '#lib/server/site-rules-actions.js';
import { applyCaddy } from '#lib/server/sites.js';
import {
	proxySettings,
	refreshCloudflareRanges,
	saveProxySettings,
	type ProxySettings
} from '#lib/server/trusted-proxies.js';
import {
	addUploadedCert,
	CertInputError,
	readPair,
	type CertProblem
} from '#lib/server/uploaded-certs.js';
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
			throw new Error(m.sites_error_caddy({ error: errMessage(e) }), { cause: e });
		}
		return next;
	});
}

async function saveProxies(
	event: RequestEvent,
	kind: string,
	change: (now: ProxySettings) => ProxySettings
): Promise<Outcome> {
	return guarded(
		event,
		'sites',
		kind,
		change(proxySettings()).cloudflare ? 'cloudflare' : '-',
		async () => void (await changeProxies(change)),
		{ ranges: change(proxySettings()).ranges }
	);
}

export async function proxyCloudflareAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ on: z.enum(['0', '1']) }).strict());
	if (!parsed.data) return invalid('proxyCloudflare', m.sites_error_invalid());
	const cloudflare = parsed.data.on === '1';
	const r = await saveProxies(event, 'proxy_cloudflare', (now) => ({ ...now, cloudflare }));
	// the list built into the panel may be old: the current one follows, without the page waiting
	if (r.ok && cloudflare)
		void refreshCloudflareRanges()
			.then((changed) => (changed ? applyCaddy() : undefined))
			.catch(() => undefined);
	return r;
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
