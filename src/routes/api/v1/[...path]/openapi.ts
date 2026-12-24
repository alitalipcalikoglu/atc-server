// OpenAPI 3.1 of the REST API, made from the endpoint table's zod schemas.
import { z } from 'zod';
import pkg from '../../../../../package.json' with { type: 'json' };
import { API_TOKEN_PREFIX } from '#lib/api.js';
import type { Endpoint } from './endpoints.js';

const schema = (t: z.ZodType) => z.toJSONSchema(t, { io: 'output', unrepresentable: 'any' });
const error = {
	type: 'object',
	properties: {
		error: { type: 'string' },
		fieldErrors: { type: 'object', additionalProperties: { type: 'string' } }
	},
	required: ['error']
};

export function openApi(endpoints: readonly Endpoint[], origin: string, app: string) {
	const paths: Record<string, Record<string, unknown>> = {};
	for (const e of endpoints) {
		const params = [
			...Object.keys(e.params?.shape ?? {}).map((name) => ({
				name,
				in: 'path',
				required: true,
				schema: { type: 'string' }
			})),
			...Object.entries(e.query?.shape ?? {}).map(([name, t]) => ({
				name,
				in: 'query',
				required: false,
				schema: schema(t as z.ZodType)
			}))
		];
		(paths[e.path] ??= {})[e.method.toLowerCase()] = {
			summary: e.summary,
			...(e.scope ? { 'x-scope': e.scope, security: [{ bearer: [] }] } : { security: [] }),
			...(params.length ? { parameters: params } : {}),
			...(e.body
				? {
						requestBody: {
							required: false,
							content: { 'application/json': { schema: schema(e.body) } }
						}
					}
				: {}),
			responses: {
				'200': {
					description: 'OK',
					content: { 'application/json': { schema: schema(e.response) } }
				},
				...Object.fromEntries(
					// 409: something else is in the way; 502/504: the agent is down or late; 503: busy
					['400', '401', '403', '404', '409', '429', '502', '503', '504'].map((s) => [
						s,
						{ description: s, content: { 'application/json': { schema: error } } }
					])
				)
			}
		};
	}
	return {
		openapi: '3.1.0',
		info: {
			title: `${app} API`,
			version: pkg.version,
			description: `Bearer keys made under Settings › API keys (\`${API_TOKEN_PREFIX}…\`). Each key has scopes such as \`apps:write\`; a write scope includes reading its section.`
		},
		servers: [{ url: `${origin}/api/v1` }],
		components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
		paths
	};
}
