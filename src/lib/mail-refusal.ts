// What another mail server meant when it did not take a mail. Its reply is one English line full of
// codes and names; the first rule that knows it wins, from the most to the least specific. General
// rules only; the reply itself stays in sight.

export type MailRefusalCode =
	| 'login'
	| 'port25'
	| 'microsoft'
	| 'microsoft365'
	| 'reverse'
	| 'auth'
	| 'listed'
	| 'domain'
	| 'user'
	| 'full'
	| 'rate'
	| 'size'
	| 'sender'
	| 'spam'
	| 'later'
	| 'other';
export type MailRefusal = {
	code: MailRefusalCode;
	/** The numbers of the reply (`550 5.7.1`), with the provider's own sign when it has one. */
	reply: string | null;
	/** The address the other server says it does not want. */
	address: string | null;
};

const RULES: readonly (readonly [MailRefusalCode, RegExp])[] = [
	['login', /SASL authentication failed|\b535[ -]|authentication credentials invalid/i],
	[
		'port25',
		/:25: (Connection timed out|No route to host|Network is unreachable|Connection refused)|timed out while receiving the initial server greeting/i
	],
	['microsoft', /\(S31\d\d\)|mail\.live\.com\/mail\/troubleshooting/i],
	['microsoft365', /\b5\.7\.6(0[6-9]|[1-4]\d)\b|banned sending IP|sender\.office\.com/i],
	['reverse', /\b[45]\.7\.25\b|\bPTR\b|\brDNS\b|reverse[ -](DNS|lookup|hostname)/i],
	['auth', /\b[45]\.7\.(26|515)\b|unauthenticated|\bDMARC\b|\bDKIM\b|\bSPF\b/i],
	[
		'listed',
		/spamhaus|spamcop|barracudacentral|surriel|\b(DNSBL|RBL)\b|(block|black|deny)[ -]?list(ed)?\b/i
	],
	[
		'domain',
		/Host or domain name not found|Name service error|does not accept mail|\b5\.1\.(2|10)\b/i
	],
	[
		'rate',
		/\b[45]\.7\.28\b|rate[ -]limit|too many (messages|connections|recipients)|unusual rate/i
	],
	['size', /\b5\.3\.4\b|message (size|too large|is too big)/i],
	['full', /\b[45]\.2\.2\b|(over|exceeded).{0,20}quota|(mailbox|inbox).{0,20}full|out of storage/i],
	['sender', /\b5\.1\.[78]\b|sender (address|domain).{0,40}(rejected|not)|not (a )?verified/i],
	[
		'user',
		/\b5\.1\.1\b|(user|recipient|mailbox|address|account).{0,60}(unknown|not found|does(n't| not) exist)|(unknown|no such) (user|recipient|mailbox)|invalid recipient/i
	],
	['spam', /\bspam\b|unsolicited|reputation|suspicious/i],
	['later', /gr[ea]y-?list|try again later|temporar(y|ily)|\b4\d\d[ -]4\.\d\.\d/i]
];

const PRIVATE = /^(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\./;

/** Null for an empty reply: nobody has said anything yet. */
export function readRefusal(text: string | null | undefined): MailRefusal | null {
	if (!text?.trim()) return null;
	const at = text.search(/\bsaid: /);
	// what stands before is the name and the address of the other server
	const said = at < 0 ? text : text.slice(at + 6);
	const numbers = /\b([45]\d\d)[ -](?:([45]\.\d{1,3}\.\d{1,3})\b)?/.exec(said);
	const sign = /\((S\d{4})\)/.exec(said)?.[1];
	const reply = numbers && [numbers[1], numbers[2], sign].filter(Boolean).join(' ');
	const addresses = at < 0 ? [] : (said.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []);
	return {
		code: RULES.find(([, known]) => known.test(said))?.[0] ?? 'other',
		reply,
		address: addresses.find((a) => !PRIVATE.test(a)) ?? null
	};
}
