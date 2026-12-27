import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { mailDns } from '#lib/server/mail/dns.js';
import { errText } from '#lib/server/platform/error-text.js';
import type { RequestHandler } from './$types';

/**
 * GET /api/mail/dns?domain=example.com: the records of a mail domain, as the name servers tell them
 * now. The tab asks for it once it is shown: name servers that do not answer held its page back for
 * seconds.
 */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const domain = event.url.searchParams.get('domain') ?? '';
	const reply = await mailDns(domain).then(
		(view) => ({ view }),
		(err: unknown) => ({ error: errText(err) })
	);
	return json(reply satisfies Replies['mail/dns']);
};
