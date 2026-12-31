// The DNS records a site gets and leaves behind.
import * as m from '#lib/paraglide/messages.js';
import { pointAtServer, removeServerRecords } from '#lib/server/dns/records.js';
import { errMessage } from '#lib/shared/error-message.js';

/** Deletes the records of each domain that point here; one that fails comes back with its reason. */
export async function dropRecords(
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
