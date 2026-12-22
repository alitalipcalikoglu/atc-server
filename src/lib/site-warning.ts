import { toast } from '#lib/toast.js';
import * as m from '#lib/paraglide/messages.js';

/** A site that was saved but needs attention: stays until it is closed, there is something to do. */
export function showSiteWarning(warning: unknown): void {
	if (typeof warning === 'string') toast.warning(warning, { duration: Infinity });
}

type DnsResult = { pointed: string[]; failed: { domain: string; error: string }[] };
const isDnsResult = (v: unknown): v is DnsResult =>
	typeof v === 'object' && v !== null && Array.isArray((v as DnsResult).pointed);

/** What pointing the domains on creation did: the pointed ones, and each one that failed and why. */
export function showDnsResult(result: unknown): void {
	if (!isDnsResult(result)) return;
	if (result.pointed.length)
		toast.success(m.sites_dns_pointed({ domains: result.pointed.join(', ') }));
	for (const f of result.failed)
		toast.warning(m.sites_dns_failed({ domain: f.domain, error: f.error }), {
			duration: Infinity
		});
}

type DropResult = { removed: string[]; failed: { domain: string; error: string }[] };
const isDropResult = (v: unknown): v is DropResult =>
	typeof v === 'object' && v !== null && Array.isArray((v as DropResult).removed);

/** What deleting a site's DNS records did: the cleared names, and each one that failed and why. */
export function showDnsDropResult(result: unknown): void {
	if (!isDropResult(result)) return;
	if (result.removed.length)
		toast.success(m.sites_delete_dns_done({ domains: result.removed.join(', ') }));
	for (const f of result.failed)
		toast.warning(m.sites_delete_dns_failed({ domain: f.domain, error: f.error }), {
			duration: Infinity
		});
}
