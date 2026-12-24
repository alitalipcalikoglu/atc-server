import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { upgradeArgs } from './apt.ts';

// audit 2026-12-23: the daily patches of the system hold the package lock for minutes, and an
// upgrade asked meanwhile failed at once instead of waiting its turn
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
