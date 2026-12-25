// How ready the mail server is for its mail to be believed, out of 100. Nothing here asks: it judges
// what `measure.ts` found, so the points can be read and tested in one place.
import {
	MAIL_SCORE_POINTS,
	type MailRecordId,
	type MailRecordView,
	type MailScoreCheck,
	type MailScoreId,
	type MailScoreState
} from '#lib/mail.js';

export type ListAnswer = { list: string; state: 'clean' | 'listed' | 'unasked' };
export type ScoreFacts = {
	hostname: string;
	/** Mail leaves through a sending service: its address counts there, not this server's. */
	relay: boolean;
	/** The names the server's address leads back to; null when nobody answered. */
	reverse: readonly string[] | null;
	/** A mail server elsewhere was reached at port 25; null when none could be looked up. */
	port25: boolean | null;
	cert: { source: 'authority' | 'self'; notAfter: string } | null;
	lists: readonly ListAnswer[];
	domains: readonly { domain: string; records: readonly MailRecordView[] }[];
	now: number;
};

const check = (
	id: MailScoreId,
	state: MailScoreState,
	found: readonly string[] = []
): MailScoreCheck => ({ id, state, found: [...found] });

/** The points of a state: half for a thing that is there and does not protect yet. */
export const pointsOf = ({ id, state }: Pick<MailScoreCheck, 'id' | 'state'>): number =>
	state === 'ok' || state === 'relay'
		? MAIL_SCORE_POINTS[id]
		: state === 'part'
			? MAIL_SCORE_POINTS[id] / 2
			: 0;
export const scoreOf = (checks: readonly MailScoreCheck[]): number =>
	Math.floor(checks.reduce((sum, c) => sum + pointsOf(c), 0));

const sameName = (a: string, b: string): boolean =>
	a.toLowerCase().replace(/\.$/, '') === b.toLowerCase();

/** The worst of the domains counts: a receiver judges each one by itself. */
function records(o: ScoreFacts, id: MailScoreId, ids: readonly MailRecordId[]): MailScoreCheck {
	// a DMARC policy or a web page may be kept elsewhere under an alias; the rest has to be here
	const elsewhere: readonly MailRecordId[] = ['dmarc', 'mtaStsHost', 'mtaSts'];
	const bad: string[] = [];
	const unknown: string[] = [];
	for (const { domain, records: all } of o.domains) {
		const states = all
			.filter((r) => ids.includes(r.id))
			.map((r) => (r.state === 'alias' && elsewhere.includes(r.id) ? 'ok' : r.state));
		if (states.some((s) => s !== 'ok' && s !== 'unknown')) bad.push(domain);
		else if (!states.length || states.includes('unknown')) unknown.push(domain);
	}
	if (bad.length) return check(id, 'bad', bad);
	return unknown.length || !o.domains.length ? check(id, 'unknown', unknown) : check(id, 'ok');
}

function dmarc(o: ScoreFacts): MailScoreCheck {
	const judged = records(o, 'dmarc', ['dmarc']);
	if (judged.state !== 'ok') return judged;
	const watching = o.domains.filter((d) =>
		d.records.some((r) => r.id === 'dmarc' && /;\s*p\s*=\s*none\b/i.test(r.value))
	);
	return watching.length
		? check(
				'dmarc',
				'part',
				watching.map((d) => d.domain)
			)
		: judged;
}

function reverse(o: ScoreFacts): MailScoreCheck {
	if (o.relay) return check('reverse', 'relay');
	if (o.reverse === null) return check('reverse', 'unknown');
	return o.reverse.some((n) => sameName(n, o.hostname))
		? check('reverse', 'ok')
		: check('reverse', 'bad', o.reverse);
}

function lists(o: ScoreFacts): MailScoreCheck {
	if (o.relay) return check('lists', 'relay');
	const on = (state: ListAnswer['state']) =>
		o.lists.filter((l) => l.state === state).map((l) => l.list);
	if (on('listed').length) return check('lists', 'bad', on('listed'));
	return on('clean').length
		? check('lists', 'ok', on('unasked'))
		: check('lists', 'unknown', on('unasked'));
}

const port25 = (o: ScoreFacts): MailScoreCheck =>
	check('port25', o.relay ? 'relay' : o.port25 === null ? 'unknown' : o.port25 ? 'ok' : 'bad');

const cert = (o: ScoreFacts): MailScoreCheck =>
	check(
		'cert',
		o.cert?.source === 'authority' && Date.parse(o.cert.notAfter) > o.now ? 'ok' : 'bad'
	);

export const judgeMail = (o: ScoreFacts): MailScoreCheck[] => [
	records(o, 'address', ['address']),
	reverse(o),
	port25(o),
	cert(o),
	lists(o),
	records(o, 'mx', ['mx']),
	records(o, 'spf', ['spf']),
	records(o, 'dkim', ['dkim']),
	dmarc(o),
	records(o, 'tls', ['mtaStsHost', 'mtaSts', 'tlsRpt'])
];
