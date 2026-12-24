import { describe, expect, it } from 'vitest';
import { dataEngineOf, MYSQL_MARK, pgMark } from './db-data-marks.js';

describe('the marks of a database in a folder', () => {
	const below = (paths: string[]) => (path: string) => paths.includes(path);

	it('knows PostgreSQL in both places its image keeps the data', () => {
		expect(pgMark('/var/lib/postgresql/data', '17')).toBe('PG_VERSION');
		expect(pgMark('/var/lib/postgresql', '18')).toBe('18/docker/PG_VERSION');
		expect(dataEngineOf(['PG_VERSION', 'base', 'global'], below([]))).toBe('postgres');
		// audit 2026-12-23: from PostgreSQL 18 on the data is one level down and went unseen
		expect(dataEngineOf(['18'], below(['18/docker/PG_VERSION']))).toBe('postgres');
		expect(dataEngineOf(['18'], below([]))).toBeNull();
	});

	it('knows MariaDB, MySQL and MongoDB, and nothing in a folder that only looks alike', () => {
		expect(dataEngineOf([MYSQL_MARK, 'ibdata1', 'aria_log_control'], below([]))).toBe('mysql');
		expect(dataEngineOf([MYSQL_MARK, 'mysql.ibd', 'sys'], below([]))).toBe('mysql');
		expect(dataEngineOf([MYSQL_MARK], below([]))).toBeNull();
		expect(dataEngineOf(['WiredTiger', 'journal'], below([]))).toBe('mongodb');
		expect(dataEngineOf(['storage.bson'], below([]))).toBe('mongodb');
		expect(dataEngineOf(['index.html', 'uploads'], below([]))).toBeNull();
		expect(dataEngineOf([], below([]))).toBeNull();
	});
});
