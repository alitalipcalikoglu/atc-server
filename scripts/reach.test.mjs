// regression: behind a cloud's NAT the setup named an address nobody outside can open, and a firewall
// with the web ports closed was found out by a browser that waited in vain.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closedWebPorts, isPrivateIpv4, primaryAddress } from './lib/reach.mjs';

const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });

test('a public address is named before a private one, and no card of a container', () => {
	assert.equal(
		primaryAddress({
			lo: [v4('127.0.0.1', true)],
			docker0: [v4('172.17.0.1')],
			eth0: [v4('10.0.0.5'), { family: 'IPv6', address: 'fe80::1', internal: false }],
			eth1: [v4('198.51.100.7')]
		}),
		'198.51.100.7'
	);
	assert.equal(primaryAddress({ docker0: [v4('172.17.0.1')], eth0: [v4('10.0.0.5')] }), '10.0.0.5');
	assert.equal(primaryAddress({}), '127.0.0.1');
});

test('the private networks are known, and their neighbours are not taken for them', () => {
	for (const ip of [
		'10.1.2.3',
		'172.16.0.1',
		'172.31.9.9',
		'192.168.1.1',
		'100.64.0.1',
		'169.254.1.1'
	])
		assert.equal(isPrivateIpv4(ip), true, ip);
	for (const ip of ['11.0.0.1', '172.32.0.1', '192.169.0.1', '100.128.0.1', '8.8.8.8'])
		assert.equal(isPrivateIpv4(ip), false, ip);
});

const status = (rules, policy = 'deny') =>
	[
		'Status: active',
		'Logging: on (low)',
		`Default: ${policy} (incoming), allow (outgoing), deny (routed)`,
		'',
		'To                         Action      From',
		'--                         ------      ----',
		...rules,
		''
	].join('\n');

test('the web ports a firewall keeps closed are named', () => {
	assert.equal(closedWebPorts('Status: inactive\n'), null);
	assert.deepEqual(
		closedWebPorts(status(['22/tcp                     ALLOW IN    Anywhere'])),
		[80, 443]
	);
	assert.deepEqual(
		closedWebPorts(status(['80/tcp                     ALLOW IN    Anywhere'])),
		[443]
	);
	for (const rule of [
		'80,443/tcp                 ALLOW IN    Anywhere                   # web (atc)',
		'80,443/tcp (Nginx Full)    ALLOW IN    Anywhere',
		'1:1000/tcp                 LIMIT IN    Anywhere',
		'Anywhere                   ALLOW IN    Anywhere'
	])
		assert.deepEqual(closedWebPorts(status([rule])), [], rule);
	assert.deepEqual(closedWebPorts(status([], 'allow')), []);
	// open to one address, over UDP or for IPv6 alone is not open
	assert.deepEqual(
		closedWebPorts(
			status([
				'80,443/tcp                 ALLOW IN    203.0.113.4',
				'443/udp                    ALLOW IN    Anywhere',
				'80,443/tcp (v6)            ALLOW IN    Anywhere (v6)'
			])
		),
		[80, 443]
	);
});
