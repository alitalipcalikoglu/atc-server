// Which DNS records lead to the mail server or speak for it, and so have no meaning once it is
// removed. Only those: a record that names another server, another sender in SPF and a name that a
// site uses stay as they are. Nothing here asks or writes.
import type { DnsRecord } from '#lib/server/dns/types.js';
import { MAIL_REPORTS_NAME, type MailRecordId } from '#lib/mail.js';
import { hostOf, mailDnsNames, plainTxt, quotedTxt, tagsOf, type Change } from './dns-plan.js';

export type RemovalInput = {
	domain: string;
	hostname: string;
	v4: string | null;
	dkimKey: string;
	/** Names the panel or a site answers to: their address records stay. */
	taken: ReadonlySet<string>;
	/** The records of a name, or null when nobody answered. */
	found: (name: string) => readonly DnsRecord[] | null;
};

const remove = (r: DnsRecord): Change => ({ action: 'remove', id: r.id, from: r });

/** The SPF text without this server; null when it lets nobody else send. */
export function spfWithout(text: string, o: { hostname: string; mxHere: boolean }): string | null {
	const terms = text.trim().split(/\s+/).slice(1);
	const ours = (t: string) => {
		const term = t.toLowerCase().replace(/^\+/, '');
		return term === `a:${o.hostname}` || (o.mxHere && term === 'mx');
	};
	const left = terms.filter((t) => !ours(t));
	return left.some((t) => !/^[+?~-]?all$/i.test(t)) ? ['v=spf1', ...left].join(' ') : null;
}

export function planMailDnsRemoval(o: RemovalInput): Change[] {
	const names = mailDnsNames(o.domain, o.hostname);
	const at = (id: MailRecordId) => o.found(names[id]) ?? [];
	const texts = (id: MailRecordId, start: RegExp) =>
		at(id)
			.filter((r) => r.type === 'TXT')
			.map((r) => ({ r, text: plainTxt(r.content) }))
			.filter(({ text }) => start.test(text));
	const reports = `mailto:${MAIL_REPORTS_NAME}@${o.domain}`.toLowerCase();

	const leadsHere = (r: DnsRecord): boolean =>
		(r.type === 'A' && r.content === o.v4) ||
		(r.type === 'CNAME' && hostOf(r.content) === o.hostname);
	const address = (id: MailRecordId): Change[] =>
		o.taken.has(names[id]) ? [] : at(id).filter(leadsHere).map(remove);

	const mx = at('mx').filter((r) => r.type === 'MX' && hostOf(r.content) === o.hostname);
	const spf = texts('spf', /^v=spf1(\s|$)/i)
		.filter(({ text }) =>
			text
				.toLowerCase()
				.split(/\s+/)
				.some((t) => t.replace(/^\+/, '') === `a:${o.hostname}`)
		)
		.map(({ r, text }): Change => {
			const left = spfWithout(text, { hostname: o.hostname, mxHere: mx.length > 0 });
			return left === null
				? remove(r)
				: {
						action: 'update',
						id: r.id,
						from: r,
						record: { type: 'TXT', name: r.name, content: quotedTxt(left) }
					};
		});
	const policyHost = address('mtaStsHost');
	return [
		...address('address'),
		...mx.map(remove),
		...spf,
		...texts('dkim', /(^|;)\s*(v=dkim1|p=)/i)
			.filter(({ text }) => tagsOf(text).get('p')?.replace(/\s/g, '') === o.dkimKey)
			.map(({ r }) => remove(r)),
		// the ones whose reports come to the mailbox that goes
		...texts('dmarc', /^v=dmarc1/i)
			.filter(({ text }) => text.toLowerCase().includes(reports))
			.map(({ r }) => remove(r)),
		...policyHost,
		// a number without its page: senders would look for a policy nobody publishes
		...(policyHost.length ? texts('mtaSts', /^v=stsv1/i).map(({ r }) => remove(r)) : []),
		...texts('tlsRpt', /^v=tlsrptv1/i)
			.filter(({ text }) => text.toLowerCase().includes(reports))
			.map(({ r }) => remove(r)),
		...address('autoconfig')
	];
}
