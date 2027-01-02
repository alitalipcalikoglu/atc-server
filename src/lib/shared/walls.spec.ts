import { describe, expect, it } from 'vitest';
import { destinationText, disjoint, parseDestination, parseRange, rangeText } from './walls.js';

describe('a written destination', () => {
	it.each([
		['api.example.com', 'api.example.com', null],
		['  API.Example.com.:443 ', 'api.example.com', 443],
		['203.0.113.7:5432', '203.0.113.7', 5432],
		['10.1.2.3/8', '10.0.0.0/8', null],
		['2001:db8::1', '2001:db8:0:0:0:0:0:1', null],
		['[2001:db8::/32]:443', '2001:db8:0:0:0:0:0:0/32', 443],
		['xn--rnek-5qa.com.tr', 'xn--rnek-5qa.com.tr', null]
	])('%s', (line, host, port) => {
		const d = parseDestination(line);
		expect(d).toEqual({ host, port });
		// what is stored reads back as the same
		expect(parseDestination(destinationText(d!))).toEqual(d);
	});

	it.each([
		'',
		'localhost',
		'*.example.com',
		'https://example.com',
		'example.com/path',
		'example.com:0',
		'example.com:70000',
		'300.1.1.1',
		'1.2.3',
		'1.2.3.4/33',
		'[1.2.3.4]:443',
		'[example.com]:443',
		'2001:db8:::1',
		'1:2:3:4:5:6:7:8:9',
		'a b.com',
		'"; flush ruleset'
	])('refuses %j', (line) => {
		expect(parseDestination(line)).toBeNull();
	});
});

it('keeps of several ranges the widest, for IPv4 and IPv6 apart', () => {
	const kept = disjoint(
		['10.1.0.0/16', '10.0.0.0/8', '10.0.0.0/8', '11.0.0.1', '::/0', 'fd00::1'].map((t) =>
			parseRange(t)!
		)
	);
	expect(kept.map(rangeText)).toEqual(['0:0:0:0:0:0:0:0/0', '10.0.0.0/8', '11.0.0.1']);
});
