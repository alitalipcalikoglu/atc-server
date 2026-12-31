import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { depotCompose } from './files.js';

type Service = {
	environment: Record<string, string>;
	entrypoint: string[];
	ports?: string[];
	volumes: string[];
};
const file = depotCompose(
	[
		{ user: 'ofis-1', port: 4100, keepDays: 90, maxBytes: 5_000_000_000 },
		{ user: 'web', port: 4101, keepDays: 30, maxBytes: null }
	],
	'Europe/Istanbul'
);
const { services, volumes } = parse(file) as {
	services: Record<string, Service>;
	volumes: Record<string, null>;
};

describe('the file of the backup service', () => {
	it('gives each server a pair, a disk and a limit of its own, reachable from this machine only', () => {
		expect(Object.keys(services)).toEqual([
			'ofis-1-server',
			'ofis-1-keeper',
			'web-server',
			'web-keeper'
		]);
		expect(services['ofis-1-server'].environment.OPTIONS).toBe(
			'--append-only --private-repos --max-size 5000000000'
		);
		expect(services['web-server'].environment.OPTIONS).toBe('--append-only --private-repos');
		expect(services['web-server'].ports).toEqual(['127.0.0.1:4101:8000']);
		expect(services['web-keeper'].environment.KEEP_DAYS).toBe('30');
		for (const [name, s] of Object.entries(services))
			for (const v of s.volumes)
				expect(v.startsWith(name.startsWith('web') ? 'web-' : 'ofis-1-')).toBe(true);
		expect(Object.keys(volumes)).toHaveLength(4);
	});

	it('names the passwords and does not hold them', () => {
		expect(services['ofis-1-server'].environment.DEPOT_PASSWORD).toBe('${SECRET_OFIS_1}');
		expect(services['ofis-1-keeper'].environment.RESTIC_PASSWORD).toBe('${PASSWORD_OFIS_1}');
		// what the shipped app asks of its owner is all answered here
		expect(file).not.toMatch(
			/\$\{(DEPOT_USER|DEPOT_PASSWORD|BACKUP_PASSWORD|KEEP_DAYS|TIMEZONE)\}/
		);
	});
});
