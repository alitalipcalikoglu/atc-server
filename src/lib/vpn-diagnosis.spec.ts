import { describe, expect, it } from 'vitest';
import { vpnDiagnosis, type VpnDeviceView } from './vpn.js';

const device = (name: string, lastHandshake: string | null, enabled = true): VpnDeviceView =>
	({ id: name, name, enabled, lastHandshake }) as VpnDeviceView;

// a phone that scanned its QR code stayed "not connected" with 0 B: the panel said nothing about why
describe('vpn diagnosis', () => {
	it('tells a firewall in front of the server from an old device configuration', () => {
		const devices = [device('phone', null), device('laptop', '2026-12-19T10:00:00Z')];
		const base = { active: true, endpointProblem: null, devices };
		expect(vpnDiagnosis({ ...base, portPackets: 0 })).toEqual({
			kind: 'noPackets',
			names: ['phone']
		});
		expect(vpnDiagnosis({ ...base, portPackets: 12 })).toEqual({
			kind: 'noHandshake',
			names: ['phone']
		});
		// the address itself is the problem: its own warning speaks
		expect(vpnDiagnosis({ ...base, portPackets: 0, endpointProblem: 'cloudflare' })).toBeNull();
		expect(vpnDiagnosis({ ...base, portPackets: null })).toBeNull();
		expect(
			vpnDiagnosis({ ...base, portPackets: 0, devices: [device('off', null, false)] })
		).toBeNull();
	});
});
