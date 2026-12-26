// Asks what the delivery score is made of: the DNS records, the name the server's address leads back
// to, the blocklists and the way out at port 25. The last answer is kept; a night renews it.
import { connect } from 'node:net';
import { getDb, type Db } from '#lib/server/db/index.js';
import { fake } from '#lib/server/fake.js';
import { log } from '#lib/server/log.js';
import { resolveName, resolveRecords, reverseNames } from '#lib/server/platform/names.js';
import { serverAddresses } from '#lib/server/panel/server-identity.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { MAIL_LISTS, MAIL_SCORE_POINTS, type MailScoreView } from '#lib/mail.js';
import { mailDns } from './dns.js';
import { collectReports } from './reports.js';
import { judgeMail, pointsOf, scoreOf, type ListAnswer, type ScoreFacts } from './score.js';
import { getMail, listDomains } from './store.js';

/** Large receivers whose mail servers always answer: one of them reached is enough. */
const PROBE_DOMAINS = ['gmail.com', 'outlook.com'];
const PORT = 25;
const CONNECT_MS = 6000;
const LOOKUP_MS = 4000;
const DOMAINS_AT_ONCE = 3;

/** Whether a mail server greets at port 25; a provider that closes the port lets nothing answer. */
export const greets = (host: string, port = PORT, ms = CONNECT_MS): Promise<boolean> =>
	new Promise((done) => {
		const socket = connect({ host, port });
		const end = (ok: boolean) => {
			clearTimeout(timer);
			socket.destroy();
			done(ok);
		};
		const timer = setTimeout(() => end(false), ms);
		socket.once('data', (d) => end(d.toString('latin1').startsWith('220')));
		socket.once('error', () => end(false));
		socket.once('close', () => end(false));
	});

async function port25Open(): Promise<boolean | null> {
	const tried = await Promise.all(
		PROBE_DOMAINS.map(async (domain) => {
			try {
				const mx = (await resolveRecords(domain, ['MX'])).filter((r) => r.type === 'MX');
				const first = mx.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))[0];
				if (!first) return null;
				const [address] = await resolveName(first.content, { ms: LOOKUP_MS });
				return await greets(address);
			} catch {
				return null;
			}
		})
	);
	return tried.includes(true) ? true : tried.includes(false) ? false : null;
}

/** An answer in 127.255.255.0/24 says "not for you": large public name servers are refused. */
export function listAnswer(addresses: readonly string[]): ListAnswer['state'] {
	if (!addresses.length) return 'clean';
	return addresses.some((a) => a.startsWith('127.0.')) ? 'listed' : 'unasked';
}
const askLists = (v4: string): Promise<ListAnswer[]> =>
	Promise.all(
		MAIL_LISTS.map(async ({ name, zone }) => {
			const asked = `${v4.split('.').reverse().join('.')}.${zone}`;
			const state = await resolveRecords(asked, ['A']).then(
				(l) => listAnswer(l.map((r) => r.content)),
				() => 'unasked' as const
			);
			return { list: name, state };
		})
	);

async function domainFacts(db: Db): Promise<ScoreFacts['domains']> {
	const left = listDomains(db).map((d) => d.domain);
	const out: { domain: string; records: ScoreFacts['domains'][number]['records'] }[] = [];
	while (left.length)
		out.push(
			...(await Promise.all(left.splice(0, DOMAINS_AT_ONCE).map((domain) => mailDns(domain, db))))
		);
	return out;
}

async function facts(db: Db, now: number): Promise<{ v4: string | null; facts: ScoreFacts }> {
	const s = getMail(db)!;
	const relay = Boolean(s.relay);
	const { v4 } = await serverAddresses().catch(() => ({ v4: null }));
	const own = !relay && v4 !== null;
	const [domains, reverse, port25, lists] = await Promise.all([
		domainFacts(db),
		!own ? null : fake() ? ['host.provider.test'] : reverseNames(v4).catch(() => null),
		relay ? null : fake() ? true : port25Open(),
		!own
			? []
			: fake()
				? MAIL_LISTS.map((l, i): ListAnswer => ({ list: l.name, state: i ? 'clean' : 'unasked' }))
				: askLists(v4)
	]);
	return {
		v4,
		facts: { hostname: s.hostname, relay, cert: s.cert, reverse, port25, lists, domains, now }
	};
}

let running: Promise<void> | null = null;
/** Measures now; a second caller waits for the measurement that runs. */
export const measureMail = (db: Db = getDb()): Promise<void> =>
	(running ??= (async () => {
		const now = Date.now();
		const { v4, facts: found } = await facts(db, now);
		// removed meanwhile
		if (getMail(db))
			setSetting(
				'mail_score',
				{ at: new Date(now).toISOString(), v4, checks: judgeMail(found) },
				db
			);
	})().finally(() => (running = null)));

/** The nightly one: a server that is switched off is not measured. */
export async function measureMailNightly(db: Db = getDb()): Promise<void> {
	if (!getMail(db)?.enabled) return;
	await measureMail(db);
	await collectReports(db);
	log.debug({ score: mailScore(db)?.score }, 'mail delivery score measured');
}

export function mailScore(db: Db = getDb()): MailScoreView | null {
	const s = getMail(db);
	const last = s && getSetting('mail_score', db);
	if (!last) return null;
	return {
		at: last.at,
		v4: last.v4,
		score: scoreOf(last.checks),
		checks: last.checks.map((c) => ({ ...c, points: pointsOf(c), of: MAIL_SCORE_POINTS[c.id] }))
	};
}
