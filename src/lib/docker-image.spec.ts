import { describe, expect, it } from 'vitest';
import { suggested, suggestFor } from './docker-image.js';
import { shortName } from './shared/image-ref.js';

describe('shortName', () => {
	it('recognises a repository whatever its registry and tag', () => {
		expect(shortName('docker.io/library/postgres:18')).toBe('postgres');
		expect(shortName('mcr.microsoft.com/mssql/server:2022-latest')).toBe('mssql/server');
	});
});

describe('suggestions', () => {
	const none = { names: new Set<string>(), volumes: new Set<string>(), ports: new Set<number>() };

	it('avoids taken names, ports and volumes', () => {
		const config = { ports: [{ port: 5432, proto: 'tcp' as const }], volumes: ['/var/lib/pg'] };
		expect(suggestFor('postgres:18', config, none)).toEqual({
			name: 'postgres',
			ports: '5432:5432',
			volumes: 'postgres-data:/var/lib/pg'
		});
		expect(
			suggestFor('postgres:18', config, {
				names: new Set(['postgres']),
				volumes: new Set(['postgres-2-data']),
				ports: new Set([5432, 5433])
			})
		).toEqual({
			name: 'postgres-2',
			ports: '5434:5432',
			volumes: 'postgres-2-data-2:/var/lib/pg'
		});
	});

	it('moves web ports out of the privileged range and names several volumes apart', () => {
		const s = suggestFor(
			'a/b',
			{
				ports: [
					{ port: 80, proto: 'tcp' },
					{ port: 53, proto: 'udp' }
				],
				volumes: ['/data/db', '/data/configdb']
			},
			none
		);
		expect(s.ports).toBe('8080:80\n8053:53/udp');
		expect(s.volumes).toBe('b-db:/data/db\nb-configdb:/data/configdb');
	});

	it('never overwrites a field the user edited', () => {
		expect(suggested('', '', 'a')).toBe('a');
		expect(suggested('a', 'a', 'b')).toBe('b');
		expect(suggested('mine', 'a', 'b')).toBe('mine');
	});
});
