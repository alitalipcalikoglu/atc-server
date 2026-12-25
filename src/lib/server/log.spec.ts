import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACT_PATHS } from '#lib/shared/log-redact.js';

// review (whole-project analysis): nothing under the call sites kept a secret out of a logged object
describe('the logger', () => {
	it('blanks fields that hold a secret, at the top and inside what is logged', () => {
		const lines: string[] = [];
		const log = pino(
			{ redact: { paths: REDACT_PATHS, censor: '[redacted]' } },
			{ write: (line: string) => void lines.push(line) }
		);
		log.info(
			{
				token: 'ghp_x',
				params: { password: 'hunter2', user: 'shop' },
				err: { detail: { authorization: 'Bearer y' } },
				repo: 'a/b'
			},
			'call failed'
		);
		const line = lines.join('');
		for (const secret of ['ghp_x', 'hunter2', 'Bearer y']) expect(line).not.toContain(secret);
		expect(JSON.parse(line)).toMatchObject({ repo: 'a/b', params: { user: 'shop' } });
	});
});
