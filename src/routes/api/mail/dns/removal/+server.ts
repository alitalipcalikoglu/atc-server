import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { mailDnsRemoval } from '#lib/server/mail/dns.js';
import { errText } from '#lib/server/platform/error-text.js';
import type { RequestHandler } from './$types';

/** GET /api/mail/dns/removal: the DNS records that go with the mail server, for its dialog. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const reply = await mailDnsRemoval().then(
		(view) => ({ view }),
		(err: unknown) => ({ error: errText(err) })
	);
	return json(reply satisfies Replies['mail/dns/removal']);
};
