import { describe, expect, it } from 'vitest';
import { deviceCodeError, errorFor, parseBody, parseNextLink, TOKEN_RE } from './github.js';

describe('github client helpers', () => {
	it('follows the next link of a paginated answer', () => {
		expect(parseNextLink(null)).toBeNull();
		expect(
			parseNextLink(
				'<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=9>; rel="last"'
			)
		).toBe('https://api.github.com/user/repos?page=2');
		expect(parseNextLink('<https://api.github.com/user/repos?page=1>; rel="prev"')).toBeNull();
	});
	it('maps statuses and rate limits to error codes', () => {
		const res = (status: number, headers: Record<string, string> = {}, text = '') => ({
			status,
			headers: new Headers(headers),
			text
		});
		expect(errorFor(res(401)).code).toBe('unauthorized');
		expect(errorFor(res(404, {}, '{"message":"Not Found"}'))).toMatchObject({
			code: 'not_found',
			message: 'Not Found'
		});
		expect(errorFor(res(403)).code).toBe('forbidden');
		const limited = errorFor(res(403, { 'x-ratelimit-remaining': '0', 'retry-after': '30' }));
		expect(limited).toMatchObject({ code: 'rate_limited', retryAfterSec: 30 });
		expect(
			errorFor(
				res(
					422,
					{},
					'{"message":"Validation Failed","errors":[{"message":"key is already in use"}]}'
				)
			)
		).toMatchObject({ code: 'validation', message: 'Validation Failed: key is already in use' });
	});
	it('names an unknown client ID and a switched-off device flow when GitHub refuses one', () => {
		const res = (status: number, text: string) => ({ status, headers: new Headers(), text });
		expect(deviceCodeError(res(404, '{"error":"Not Found"}'))?.code).toBe('client_id_unknown');
		expect(
			deviceCodeError(res(400, '{"error":"device_flow_disabled","error_description":"x"}'))?.code
		).toBe('device_flow_disabled');
		expect(deviceCodeError(res(200, '{"device_code":"d","user_code":"u"}'))).toBeNull();
		expect(deviceCodeError(res(401, ''))?.code).toBe('unauthorized');
	});
	it('accepts the three user token shapes only', () => {
		expect(TOKEN_RE.test('ghp_' + 'a'.repeat(36))).toBe(true);
		expect(TOKEN_RE.test('github_pat_' + 'A1_'.repeat(20))).toBe(true);
		expect(TOKEN_RE.test('gho_' + 'b'.repeat(20))).toBe(true);
		expect(TOKEN_RE.test('ghs_' + 'b'.repeat(20))).toBe(false);
		expect(TOKEN_RE.test('ghp_short')).toBe(false);
	});
	it('reports a cut or malformed body instead of crashing on JSON.parse', () => {
		// regression: a 100-repository page exceeded the notification body cap and surfaced as
		// "Unterminated string in JSON at position 65536"
		expect(parseBody<{ a: number }>({ text: '{"a":1}' })).toEqual({ a: 1 });
		expect(() => parseBody({ text: '[{"full_name":"x', truncated: true })).toThrow(/too large/);
		expect(() => parseBody({ text: '[{"full_name":"x' })).toThrow(/not valid JSON/);
	});
});
