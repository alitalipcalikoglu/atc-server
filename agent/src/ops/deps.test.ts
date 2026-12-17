import { describe, expect, it } from 'vitest';
import { parseAptPolicy, parseDpkgQuery } from '../os/apt.ts';

describe('deps parsers', () => {
	it('reads installed versions from dpkg-query and skips removed packages', () => {
		const text =
			'caddy\tinstalled\t2.10.0\ndocker-ce\tinstalled\t5:28.3.2-1~ubuntu.22.04~jammy\nufw\tnot-installed\t\n';
		const m = parseDpkgQuery(text);
		expect(m.get('caddy')).toBe('2.10.0');
		expect(m.get('docker-ce')).toBe('5:28.3.2-1~ubuntu.22.04~jammy');
		expect(m.has('ufw')).toBe(false);
	});
	it('reads candidates per package from apt-cache policy', () => {
		const text = [
			'caddy:',
			'  Installed: 2.10.0',
			'  Candidate: 2.10.2',
			'  Version table:',
			' *** 2.10.0 500',
			'docker.io:',
			'  Installed: (none)',
			'  Candidate: 26.1.3-0ubuntu1~22.04.1',
			'N: Unable to locate package nope',
			'git:',
			'  Installed: 1:2.34.1-1ubuntu1.15',
			'  Candidate: (none)'
		].join('\n');
		const m = parseAptPolicy(text);
		expect(m.get('caddy')).toBe('2.10.2');
		expect(m.get('docker.io')).toBe('26.1.3-0ubuntu1~22.04.1');
		expect(m.get('git')).toBeNull();
		expect(m.has('nope')).toBe(false);
	});
});
