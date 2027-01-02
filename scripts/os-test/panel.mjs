// The panel as a browser uses it (session cookie, form actions, page data), for the checks that run
// inside a throw-away system.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { must, until } from './kit.mjs';

// (a CI runner is thrown away after its job like the containers are; `sudo` passes the name on
// only when the step names it)
if (!existsSync('/.dockerenv') && process.env.GITHUB_ACTIONS !== 'true')
	throw new Error('only for the containers of scripts/os-test/run.sh and for CI runners');

/** The address the panel is configured with, now: a check may move it. */
export const origin = () =>
	/^ORIGIN=(.+)$/m.exec(readFileSync('/etc/atc-server/panel.env', 'utf8'))[1].replace(/["']/g, '');
export const ORIGIN = origin();
const JAR = '/root/os-test-cookies.json';
const cookies = new Map(existsSync(JAR) ? JSON.parse(readFileSync(JAR, 'utf8')) : []);

/** SvelteKit's wire format (devalue), as far as plain data goes. */
function unflatten(flat) {
	const values = typeof flat === 'string' ? JSON.parse(flat) : flat;
	const get = (i) => {
		if (i < 0) return undefined;
		const v = values[i];
		if (Array.isArray(v)) return typeof v[0] === 'string' ? v[1] : v.map(get);
		if (v && typeof v === 'object')
			return Object.fromEntries(Object.entries(v).map(([k, j]) => [k, get(j)]));
		return v;
	};
	return get(0);
}

async function send(path, init = {}) {
	const own = origin();
	const headers = {
		origin: own,
		cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
		...init.headers
	};
	const res = await fetch(`http://127.0.0.1:3900${path}`, {
		redirect: 'manual',
		...init,
		headers: { ...headers, host: new URL(own).host }
	});
	for (const c of res.headers.getSetCookie()) {
		const [, name, value] = /^([^=]+)=([^;]*)/.exec(c);
		if (value === '') cookies.delete(name);
		else cookies.set(name, value);
	}
	writeFileSync(JAR, JSON.stringify([...cookies]), { mode: 0o600 });
	return res;
}

/** Whether the browser holds a cookie of this name. */
export const hasCookie = (name) => cookies.has(name);

/** A file or an answer of the panel as it is. */
export async function read(path) {
	const res = await send(path);
	return { status: res.status, text: await res.text() };
}

/** Submits a form action, e.g. `action('/sites?/create', { … })`; throws what the form would show. */
export async function action(path, fields = {}) {
	const res = await send(path, {
		method: 'POST',
		headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
		body: new URLSearchParams(fields)
	});
	const text = await res.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		throw new Error(`${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
	}
	if (body.type === 'redirect') return { redirect: body.location };
	const data = body.data ? unflatten(body.data) : body;
	if (body.type === 'error' || data.ok === false || data.error || data.fieldErrors)
		throw new Error(`${path}: ${JSON.stringify(data).slice(0, 400)}`);
	return data;
}

/** The data of a page, all its layouts merged. */
export async function page(path) {
	const [route, query = ''] = path.split('?');
	const res = await send(`${route}/__data.json?${query}`);
	const body = JSON.parse((await res.text()).split('\n')[0]);
	if (body.type === 'redirect') throw new Error(`${path} → ${body.location}`);
	return Object.assign({}, ...body.nodes.map((n) => (n?.type === 'data' ? unflatten(n.data) : {})));
}

/** Waits for a background job; a failed one brings the end of its output. */
export async function job(id, ms = 900_000) {
	must(id, 'no job was started');
	const done = await until(
		async () => {
			const { jobs } = await (await send('/api/jobs')).json();
			const j = jobs.find((x) => x.id === id);
			if (!j) throw new Error('the job is gone');
			return j.status !== 'running' && j;
		},
		`job ${id} does not end`,
		ms
	);
	if (done.status === 'ok') return done;
	const stream = await (await send(`/api/jobs/${id}/stream`)).text();
	const lines = [...stream.matchAll(/^data: (".*")$/gm)].map((m) => JSON.parse(m[1]));
	throw new Error(`${done.kind}: ${done.error}\n${lines.slice(-25).join('\n')}`);
}

export async function upload(path, file) {
	const body = readFileSync(file);
	const res = await send(path, { method: 'PUT', body });
	const data = await res.json();
	must(data.ok, `${path}: ${JSON.stringify(data)}`);
	return job(data.job);
}

/** What a visitor of the domain gets through Caddy. */
export const visit = (domain, path = '/', headers = {}) =>
	new Promise((resolve, reject) => {
		const req = request(
			{
				host: '127.0.0.1',
				port: 80,
				path,
				headers: { ...headers, host: domain },
				timeout: 30_000,
				// each its own connection: a flood is as many connections as requests
				agent: false
			},
			(res) => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', (d) => (body += d));
				res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
			}
		);
		req.on('timeout', () => req.destroy(new Error('no answer')));
		req.on('error', reject);
		req.end();
	});
export const shows = (domain, text, path = '/', ms = 60_000, headers = {}) =>
	until(
		async () => {
			const r = await visit(domain, path, headers);
			if (r.status === 200 && r.body.includes(text)) return true;
			throw new Error(`HTTP ${r.status} ${r.body.replace(/\s+/g, ' ').slice(0, 160)}`);
		},
		`${domain}${path} does not show "${text}"`,
		ms
	);

/**
 * Runs the steps one after another and says how each went. With names on the command line only
 * those run, and the ones in `always`: what every other step stands on.
 */
export async function run(steps, always = []) {
	const only = process.argv.slice(3);
	for (const [name, step] of Object.entries(steps)) {
		if (only.length > 0 && !only.includes(name) && !always.includes(name)) continue;
		const started = Date.now();
		try {
			const note = await step();
			const s = Math.round((Date.now() - started) / 1000);
			console.log(`OK   ${name}  (${s} s)${note ? `  ${note}` : ''}`);
		} catch (e) {
			process.exitCode = 1;
			console.log(`FAIL ${name}  ${e.message}`);
		}
	}
}
/** A site with these fields, made on the page. */
export const site = (name, fields) =>
	action('/sites?/create', { name, domains: `${name}.test`, tls: 'none', ...fields });

/** Work on the backups by hand: a run may meet the backup of the night, and the panel refuses a second. */
export async function whenBackupsRest(work) {
	for (let left = 60; ; left--) {
		try {
			return await work();
		} catch (e) {
			if (left === 0 || !/"reason":"conflict"/.test(e.message)) throw e;
			await sleep(5000);
		}
	}
}
export const backupJob = (path, fields) =>
	whenBackupsRest(async () => job((await action(path, fields)).jobId));
