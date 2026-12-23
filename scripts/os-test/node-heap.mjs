// What a running Node program really holds: its live objects after a collection, beside what V8 and
// the program keep of the system's memory. Asked through Node's own inspector, opened with SIGUSR1
// for a moment: nothing of the program has to be prepared for it.
import { readFileSync } from 'node:fs';

const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function target() {
	for (let i = 0; i < 40; i++) {
		const list = await fetch('http://127.0.0.1:9229/json/list')
			.then((r) => r.json())
			.catch(() => null);
		if (list?.[0]) return list[0].webSocketDebuggerUrl;
		await sleep(250);
	}
	throw new Error('the inspector does not answer');
}

const anonOf = (pid) =>
	Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024;

/** In MB: `anon` as it was; after a collection `live`, `heap` (kept by V8), `outside` and `anonAfter`. */
export async function nodeHeap(pid) {
	const anon = anonOf(pid);
	process.kill(pid, 'SIGUSR1');
	const ws = new WebSocket(await target());
	await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
	let n = 0;
	const waiting = new Map();
	ws.onmessage = (e) => {
		const m = JSON.parse(e.data);
		waiting.get(m.id)?.(m.result);
	};
	const call = (method, params = {}) =>
		new Promise((ok) => (waiting.set(++n, ok), ws.send(JSON.stringify({ id: n, method, params }))));
	const evaluate = async (expression) =>
		(await call('Runtime.evaluate', { expression, returnByValue: true })).result.value;
	await call('HeapProfiler.enable');
	for (let i = 0; i < 3; i++) await call('HeapProfiler.collectGarbage');
	const u = JSON.parse(await evaluate('JSON.stringify(process.memoryUsage())'));
	await evaluate("setTimeout(() => process.getBuiltinModule('node:inspector').close(), 50); 0");
	ws.close();
	await sleep(1500);
	const mb = (v) => Math.round((v / MB) * 10) / 10;
	return {
		anon: Math.round(anon),
		anonAfter: Math.round(anonOf(pid)),
		live: mb(u.heapUsed),
		heap: mb(u.heapTotal),
		outside: mb(u.external)
	};
}
