import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '../db/index.js';
import { caddyOptions, parseHeaderNames, saveCaddyOptions } from './options.js';

// audit 2026-12-23
describe("Caddy's own settings", () => {
	it('reads header names once each, in lower case, and says what is wrong with a name', () => {
		expect(parseHeaderNames('X_Api_Key\nx.trace.id, x_api_key\n\n')).toEqual({
			ok: true,
			value: ['x_api_key', 'x.trace.id']
		});
		expect(parseHeaderNames('')).toEqual({ ok: true, value: [] });
		expect(parseHeaderNames('x-api-key')).toEqual({
			ok: false,
			name: 'x-api-key',
			problem: 'plain'
		});
		for (const bad of ['x_{a}', '_x', 'x_a:1', 'ş_a', 'x_'.repeat(40)])
			expect(parseHeaderNames(bad), bad).toMatchObject({ ok: false, problem: 'name' });
		const many = Array.from({ length: 51 }, (_, i) => `x_${i}`).join('\n');
		expect(parseHeaderNames(many)).toMatchObject({ ok: false, problem: 'too_many' });
	});

	it('are empty until set and come back as they were saved', () => {
		const db = createDb(':memory:');
		runMigrations(db);
		expect(caddyOptions(db)).toEqual({ headers: [] });
		saveCaddyOptions({ email: 'a@example.org', headers: ['x_a'] }, db);
		expect(caddyOptions(db)).toEqual({ email: 'a@example.org', headers: ['x_a'] });
		saveCaddyOptions({ headers: [] }, db);
		expect(caddyOptions(db)).toEqual({ headers: [] });
	});
});
