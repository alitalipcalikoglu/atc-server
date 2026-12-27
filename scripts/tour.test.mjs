import assert from 'node:assert/strict';
import { test } from 'node:test';
import { abnormal, brokenText, callName, callSummary, report } from './tour/verdict.mjs';

const call = (over = {}) => ({
	method: 'GET',
	url: 'http://p/api/x',
	status: 200,
	ms: 20,
	bytes: 900,
	...over
});
const step = (over = {}) => ({ kind: 'tab', where: '/x › Y', ms: 100, calls: [call()], ...over });

test('a step within its limits is not abnormal', () => {
	assert.deepEqual(abnormal(step({ overflow: 1, shift: 0.05 })), []);
});

test('each kind of fault is told', () => {
	const kinds = (over, before) => abnormal(step(over), before).map((f) => f.kind);
	assert.deepEqual(kinds({ ms: 900 }), ['yavaş']);
	assert.deepEqual(kinds({ failed: 'Timeout' }), ['hata']);
	assert.deepEqual(kinds({ errors: ['TypeError'] }), ['hata']);
	assert.deepEqual(kinds({ unsettled: '/api/x', ms: 20_000 }), ['hata']);
	assert.deepEqual(kinds({ calls: [call({ status: 500 })] }), ['hata']);
	assert.deepEqual(kinds({ calls: [call({ status: 0 })] }), ['hata']);
	assert.deepEqual(kinds({ calls: [call({ ms: 5000 })] }), ['yavaş']);
	assert.deepEqual(kinds({ calls: [call({ bytes: 1e6 })] }), ['büyük']);
	assert.deepEqual(kinds({ calls: [call(), call()] }), ['tekrar']);
	assert.deepEqual(kinds({ calls: [call(), call({ url: 'http://p/api/x?a=1' })] }), []);
	assert.deepEqual(kinds({ brokenText: 'NaN' }), ['görünüm']);
	assert.deepEqual(kinds({ overflow: 40 }), ['görünüm']);
	assert.deepEqual(kinds({ shift: 0.3 }), ['görünüm']);
	// within its limit, but much slower than the last time
	assert.deepEqual(kinds({ ms: 700 }, 200), ['yavaş']);
	assert.deepEqual(kinds({ ms: 200 }, 50), []);
});

test('a value printed without being there is seen, a word that holds it is not', () => {
	assert.equal(brokenText('Boyut: NaN MB'), 'NaN');
	assert.equal(brokenText('[object Object]'), '[object Object]');
	assert.equal(brokenText('Finans, Nancy, undefinedable'), null);
});

test('requests for different records are one kind', () => {
	const name = (path) => callName(call({ url: `http://p${path}` }));
	assert.equal(name('/api/uptime/12?range=day'), 'GET /api/uptime/[id]');
	assert.equal(name('/docker/1a62e54f4163/__data.json'), 'GET /docker/[id]/__data.json');
	assert.equal(name('/databases/demo'), 'GET /databases/demo');
	const [slow, fast] = callSummary([
		step({
			calls: [call({ url: 'http://p/api/a/1', ms: 5 }), call({ url: 'http://p/api/a/2', ms: 9 })]
		}),
		step({ calls: [call({ ms: 50, status: 404 })] })
	]);
	assert.deepEqual([slow.name, slow.failed], ['GET /api/x', 1]);
	assert.deepEqual([fast.count, fast.max], [2, 9]);
});

test('the report names the faults, the times and what was not opened', () => {
	const text = report(
		{
			steps: [step({ ms: 900, shot: '001.png' }), step({ where: '/a | b' })],
			skipped: ['POST /x'],
			url: 'http://p',
			version: '1.2.3',
			started: 'şimdi',
			seconds: 12
		},
		[step({ ms: 80 })]
	);
	assert.match(text, /Adım: 2, anormal görünen: 1/);
	assert.match(
		text,
		/\| Sekme: \/x › Y \| yavaş \| 900 ms \(sınır 800 ms\) \| \[aç\]\(001\.png\) \|/
	);
	assert.match(text, /önceki turda 80 ms, şimdi 900 ms/);
	assert.match(text, /\/a \\\| b/);
	assert.match(text, /- POST \/x/);
});
