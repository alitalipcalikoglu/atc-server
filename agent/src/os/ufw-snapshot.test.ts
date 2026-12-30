// regression: a firewall change that shut the administrator out stayed. The firewall as it was
// before such a change is written down and put back (agent/src/undo.ts); here what ufw is told and
// which of its files are written, with ufw's files in a folder of the test.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	root: '',
	active: true,
	ran: [] as string[],
	added: [] as string[]
}));
// the files of the system are somewhere else here: written through the stand-in below
vi.mock('./system-file.ts', () => import('./system-file.fake.ts'));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	const at = <P>(path: P): P =>
		typeof path === 'string' && /^\/(etc|var)\//.test(path) ? (`${host.root}${path}` as P) : path;
	return {
		...real,
		readFile: ((path: string, o?: unknown) =>
			real.readFile(at(path), o as never)) as typeof real.readFile,
		writeFile: ((path: string, data: string, o?: unknown) =>
			real.writeFile(at(path), data, o as never)) as typeof real.writeFile,
		mkdir: ((path: string, o?: unknown) => real.mkdir(at(path), o as never)) as typeof real.mkdir,
		readdir: ((path: string, o?: unknown) =>
			real.readdir(at(path), o as never)) as typeof real.readdir,
		chmod: ((path: string, mode: number) => real.chmod(at(path), mode)) as typeof real.chmod,
		stat: ((path: string) => real.stat(at(path))) as typeof real.stat,
		rename: ((from: string, to: string) => real.rename(at(from), at(to))) as typeof real.rename
	};
});
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: readonly string[]) => {
		const line = args.join(' ');
		if (cmd !== 'ufw') throw new Error(`not expected: ${cmd}`);
		let stdout = '';
		if (line === 'status verbose')
			stdout = host.active
				? 'Status: active\nLogging: on (low)\nDefault: deny (incoming), allow (outgoing), disabled (routed)\n'
				: 'Status: inactive\n';
		else if (line === 'show added')
			stdout =
				"Added user rules (see 'ufw status' for running firewall):\n" +
				host.added.map((a) => `ufw ${a}\n`).join('');
		else if (line === 'status numbered') stdout = 'Status: inactive\n';
		else {
			host.ran.push(line);
			if (line === 'disable') host.active = false;
			if (line === '--force enable') host.active = true;
			// like ufw: a rule that is deleted is no longer among the ones it holds
			const gone = /^--force delete (.+)$/.exec(line)?.[1];
			if (gone) host.added = host.added.filter((a) => !a.startsWith(`${gone} `));
		}
		return Promise.resolve({ code: 0, stdout, stderr: '' });
	}
}));

import { ufw, UFW_STATE, type UfwSnapshot } from './ufw.ts';

