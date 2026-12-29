// The number of the encryption policy (MTA-STS) in DNS follows the policy. Senders keep a policy for a
// week and ask for the new one only when its number changed: with a certificate that fell back to one
// signed here the policy no longer binds them, but under the old number some went on refusing to deliver.
import type { Db } from '#lib/server/db/index.js';
import { fire, notify, resolveMissing } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { errText } from '#lib/server/platform/error-text.js';
import { log } from '#lib/server/log.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { renewPolicyId } from './dns.js';
import { getMail, listDomains } from './store.js';
import { mtaStsId, mtaStsPolicy } from './web.js';

/** Asks DNS only when the policy is another than the one last seen there. */
export async function policyTurn(db: Db, renew = renewPolicyId): Promise<void> {
	const s = getMail(db);
	const known = getSetting('mail_policy_ids', db) ?? {};
	const next: Record<string, string> = {};
	const byHand: string[] = [];
	const id = s ? mtaStsId(mtaStsPolicy(s.hostname, s.cert)) : '';
	for (const { domain } of s?.enabled ? listDomains(db).filter((d) => d.mtaSts) : []) {
		const before = known[domain];
		// seen for the first time: what stands in DNS is on the page of its records
		if (before === undefined || before === id) {
			next[domain] = id;
			continue;
		}
		const how = await renew(domain, db).catch((err: unknown) => {
			log.warn({ domain, err: errText(err) }, 'the number of the mail policy was not renewed');
			return 'later' as const;
		});
		next[domain] = how === 'written' || how === 'right' ? id : before;
		if (how === 'written')
			notify(
				'mail.policy',
				{
					key: domain,
					severity: 'warning',
					title: say('mail_policy_new', { domain }),
					body: say('mail_policy_new_body')
				},
				{ db }
			);
		if (how !== 'later' && how !== 'byHand') continue;
		byHand.push(domain);
		fire(
			'mail.policy',
			domain,
			{
				severity: 'critical',
				title: say('mail_policy_old', { domain }),
				body: say('mail_policy_old_body', { record: `_mta-sts.${domain}`, id }),
				data: { domain }
			},
			{ db }
		);
	}
	if (JSON.stringify(known) !== JSON.stringify(next)) setSetting('mail_policy_ids', next, db);
	resolveMissing('mail.policy', byHand, (k) => say('mail_policy_ok', { domain: k }), { db });
}
