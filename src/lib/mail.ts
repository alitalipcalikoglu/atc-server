// Mail server vocabulary shared by the server and the page.
import { isDomain } from '#lib/store.js';

/** The ports the mail server opens: other servers, mail programs that send, mail programs that read. */
export const MAIL_PORTS = [25, 465, 587, 993] as const;
export const MAIL_PASSWORD_MIN = 10;
export const MAIL_PASSWORD_MAX = 128;

/** `name@domain` in the form the mail server's files take; quoted local parts are left out. */
export const isMailAddress = (v: string): boolean => {
	const at = v.lastIndexOf('@');
	return (
		at > 0 &&
		v.length <= 254 &&
		/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(v.slice(0, at)) &&
		!v.includes('..') &&
		isDomain(v.slice(at + 1))
	);
};
export const mailDomainOf = (address: string): string =>
	address.slice(address.lastIndexOf('@') + 1);

/** `off`: switched off; `stopped`: should run and has no running container. */
export type MailState = 'off' | 'running' | 'starting' | 'unhealthy' | 'stopped' | 'unknown';
export type MailCert = { source: 'authority' | 'self'; notAfter: string };
export type MailView = {
	/** Null when Docker was not heard from. */
	dockerReady: boolean | null;
	/** Null while no mail server is set up. */
	server: { hostname: string; enabled: boolean; state: MailState; cert: MailCert | null } | null;
	/** Mailboxes known to the panel: with no server, the ones a removal kept. */
	accounts: number;
	/** Ports of the mail server another program holds; asked while none is set up. */
	busyPorts: number[];
	suggestedHost: string;
};
