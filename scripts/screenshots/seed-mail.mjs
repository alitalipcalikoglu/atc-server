// Runs inside the throw-away system of run.sh after the window that installs the mail server is
// photographed: installs it, with two domains, a few mailboxes and an alias.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { action, job, run } from '../os-test/panel.mjs';

const password = randomBytes(12).toString('hex');
const secret = { password, confirm: password };

await run({
	// the mail pages show the address the internet sees: one kept for documents, not that of the
	// computer the pictures are made on (asked again only after an hour, server-identity.ts)
	address: () => {
		const require = createRequire('/opt/atc-server/current/package.json');
		const db = require('better-sqlite3')('/var/lib/atc-server/panel.db');
		const at = new Date().toISOString();
		db.prepare('insert or replace into setting (key, value, updated_at) values (?, ?, ?)').run(
			'public_ip',
			JSON.stringify({ ip: '203.0.113.10', ip6: null, checkedAt: at }),
			at
		);
		db.close();
	},
	'mail server': async () => {
		const { jobId } = await action('/mail?/install', {
			hostname: 'mail.example.com',
			address: 'bilgi@example.com',
			...secret
		});
		await job(jobId, 1_500_000);
	},
	mailboxes: async () => {
		await action('/mail?/domainAdd', { domain: 'example.org' });
		for (const [name, domain, quota] of [
			['ayse', 'example.com', '5'],
			['mehmet', 'example.com', ''],
			['destek', 'example.org', '2']
		])
			await action('/mail?/accountAdd', { name, domain, ...secret, quota, quotaUnit: 'GB' });
		await action('/mail?/aliasSave', {
			name: 'satis',
			domain: 'example.com',
			targets: 'ayse@example.com, mehmet@example.com',
			edit: 'false'
		});
		await action('/mail?/score');
	}
});
