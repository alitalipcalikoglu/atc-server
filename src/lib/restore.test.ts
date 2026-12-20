import { describe, expect, it } from 'vitest';
import { blockedInWhole, type RestoreItem } from './restore.js';

const item = (over: Partial<RestoreItem>): RestoreItem => ({
	kind: 'site',
	id: 's',
	name: 's',
	detail: '',
	exists: false,
	blocked: null,
	...over
});

// regression: on a new server every site of an app was "blocked" in the whole restore, though the
// apps of the same backup come back first
describe('blockedInWhole', () => {
	const app = item({ kind: 'app', id: 'a' });
	const site = item({ blocked: 'app first', after: { kind: 'app', id: 'a' } });
	it('lets a site wait for its app of the same backup', () => {
		expect(blockedInWhole(site, [app, site])).toBeNull();
	});
	it('keeps the reason when the app is not in the backup or cannot come back', () => {
		expect(blockedInWhole(site, [site])).toBe('app first');
		expect(blockedInWhole(site, [{ ...app, blocked: 'no files' }, site])).toBe('app first');
	});
	it('keeps any other reason', () => {
		expect(blockedInWhole(item({ blocked: 'domain taken' }), [app])).toBe('domain taken');
	});
});
