import { describe, expect, it } from 'vitest';
import { endpointProblem, isCloudflareAddress } from './endpoint.js';

describe('the VPN endpoint check', () => {
	// regression: the panel's Cloudflare-proxied domain was offered and devices never connected
	it('refuses an address behind the Cloudflare proxy', async () => {
		expect(isCloudflareAddress('172.67.172.159')).toBe(true);
		expect(isCloudflareAddress('2606:4700::6810:84e5')).toBe(true);
		expect(isCloudflareAddress('86.104.14.34')).toBe(false);
		expect(
			await endpointProblem('panel.example.com', () => Promise.resolve(['172.67.172.159']))
		).toBe('cloudflare');
		expect(await endpointProblem('104.21.3.4')).toBe('cloudflare');
	});

	it('refuses private and unresolvable addresses, accepts a public one', async () => {
		expect(await endpointProblem('192.168.1.10')).toBe('private');
		expect(await endpointProblem('vpn.example.com', () => Promise.resolve(['10.0.0.5']))).toBe(
			'private'
		);
		expect(
			await endpointProblem('nowhere.example.com', () => Promise.reject(new Error('ENOTFOUND')))
		).toBe('unresolved');
		expect(await endpointProblem('86.104.14.34')).toBeNull();
		expect(
			await endpointProblem('vpn.example.com', () => Promise.resolve(['86.104.14.34']))
		).toBeNull();
	});
});
