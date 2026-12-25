// The files the mail server is run from, made from what the panel keeps: nothing here is read back.
// Formats: docs/research/mail-server.md.
import { MAIL_PORTS } from '#lib/mail.js';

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

export type MailRows = {
	accounts: readonly { address: string; passwordHash: string; quotaMb: number | null }[];
	aliases: readonly { source: string; target: string }[];
};
const lines = (l: string[]): string => l.map((x) => `${x}\n`).join('');

/** Path below the config folder → content. An empty file, never a missing one: see the research. */
export const mailFiles = (r: MailRows): Record<string, string> => ({
	'postfix-accounts.cf': lines(r.accounts.map((a) => `${a.address}|{ARGON2ID}${a.passwordHash}`)),
	'postfix-virtual.cf': lines(r.aliases.map((a) => `${a.source} ${a.target}`)),
	'dovecot-quotas.cf': lines(
		r.accounts.filter((a) => a.quotaMb !== null).map((a) => `${a.address}:${a.quotaMb}M`)
	)
});
