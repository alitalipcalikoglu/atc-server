import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEPENDENCY_IDS, dependencyState, hasNewer, SYSTEM_PACKAGE_IDS } from './deps.js';

describe('dependencies', () => {
	it('lists every apt package the installer adds, and nothing it does not', () => {
		// apt_extras: parts of the operating system that only a minimal image lacks
		const script = readFileSync('install.sh', 'utf8').replace(/^apt_extras\(\) \{.*?^\}/ms, '');
		// (apt_install asks apt only for those of its list that are missing)
		const installs = script.matchAll(/^\s*apt_install (.+)$/gm);
		const packages = [...installs].flatMap((i) =>
			(i[1] ?? '').split(/\s+/).filter((w) => !w.startsWith('-'))
		);
		expect(packages.length).toBeGreaterThan(10);
		const listed = [...DEPENDENCY_IDS, ...SYSTEM_PACKAGE_IDS] as string[];
		expect(packages.filter((x) => !listed.includes(x))).toEqual([]);
		expect(SYSTEM_PACKAGE_IDS.filter((x) => !packages.includes(x))).toEqual([]);
	});
	it('derives the row state from installation and service activity', () => {
		expect(dependencyState({ installed: false, unit: 'caddy', active: null })).toBe('missing');
		expect(dependencyState({ installed: true, unit: 'caddy', active: true })).toBe('running');
		expect(dependencyState({ installed: true, unit: 'caddy', active: false })).toBe('stopped');
		expect(dependencyState({ installed: true, unit: null, active: null })).toBe('installed');
		// reported 2026-12-25: pm2 with no app under it read "Durdu" in red after an update
		expect(
			dependencyState({ installed: true, unit: 'pm2-root.service', active: false, resting: true })
		).toBe('resting');
		expect(
			dependencyState({ installed: true, unit: 'pm2-root.service', active: true, resting: true })
		).toBe('running');
	});
	it('flags a candidate that differs from the installed version, ignoring a v prefix', () => {
		expect(hasNewer('2.10.0', '2.10.2')).toBe(true);
		expect(hasNewer('v26.15.0', '26.15.0')).toBe(false);
		expect(hasNewer(null, '1')).toBe(false);
		expect(hasNewer('1', null)).toBe(false);
	});
});
