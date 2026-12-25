// Mail server vocabulary shared by the server and the page.
import { isDomain } from '#lib/store.js';

/** The ports the mail server opens: other servers, mail programs that send, mail programs that read. */
export const MAIL_PORTS = [25, 465, 587, 993] as const;
export const MAIL_PASSWORD_MIN = 10;
export const MAIL_PASSWORD_MAX = 128;

export const MAIL_QUOTA_MAX_MB = 1_000_000;
export const MAIL_ALIAS_TARGETS = 20;
/** Where other servers send their reports about the mail of a domain (DMARC, TLS). */
export const MAIL_REPORTS_NAME = 'mailreports';
/** Names every domain has to answer to; without a mailbox or alias of the owner's the first mailbox gets them. */
export const MAIL_ROLE_NAMES = ['postmaster', 'abuse', MAIL_REPORTS_NAME] as const;

export const MAIL_TABS = ['accounts', 'aliases', 'domains', 'dns', 'sending', 'server'] as const;
export type MailTab = (typeof MAIL_TABS)[number];

/**
 * `name@domain` in the form the mail server's files take; quoted local parts are left out.
 * `elsewhere`: an address of another provider, which may hold a `+`.
 */
export const isMailAddress = (v: string, elsewhere = false): boolean => {
	const at = v.lastIndexOf('@');
	const name = elsewhere
		? /^[a-z0-9_](?:[a-z0-9._+-]{0,62}[a-z0-9_])?$/
		: /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
	return (
		at > 0 &&
		v.length <= 254 &&
		name.test(v.slice(0, at)) &&
		!v.includes('..') &&
		isDomain(v.slice(at + 1))
	);
};
export const mailDomainOf = (address: string): string =>
	address.slice(address.lastIndexOf('@') + 1);

/** `off`: switched off; `stopped`: should run and has no running container. */
export type MailState = 'off' | 'running' | 'starting' | 'unhealthy' | 'stopped' | 'unknown';
export type MailCert = { source: 'authority' | 'self'; notAfter: string };
export type MailDomainView = { domain: string; accounts: number; aliases: number };
export type MailAccountView = { address: string; quotaMb: number | null };
export type MailAliasView = { source: string; targets: string[] };
export type MailView = {
	/** Null when Docker was not heard from. */
	dockerReady: boolean | null;
	/** Null while no mail server is set up. */
	server: {
		hostname: string;
		enabled: boolean;
		state: MailState;
		cert: MailCert | null;
		relay: MailRelayView | null;
	} | null;
	/** With no server: the mailboxes a removal kept. */
	kept: number;
	/** Empty while no mail server is set up. */
	domains: MailDomainView[];
	accounts: MailAccountView[];
	aliases: MailAliasView[];
	/** Ports of the mail server another program holds; asked while none is set up. */
	busyPorts: number[];
	suggestedHost: string;
};

/** Ports of a sending service that start in plain text and turn to TLS: Postfix takes no other here. */
export const MAIL_RELAY_PORTS = [587, 2525, 25] as const;
/** The sending service all mail goes out through; its password is never shown. */
export type MailRelayView = { host: string; port: number; user: string };
export type MailQueued = {
	id: string;
	arrivedAt: string;
	size: number;
	sender: string;
	recipients: { address: string; reason: string | null }[];
};
export type MailQueueView = { total: number; messages: MailQueued[] };

/** The DNS records of a mail domain, in the order they matter. */
export const MAIL_RECORDS = [
	'address',
	'mx',
	'spf',
	'dkim',
	'dmarc',
	'mtaStsHost',
	'mtaSts',
	'tlsRpt',
	'autoconfig'
] as const;
export type MailRecordId = (typeof MAIL_RECORDS)[number];
/** `alias`: the name is an alias (CNAME) of the owner's, which is left alone; `unknown`: no answer. */
export type MailRecordState = 'ok' | 'missing' | 'different' | 'alias' | 'unknown';
export type MailRecordView = {
	id: MailRecordId;
	type: 'A' | 'MX' | 'TXT';
	name: string;
	/** What the record has to say; an MX value starts with its priority. */
	value: string;
	state: MailRecordState;
	/** What is there now and is not right. */
	found: string[];
};
export type MailDnsChange = {
	action: 'create' | 'update' | 'remove';
	type: string;
	name: string;
	from: string | null;
	to: string | null;
};
export type MailDnsView = {
	domain: string;
	records: MailRecordView[];
	/** What the panel would do at the DNS provider, and the stamp that says it is still that. */
	changes: MailDnsChange[];
	stamp: string;
	/** Records whose zone the DNS provider of the panel does not have: they are added by hand. */
	byHand: number;
	/** Why the provider could not be asked; the records are read from public DNS then. */
	error: string | null;
};
