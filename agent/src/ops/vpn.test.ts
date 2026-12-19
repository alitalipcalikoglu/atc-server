import { describe, expect, it } from 'vitest';
import { taggedRuleArgs } from '../os/ufw.ts';
import { dockerGuardArgs, taggedDockerRules, vpnFirewallRules, VPN_TAG } from './vpn.ts';

const KEY = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';
const base = {
	enabled: true,
	privateKey: KEY,
	address: '10.88.0.1',
	subnet: '10.88.0.0/24',
	port: 51820,
	peers: [],
	dns: { enabled: true, names: [] }
};

describe('vpn guards', () => {
	it('lets wg0 in ahead of the deny that closes a VPN-only port for everyone else', () => {
		const rules = vpnFirewallRules({
			...base,
			guards: [
				{ port: 3001, proto: 'tcp', via: 'host' },
				{ port: 8080, proto: 'tcp', via: 'docker' }
			]
		});
		expect(rules).toEqual([
			{ action: 'allow', port: 3001, proto: 'tcp', iface: 'wg0', first: true },
			{ action: 'deny', port: 3001, proto: 'tcp', first: true },
			{ action: 'allow', port: 51820, proto: 'udp' },
			{ action: 'allow', port: 53, proto: 'any', iface: 'wg0' }
		]);
		// the VPN off: the guards stay, the VPN's own port closes
		expect(
			vpnFirewallRules({
				...base,
				enabled: false,
				guards: [{ port: 3001, proto: 'tcp', via: 'host' }]
			})
		).toHaveLength(2);
		expect(taggedRuleArgs(rules[0]!, VPN_TAG, true)).toEqual(
			'insert 1 allow in on wg0 to any port 3001 proto tcp comment atc-vpn'.split(' ')
		);
		expect(taggedRuleArgs(rules[2]!, VPN_TAG, false)).toEqual([
			'allow',
			'51820/udp',
			'comment',
			'atc-vpn'
		]);
	});

	it('drops published container ports outside wg0 and finds its own rules again', () => {
		const add = dockerGuardArgs({ port: 8080, proto: 'tcp', via: 'docker' }, '-I');
		expect(add.join(' ')).toBe(
			'-I DOCKER-USER ! -i wg0 -p tcp -m conntrack --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP'
		);
		const listing = [
			'-N DOCKER-USER',
			'-A DOCKER-USER ! -i wg0 -p tcp -m conntrack --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP',
			'-A DOCKER-USER -j RETURN'
		].join('\n');
		expect(taggedDockerRules(listing)).toEqual([['-D', ...add.slice(1)]]);
	});
});
