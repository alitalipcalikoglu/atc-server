import { describe, expect, it } from 'vitest';
import { ENDPOINT_LABELS } from '#lib/api-docs.js';
import { isApiScope } from '#lib/api.js';
import { ENDPOINTS } from './endpoints.js';
import { openApi } from './openapi.js';

describe('REST API v1 table', () => {
	it('documents every endpoint in the panel language, with a real scope', () => {
		const keys = ENDPOINTS.map((e) => `${e.method} ${e.path}`);
		expect(new Set(keys).size).toBe(keys.length);
		expect(Object.keys(ENDPOINT_LABELS).sort()).toEqual([...keys].sort());
		// audit 2026-12-23: the test let an endpoint without a scope through
		for (const e of ENDPOINTS) expect(isApiScope(e.scope), e.path).toBe(true);
		// every change needs a write scope
		for (const e of ENDPOINTS.filter((x) => x.method === 'POST'))
			expect(e.scope.endsWith(':write')).toBe(true);
	});

	it('makes an OpenAPI 3.1 document with bearer security and path parameters', () => {
		const doc = openApi(ENDPOINTS, 'https://panel.example.com', 'Acme panel');
		// the title follows the app name in the general settings, never a fixed product name
		expect(doc.info.title).toBe('Acme panel API');
		expect(doc.openapi).toBe('3.1.0');
		expect(doc.servers[0].url).toBe('https://panel.example.com/api/v1');
		const stop = doc.paths['/apps/{id}/stop'].post as {
			parameters: { name: string; in: string }[];
			'x-scope': string;
		};
		expect(stop.parameters).toEqual([expect.objectContaining({ name: 'id', in: 'path' })]);
		expect(stop['x-scope']).toBe('apps:write');
		expect(JSON.stringify(doc)).toContain('"scheme":"bearer"');
	});

	it('tells every answer an endpoint can give, and the headers of the paged lists', () => {
		const doc = openApi(ENDPOINTS, 'https://panel.example.com', 'Acme panel');
		type Operation = { responses: Record<string, { headers?: object }> };
		const list = doc.paths['/sites'].get as Operation;
		expect(Object.keys(list.responses)).toEqual(expect.arrayContaining(['405', '413', '500']));
		for (const path of ['/sites', '/apps', '/containers'])
			expect(
				Object.keys((doc.paths[path].get as Operation).responses['200'].headers ?? {}),
				path
			).toEqual(['X-Total-Count', 'Link']);
		expect((doc.paths['/apps/{id}/stop'].post as Operation).responses['200'].headers).toBe(
			undefined
		);
	});
});
