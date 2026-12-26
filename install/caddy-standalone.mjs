// Run by uninstall.sh when the panel goes and its sites stay. The password of a site was checked
// by the panel (src/lib/server/sites/site-password.ts): Caddy asked it before it served anything of the
// site, and with the panel gone such a site would answer nobody. From here on Caddy checks those
// passwords itself, as it did before the panel took that over; the limits the panel kept (one hash
// at a time, a lock after ten wrong tries) go with the panel.
//
//   node caddy-standalone.mjs /etc/caddy/atc.json   → prints the sites it changed
import {
	chmodSync,
	chownSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SITE_AUTH_URI, SITE_RULE_HEADER, ruleText } from '../server/site-rule.mjs';

/**
 * Changes `config` in place: every question to the panel becomes Caddy's own check of the same
 * name and hash. Returns the sites it did that for.
 * @param {unknown} config
 * @returns {string[]}
 */
export function standalone(config) {
	/** @type {string[]} */
	const sites = [];
	/** @param {any} node */
	const visit = (node) => {
		if (Array.isArray(node)) return void node.forEach(visit);
		if (!node || typeof node !== 'object') return;
		if (node.handler !== 'reverse_proxy' || node.rewrite?.uri !== SITE_AUTH_URI)
			return void Object.values(node).forEach(visit);
		const rule = ruleText(node.headers?.request?.set?.[SITE_RULE_HEADER]?.[0] ?? '');
		for (const key of Object.keys(node)) delete node[key];
		if (!rule) {
			// nothing says what the password was: the site stays closed, never open
			Object.assign(node, { handler: 'static_response', status_code: 503 });
			return;
		}
		Object.assign(node, {
			handler: 'authentication',
			providers: {
				http_basic: {
					accounts: [{ username: rule.user, password: rule.hash }],
					hash: { algorithm: 'argon2id' },
					hash_cache: {},
					realm: 'restricted'
				}
			}
		});
		sites.push(rule.site);
	};
	visit(config);
	return sites;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	const file = process.argv[2];
	if (!file) throw new Error('which file?');
	const text = readFileSync(file, 'utf8');
	const config = JSON.parse(text);
	const sites = standalone(config);
	if (JSON.stringify(config) !== JSON.stringify(JSON.parse(text))) {
		// in one move, with the owner and the rights the file had (root and caddy read it)
		const { uid, gid, mode } = statSync(file);
		const next = `${file}.standalone`;
		writeFileSync(next, JSON.stringify(config), { mode: 0o600 });
		chownSync(next, uid, gid);
		chmodSync(next, mode & 0o7777);
		renameSync(next, file);
	}
	process.stdout.write(sites.join(' '));
}
