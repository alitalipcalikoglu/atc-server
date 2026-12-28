import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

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

// regression: five apps came with `latest` or a tag of a whole line, so two servers got different
// programs from one template, and a major version nobody had tried
it('names a version for every image, none that moves on by itself', () => {
	const loose: string[] = [];
	for (const a of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()))
		for (const [, image] of readFileSync(join(dir, a.name, 'compose.yaml'), 'utf8').matchAll(
			/^\s*image:\s*["']?([^\s"'#]+)/gm
		)) {
			const tag = image?.split('/').at(-1)?.split(':')[1] ?? '';
			if (!/\d/.test(tag) || /(^|\.)x$/.test(tag)) loose.push(`${a.name}: ${image}`);
		}
	expect(loose).toEqual([]);
});

// regression: Ghost, listmonk and Umami started before their database could answer, fell over a few
// times and were reported as an installation that failed
it('starts an app only when its database answers', () => {
	const early: string[] = [];
	for (const a of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
		const file = readFileSync(join(dir, a.name, 'compose.yaml'), 'utf8');
		const { services } = parse(file) as { services: Record<string, Service> };
		const slow = Object.keys(services).filter((name) =>
			/(^|\/)(postgres|postgis|pgvector|mysql|mariadb|mongo)\b/.test(services[name].image ?? '')
		);
		for (const name of slow) if (!services[name].healthcheck) early.push(`${a.name}: ${name}`);
		for (const [name, s] of Object.entries(services))
			for (const db of slow) {
				const on = Array.isArray(s.depends_on) ? {} : (s.depends_on ?? {});
				const named = Array.isArray(s.depends_on) ? s.depends_on.includes(db) : db in on;
				if (named && on[db]?.condition !== 'service_healthy') early.push(`${a.name}: ${name}`);
			}
	}
	expect(early).toEqual([]);
});
type Service = {
	image?: string;
	healthcheck?: object;
	depends_on?: string[] | Record<string, { condition?: string }>;
};
