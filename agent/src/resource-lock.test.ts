import { describe, expect, it } from 'vitest';
import { claimResources, resourcesOf } from './resource-lock.ts';

// a restart clicked while a stop of the same unit ran, or a stack updated twice, fought on the host
describe('resource lock', () => {
	it('names what a changing op acts on, nothing for reads', () => {
		expect(resourcesOf('service.action', { name: 'nginx.service', action: 'restart' })).toEqual([
			'service:nginx'
		]);
		expect(resourcesOf('service.action', { name: 'nginx', action: 'stop' })).toEqual([
			'service:nginx'
		]);
		expect(resourcesOf('pm2.action', { name: 'app-shop', action: 'reload' })).toEqual([
			'pm2:app-shop'
		]);
		expect(resourcesOf('pm2.start', { name: 'app-shop' })).toEqual(['pm2:app-shop']);
		expect(resourcesOf('docker.compose', { project: 'blog', action: 'up' })).toEqual([
			'stack:blog'
		]);
		expect(resourcesOf('docker.container.action', { id: 'abc', action: 'stop' })).toEqual([
			'container:abc'
		]);
		expect(resourcesOf('service.list', {})).toEqual([]);
		expect(resourcesOf('pm2.list', {})).toEqual([]);
	});

	it('refuses a second op on a held resource until the first lets go; others go on', () => {
		const first = claimResources(['service:nginx']);
		expect(typeof first).toBe('function');
		expect(claimResources(['service:nginx'])).toEqual({ busy: 'service:nginx' });
		const other = claimResources(['service:caddy']);
		expect(typeof other).toBe('function');
		(first as () => void)();
		(first as () => void)();
		const again = claimResources(['service:nginx']);
		expect(typeof again).toBe('function');
		(again as () => void)();
		(other as () => void)();
	});
});
