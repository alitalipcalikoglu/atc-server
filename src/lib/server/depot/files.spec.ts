import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { depotCompose, depotEnv } from './files.js';

type Service = {
	environment: Record<string, string>;
	entrypoint: string[];
	volumes?: string[];
};
const file = depotCompose(
	[
		{ user: 'ofis-1', keepDays: 90, maxBytes: 5_000_000_000 },
		{ user: 'web', keepDays: 30, maxBytes: null }
	],
	'Europe/Istanbul'
);
const { services, volumes } = parse(file) as {
	services: Record<string, Service>;
	volumes: Record<string, null | { external: boolean; name: string }>;
};

describe('the file of the backup service', () => {
	it('gives each server a pair, a disk and a limit of its own, and publishes nothing', () => {
		expect(Object.keys(services)).toEqual([
			'gateway',
			'ofis-1-server',
			'ofis-1-keeper',
			'web-server',
			'web-keeper'
		]);
		expect(services['ofis-1-server'].environment.OPTIONS).toBe(
			'--append-only --private-repos --max-size 5000000000'
		);
		expect(services['web-server'].environment.OPTIONS).toBe('--append-only --private-repos');
		expect(services['web-keeper'].environment.KEEP_DAYS).toBe('30');
		for (const [name, s] of Object.entries(services))
			for (const v of s.volumes ?? [])
				expect(v.startsWith(name.startsWith('web') ? 'web-' : 'ofis-1-')).toBe(true);
		expect(Object.keys(volumes)).toHaveLength(4);
		expect(volumes['web-data']).toEqual({ external: true, name: 'atc-depot_web-data' });
		expect(file).not.toContain('ports:');
	});

	it('names the passwords and does not hold them', () => {
		expect(services['ofis-1-server'].environment.DEPOT_PASSWORD).toBe('${SECRET_OFIS_1}');
		expect(services['ofis-1-keeper'].environment.RESTIC_PASSWORD).toBe('${PASSWORD_OFIS_1}');
		// what the shipped app asks of its owner is all answered here
		expect(file).not.toMatch(
			/\$\{(DEPOT_USER|DEPOT_PASSWORD|BACKUP_PASSWORD|KEEP_DAYS|TIMEZONE)\}/
		);
	});

	// regression: a server more made the gateway anew, and cut the backups of all the others
	it('leaves the services of the others and the gateway as they are when one is added', () => {
		const one = parse(
			depotCompose([{ user: 'web', keepDays: 30, maxBytes: null }], 'Europe/Istanbul')
		) as { services: Record<string, Service> };
		for (const name of ['gateway', 'web-server', 'web-keeper'])
			expect(one.services[name]).toEqual(services[name]);
	});

	it('counts anew only where there is a limit', () => {
		expect(services['ofis-1-server'].entrypoint.at(-1)).toContain('kill -TERM 1');
		expect(services['web-server'].entrypoint.at(-1)).not.toContain('kill');
	});

	it('writes the passwords beside it, under the names the file has', () => {
		const env = depotEnv([{ user: 'ofis-1', secret: 's', password: 'p' }]);
		expect(env).toBe('SECRET_OFIS_1=s\nPASSWORD_OFIS_1=p\n');
	});
});
