// How the DNS provider and the certificates come back from a backup of the panel's records.
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { wantedWildcards } from '#lib/server/dns/wildcard.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { dnsCert, uploadedCert } from '#lib/server/db/schema.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

export const dnsPart: PanelPartOf = {
	tables: [
		{ table: dnsCert, key: dnsCert.name },
		{ table: uploadedCert, key: uploadedCert.fingerprint }
	],
	settings: ['dns_provider', 'trusted_proxies', 'caddy_options'],
	counted: 2,
	countedSettings: ['dns_provider', 'trusted_proxies', 'caddy_options'],
	copy: (archive, t) => {
		const provider = getSetting('dns_provider', archive.db);
		if (provider)
			setSetting('dns_provider', { ...provider, tokenEnc: archive.secret(provider.tokenEnc) }, t);
		const proxies = getSetting('trusted_proxies', archive.db);
		if (proxies) setSetting('trusted_proxies', proxies, t);
		const options = getSetting('caddy_options', archive.db);
		if (options) setSetting('caddy_options', options, t);
		for (const row of archive.db.select().from(uploadedCert).all()) {
			const value = { ...row, keyEnc: archive.secret(row.keyEnc) };
			t.insert(uploadedCert)
				.values(value)
				.onConflictDoUpdate({ target: uploadedCert.fingerprint, set: value })
				.run();
		}
		// a certificate no site here serves would be dropped at the next Caddy config anyway
		const wanted = new Set(wantedWildcards(t));
		for (const row of archive.db.select().from(dnsCert).all()) {
			if (!wanted.has(row.name)) continue;
			const value = { ...row, keyEnc: row.keyEnc ? archive.secret(row.keyEnc) : null };
			t.insert(dnsCert)
				.values(value)
				.onConflictDoUpdate({ target: dnsCert.name, set: value })
				.run();
		}
	},
	follow: (db) => applyCaddy(db)
};
