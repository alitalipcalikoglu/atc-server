// What install/php-server.sh lets through of nginx's error lines: the path of a request, never its
// query, where tokens and names are.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const script = readFileSync(new URL('../install/php-server.sh', import.meta.url), 'utf8');
const cut = /LC_ALL=C exec (sed -u -E [\s\S]*?) >&2\)/.exec(script)?.[1];
const line = (request, rest = '') =>
	Buffer.concat([
		Buffer.from('2026/12/31 20:05:30 [error] 1#1: *1 failed, client: 127.0.0.1, request: "'),
		Buffer.isBuffer(request) ? request : Buffer.from(request),
		Buffer.from(`", host: "a.test"${rest}\n`)
	]);
const said = (input) =>
	execFileSync('bash', ['-c', `LC_ALL=C ${cut}`], { input }).toString('latin1');

test(
	'the query of a request is cut from the log of a PHP app, the rest stays',
	{ skip: process.platform !== 'linux' },
	() => {
		const plain = said(
			line('GET /a/b?token=SECRET HTTP/1.1', ', referrer: "http://a.test/x?ref=SECRET"')
		);
		assert.match(
			plain,
			/request: "GET \/a\/b HTTP\/1\.1", host: "a\.test", referrer: "http:\/\/a\.test\/x"/
		);
		assert.doesNotMatch(plain, /SECRET/);
		// regression: a quote or a byte that is no letter ended the cut
		for (const query of [
			'f={"token":"SECRET"}',
			Buffer.from([0x78, 0x3d, 0xfc]) + '&token=SECRET',
			'a b?SECRET'
		])
			assert.doesNotMatch(said(line(`POST /a?${query} HTTP/1.1`)), /SECRET/);
		const raw = Buffer.concat([
			Buffer.from('GET /a?x='),
			Buffer.from([0xfc]),
			Buffer.from('&token=SECRET HTTP/1.1')
		]);
		assert.doesNotMatch(said(line(raw)), /SECRET/);
		// cut short by nginx, without its end
		assert.doesNotMatch(said('request: "GET /a?token=SECRET'), /SECRET/);
		const other = 'PHP message: is there a word? yes\n';
		assert.equal(said(other), other);
		assert.match(said(line('GET /plain HTTP/1.1')), /GET \/plain HTTP\/1\.1", host/);
	}
);
