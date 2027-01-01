// What the agent can be asked about the firewall, SSH and fail2ban. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { nonNeg, unixName, firewallRule, sshConfig, sshKey, fail2banConfig } from './schemas.ts';
import { undoArea, undoFields } from '../../undo.ts';

export const securityOps = {
	// ---- firewall, ssh, fail2ban -------------------------------------------------------
	'firewall.status': {
		params: z.object({}).strict(),
		result: z.object({
			/** Name of the firewall program ("ufw"). */
			tool: z.string(),
			installed: z.boolean(),
			active: z.boolean(),
			defaultIncoming: z.string().nullable(),
			defaultOutgoing: z.string().nullable(),
			rules: z.array(firewallRule),
			/** Every port sshd listens on; empty when its settings could not be read (never a guess). */
			sshPorts: z.array(nonNeg),
			...undoFields
		})
	},
	'firewall.set': {
		// enable adds an allow for the live sshd port first (lockout guard).
		params: z.object({ active: z.boolean() }).strict(),
		result: z.object({ ok: z.literal(true), active: z.boolean() })
	},
	'firewall.rule.add': {
		params: z
			.object({
				action: z.enum(['allow', 'deny', 'limit']),
				port: z.string().regex(/^\d{1,5}(:\d{1,5})?(,\d{1,5}(:\d{1,5})?){0,14}$/),
				proto: z.enum(['tcp', 'udp', 'any']).default('tcp'),
				from: z.string().max(64).optional(),
				comment: z.string().max(60).optional()
			})
			.strict(),
		result: z.object({
			ok: z.literal(true),
			/** A rule that stays before the new one and goes on deciding for some of its ports. */
			inFront: z.object({ to: z.string(), action: z.string() }).optional()
		})
	},
	'firewall.rule.delete': {
		// Deletes by rule spec (both address families), read back from `status numbered`.
		params: z.object({ num: z.number().int().min(1).max(10_000) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	// A change that can shut the administrator out (shared/undo.ts) waits to be kept: `undo` in
	// `ssh.config` and `firewall.status` says until when. Not kept, the earlier state comes back.
	'undo.keep': {
		params: z.object({ area: undoArea }).strict(),
		// `kept` false: nothing was waiting (kept already, or put back in the meantime)
		result: z.object({ ok: z.literal(true), kept: z.boolean() })
	},
	'undo.now': {
		params: z.object({ area: undoArea }).strict(),
		result: z.object({ ok: z.literal(true), undone: z.boolean() })
	},
	// The panel has told its administrators about the change that was put back.
	'undo.ack': {
		params: z.object({ area: undoArea }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'ssh.config': {
		params: z.object({}).strict(),
		result: sshConfig.extend(undoFields)
	},
	'ssh.config.set': {
		// `warnings`: what did not follow the change (fail2ban still on the old port), for the user
		// Writes /etc/ssh/sshd_config.d/10-atc.conf, validates with sshd -t, reloads. Refuses to turn
		// password login off while no sudo-capable user has an authorized key.
		params: z
			.object({
				port: z.number().int().min(1).max(65535).optional(),
				permitRootLogin: z.enum(['yes', 'prohibit-password', 'no']).optional(),
				passwordAuthentication: z.boolean().optional()
			})
			.strict(),
		result: sshConfig.extend(undoFields).extend({ warnings: z.array(z.string()).default([]) })
	},
	'ssh.keys.list': {
		// `lines`: with the line of each key as the file has it (a backup needs the key itself)
		params: z.object({ user: unixName, lines: z.boolean().optional() }).strict(),
		result: z.object({ keys: z.array(sshKey.extend({ line: z.string().optional() })) })
	},
	'ssh.keys.add': {
		params: z.object({ user: unixName, key: z.string().min(20).max(16_384) }).strict(),
		result: z.object({ ok: z.literal(true), key: sshKey })
	},
	'ssh.keys.remove': {
		params: z.object({ user: unixName, fingerprint: z.string().min(10).max(200) }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	'fail2ban.status': {
		params: z.object({}).strict(),
		result: z.object({
			installed: z.boolean(),
			active: z.boolean(),
			config: fail2banConfig.nullable(),
			jails: z.array(
				z.object({
					name: z.string(),
					currentlyFailed: nonNeg,
					totalFailed: nonNeg,
					currentlyBanned: nonNeg,
					totalBanned: nonNeg,
					bannedIps: z.array(z.string())
				})
			)
		})
	}
} as const;
