// What the agent does on another server over SSH: looks at it, installs the panel there and asks it
// for a key. Only these: it is no way to run a command of one's choice. Part of ops.ts.
import { z } from 'zod';
import { hostKey, netHost, remoteLogin, tcpPort } from './schemas.ts';

const pairing = remoteLogin.extend({ name: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/) });

export const remoteOps = {
	/** The host keys of a server, the one to rely on first, with the fingerprint `ssh` shows. */
	'remote.hostKeys': {
		params: z.object({ host: netHost, port: tcpPort }).strict(),
		result: z.object({ keys: z.array(z.object({ key: hostKey, fingerprint: z.string() })).min(1) })
	},
	'remote.check': {
		params: remoteLogin,
		result: z.object({
			os: z.string(),
			/** How the account gets root's rights; `none`: sudo asks it for a password, or there is none. */
			root: z.enum(['self', 'sudo', 'none']),
			/** The version of the panel that is there already. */
			installed: z.string().nullable()
		})
	},
	/** Job: the installer of this release, run there; streams `log`. */
	'remote.install': {
		params: remoteLogin.extend({
			release: z.string().regex(/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/),
			repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
			domain: netHost.nullable()
		}),
		result: z.object({ ok: z.literal(true) })
	},
	/** Makes a key there that reads the figures and the alerts of that server. */
	'remote.pair': {
		params: pairing,
		result: z.object({
			token: z.string(),
			/** The address of that panel, when it has a domain. */
			url: z.string().nullable(),
			/** Opens the first account there; null: it has one. */
			setupToken: z.string().nullable()
		})
	},
	/** Takes that key back. */
	'remote.unpair': { params: pairing, result: z.object({ ok: z.literal(true) }) }
};
