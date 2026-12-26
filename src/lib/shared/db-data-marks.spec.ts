import { describe, expect, it } from 'vitest';
import { MYSQL_MARK, pgMark } from './db-data-marks.js';

describe('the marks of a database in its volume', () => {
	it('knows PostgreSQL in both places its image keeps the data', () => {
		expect(pgMark('/var/lib/postgresql/data', '17')).toBe('PG_VERSION');
		expect(pgMark('/var/lib/postgresql', '18')).toBe('18/docker/PG_VERSION');
		expect(MYSQL_MARK).toBe('mysql');
	});
});
