// What a removal leaves on the server is named with its folder: five folders the panel writes were
// missing from the list (audit 2026-12-23), one of them with the variables of every application.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;
/** Told apart from the list, with the command that removes it (show_vpn_rules). */
const TOLD_APART = '/etc/atc-vpn-guards';

function* sources(dir) {
	for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
		const path = `${dir}/${e.name}`;
		if (e.isDirectory()) yield* sources(path);
		else if (
			/\.(ts|sh|service)$/.test(e.name) &&
			!/\.(spec|test)\.ts$|-testing\.ts$|fake/.test(e.name)
		)
			yield path;
	}
}

test('every folder of the panel stands in the list of what a removal leaves', () => {
	const list = readFileSync(join(root, 'install/uninstall.sh'), 'utf8')
		.split('Kalan klasörler')[1]
		.split('\nfi')[0];
	const missing = new Set();
	for (const dir of ['install', 'agent/src', 'src/lib/server', 'src/lib/shared'])
		for (const path of sources(dir))
			for (const [, folder] of readFileSync(join(root, path), 'utf8').matchAll(
				/(\/(?:srv\/(?:apps|sites|stacks|atc-[\w-]+)|(?:opt|etc|var\/lib|var\/log|var\/cache|var\/backups)\/atc-[\w-]+|root\/\.pm2))(?![\w-])/g
			))
				// a folder is named by itself or by the one that holds it
				if (
					folder !== TOLD_APART &&
					!list.includes(folder) &&
					!list.includes(`  ${dirname(folder)} `)
				)
					missing.add(`${folder} (${path})`);
	assert.deepEqual([...missing], []);
});
