import { describe, expect, it } from 'vitest';
import { needNameHere, PanelNameError } from './panel-dns.js';

// regression: the panel moved to a name nobody could reach, and its old address answered no more
describe('needNameHere', () => {
	const own = () => Promise.resolve(['203.0.113.7', null, '192.168.1.5']);
	const ask = (found: string[]) =>
		needNameHere('panel.test', { own, resolve: () => Promise.resolve(found) });
	it('takes a name that leads to an address of this server, a private one too', async () => {
		await expect(ask(['203.0.113.7'])).resolves.toBeUndefined();
		await expect(ask(['192.168.1.5'])).resolves.toBeUndefined();
	});
	it('refuses a name that leads elsewhere or nowhere, and says where', async () => {
		await expect(ask(['198.51.100.1'])).rejects.toThrow(/198\.51\.100\.1.*203\.0\.113\.7/);
		await expect(ask([])).rejects.toThrow(PanelNameError);
		await expect(
			needNameHere('panel.test', { own, resolve: () => Promise.reject(new Error('no answer')) })
		).rejects.toThrow(PanelNameError);
	});
});
