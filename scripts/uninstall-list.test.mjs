// What a removal leaves on the server is named with its folder: five folders the panel writes were
// missing from the list, one of them with the variables of every application.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;
/** Told apart from the list, with the command that removes it (show_vpn_rules); or removed (drop_walls). */
const TOLD_APART = ['/etc/atc-vpn-guards', '/var/lib/atc-walls'];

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
					!TOLD_APART.includes(folder) &&
					!list.includes(folder) &&
					!list.includes(`  ${dirname(folder)} `)
				)
					missing.add(`${folder} (${path})`);
	assert.deepEqual([...missing], []);
});

// regression: the commands for a server that is given away left the repository without a password
// (with the key of every secret, the database and the sites in it) and the private keys of the
// certificates: whoever got the server could read all of it
test('the commands that delete everything name every folder of the panel', () => {
	// not named on their own: the folder that holds them is removed whole
	const folder =
		/(\/(?:srv\/(?:apps|sites|stacks|site-builds|atc-[\w-]+)|(?:opt|etc|var\/lib|var\/log|var\/cache|var\/backups)\/atc-[\w-]+|etc\/caddy\/atc[\w-]+(?:\.json)?|root\/\.pm2))(?![\w-])/g;
	const written = new Set(['/var/lib/caddy', '/var/log/caddy']);
	for (const dir of ['install', 'agent/src', 'src/lib/server', 'src/lib/shared'])
		for (const path of sources(dir))
			for (const [, name] of readFileSync(join(root, path), 'utf8').matchAll(folder))
				written.add(name);
	assert.ok(written.has('/var/backups/atc-restic') && written.has('/etc/caddy/atc-certs'));
	for (const doc of ['docs/KURULUM.md', 'docs/en/installation.md']) {
		const command = /^sudo rm -rf (?:.*\\\n)*.*$/m.exec(readFileSync(join(root, doc), 'utf8'))[0];
		const named = new Set(command.split(/[\s\\]+/));
		assert.deepEqual(
			[...written].filter((name) => !named.has(name)),
			[],
			doc
		);
	}
});
