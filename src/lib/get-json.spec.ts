import { describe, expect, it } from 'vitest';
import { getJson, ReplyError } from './get-json.js';

const answers =
	(res: Response): typeof fetch =>
	() =>
		Promise.resolve(res);

describe('getJson', () => {
	it('gives the body of an answer', async () => {
		const get = answers(new Response('{"networks":["atc"]}'));
		expect(await getJson<{ networks: string[] }>('/x', { get })).toEqual({ networks: ['atc'] });
	});

	it('throws the status of an answer that is an error, whatever its body says', async () => {
		const get = answers(new Response('{"networks":[]}', { status: 503 }));
		const failed = await getJson('/x', { get, quiet: true }).catch((e: unknown) => e);
		expect(failed).toBeInstanceOf(ReplyError);
		expect((failed as ReplyError).status).toBe(503);
	});
});