const base = mkdtempSync(join(tmpdir(), 'atc-ufw-snap-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const at = (path: string) => join(host.root, path);
const put = (path: string, text: string, mode = 0o640) => writeFileSync(at(path), text, { mode });
const text = (path: string) => readFileSync(at(path), 'utf8');
beforeEach(() => {
	host.root = join(base, String(++n));
	for (const d of ['etc/ufw', 'etc/default', 'var/lib/atc-server'])
		mkdirSync(at(d), { recursive: true });
	Object.assign(host, { active: true, ran: [], added: [] });
	for (const path of UFW_STATE) put(path, `before ${path}\n`);
});

describe('the firewall as it was before a change on trial', () => {
	it('is every file ufw keeps its rules and its state in, and whether it was on', async () => {
		const snapshot = (await ufw.snapshot()) as UfwSnapshot;
		expect(snapshot.active).toBe(true);
		expect(Object.keys(snapshot.files).sort()).toEqual([...UFW_STATE].sort());
		expect(snapshot.files['/etc/ufw/user.rules']).toBe('before /etc/ufw/user.rules\n');
		// asking changes nothing
		expect(host.ran).toEqual([]);
	});

	it('comes back with its rules read again while the firewall stays on', async () => {
		const snapshot = await ufw.snapshot();
		for (const path of UFW_STATE) put(path, 'a rule that shuts the administrator out\n');
		await ufw.restore(snapshot);
		for (const path of UFW_STATE) expect(text(path)).toBe(`before ${path}\n`);
		// `enable` on a firewall that is on would leave the rules in force as they are
		expect(host.ran).toEqual(['reload']);
		// ufw refuses a file of its own that others may write
		expect(statSync(at('/etc/ufw/user.rules')).mode & 0o777).toBe(0o640);
	});

	it('is off again when turning it on was the change', async () => {
		host.active = false;
		const snapshot = await ufw.snapshot();
		host.active = true;
		put('/etc/ufw/ufw.conf', 'ENABLED=yes\n');
		await ufw.restore(snapshot);
		expect(host.ran).toEqual(['disable']);
		expect(text('/etc/ufw/ufw.conf')).toBe('before /etc/ufw/ufw.conf\n');
	});

	it('is on again when somebody turned it off since', async () => {
		const snapshot = await ufw.snapshot();
		host.active = false;
		await ufw.restore(snapshot);
		expect(host.ran).toEqual(['--force enable']);
	});

	it('writes no file but ufw own ones, whatever the record names', async () => {
		const snapshot = (await ufw.snapshot()) as UfwSnapshot;
		put('/etc/passwd', 'root:x:0:0::/root:/bin/bash\n');
		await ufw.restore({
			...snapshot,
			files: { ...snapshot.files, '/etc/passwd': 'mallory::0:0::/root:/bin/sh\n' }
		});
		expect(text('/etc/passwd')).toBe('root:x:0:0::/root:/bin/bash\n');
	});

	it('leaves a file alone that was not there before', async () => {
		rmSync(at('/etc/ufw/user6.rules'));
		const snapshot = (await ufw.snapshot()) as UfwSnapshot;
		expect(snapshot.files['/etc/ufw/user6.rules']).toBeNull();
		put('/etc/ufw/user6.rules', 'written since\n');
		await ufw.restore(snapshot);
		expect(text('/etc/ufw/user6.rules')).toBe('written since\n');
	});

	it('closes what the VPN closes now, not what it closed then', async () => {
		const record = at('/var/lib/atc-server/ufw-atc-vpn.json');
		const guard = (port: number) => ({ action: 'deny', port, proto: 'tcp', first: true });
		writeFileSync(record, JSON.stringify([guard(3001)]));
		const snapshot = (await ufw.snapshot()) as UfwSnapshot;
		expect(snapshot.tagged).toEqual({ 'atc-vpn': [guard(3001)] });
		// since then the VPN closes another port; the files that come back hold the earlier guard
		writeFileSync(record, JSON.stringify([guard(8080)]));
		host.added = ["deny 3001/tcp comment 'atc-vpn'"];
		await ufw.restore(snapshot);
		const [reload, ...rest] = host.ran;
		expect(reload).toBe('reload');
		expect(rest.slice(0, -1)).toEqual(
			['128.0.0.0/1', '0.0.0.0/1'].map(
				(h) => `prepend deny from ${h} to any port 8080 proto tcp comment atc-vpn`
			)
		);
		expect(rest.at(-1)).toBe('--force delete deny 3001/tcp');
	});

	it('sets nothing of the VPN again when it closes what it closed then', async () => {
		const guard = [{ action: 'deny', port: 3001, proto: 'tcp', first: true }];
		writeFileSync(at('/var/lib/atc-server/ufw-atc-vpn.json'), JSON.stringify(guard));
		host.added = ['0.0.0.0/1', '128.0.0.0/1'].map(
			(h) => `deny from ${h} to any port 3001 proto tcp comment 'atc-vpn'`
		);
		await ufw.restore(await ufw.snapshot());
		expect(host.ran).toEqual(['reload']);
	});
});
