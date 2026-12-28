// The DNS records a mail domain needs, held against the ones it has. Nothing here asks or writes: it
// says what is right, what is wrong and what would have to be done. What the owner has on purpose
// stays: other senders in SPF, a DMARC policy of their own, an alias to another service.
import type { MailRecordId, MailRecordState, MailRecordView } from '#lib/mail.js';
import type { DnsRecord, NewRecord } from '#lib/server/dns/types.js';
import { MAIL_REPORTS_NAME } from '#lib/mail.js';
import { DKIM_SELECTOR } from './files.js';

const MX_PRIORITY = 10;

export type Change =
	| { action: 'create'; record: NewRecord }
	| { action: 'update'; id: string; from: DnsRecord; record: NewRecord }
	| { action: 'remove'; id: string; from: DnsRecord };
export type Judged = { view: MailRecordView; changes: Change[] };

export type PlanInput = {
	domain: string;
	hostname: string;
	/** This server's public IPv4 address; null when it has none. */
	v4: string | null;
	/** Base64 of the public key, as DKIM writes it. */
	dkimKey: string;
	mtaStsId: string;
	/** The records of a name, or null when nobody answered. */
	found: (name: string) => readonly DnsRecord[] | null;
};

export const mailDnsNames = (domain: string, hostname: string): Record<MailRecordId, string> => ({
	address: hostname,
	mx: domain,
	spf: domain,
	dkim: `${DKIM_SELECTOR}._domainkey.${domain}`,
	dmarc: `_dmarc.${domain}`,
	mtaStsHost: `mta-sts.${domain}`,
	mtaSts: `_mta-sts.${domain}`,
	tlsRpt: `_smtp._tls.${domain}`,
	autoconfig: `autoconfig.${domain}`
});

/** TXT content as one text: a provider may give it quoted and in pieces of 255 characters. */
export function plainTxt(content: string): string {
	const pieces = content.trim().match(/"(?:[^"\\]|\\.)*"/g);
	return pieces
		? pieces.map((p) => p.slice(1, -1).replace(/\\(.)/g, '$1')).join('')
		: content.trim();
}
/** The other way: quoted, in pieces no longer than a DNS string may be. */
export const quotedTxt = (text: string): string =>
	(text.match(/.{1,255}/g) ?? ['']).map((p) => `"${p.replace(/(["\\])/g, '\\$1')}"`).join(' ');

export const hostOf = (v: string): string => v.toLowerCase().replace(/\.$/, '');
export const tagsOf = (txt: string): Map<string, string> =>
	new Map(
		txt.split(';').flatMap((part) => {
			const at = part.indexOf('=');
			return at < 0
				? []
				: [[part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()] as const];
		})
	);

/** Whether an SPF text already lets this server send. */
const spfHas = (txt: string, o: { hostname: string; v4: string | null; mxHere: boolean }) =>
	txt
		.toLowerCase()
		.split(/\s+/)
		.some((t) => {
			const term = t.replace(/^\+/, '');
			return (
				term === `a:${o.hostname}` ||
				(o.v4 !== null && (term === `ip4:${o.v4}` || term === `ip4:${o.v4}/32`)) ||
				(o.mxHere && term === 'mx')
			);
		});

/**
 * One SPF text that lets this server send beside everyone the ones there let: a domain with two
 * SPF records has none (RFC 7208, 4.5). What ends the text (`~all`, `-all`, `redirect=`) stays last.
 */
export function mergeSpf(texts: readonly string[], hostname: string): string {
	const terms = texts.flatMap((t) => t.trim().split(/\s+/).slice(1));
	const ends = (t: string) => /^[+?~-]?all$/i.test(t) || /^redirect=/i.test(t);
	const senders = [...new Set([`a:${hostname}`, ...terms.filter((t) => !ends(t))])];
	return ['v=spf1', ...senders, terms.find(ends) ?? '~all'].join(' ');
}

