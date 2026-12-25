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

/** What an endpoint answers when it does not do what was asked, for every endpoint alike. */
const REFUSALS = {
	'400': 'A field is invalid or unknown; `fieldErrors` names it',
	'401': 'The key is missing, wrong or expired',
	'403': 'The key lacks the scope, or its address is not allowed',
	'404': 'No such path or record',
	'405': 'The path exists, but not for this method',
	'409': 'Something else is in the way: another job, or a state that does not allow it',
	'413': 'The body is over 64 KB',
	'429': 'Too many requests; `retryAfter` says how many seconds to wait',
	'500': 'An error inside the panel; its log has it',
	'502': 'The agent of the server cannot be reached',
	'503': 'The server is busy; `Retry-After` says when to ask again',
	'504': 'The agent did not answer in time'
};
const paged = (e: Endpoint): boolean =>
	Boolean(e.query && 'limit' in e.query.shape && 'offset' in e.query.shape);
const PAGE_HEADERS = {
	'X-Total-Count': {
		description: 'How many records there are in all',
		schema: { type: 'integer' }
	},
	Link: {
		description: 'The address of the next page (`rel="next"`), when there is one',
		schema: { type: 'string' }
	}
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
			'x-scope': e.scope,
			security: [{ bearer: [] }],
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
					...(paged(e) ? { headers: PAGE_HEADERS } : {}),
					content: { 'application/json': { schema: schema(e.response) } }
				},
				...Object.fromEntries(
					Object.entries(REFUSALS).map(([s, description]) => [
						s,
						{ description, content: { 'application/json': { schema: error } } }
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
