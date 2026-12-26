import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PACKAGED_IDS } from '../../../src/lib/shared/deps.ts';

const ran = vi.hoisted((): string[] => []);
/** commands that fail, by what they begin with; each entry fails once */
const failing = vi.hoisted((): string[] => []);
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[]) => {
		const line = [cmd, ...args].join(' ');
		ran.push(line);
		const at = failing.findIndex((f) => line.startsWith(f));
		if (at >= 0) {
			failing.splice(at, 1);
			return Promise.reject(new Error(`${cmd} exited with 1`));
		}
		return Promise.resolve({ code: 0, stdout: '', stderr: '' });
	},
	execLines: () => Promise.resolve(0)
}));
const { findPlatform, PLATFORMS } = await import('./index.ts');
const { openSshPort, restartSsh, restartSshOrGoBack } = await import('./sshd.ts');
const { parseOsRelease } = await import('./release.ts');

const installer = readFileSync(new URL('../../../install.sh', import.meta.url), 'utf8');
beforeEach(() => {
	ran.splice(0);
	failing.splice(0);
});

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

// Three port changes in ten seconds met systemd's limit of five starts on Ubuntu 24.04, where the
// socket takes the service along: both were left failed and nobody could sign in over SSH.
it('forgets the starts systemd counted before it starts SSH again', async () => {
	for (const portChanged of [true, false]) {
		ran.splice(0);
		await restartSsh(portChanged);
		const forgets = ran.findIndex((c) => c.startsWith('systemctl reset-failed -- '));
		const starts = ran.findIndex((c) => /^systemctl (try-)?restart /.test(c));
		expect(forgets).toBeGreaterThanOrEqual(0);
		expect(forgets).toBeLessThan(starts);
		const units = ran[forgets]!.split(' ').slice(3);
		expect(units).toContain(ran.at(-1)!.split(' ').at(-1));
		const socket = ran
			.find((c) => c.startsWith('systemctl try-restart '))
			?.split(' ')
			.at(-1);
		if (socket) expect(units).toContain(socket);
	}
});

describe('SSH that does not start with new settings', () => {
	it('goes back to the earlier ones and reports the first error', async () => {
		failing.push('systemctl restart ');
		let restored = 0;
		const error = await restartSshOrGoBack(false, () => {
			restored++;
			return Promise.resolve();
		}).catch((e: unknown) => e);
		expect(String(error)).toContain('systemctl exited with 1');
		expect(restored).toBe(1);
		// the second start has a count of its own
		expect(ran.filter((c) => c.startsWith('systemctl reset-failed '))).toHaveLength(2);
		expect(ran.filter((c) => c.startsWith('systemctl restart '))).toHaveLength(2);
	});
	it('says that SSH is down when the earlier ones do not start it either', async () => {
		failing.push('systemctl restart ', 'systemctl restart ');
		const error = await restartSshOrGoBack(true, () => Promise.resolve()).catch((e: unknown) => e);
		expect(error).toMatchObject({
			code: 'exec_failed',
			detail: { reason: 'ssh_down', unit: ran.at(-1)!.split(' ').at(-1) }
		});
	});
	it('touches nothing when it starts', async () => {
		let restored = 0;
		await restartSshOrGoBack(true, () => {
			restored++;
			return Promise.resolve();
		});
		expect(restored).toBe(0);
	});
});

// audit 2026-12-23: a rule that could not be added was swallowed and sshd moved to a port the
// firewall kept shut; a firewall that could not be asked left the new settings in their file
describe('the firewall on the port SSH moves to', () => {
	type Rule = { to: string; action: string; from: string };
	const wall = (
		over: {
			active?: boolean;
			rules?: Rule[];
			allow?: (rules: Rule[], port: number) => Promise<void>;
			status?: () => Promise<never>;
		} = {}
	) => {
		const rules = over.rules ?? [];
		const allowed: number[] = [];
		return {
			allowed,
			status:
				over.status ??
				(() =>
					Promise.resolve({
						installed: true,
						active: over.active ?? true,
						defaultIncoming: 'deny',
						defaultOutgoing: 'allow',
						rules: rules.map((r, i) => ({ num: i + 1, direction: 'IN', v6: false, ...r }))
					})),
			allow: async (port: number) => {
				allowed.push(port);
				if (over.allow) return over.allow(rules, port);
				rules.push({ to: `${port}/tcp`, action: 'ALLOW', from: 'Anywhere' });
			}
		};
	};
	const moving = async (fw: ReturnType<typeof wall>) => {
		let restored = 0;
		const error = await openSshPort(
			2222,
			() => {
				restored++;
				return Promise.resolve();
			},
			fw as never
		).then(
			() => null,
			(e: unknown) => e
		);
		return { error, restored };
	};

	it('opens the port and lets SSH move', async () => {
		const fw = wall();
		expect(await moving(fw)).toEqual({ error: null, restored: 0 });
		expect(fw.allowed).toEqual([2222]);
	});
	it('adds nothing while the firewall is off', async () => {
		const fw = wall({ active: false });
		expect(await moving(fw)).toEqual({ error: null, restored: 0 });
		expect(fw.allowed).toEqual([]);
	});
	it('puts the settings back when the rule cannot be added', async () => {
		const fw = wall({ allow: () => Promise.reject(new Error('ufw exited with 1')) });
		const { error, restored } = await moving(fw);
		expect(error).toMatchObject({
			code: 'exec_failed',
			detail: { reason: 'ssh_port_shut', port: 2222 }
		});
		expect(String(error)).toContain('ufw exited with 1');
		expect(restored).toBe(1);
	});
	it('puts them back when an earlier rule still refuses the port', async () => {
		const fw = wall({ rules: [{ to: '2222/tcp', action: 'DENY', from: 'Anywhere' }] });
		const { error, restored } = await moving(fw);
		expect(error).toMatchObject({ detail: { reason: 'ssh_port_shut' } });
		expect(restored).toBe(1);
	});
	it('puts them back when the firewall cannot be asked', async () => {
		const fw = wall({ status: () => Promise.reject(new Error('ufw: locked')) });
		const { error, restored } = await moving(fw);
		expect(error).toMatchObject({ detail: { reason: 'ssh_port_shut' } });
		expect(restored).toBe(1);
		expect(fw.allowed).toEqual([]);
	});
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
