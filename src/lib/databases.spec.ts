import { describe, expect, it } from 'vitest';
import {
	dbStateKey,
	dbStateTone,
	dumpTone,
	ENGINES,
	engineDefaultVersion,
	engineRepo,
	engineTitle,
	imageVersion,
	MASK,
	maskUrl
} from './databases.js';

describe('database helpers', () => {
	it('lists the pinned engines with their default ports', () => {
		expect(ENGINES.postgres).toMatchObject({ image: 'postgres:18', port: 5432, hasUsers: true });
		expect(ENGINES.valkey).toMatchObject({ image: 'valkey/valkey:9', hasUsers: false });
	});

	// regression: MySQL and MongoDB ended at their start with the limit the others are fine with
	it('gives no engine less memory than it starts with', () => {
		expect(ENGINES.mysql.minMemoryMb).toBeGreaterThan(ENGINES.mariadb.minMemoryMb);
		expect(ENGINES.mongodb.minMemoryMb).toBeGreaterThan(ENGINES.mysql.minMemoryMb);
	});

	it('names the engine with the version its image runs', () => {
		expect(engineTitle('postgres', 'postgres:17')).toBe('PostgreSQL 17');
		expect(engineRepo('valkey')).toBe('valkey/valkey');
		expect(engineDefaultVersion('mariadb')).toBe('lts');
	});

	it('reads the version from the image tag', () => {
		expect(imageVersion('postgres:18')).toBe('18');
		expect(imageVersion('valkey/valkey:9')).toBe('9');
		expect(imageVersion('registry:5000/app')).toBe('latest');
		expect(imageVersion('app:1.2@sha256:abc')).toBe('1.2');
	});

	it('derives the state badge from the container state', () => {
		expect(dbStateKey(null)).toBe('missing');
		expect(dbStateKey('running')).toBe('running');
		expect(dbStateKey('exited')).toBe('stopped');
		expect(dbStateTone(null)).toBe('err');
		expect(dumpTone('ok')).toBe('ok');
		expect(dumpTone('failed')).toBe('err');
		expect(dumpTone('running')).toBe('info');
	});

	it('masks the password inside a connection URL', () => {
		const pw = 'p@ss/word';
		const url = `postgresql://u:${encodeURIComponent(pw)}@h:5432/db`;
		expect(maskUrl(url, pw)).toBe(`postgresql://u:${MASK}@h:5432/db`);
		expect(maskUrl('redis://h', '')).toBe('redis://h');
	});
});
