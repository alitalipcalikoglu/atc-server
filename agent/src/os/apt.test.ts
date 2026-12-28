import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { keptBackIn, keptBackReasons, primaryKeys, upgradeArgs } from './apt.ts';

// regression: the daily patches of the system hold the package lock for minutes, and an
// upgrade asked meanwhile failed at once instead of waiting its turn
// regression: "upgrade all" left out what needs a new package (a kernel) and said nothing
describe('an upgrade of everything', () => {
	it('takes the packages it newly needs along, and removes none', () => {
		expect(upgradeArgs(undefined).slice(-2)).toEqual(['upgrade', '--with-new-pkgs']);
		expect(upgradeArgs(undefined)).not.toContain('dist-upgrade');
		expect(upgradeArgs(['openssl']).slice(-2)).toEqual(['install', 'openssl']);
	});

	it('names what was left as it is, and why', () => {
		const out = [
			'Reading package lists...',
			'The following packages have been kept back:',
			'  docker-ce libfoo2',
			'  linux-image-generic',
			'The following packages will be upgraded:',
			'  openssl',
			'1 upgraded, 0 newly installed, 0 to remove and 3 not upgraded.'
		];
		const names = keptBackIn(out);
		expect(names).toEqual(['docker-ce', 'libfoo2', 'linux-image-generic']);
		const simulated = 'Remv libfoo1 [1.0]\nInst libfoo2 [2.0]\nInst linux-image-generic [6.1]\n';
		expect(keptBackReasons(names, ['docker-ce'], simulated)).toEqual([
			{ name: 'docker-ce', reason: 'held' },
			{ name: 'libfoo2', reason: 'removal' },
			{ name: 'linux-image-generic', reason: 'removal' }
		]);
		expect(keptBackReasons(['curl'], [], 'Inst curl [8]\n')).toEqual([
			{ name: 'curl', reason: 'deferred' }
		]);
		expect(keptBackIn(['1 upgraded, 0 newly installed.'])).toEqual([]);
	});
});

describe('apt and the package lock', () => {
	it('waits for the lock when it upgrades, all packages or the named ones', () => {
		for (const args of [upgradeArgs(undefined), upgradeArgs(['openssl'])]) {
			const at = args.indexOf('DPkg::Lock::Timeout=120') - 1;
			expect(args[at]).toBe('-o');
			// an option comes before the command it is for
			expect(at).toBeLessThan(args.findIndex((a) => a === 'upgrade' || a === 'install'));
		}
	});

	it('gives the wait to every apt-get call that changes packages', () => {
		const source = readFileSync(new URL('./apt.ts', import.meta.url), 'utf8');
		const calls = source.split("'apt-get',").slice(1);
		expect(calls.length).toBeGreaterThan(1);
		for (const call of calls) {
			const args = call.slice(0, call.indexOf('{'));
			if (/'(install|upgrade|remove|purge|autoremove)'|upgradeArgs\(/.test(args))
				expect(args, args.trim().slice(0, 80)).toMatch(/WAIT_FOR_LOCK|upgradeArgs\(/);
		}
	});
});

// regression: the key of Docker's repository was trusted whatever it was
it('reads the primary keys of a key file, not their subkeys', () => {
	const out = [
		'pub:-:4096:1:8D81803C0EBFCD88:1487788586:::-:::scSC::::::23::0:',
		'fpr:::::::::9DC858229FC7DD38854AE2D88D81803C0EBFCD88:',
		'uid:-::::1487792064::X::Docker Release (CE deb) <docker@docker.com>::::::::::0:',
		'sub:-:4096:1:7EA0A9C3F273FCD8:1487788586::::::s::::::23:',
		'fpr:::::::::D3306A018370199E527AE7997EA0A9C3F273FCD8:',
		''
	].join('\n');
	expect(primaryKeys(out)).toEqual(['9DC858229FC7DD38854AE2D88D81803C0EBFCD88']);
	expect(primaryKeys(out + out)).toHaveLength(2);
	expect(primaryKeys('')).toEqual([]);
});
