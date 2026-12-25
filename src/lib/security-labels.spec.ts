import { describe, expect, it } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import { placeLabel } from './security-labels.js';

// found live, 2026-12-25: the rules table showed ufw's own "Anywhere" and "53 on wg0"
describe('the place of a firewall rule', () => {
	it('says what ufw writes in words and leaves ports and addresses as they are', () => {
		expect(placeLabel('Anywhere')).toBe(m.security_place_any());
		expect(placeLabel('53 on wg0')).toBe(m.security_place_on({ place: '53', iface: 'wg0' }));
		expect(placeLabel('Anywhere on wg0')).toBe(
			m.security_place_on({ place: m.security_place_any(), iface: 'wg0' })
		);
		for (const same of ['80,443/tcp', '10.0.0.0/8', 'Nginx Full', '2001:db8::/32'])
			expect(placeLabel(same)).toBe(same);
	});
});
