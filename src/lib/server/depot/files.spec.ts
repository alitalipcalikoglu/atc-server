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

	it('leads each folder of the address to its own server and everything else nowhere', () => {
		const routes = services.gateway.environment.ROUTES;
		expect(routes).toContain('handle /ofis-1/* {\n\t\treverse_proxy ofis-1-server:8000');
		expect(routes).toContain('handle {\n\t\trespond 404');
	});

	it('writes the passwords beside it, under the names the file has', () => {
		const env = depotEnv([{ user: 'ofis-1', secret: 's', password: 'p' }]);
		expect(env).toBe('SECRET_OFIS_1=s\nPASSWORD_OFIS_1=p\n');
	});
});