export function planMailDns(o: PlanInput): Judged[] {
	const names = mailDnsNames(o.domain, o.hostname);
	const reports = `mailto:${MAIL_REPORTS_NAME}@${o.domain}`;

	/** The records of the wanted kind at the name of `id`, or the state that ends the question. */
	const at = (id: MailRecordId, keep: (r: DnsRecord) => boolean) => {
		const all = o.found(names[id]);
		if (all === null) return { end: 'unknown' as const, found: [] as string[] };
		const alias = all.find((r) => r.type === 'CNAME');
		if (alias) return { end: 'alias' as const, found: [alias.content] };
		return { records: all.filter(keep) };
	};
	const shown = (r: DnsRecord): string =>
		r.type === 'TXT'
			? plainTxt(r.content)
			: r.type === 'MX'
				? `${r.priority ?? 0} ${hostOf(r.content)}`
				: r.content;

	/** One right record in the place of whatever is there. */
	const one = (
		id: MailRecordId,
		record: Omit<NewRecord, 'name'>,
		keep: (r: DnsRecord) => boolean,
		right: (records: readonly DnsRecord[]) => boolean
	): Judged => {
		const name = names[id];
		const value =
			record.type === 'MX' ? `${record.priority} ${record.content}` : plainTxt(record.content);
		const base = { id, type: record.type as MailRecordView['type'], name, value };
		const r = at(id, keep);
		if (r.records === undefined)
			return { view: { ...base, state: r.end, found: r.found }, changes: [] };
		const { records } = r;
		if (records.length && right(records))
			return { view: { ...base, state: 'ok', found: [] }, changes: [] };
		const state: MailRecordState = records.length ? 'different' : 'missing';
		const want: NewRecord = { ...record, name };
		// the one of the same type is changed in its place, so the name is never without a record
		const first = records.find((x) => x.type === record.type);
		return {
			view: { ...base, state, found: records.map(shown) },
			changes: [
				first
					? { action: 'update', id: first.id, from: first, record: want }
					: { action: 'create', record: want },
				...records
					.filter((x) => x !== first)
					.map((x): Change => ({ action: 'remove', id: x.id, from: x }))
			]
		};
	};

	const isAddress = (r: DnsRecord) => r.type === 'A' || r.type === 'AAAA';
	/**
	 * The mail server listens on IPv4 only: with an AAAA record other servers try that one first and
	 * wait. Never through a proxy, which carries no mail; a web page may go through one.
	 */
	const address = (id: MailRecordId, web: boolean): Judged => {
		const judged = one(id, { type: 'A', content: o.v4 ?? '' }, isAddress, (all) =>
			all.every((r) => (web && r.proxied) || (r.content === o.v4 && !r.proxied))
		);
		return o.v4 === null ? { view: { ...judged.view, state: 'unknown' }, changes: [] } : judged;
	};
	const txt = (
		id: MailRecordId,
		start: RegExp,
		text: (there: string[]) => string,
		right: (there: string[]) => boolean
	): Judged => {
		const keep = (r: DnsRecord) => r.type === 'TXT' && start.test(plainTxt(r.content));
		const there = (at(id, keep).records ?? []).map((r) => plainTxt(r.content));
		const ok = there.length === 1 && right(there);
		return one(
			id,
			{ type: 'TXT', content: quotedTxt(ok ? there[0] : text(there)) },
			keep,
			() => ok
		);
	};

	const mx = one(
		'mx',
		{ type: 'MX', content: o.hostname, priority: MX_PRIORITY },
		(r) => r.type === 'MX',
		(all) => all.every((r) => hostOf(r.content) === o.hostname)
	);
	const mxHere = mx.view.state === 'ok';
	const spf = txt(
		'spf',
		/^v=spf1(\s|$)/i,
		(there) => mergeSpf(there, o.hostname),
		([t]) => spfHas(t, { hostname: o.hostname, v4: o.v4, mxHere })
	);
	const dkim = txt(
		'dkim',
		/(^|;)\s*(v=dkim1|p=)/i,
		() => `v=DKIM1; k=rsa; p=${o.dkimKey}`,
		([t]) => tagsOf(t).get('p')?.replace(/\s/g, '') === o.dkimKey
	);
	// mail of the domain that others send (they stand in its SPF) may not be signed: it is only
	// watched at first. A policy that is there is the owner's
	const others = /\b(include:|exists:|redirect=)/i.test(spf.view.value);
	const dmarc = txt(
		'dmarc',
		/^v=dmarc1/i,
		(there) =>
			there.find((t) => tagsOf(t).has('p')) ??
			`v=DMARC1; p=${others ? 'none' : 'quarantine'}; rua=${reports}`,
		([t]) => /^(none|quarantine|reject)$/i.test(tagsOf(t).get('p') ?? '')
	);
	const mtaStsHost = address('mtaStsHost', true);
	const theirPolicy = mtaStsHost.view.state === 'alias';
	const mtaSts = txt(
		'mtaSts',
		/^v=stsv1/i,
		() => `v=STSv1; id=${o.mtaStsId}`,
		// the policy is another service's: so is its number
		([t]) => theirPolicy || tagsOf(t).get('id') === o.mtaStsId
	);
	const tlsRpt = txt(
		'tlsRpt',
		/^v=tlsrptv1/i,
		() => `v=TLSRPTv1; rua=${reports}`,
		([t]) => tagsOf(t).has('rua')
	);
	return [
		address('address', false),
		mx,
		spf,
		dkim,
		dmarc,
		mtaStsHost,
		theirPolicy && mtaSts.view.state !== 'ok'
			? { view: { ...mtaSts.view, state: 'alias', found: [] }, changes: [] }
			: mtaSts,
		tlsRpt,
		address('autoconfig', true)
	];
}
