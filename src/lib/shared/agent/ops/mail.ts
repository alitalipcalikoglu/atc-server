// What the agent can be asked for the mail server. Part of ops.ts, which everything imports.
import { z } from 'zod';
import { DOMAIN } from '../../domain.ts';
import { absPath } from './schemas.ts';

const address = z
	.string()
	.max(254)
	.regex(/^[a-z0-9_][a-z0-9._+-]{0,63}@[a-z0-9][a-z0-9.-]+$/);
/** A mail that waits this long is not only held up by a receiver that asks for a second try. */
export const QUEUE_STUCK_HOURS = 4;
const queueId = z.string().regex(/^[0-9A-Za-z]{5,24}$/);

export const mailOps = {
	/**
	 * Puts the certificate of the mail server's name into the `certs` folder of its stack: the one
	 * Caddy keeps for the name, or until there is one a certificate signed by itself (mail travels
	 * encrypted with it, mail programs warn). The key never leaves the server's root.
	 */
	'mail.cert.sync': {
		params: z.object({ dir: absPath, domain: z.string().max(253).regex(DOMAIN) }).strict(),
		result: z.object({
			source: z.enum(['authority', 'self']),
			notAfter: z.string(),
			/** The files were written: they differ from the ones that were there. */
			changed: z.boolean()
		})
	},
	/** Mail that is waiting to go out, the newest first; `total` counts all of it. */
	'mail.queue': {
		params: z.object({}).strict(),
		result: z.object({
			total: z.number().int(),
			/** How many have waited longer than `QUEUE_STUCK_HOURS`; left out by an older agent. */
			stuck: z.number().int().optional(),
			messages: z.array(
				z.object({
					id: z.string(),
					arrivedAt: z.string(),
					size: z.number(),
					sender: z.string(),
					recipients: z.array(z.object({ address: z.string(), reason: z.string().nullable() }))
				})
			)
		})
	},
	/** `flush`: every waiting mail is tried now; `delete`: one goes, or all without an id. */
	'mail.queue.act': {
		params: z.object({ action: z.enum(['flush', 'delete']), id: queueId.nullable() }).strict(),
		result: z.object({ ok: z.literal(true) })
	},
	/** Sends one mail as the mail server itself sends it and waits for what the other side said. */
	'mail.test': {
		params: z
			.object({
				from: address,
				to: address,
				subject: z.string().min(1).max(200),
				text: z.string().max(4000)
			})
			.strict(),
		result: z.object({
			/** `waiting`: nothing was said within the time; it is still in the queue. */
			status: z.enum(['sent', 'deferred', 'bounced', 'waiting']),
			/** The server that answered; null when none was reached. */
			relay: z.string().nullable(),
			reply: z.string()
		})
	},
	/** Mail of the last days that was sent to `to`, in any folder of the mailbox; none is opened. */
	'mail.reports': {
		params: z.object({ box: address, to: address, days: z.number().int().min(1).max(90) }).strict(),
		result: z.object({
			mails: z.array(
				z.object({
					folder: z.string(),
					uid: z.number().int(),
					/** The mail's own name, which no other mail gets. */
					guid: z.string(),
					size: z.number()
				})
			)
		})
	},
	/** The text of some of them, as it came. */
	'mail.reports.read': {
		params: z
			.object({
				box: address,
				folder: z.string().regex(/^[0-9a-f]{32}$/),
				uids: z.array(z.number().int().positive()).min(1).max(20)
			})
			.strict(),
		result: z.object({
			mails: z.array(z.object({ uid: z.number().int(), text: z.string() }))
		})
	},
	/** How much mail each address holds; an alias of the owner's is listed too, with nothing. */
	'mail.boxes': {
		params: z.object({}).strict(),
		result: z.object({
			boxes: z.array(z.object({ address: z.string(), usedKb: z.number() }))
		})
	},
	/** To how many recipients each mailbox sent in the last minutes. */
	'mail.sent': {
		params: z.object({ minutes: z.number().int().min(1).max(1440) }).strict(),
		result: z.object({
			senders: z.array(z.object({ address: z.string(), recipients: z.number().int() }))
		})
	},
	/** The addresses shut out after wrong passwords. */
	'mail.bans': {
		params: z.object({}).strict(),
		result: z.object({ addresses: z.array(z.string()) })
	},
	'mail.unban': {
		params: z.object({ address: z.union([z.ipv4(), z.ipv6()]) }).strict(),
		result: z.object({ ok: z.literal(true) })
	}
};
