import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const dir = join(import.meta.dirname, 'builtin');

it('leaves http or https to the site: no app of the store is told that it is always https', () => {
	// Nextcloud was, and led a site without a certificate to an address that did not answer
	const apps = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
	expect(apps.length).toBeGreaterThan(10);
	const fixed = apps.filter((a) =>
		/^\s*(?:- )?["']?\w+["']?\s*[:=]\s*["']?https(?:["']?\s*$|:\/\/\$\{ATC_DOMAIN\})/m.test(
			readFileSync(join(dir, a.name, 'compose.yaml'), 'utf8')
		)
	);
	expect(fixed.map((a) => a.name)).toEqual([]);
});

it('skips the check of the certificate of the webmail only for a mail server on this machine', () => {
	const file = readFileSync(join(dir, 'roundcube', 'compose.yaml'), 'utf8');
	expect(file).toContain("'verify_peer' => false");
	expect(file).toContain('- ${MAIL_HOST}:host-gateway');
	const hosts = [...file.matchAll(/ssl:\/\/(\S+)/g)].map((x) => x[1]);
	expect(hosts).toEqual(['${MAIL_HOST}', '${MAIL_HOST}']);
});
