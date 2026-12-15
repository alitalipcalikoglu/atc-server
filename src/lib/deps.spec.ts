import { describe, expect, it } from 'vitest';
import { dependencyState, hasNewer } from './deps.js';

describe('dependencies', () => {
	it('derives the row state from installation and service activity', () => {
		expect(dependencyState({ installed: false, unit: 'caddy', active: null })).toBe('missing');
		expect(dependencyState({ installed: true, unit: 'caddy', active: true })).toBe('running');
		expect(dependencyState({ installed: true, unit: 'caddy', active: false })).toBe('stopped');
		expect(dependencyState({ installed: true, unit: null, active: null })).toBe('installed');
	});
	it('flags a candidate that differs from the installed version, ignoring a v prefix', () => {
		expect(hasNewer('2.10.0', '2.10.2')).toBe(true);
		expect(hasNewer('v26.15.0', '26.15.0')).toBe(false);
		expect(hasNewer(null, '1')).toBe(false);
		expect(hasNewer('1', null)).toBe(false);
	});
});
