// Pure helpers of the certificates page: which certificate serves which domain, how long it lasts and
// which ones nothing uses any more.
import { certCovers, certStatus, type Cert, type CertKind } from '#lib/sites.js';

export type CertFile = Cert & { id: string; issuer: string; notBefore: string };
/** A domain that Caddy must serve with HTTPS, and whose it is; `site` is the name of a site. */
export type TlsDomain = {
	domain: string;
	owner: 'panel' | 'mail' | 'site';
	site: string | null;
};
export type CertRow = {
	/** Storage id; null while the domain still waits for its first certificate. */
	id: string | null;
	domain: string;
	issuer: string | null;
	notBefore: string | null;
	notAfter: string | null;
	/** Whole days left; negative after the end. */
	daysLeft: number | null;
	/** Around when Caddy renews it by itself: the start of the last third of its life. */
	renewsAt: string | null;
	state: CertKind;
	used: boolean;
	/** The site names that use it (empty for the panel's own certificate). */
	sites: string[];
	panel: boolean;
	mail: boolean;
	/** Why the last try to get it failed (wildcard certificates the panel gets itself). */
	problem?: string | null;
	/** The owner uploaded it: the panel does not renew it, and it can be removed while in use. */
	uploaded?: boolean;
};

const DAY_MS = 86_400_000;

export function certRows(
	certs: readonly CertFile[],
	wanted: readonly TlsDomain[],
	now: number,
	warnDays: number
): CertRow[] {
	// each domain is served by one certificate: the covering one that lasts longest
	const servedBy = new Map<string, TlsDomain[]>();
	const waiting: TlsDomain[] = [];
	for (const w of wanted) {
		const best = certs
			.filter((c) => !c.idle && certCovers(c, w.domain))
			.sort((a, b) => Date.parse(b.notAfter) - Date.parse(a.notAfter))[0];
		if (best) servedBy.set(best.id, [...(servedBy.get(best.id) ?? []), w]);
		else waiting.push(w);
	}
	const owners = (list: readonly TlsDomain[]) => ({
		sites: [...new Set(list.flatMap((w) => (w.site === null ? [] : [w.site])))],
		panel: list.some((w) => w.owner === 'panel'),
		mail: list.some((w) => w.owner === 'mail')
	});
	const rows: CertRow[] = certs.map((c) => {
		const users = servedBy.get(c.id) ?? [];
		const start = Date.parse(c.notBefore);
		const end = Date.parse(c.notAfter);
		return {
			id: c.id,
			domain: c.domain,
			issuer: c.issuer,
			notBefore: c.notBefore,
			notAfter: c.notAfter,
			daysLeft: Math.floor((end - now) / DAY_MS),
			renewsAt: new Date(start + ((end - start) * 2) / 3).toISOString(),
			state: certStatus({
				tls: 'auto',
				domains: [c.domain],
				certs: [{ ...c, idle: false }],
				now,
				warnDays
			}).kind,
			used: users.length > 0,
			...owners(users)
		};
	});
	for (const w of waiting)
		rows.push({
			id: null,
			domain: w.domain,
			issuer: null,
			notBefore: null,
			notAfter: null,
			daysLeft: null,
			renewsAt: null,
			state: 'renewal_due',
			used: true,
			...owners([w])
		});
	return rows.sort(
		(a, b) => Number(b.used) - Number(a.used) || a.domain.localeCompare(b.domain, 'en')
	);
}
