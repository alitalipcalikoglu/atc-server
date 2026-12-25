// What Caddy answers for a mail domain: the policy that says mail to it travels encrypted (MTA-STS,
// RFC 8461) and the settings mail programs look up by themselves (Thunderbird and those like it).
import { createHash } from 'node:crypto';
import type { MailCert } from '#lib/mail.js';

const WEEK_SECONDS = 604_800;

/**
 * `enforce` only with a certificate of an authority: with the one signed here every server that
 * keeps to the policy would refuse to deliver.
 */
export const mtaStsPolicy = (hostname: string, cert: MailCert | null): string =>
	[
		'version: STSv1',
		`mode: ${cert?.source === 'authority' ? 'enforce' : 'testing'}`,
		`mx: ${hostname}`,
		`max_age: ${WEEK_SECONDS}`,
		''
	].join('\n');

/** Tells the readers of the policy that it changed: made from its text. */
export const mtaStsId = (policy: string): string =>
	createHash('sha256').update(policy).digest('hex').slice(0, 20);

/** https://wiki.mozilla.org/Thunderbird:Autoconfiguration:ConfigFileFormat; names are checked ones. */
export function autoconfigXml(hostname: string, domain: string): string {
	const server = (tag: string, type: string, port: number) => `    <${tag} type="${type}">
      <hostname>${hostname}</hostname>
      <port>${port}</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </${tag}>`;
	return `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="${domain}">
    <domain>${domain}</domain>
    <displayName>${domain}</displayName>
    <displayShortName>${domain}</displayShortName>
${server('incomingServer', 'imap', 993)}
${server('outgoingServer', 'smtp', 465)}
  </emailProvider>
</clientConfig>
`;
}

export type WebAnswer = { host: string; path: string; type: string; body: string };
/** The pages of the domains whose names point here. */
export const mailWeb = (
	s: { hostname: string; cert: MailCert | null },
	domains: readonly { domain: string; mtaSts: boolean; autoconfig: boolean }[]
): WebAnswer[] =>
	domains.flatMap((d) => [
		...(d.mtaSts
			? [
					{
						host: `mta-sts.${d.domain}`,
						path: '/.well-known/mta-sts.txt',
						type: 'text/plain; charset=utf-8',
						body: mtaStsPolicy(s.hostname, s.cert)
					}
				]
			: []),
		...(d.autoconfig
			? [
					{
						host: `autoconfig.${d.domain}`,
						path: '/mail/config-v1.1.xml',
						type: 'application/xml; charset=utf-8',
						body: autoconfigXml(s.hostname, d.domain)
					}
				]
			: [])
	]);
