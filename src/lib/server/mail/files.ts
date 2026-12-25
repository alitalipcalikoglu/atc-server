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
export function mailCompose(o: {
	hostname: string;
	/** The oldest domain: it gets the notices, and bounces of forwarded mail come back to it. */
	domain: string;
	timezone: string;
}): string {
	const env: Record<string, string> = {
		POSTMASTER_ADDRESS: `postmaster@${o.domain}`,
		TZ: o.timezone,
		SSL_TYPE: 'manual',
		SSL_CERT_PATH: '/etc/mail-cert/fullchain.pem',
		SSL_KEY_PATH: '/etc/mail-cert/privkey.pem',
		DMS_TRUSTED_NETWORKS: 'none',
		SPOOF_PROTECTION: '1',
		ENABLE_SRS: '1',
		// left out it is the parent of the server's name, which may have no mail and no SPF record
		SRS_DOMAINNAME: o.domain,
		ENABLE_CLAMAV: '0',
		// wrong passwords, tried over and over: the address is shut out for a while (GUARD below)
		ENABLE_FAIL2BAN: '1',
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
		// the guard blocks an address with a rule in the container's own network
		'    cap_add:',
		'      - NET_ADMIN',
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
	relay: { host: string; port: number; user: string; password: string } | null;
};
const lines = (l: string[]): string => l.map((x) => `${x}\n`).join('');

/** Read once, when the container starts: a change needs a restart (`runStamp` in service.ts). */
const PATCHES = `#!/bin/bash
# Written by the panel (Posta); changes made here are lost.
# Mail of a domain of this server keeps its sender; only forwarded mail of others gets a new one.
# Without this the sender of every mail is rewritten: SPF no longer speaks for its domain, and the
# sending service is not found by it.
postconf 'sender_canonical_maps = regexp:${CONFIG_DIR}/atc-own-senders.regexp, tcp:localhost:10001'
# the password of the sending service goes to nobody without a certificate of its name
postconf 'smtp_tls_policy_maps = texthash:${CONFIG_DIR}/atc-relay-tls.cf'
`;
/**
 * An address that gives ten wrong passwords in an hour is shut out for an hour, twice as long each
 * time after that and a week at most: the image's own week from the first time shuts out an owner
 * whose phone still has the old password. The webmail and other apps of the server all come from the
 * network of the containers: an address there stands for everybody who uses them.
 */
const GUARD = `# Written by the panel (Posta); changes made here are lost.
[DEFAULT]
bantime = 1h
bantime.increment = true
bantime.maxtime = 1w
findtime = 1h
maxretry = 10
ignoreip = 127.0.0.1/8 ::1 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 fc00::/7

# its log has two lines for one wrong password
[dovecot]
maxretry = 20
`;
export const START_FILES = { 'user-patches.sh': PATCHES, 'fail2ban-jail.cf': GUARD };

/**
 * The sending service: every sender of the domains, and mail without a sender (`<>`, notices that a
 * mail could not be delivered), which a server that may not send by itself could not get rid of.
 */
function relayFiles(r: MailRows) {
	const at = r.relay && `[${r.relay.host}]:${r.relay.port}`;
	const senders = [...r.domains.map((d) => `@${d.domain}`), '<>'];
	return {
		'postfix-relaymap.cf': lines(at ? senders.map((x) => `${x} ${at}`) : []),
		'postfix-sasl-password.cf': lines(
			r.relay && at ? [`${at} ${r.relay.user}:${r.relay.password}`] : []
		),
		'atc-relay-tls.cf': lines(at ? [`${at} secure`] : [])
	};
}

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
		...Object.fromEntries(Object.entries(START_FILES).map(([n, content]) => [n, own(content)])),
		...Object.fromEntries(Object.entries(relayFiles(r)).map(([n, content]) => [n, own(content)])),
		'atc-own-senders.regexp': own(
			lines(r.domains.map((d) => `/^(.+@${d.domain.replaceAll('.', '\\.')})$/ $1`))
		),
		'rspamd/override.d/dkim_signing.conf': { content: DKIM_CONF, mode: 0o644 },
		// read by the signing service of the container, a user whose number the host does not know; on
		// the host the folder of the stacks is closed to everyone but root
		...Object.fromEntries(
			r.domains.map((d) => [dkimFile(d.domain), { content: d.dkimKey, mode: 0o644 }])
		)
	};
}
