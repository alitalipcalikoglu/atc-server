// DigitalOcean's DNS API (v2) with an API token. Requests go only to api.digitalocean.com. The token
// needs the scopes domain:read, domain:create, domain:update and domain:delete.
// https://docs.digitalocean.com/reference/api/reference/domain-records/
import { answerOf, askApi, type Method } from './ask.js';
import { fullName, withDot, withinZone, withoutDot } from './names.js';
import { plainTxt } from './txt.js';
import { DnsError, type DnsProvider, type DnsRecord, type NewRecord } from './types.js';

const API = 'https://api.digitalocean.com/v2';
const PER_PAGE = 200;
const PAGES = 200;
/** Seconds; its own default of 1800 would hold a moved site half an hour. */
const TTL = 300;

type DoRecord = { id: number; type: string; name: string; data: string; priority: number | null };
type Page = { links?: { pages?: { next?: string } } };

export function digitalocean(token: string): DnsProvider {
	async function call<T extends object>(
		method: Method,
		path: string,
		body?: unknown
	): Promise<T | null> {
		const res = await askApi(`${API}${path}`, token, method, body);
		if (res.status === 204) return null;
		// already gone is what was asked for
		if (res.status === 404 && method === 'DELETE') return null;
		const said = answerOf<T & { message?: string }>(res, 'DigitalOcean');
		if (res.status < 300) return said;
		const message = said.message ?? `HTTP ${res.status}`;
		// the token, its scopes or the value of a record: the user fixes these
		if ([400, 401, 403, 422].includes(res.status)) throw new DnsError(message);
		throw new Error(`DigitalOcean: ${message}`);
	}
	/** Every page of a list, which stands under `key`. */
	async function all<T>(path: string, key: string): Promise<T[]> {
		const out: T[] = [];
		for (let page = 1; page <= PAGES; page++) {
			const joint = path.includes('?') ? '&' : '?';
			const said = await call<Page>('GET', `${path}${joint}per_page=${PER_PAGE}&page=${page}`);
			out.push(...((said as Record<string, T[]> | null)?.[key] ?? []));
			if (!said?.links?.pages?.next) break;
		}
		return out;
	}
	const recordsOf = (zone: string) => `/domains/${encodeURIComponent(zone)}/records`;
	return {
		async zones() {
			const domains = await all<{ name: string }>('/domains', 'domains');
			return domains.map((d) => ({ id: d.name.toLowerCase(), name: d.name.toLowerCase() }));
		},
		async records(zone, name) {
			const asked = `${recordsOf(zone.id)}?name=${encodeURIComponent(name.toLowerCase())}`;
			const found = await all<DoRecord>(asked, 'domain_records');
			return found
				.map((r) => toRecord(r, fullName(zone, r.name)))
				.filter((r) => r.name === name.toLowerCase());
		},
		async create(zone, record) {
			const body = toBody(record, withinZone(zone, record.name));
			const said = await call<{ domain_record: DoRecord }>('POST', recordsOf(zone.id), body);
			return toRecord(said!.domain_record, record.name);
		},
		async update(zone, id, record) {
			const body = toBody(record, withinZone(zone, record.name));
			const path = `${recordsOf(zone.id)}/${encodeURIComponent(id)}`;
			const said = await call<{ domain_record: DoRecord }>('PUT', path, body);
			return toRecord(said!.domain_record, record.name);
		},
		async remove(zone, id) {
			await call('DELETE', `${recordsOf(zone.id)}/${encodeURIComponent(id)}`);
		}
	};
}

const toBody = (r: NewRecord, name: string) => ({
	type: r.type,
	name,
	// (a text as it is: it makes the quotes and the pieces itself)
	data: r.type === 'TXT' ? plainTxt(r.content) : withDot(r.type, r.content),
	ttl: TTL,
	...(r.priority === undefined ? {} : { priority: r.priority })
});
const toRecord = (r: DoRecord, name: string): DnsRecord => ({
	id: String(r.id),
	type: r.type,
	name,
	content: r.type === 'TXT' ? plainTxt(r.data) : withoutDot(r.type, r.data),
	proxied: false,
	...(r.type === 'MX' && r.priority !== null ? { priority: r.priority } : {})
});
