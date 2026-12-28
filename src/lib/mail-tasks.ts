// What is left to do for a full delivery score: one task per check without its points, with the
// reason, the place, the steps in their order and the values to enter there.
import type { Guide } from '#lib/guide.js';
import { href } from '#lib/href.js';
import { MAIL_LISTS, type MailScoreId, type MailScoreView } from '#lib/mail.js';
import * as m from '#lib/paraglide/messages.js';

type Check = MailScoreView['checks'][number];
type Known = {
	hostname: string;
	/** The server's address the score was measured for. */
	address: string;
	/** The panel can write DNS records at a provider. */
	provider: boolean;
};
type Words = { title: string; why: string; place: string; guide: Guide };
export type MailTask = Words & {
	id: MailScoreId;
	/** The points it brings. */
	gain: number;
	/** The domains it is about; none for a task of the whole server. */
	domains: string[];
};

const RECORDS = {
	address: { title: m.mail_task_address, why: m.mail_task_address_why, rows: [m.mail_dns_address] },
	mx: { title: m.mail_task_mx, why: m.mail_task_mx_why, rows: [m.mail_dns_mx] },
	spf: { title: m.mail_task_spf, why: m.mail_task_spf_why, rows: [m.mail_dns_spf] },
	dkim: { title: m.mail_task_dkim, why: m.mail_task_dkim_why, rows: [m.mail_dns_dkim] },
	dmarc: { title: m.mail_task_dmarc, why: m.mail_task_dmarc_why, rows: [m.mail_dns_dmarc] },
	tls: {
		title: m.mail_task_tls,
		why: m.mail_task_tls_why,
		rows: [m.mail_dns_mta_sts_host, m.mail_dns_mta_sts, m.mail_dns_tls_rpt]
	}
};

const toDns = (domains: readonly string[]): Guide['links'] =>
	domains.map((domain) => ({
		text: m.mail_task_open_dns({ domain }),
		href: href(`/mail?${new URLSearchParams({ tab: 'dns', domain }).toString()}`)
	}));

function recordTask(id: keyof typeof RECORDS, c: Check, o: Known): Words {
	const { title, why, rows } = RECORDS[id];
	const records = rows.map((r) => r()).join(', ');
	return {
		title: title(),
		why: why({ hostname: o.hostname }),
		place: o.provider ? m.mail_task_place_dns_panel() : m.mail_task_place_dns_owner(),
		guide: {
			steps: [
				...(o.provider
					? [m.mail_task_dns_write_1(), m.mail_task_dns_write_2({ records })]
					: [m.mail_task_dns_hand_1({ records }), m.mail_task_dns_hand_2()]),
				m.mail_task_dns_wait()
			],
			links: toDns(c.found)
		}
	};
}

function wordsOf(c: Check, o: Known): Words {
	const { hostname, address } = o;
	const found = c.found.join(', ');
	switch (c.id) {
		case 'reverse':
			return {
				title: m.mail_task_reverse(),
				why: found
					? m.mail_task_reverse_why_other({ address, found, hostname })
					: m.mail_task_reverse_why_none({ address }),
				place: m.mail_task_place_provider(),
				guide: {
					steps: [
						m.mail_task_reverse_1(),
						m.mail_task_reverse_2(),
						m.mail_task_reverse_3({ address, hostname }),
						m.mail_task_reverse_4()
					],
					copies: [
						{ label: m.mail_task_ptr(), value: hostname },
						{
							label: m.mail_task_ticket(),
							value: m.mail_task_reverse_ticket({ address, hostname })
						}
					]
				}
			};
		case 'port25':
			return {
				title: m.mail_task_port25(),
				why: m.mail_task_port25_why(),
				place: m.mail_task_place_provider(),
				guide: {
					steps: [m.mail_task_port25_1(), m.mail_task_port25_2()],
					copies: [{ label: m.mail_task_ticket(), value: m.mail_task_port25_ticket({ address }) }],
					links: [{ text: m.mail_score_to_sending(), href: href('/mail?tab=sending') }]
				}
			};
		case 'cert':
			return {
				title: m.mail_task_cert(),
				why: m.mail_task_cert_why(),
				place: m.mail_task_place_ports(),
				guide: { steps: [m.mail_task_cert_1(), m.mail_task_cert_2(), m.mail_task_cert_3()] }
			};
		case 'lists':
			return {
				title: m.mail_task_lists(),
				why: m.mail_task_lists_why({ address, found }),
				place: m.mail_task_place_lists(),
				guide: {
					steps: [m.mail_task_lists_1({ address }), m.mail_task_lists_2(), m.mail_task_lists_3()],
					copies: [{ label: m.mail_task_ip(), value: address }],
					links: MAIL_LISTS.filter((l) => c.found.includes(l.name)).map((l) => ({
						text: m.mail_task_open_list({ list: l.name }),
						href: l.url,
						external: true
					}))
				}
			};
		case 'dmarc':
			if (c.state === 'part')
				return {
					title: m.mail_task_dmarc_part(),
					why: m.mail_task_dmarc_part_why(),
					place: m.mail_task_place_dns_owner(),
					guide: {
						steps: [m.mail_task_dmarc_part_1(), m.mail_task_dmarc_part_2()],
						copies: c.found.map((domain) => ({
							label: c.found.length > 1 ? domain : m.mail_task_record_name(),
							value: `_dmarc.${domain}`
						}))
					}
				};
			return recordTask('dmarc', c, o);
		default:
			return recordTask(c.id, c, o);
	}
}

/** What brings the most points comes first; a check nobody answered is not the owner's work. */
export function mailTasks(score: MailScoreView, known: Omit<Known, 'address'>): MailTask[] {
	const o = { ...known, address: score.v4 ?? '' };
	return score.checks
		.filter((c) => c.state === 'bad' || c.state === 'part')
		.map((c) => ({
			id: c.id,
			gain: c.of - c.points,
			domains: Object.hasOwn(RECORDS, c.id) ? c.found : [],
			...wordsOf(c, o)
		}))
		.sort((a, b) => b.gain - a.gain);
}
