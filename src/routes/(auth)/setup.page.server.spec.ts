// regression: the first password of a panel without a domain was typed over plain http with no word
// of the way through SSH that keeps it off the network
import { expect, it, vi } from 'vitest';
import { load } from './setup/+page.server.js';

vi.mock('#lib/server/auth/users.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/auth/users.js')>()),
	isSetupDone: () => false
}));

const at = (address: string) =>
	load({ url: new URL(address), cookies: { get: () => undefined } } as never);

it('names the tunnel over plain http, not over https and not on this computer', async () => {
	expect(await at('http://203.0.113.4/setup')).toMatchObject({
		step: 1,
		tunnel: { host: '203.0.113.4' }
	});
	expect(await at('https://panel.example.com/setup')).toMatchObject({ tunnel: null });
	expect(await at('http://localhost:3900/setup')).toMatchObject({ tunnel: null });
});
