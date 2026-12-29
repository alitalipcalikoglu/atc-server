import { afterEach, expect, it, vi } from 'vitest';
import { olderCompose, olderTag } from './older-images.js';

it.each([
	['v2.18.0', ['v2.18.0', 'v2.17.0', 'v2.17.3', '2.17.9', 'v2.17.4-rc.1', 'latest'], 'v2.17.3'],
	['7.0.3', ['7.0.3', '7.0.2', '6.9.1'], '6.9.1'],
	['6', ['6', '6.2.1', '6.2.0', '6.1.5', '5.9.9'], '6.1.5'],
	['1.25', ['1.25.3', '1.24.7', '1.24.6-rootless'], '1.24.7'],
	['6.2.2-apache', ['6.2.2-apache', '6.1.0', '6.1.0-apache'], '6.1.0-apache'],
	['apache-2.57.0', ['apache-2.56.0', 'fpm-2.56.1'], 'apache-2.56.0'],
	['3', ['3.0.1'], null],
	['32-apache', ['32.0.4-apache', '32.0.3-apache', '32.0.3', '31.0.9-apache'], '32.0.3-apache'],
	['latest', ['1.2.3'], null]
])('%s was before', (tag, tags, older) => {
	expect(olderTag(tag, tags)).toBe(older);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});
// regression: a registry that refused the first token it gave, or was out of reach once, failed the whole test of an app
it('asks for another token when a registry refuses the one it gave', async () => {
	vi.useFakeTimers();
	let given = 0;
	const fetched = vi.fn(
		(url: string | URL, init?: { headers?: Record<string, string> }): Promise<Response> => {
			if (String(url).startsWith('https://auth.example.test/'))
				return Promise.resolve(Response.json({ token: `t${++given}` }));
			if (!given && fetched.mock.calls.length === 1)
				return Promise.reject(new TypeError('fetch failed'));
			return Promise.resolve(
				init?.headers?.authorization === 'Bearer t2'
					? Response.json({ tags: ['v2.1.0', 'v2.0.3'] })
					: new Response('', {
							status: 401,
							headers: {
								'www-authenticate': 'Bearer realm="https://auth.example.test/",service="r"'
							}
						})
			);
		}
	);
	vi.stubGlobal('fetch', fetched);
	const older = olderCompose('services:\n  a:\n    image: r.example.test/x/app:v2.1.0\n');
	await vi.runAllTimersAsync();
	expect((await older).changed).toEqual([
		{ from: 'r.example.test/x/app:v2.0.3', to: 'r.example.test/x/app:v2.1.0' }
	]);
});
