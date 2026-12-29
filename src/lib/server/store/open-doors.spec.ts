import { describe, expect, it } from 'vitest';
import { openDoors } from './open-doors.js';

const doors = (web: object, more: object = {}) =>
	openDoors(JSON.stringify({ services: { web: { image: 'x:1', ...web }, db: {} }, ...more }));

// regression: the gate of a new app stood at its site alone; a port the compose file publishes led
// past it to everybody
describe('the ways into an app past its site', () => {
	it.each<[string, object, string[]]>([
		['nothing published', {}, []],
		['a port for everybody', { ports: [{ target: 80, published: '8080' }] }, ['web:8080']],
		['a port the engine picks', { ports: [{ target: 80 }] }, ['web:80']],
		[
			'every address by name',
			{ ports: [{ target: 80, published: '81', host_ip: '::' }] },
			['web:81']
		],
		['this server alone', { ports: [{ target: 80, published: '81', host_ip: '127.0.0.1' }] }, []],
		['this server alone, IPv6', { ports: [{ target: 80, published: '81', host_ip: '::1' }] }, []],
		['no way for a page', { ports: [{ target: 53, published: '53', protocol: 'udp' }] }, []],
		['the network of the server', { network_mode: 'host' }, ['web: network_mode: host']]
	])('%s', (_what, web, open) => {
		expect(doors(web)).toEqual(open);
	});

	it('a network that gives the container an address of its own', () => {
		const networks = { lan: { driver: 'macvlan' }, inner: { driver: 'bridge' }, default: {} };
		expect(doors({ networks: { inner: null, default: null } }, { networks })).toEqual([]);
		expect(doors({ networks: { lan: null } }, { networks })).toEqual(['web: macvlan']);
	});
});
