// DNS in Hetzner's Cloud API with an API token of the project (Read & Write). Requests go only to
// api.hetzner.cloud. Hetzner keeps the records of one name and type as a set, without numbers of
// their own: a record is known here by its name, its type and what it says.
// https://docs.hetzner.cloud/reference/cloud#zone-rrsets
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { answerOf, askApi, type Method } from './ask.js';
import { withDot, withinZone, withoutDot } from './names.js';
import { plainTxt, quotedTxt } from './txt.js';
import {
	DnsError,
	type DnsProvider,
	type DnsRecord,
	type DnsZone,
	type NewRecord
} from './types.js';

const API = 'https://api.hetzner.cloud/v1';
const PER_PAGE = 50;
const PAGES = 200;
/** Another change of the same zone is under way: nothing was done. */
const BUSY = [409, 423];
/** A change is under way at Hetzner after its answer; how often and how long it is asked about. */
export const settle = { times: 30, waitMs: 500 };

type Value = { value: string; comment?: string };
type RrSet = { name: string; type: string; records: Value[] };
type Action = { id: number; status: string; error?: { message?: string } | null };
type Listed = { meta?: { pagination?: { next_page?: number | null } } };

const toValue = (r: NewRecord): string => {
	if (r.type === 'TXT') return quotedTxt(plainTxt(r.content));
	if (r.type === 'MX') return `${r.priority ?? 10} ${withDot('MX', r.content)}`;
	return withDot(r.type, r.content);
};
function read(type: string, value: string): Pick<DnsRecord, 'content' | 'priority'> {
	if (type === 'TXT') return { content: plainTxt(value) };
	const mx = type === 'MX' ? /^(\d+)\s+(\S+)$/.exec(value) : null;
	if (mx) return { content: withoutDot('MX', mx[2]), priority: Number(mx[1]) };
	return { content: withoutDot(type, value) };
}
/** One spelling for what can be written in several: an IPv6 address, a name. */
function meaning(type: string, value: string): string {
	const { content, priority } = read(type, value);
	if (isIP(content) === 6) return new URL(`http://[${content}]`).hostname;
	return type === 'TXT' ? content : `${priority ?? ''} ${content.toLowerCase()}`;
}
const markOf = (type: string, value: string): string =>
	createHash('sha256').update(meaning(type, value)).digest('hex').slice(0, 32);
const toRecord = (name: string, short: string, type: string, value: string): DnsRecord => ({
	id: `${short}/${type}/${markOf(type, value)}`,
	type,
	name,
	proxied: false,
	...read(type, value)
});

export function hetzner(token: string): DnsProvider {
	async function call<T extends object>(
		method: Method,
		path: string,
		body?: unknown
	): Promise<T | null> {
		const res = await askApi(`${API}${path}`, token, method, body, BUSY);
		if (res.status === 404) return null;
		const said = answerOf<T & { error?: { message?: string } }>(res, 'Hetzner');
		if (res.status < 300) return said;
		const message = said.error?.message ?? `HTTP ${res.status}`;
		// the token, its permission or the value of a record: the user fixes these
		if ([400, 401, 403, 422, 423].includes(res.status)) throw new DnsError(message);
		throw new Error(`Hetzner: ${message}`);
	}
	async function all<T>(path: string, key: string): Promise<T[]> {
		const out: T[] = [];
		for (let page = 1; page <= PAGES; page++) {
			const joint = path.includes('?') ? '&' : '?';
			const said = await call<Listed>('GET', `${path}${joint}per_page=${PER_PAGE}&page=${page}`);
			out.push(...((said as Record<string, T[]> | null)?.[key] ?? []));
			if (!said?.meta?.pagination?.next_page) break;
		}
		return out;
	}
	const setsOf = (zone: DnsZone) => `/zones/${encodeURIComponent(zone.id)}/rrsets`;
	/** Changes a set and waits until Hetzner says it is done. */
	async function change(
		zone: DnsZone,
		short: string,
		type: string,
		what: 'add_records' | 'remove_records' | 'set_records',
		records: Value[]
	): Promise<void> {
		const path = `${setsOf(zone)}/${encodeURIComponent(short)}/${type}/actions/${what}`;
		let action = (await call<{ action: Action }>('POST', path, { records }))?.action;
		if (!action) throw new DnsError(`Hetzner has no ${type} record ${short} in ${zone.name}`);
		for (let n = 0; action.status === 'running' && n < settle.times; n++) {
			await sleep(settle.waitMs);
			action = (await call<{ action: Action }>('GET', `/actions/${action.id}`))?.action ?? action;
		}
		if (action.status === 'error')
			throw new DnsError(action.error?.message ?? 'Hetzner could not make the change');
	}
	/** The set a record is in, and its place there; -1: it is gone or says something else by now. */
	async function find(zone: DnsZone, id: string) {
		const [short, type, mark] = id.split('/');
		const path = `${setsOf(zone)}/${encodeURIComponent(short)}/${encodeURIComponent(type)}`;
		const values = (await call<{ rrset: RrSet }>('GET', path))?.rrset.records ?? [];
		return { short, type, values, at: values.findIndex((v) => markOf(type, v.value) === mark) };
	}
	async function create(zone: DnsZone, record: NewRecord): Promise<DnsRecord> {
		const short = withinZone(zone, record.name);
		const value = toValue(record);
		await change(zone, short, record.type, 'add_records', [{ value }]);
		return toRecord(record.name, short, record.type, value);
	}
	return {
		async zones() {
			const zones = await all<{ id: number; name: string; mode: string }>('/zones', 'zones');
			// a secondary zone is a copy: its records are changed somewhere else
			return zones
				.filter((z) => z.mode !== 'secondary')
				.map((z) => ({ id: String(z.id), name: z.name.toLowerCase() }));
		},
		async records(zone, name) {
			const short = withinZone(zone, name);
			const sets = await all<RrSet>(`${setsOf(zone)}?name=${encodeURIComponent(short)}`, 'rrsets');
			return sets
				.filter((s) => s.name === short)
				.flatMap((s) => s.records.map((v) => toRecord(name.toLowerCase(), short, s.type, v.value)));
		},
		create,
		async update(zone, id, record) {
			const { short, type, values, at } = await find(zone, id);
			if (at < 0) throw new DnsError(`${record.name}: the record was changed in the meantime`);
			// a record of another kind or name lives in another set
			if (type !== record.type || short !== withinZone(zone, record.name)) {
				await change(zone, short, type, 'remove_records', [{ value: values[at].value }]);
				return create(zone, record);
			}
			const value = toValue(record);
			const next = [
				...values.filter((v, i) => i !== at && markOf(type, v.value) !== markOf(type, value)),
				{ value }
			];
			await change(zone, short, type, 'set_records', next);
			return toRecord(record.name, short, type, value);
		},
		async remove(zone, id) {
			const { short, type, values, at } = await find(zone, id);
			if (at < 0) return;
			await change(zone, short, type, 'remove_records', [{ value: values[at].value }]);
		}
	};
}
