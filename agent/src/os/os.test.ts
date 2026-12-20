import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PACKAGED_IDS } from '../../../src/lib/deps.ts';

const ran = vi.hoisted((): string[] => []);
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[]) => {
		ran.push([cmd, ...args].join(' '));
		return Promise.resolve({ code: 0, stdout: '', stderr: '' });
	},
	execLines: () => Promise.resolve(0)
}));
const { findPlatform, PLATFORMS } = await import('./index.ts');
const { restartSsh } = await import('./sshd.ts');
const { parseOsRelease } = await import('./release.ts');

const installer = readFileSync(new URL('../../../install.sh', import.meta.url), 'utf8');
beforeEach(() => ran.splice(0));

describe('os-release', () => {
	it('reads quoted and bare values', () => {
		expect(
			parseOsRelease('ID=ubuntu\nPRETTY_NAME="Ubuntu 22.04.5 LTS"\n# x\nHOME_URL=\'a=b\'\n')
		).toEqual({ ID: 'ubuntu', PRETTY_NAME: 'Ubuntu 22.04.5 LTS', HOME_URL: 'a=b' });
	});
	it('does not take a relative for the system it resembles', () => {
		expect(findPlatform({ ID: 'ubuntu', VERSION_ID: '99.04' })?.id).toBe('ubuntu');
		expect(findPlatform({ ID: 'linuxmint', ID_LIKE: 'ubuntu debian' })).toBeUndefined();
		expect(findPlatform({})).toBeUndefined();
	});
});

it('every system is listed once', () => {
	expect(new Set(PLATFORMS.map((p) => p.id)).size).toBe(PLATFORMS.length);
});

it('restarts SSH, never reloads it: the unit of Debian fails to', async () => {
	await restartSsh(true);
	expect(ran.at(-1)).toMatch(/^systemctl restart \S+\.service$/);
	expect(ran.some((c) => c.startsWith('systemctl try-restart '))).toBe(true);
	expect(ran.join()).not.toMatch(/ reload/);
});

// The contract: a new profile passes all of this before it meets a real machine (--check-os).
describe.each(PLATFORMS.map((p) => [p.id, p] as const))('%s', (id, os) => {
	it('is accepted by the installer in the same versions', () => {
		const versions = new RegExp(`^\\t${id}\\) OS_VERSIONS="([^"]+)"`, 'm').exec(installer)?.[1];
		expect(versions?.split(' ')).toEqual(os.versions);
	});
	it('answers for every dependency', () => {
		for (const dep of PACKAGED_IDS) {
			const names = os.packageNames[dep];
			expect(names, dep).not.toBeUndefined();
			if (names) expect(names.length, dep).toBeGreaterThan(0);
		}
		expect(os.fail2banPackages).toContain(os.packageNames.fail2ban?.[0]);
	});
	it('names units, not programs', () => {
		expect(os.ssh.unit).toMatch(/\.service$/);
		if (os.ssh.socket) expect(os.ssh.socket).toMatch(/\.socket$/);
	});
	it('keeps what sshd needs to run under /run', () => {
		expect(os.ssh.runtimeDir).toMatch(/^\/run\/\w+$/);
	});
	it('lets SSH and the web in before the firewall starts to refuse', async () => {
		await os.firewall.enable([2222, 2022]);
		const first = (port: string) => ran.findIndex((c) => c.includes(port));
		const refuses = ran.findIndex((c) => /deny|drop|reject|enable|reload/i.test(c));
		for (const port of ['2222', '2022', '80', '443']) {
			expect(first(port), port).toBeGreaterThanOrEqual(0);
			expect(first(port), port).toBeLessThan(refuses);
		}
	});
	it('installs packages in steps of the job, never behind its back', async () => {
		const steps: string[] = [];
		await os.packages.install(['curl'], (cmd, args) => {
			steps.push([cmd, ...args].join(' '));
			return Promise.resolve();
		});
		expect(steps.join('\n')).toContain('curl');
		expect(ran).toEqual([]);
	});
});
