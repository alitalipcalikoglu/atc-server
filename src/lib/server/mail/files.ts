// The files the mail server is run from, made from what the panel keeps: nothing here is read back.
// Formats: docs/research/mail-server.md.
import { MAIL_PORTS, MAIL_ROLE_NAMES, mailDomainOf } from '#lib/mail.js';

/** Pinned: a new release of the panel brings a new one after it was tried. */
export const MAIL_IMAGE = 'ghcr.io/docker-mailserver/docker-mailserver:18.1.0';

/**
 * The compose file. Ports carry `0.0.0.0` on purpose: the agent binds a port without an address to
 * this server alone. Nobody is trusted to send without signing in (`DMS_TRUSTED_NETWORKS=none`):
 * a trusted bridge network makes an open relay of the server.
 */
export function mailCompose(o: { hostname: string; postmaster: string; timezone: string }): string {
	const env: Record<string, string> = {
		POSTMASTER_ADDRESS: o.postmaster,
		TZ: o.timezone,
		SSL_TYPE: 'manual',
		SSL_CERT_PATH: '/etc/mail-cert/fullchain.pem',
		SSL_KEY_PATH: '/etc/mail-cert/privkey.pem',
		DMS_TRUSTED_NETWORKS: 'none',
		SPOOF_PROTECTION: '1',
		ENABLE_SRS: '1',
		ENABLE_CLAMAV: '0',
		// versions come with the panel; the container would write to the postmaster about them
		ENABLE_UPDATE_CHECK: '0'
	};
	return [
		'# Written by the panel (Posta); changes made here are lost.',
		'services:',
		'  mailserver:',
		`    image: ${MAIL_IMAGE}`,
		`    hostname: ${JSON.stringify(o.hostname)}`,
		'    restart: always',
		'    stop_grace_period: 1m',
		'    ports:',
		...MAIL_PORTS.map((p) => `      - "0.0.0.0:${p}:${p}"`),
		'    environment:',
		...Object.entries(env).map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`),
		'    volumes:',
		'      - ./config:/tmp/docker-mailserver',
		'      - ./certs:/etc/mail-cert:ro',
		'      - mail-data:/var/mail',
		'      - mail-state:/var/mail-state',
		'      - mail-logs:/var/log/mail',
		'    healthcheck:',
		'      test: dms-healthcheck',
		'      start_period: 60s',
		'volumes:',
		'  mail-data:',
		'  mail-state:',
		'  mail-logs:',
		''
	].join('\n');
}

/** The name the DKIM key is published under: `atc._domainkey.<domain>`. */
export const DKIM_SELECTOR = 'atc';
const CONFIG_DIR = '/tmp/docker-mailserver';
export const dkimFile = (domain: string): string =>
	`rspamd/dkim/${domain}-${DKIM_SELECTOR}.private`;

export type MailRows = {
	/** The oldest first; `dkimKey` is the private key as PEM. */
	domains: readonly { domain: string; dkimKey: string }[];
	/** The oldest first. */
	accounts: readonly { address: string; passwordHash: string; quotaMb: number | null }[];
	aliases: readonly { source: string; target: string }[];
};
const lines = (l: string[]): string => l.map((x) => `${x}\n`).join('');

/**
 * `postmaster@` and `abuse@` of every domain (RFC 5321, RFC 2142) go to its first mailbox, or to
 * the first one of the server, unless the owner made a mailbox or an alias of that name.
 */
export function roleAliases(
	r: Pick<MailRows, 'accounts' | 'aliases'> & { domains: readonly { domain: string }[] }
) {
	const taken = new Set([...r.accounts.map((a) => a.address), ...r.aliases.map((a) => a.source)]);
	return r.domains.flatMap(({ domain }) => {
		const to = r.accounts.find((a) => mailDomainOf(a.address) === domain) ?? r.accounts[0];
		return to
			? MAIL_ROLE_NAMES.map((n) => ({ source: `${n}@${domain}`, target: to.address })).filter(
					(a) => !taken.has(a.source)
				)
			: [];
	});
}

/**
 * Signs what a signed-in account sends with the key of the exact domain in `From`. `use_esld` would
 * look for the key of `example.com` when the mail is from `posta.example.com`.
 */
const DKIM_CONF = `# Written by the panel (Posta); changes made here are lost.
enabled = true;
sign_authenticated = true;
sign_local = false;
use_domain = "header";
use_redis = false;
use_esld = false;
allow_username_mismatch = true;
check_pubkey = false;
try_fallback = true;
selector = "${DKIM_SELECTOR}";
path = "${CONFIG_DIR}/rspamd/dkim/$domain-$selector.private";
`;

export type MailFile = { content: string; mode: number };
/** Path below the config folder → file. An empty file, never a missing one: see the research. */
export function mailFiles(r: MailRows): Record<string, MailFile> {
	const own = (content: string): MailFile => ({ content, mode: 0o600 });
	return {
		'postfix-accounts.cf': own(
			lines(r.accounts.map((a) => `${a.address}|{ARGON2ID}${a.passwordHash}`))
		),
		'postfix-virtual.cf': own(
			lines([...r.aliases, ...roleAliases(r)].map((a) => `${a.source} ${a.target}`))
		),
		'dovecot-quotas.cf': own(
			lines(r.accounts.filter((a) => a.quotaMb !== null).map((a) => `${a.address}:${a.quotaMb}M`))
		),
		'rspamd/override.d/dkim_signing.conf': { content: DKIM_CONF, mode: 0o644 },
		// read by the signing service of the container, a user whose number the host does not know; on
		// the host the folder of the stacks is closed to everyone but root
		...Object.fromEntries(
			r.domains.map((d) => [dkimFile(d.domain), { content: d.dkimKey, mode: 0o644 }])
		)
	};
}
