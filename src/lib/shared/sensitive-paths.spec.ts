import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REMOTE_DISKS_DIR, SENSITIVE_PATHS } from './sensitive-paths.js';

/**
 * What the product keeps under /etc/atc-server and a backup takes: needed to bring the server
 * back, and either no secret or one the restore cannot do without.
 */
const TAKEN: Record<string, string> = {
	'/etc/atc-server/panel.env':
		'the key that opens every secret of the database; no restore without it',
	'/etc/atc-server/agent.env': 'the socket and its group, no secret',
	'/etc/atc-server/keys/sftp': 'the host key of the file server: clients know the server by it',
	'/etc/atc-server/keys/backup': 'the key remote repositories know this server by',
	'/etc/atc-server/known_hosts': 'the servers of remote repositories, public keys',
	'/etc/atc-server/memory-guard.off': 'whether the memory watch is off, no secret',
	'/etc/atc-server/tasks': 'the scripts of the scheduled tasks',
	'/etc/atc-server/vpn-dns.conf': 'the name server of the VPN, no secret'
};

const root = join(import.meta.dirname, '../../..');
function sources(dir: string, out: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name.startsWith('.')) continue;
		const path = join(dir, name);
		if (statSync(path).isDirectory()) sources(path, out);
		else if (/\.(ts|mjs|sh)$/.test(name) && !/\.(spec|test)\./.test(name)) out.push(path);
	}
	return out;
}

// audit 2026-12-23: the logins of the image registries were taken out of the backups in 1.44.0;
// the files that mount the remote disks, secrets of the same kind, stayed in every one of them
describe('secrets kept in the clear under the configuration folder', () => {
	it('of the remote disks are in no backup', () => {
		expect(SENSITIVE_PATHS).toContain(REMOTE_DISKS_DIR);
		expect(REMOTE_DISKS_DIR).toBe('/etc/atc-server/disks');
	});

	it('are each either left out of the backups or named here with the reason they are taken', () => {
		const found = new Set<string>();
		for (const file of [
			...sources(join(root, 'agent/src')),
			...sources(join(root, 'src/lib')),
			...sources(join(root, 'install')),
			join(root, 'install.sh')
		])
			for (const [path] of readFileSync(file, 'utf8').matchAll(
				/\/etc\/atc-server\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)?/g
			))
				found.add(path.replace(/[./]+$/, ''));
		const unknown = [...found].filter(
			(path) =>
				!SENSITIVE_PATHS.some((s) => path === s || path.startsWith(`${s}/`)) &&
				!Object.keys(TAKEN).some(
					(t) => path === t || path.startsWith(`${t}/`) || t.startsWith(`${path}/`)
				)
		);
		// a new file there: a secret in the clear goes into SENSITIVE_PATHS, anything else into TAKEN
		expect(unknown).toEqual([]);
		expect(found.size).toBeGreaterThan(5);
	});
});
