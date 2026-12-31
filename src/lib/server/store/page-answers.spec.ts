// regression: a page that was there and is "not found" after an update counted as a working app
import { expect, it } from 'vitest';
import { asBefore } from './page-answers.js';

const a = (status: number | null) => ({ ok: status !== null && status < 500, status });

it('takes a page for as good as before only when it is', () => {
	const good = (before: number | null, now: number | null) => asBefore(a(before), a(now));
	expect([good(200, 200), good(200, 302), good(200, 401), good(404, 404), good(403, 200)]).toEqual([
		...[true, true, true, true, true]
	]);
	expect([good(200, 404), good(302, 403), good(200, 502), good(200, null), good(401, 404)]).toEqual(
		[...[false, false, false, false, false]]
	);
});
