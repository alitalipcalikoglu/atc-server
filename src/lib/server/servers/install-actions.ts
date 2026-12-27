// The form that installs the panel on a new server. Sent twice: the first answer is the fingerprint
// of the server's key, and only after it is confirmed does the login leave this server.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { netHost, remoteLogin, unixName } from '#lib/shared/agent/ops.js';
import { installServer, sshText } from './install.js';
import { AREA, noPlace, withServer } from './server-actions.js';
import { checkServer, getServer, setupTokenOf } from './servers.js';

const kind = 'install';
const form = z
	.object({
		name: z.string().trim().min(1).max(60),
		host: z.string().trim().pipe(netHost),
		port: z.coerce.number().int().min(1).max(65535),
		user: z.string().trim().pipe(unixName),
		login: z.enum(['password', 'key']),
		password: z.string().max(512).default(''),
		privateKey: z.string().max(20_000).default(''),
		passphrase: z.string().max(512).default(''),
		domain: z
			.string()
			.trim()
			.toLowerCase()
			.pipe(netHost.or(z.literal('')))
			.default(''),
		insecure: z.literal('1').optional(),
		hostKey: z.string().max(2100).optional()
	})
	.strict();

const words: Record<string, () => string> = {
	host: m.servers_ssh_host_invalid,
	domain: m.servers_ssh_host_invalid,
	user: m.servers_ssh_user_invalid
};

export async function serverInstallAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const { data, fieldErrors } = await parseForm(event.request, form);
	const bad = (field: string, error: string) =>
		invalid(kind, m.error_form_invalid(), { [field]: error });
	if (!data) {
		const said = Object.keys(fieldErrors).map((f): [string, string] => [
			f,
			words[f]?.() ?? m.error_form_invalid()
		]);
		return invalid(kind, m.error_form_invalid(), Object.fromEntries(said));
	}
	const full = noPlace(kind, data.name);
	if (full) return full;
	if (data.login === 'password' && !data.password)
		return bad('password', m.servers_ssh_password_missing());
	if (data.login === 'key' && !/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(data.privateKey.trim()))
		return bad('privateKey', m.servers_ssh_private_key_missing());
	if (!data.domain && !data.insecure) return bad('domain', m.servers_install_domain_or_plain());
	const { host, port, user, domain } = data;

	if (!data.hostKey) {
		try {
			const { keys } = await agent.call('remote.hostKeys', { host, port }, { timeoutMs: 60_000 });
			return { kind, ok: true, hostKey: keys[0] };
		} catch (e) {
			return bad('host', sshText(e));
		}
	}
	const login = remoteLogin.safeParse({
		host,
		port,
		user,
		hostKey: data.hostKey,
		login:
			data.login === 'key'
				? { kind: 'key', privateKey: data.privateKey, passphrase: data.passphrase }
				: { kind: 'password', password: data.password }
	});
	if (!login.success) return invalid(kind, m.error_form_invalid());
	return startAudited(
		event,
		AREA,
		kind,
		`${data.name} (${user}@${host}:${port})`,
		() =>
			installServer({
				name: data.name,
				login: login.data,
				domain: domain || null,
				insecure: data.insecure === '1'
			}),
		m.servers_install_running()
	);
}

/** The key that opens the first account of a panel installed from here. */
export const serverSetupKeyAction = withServer('setupKey', async (row) => {
	// asked now: the minute's answer may be of the machine that was there before
	await checkServer(row);
	const now = getServer(row.id);
	const token = now ? setupTokenOf(now) : null;
	if (!token)
		throw new Error(now?.setupSecret ? m.servers_setup_unverified() : m.servers_setup_done());
	return { token, url: `${row.url}/setup` };
});
