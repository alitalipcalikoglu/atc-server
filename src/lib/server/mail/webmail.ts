// The webmail of the mail server: an app of the store, offered on the mail page with the answers the
// page knows already.
import { getDb, type Db } from '#lib/server/db/index.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { installViews } from '#lib/server/store/install-views.js';
import { storeItem, templateRef } from '#lib/server/store/templates.js';
import type { WebmailView } from '#lib/mail.js';
import type { StoreSource } from '#lib/store.js';
import { getMail, listDomains } from './store.js';

const APP = 'builtin/roundcube';

export async function webmailView(locale: string, db: Db = getDb()): Promise<WebmailView | null> {
	const mail = getMail(db);
	const item = storeItem(APP, locale, db);
	if (!mail || !item) return null;
	const [installed] = await installViews(
		db,
		(r) => templateRef(r.source as StoreSource, r.templateId) === APP
	);
	const domain = listDomains(db)[0]?.domain;
	return {
		installed: installed
			? { stack: installed.stack, state: installed.state, site: installed.site }
			: null,
		item: {
			...item,
			fields: item.fields.map((f) => (f.key === 'MAIL_HOST' ? { ...f, default: mail.hostname } : f))
		},
		stacks: listStacks(db).map((s) => s.name),
		dnsReady: dnsSettings() !== null,
		suggested: domain ? `webmail.${domain}` : ''
	};
}
