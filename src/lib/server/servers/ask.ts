// One question to the panel of another server: its figures and its open alerts, over the REST API
// with a key that can read nothing else. Its answer is a stranger's: bounded and read by schema.
import { alertsOut, figuresOut } from './figures.js';
import { say, type EventText } from '#lib/server/notify/text.js';
import { NameError, resolverWorks } from '#lib/server/platform/names.js';
import { safeFetch } from '#lib/server/platform/safe-fetch.js';
import type { ServerAlert, ServerFigures } from '#lib/servers.js';
import { errMessage } from '#lib/shared/error-message.js';

export type Answer = { figures: ServerFigures; alerts: ServerAlert[] };

/**
 * Why there is no answer that counts. `unmeasured`: this server finds no name at all, the fault is
 * here. `changed`: the answer is another machine's.
 */
export class ServerProblem extends Error {
	constructor(
		readonly kind: 'down' | 'refused' | 'unmeasured' | 'changed',
		readonly reason: EventText
	) {
		super(kind);
	}
}

const TIMEOUT_MS = 10_000;

async function read(url: string, key: string, path: string): Promise<unknown> {
	let res;
	try {
		res = await safeFetch(
			`${url}/api/v1${path}`,
			{
				method: 'GET',
				timeoutMs: TIMEOUT_MS,
				headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
				lane: 'checks'
			},
			// an administrator names the address, and a server of one's own is often on a private one
			{ allowHttp: true, allowPrivate: true }
		);
	} catch (e) {
		if (e instanceof NameError && e.unanswered && !(await resolverWorks()))
			throw new ServerProblem('unmeasured', say('dns_silent'));
		throw new ServerProblem('down', errMessage(e).slice(0, 300));
	}
	if (res.status === 401) throw new ServerProblem('refused', say('server_key_unknown'));
	if (res.status === 403) throw new ServerProblem('refused', say('server_key_narrow'));
	if (res.status === 404) throw new ServerProblem('down', say('server_no_panel'));
	if (res.status !== 200) throw new ServerProblem('down', `HTTP ${res.status}`);
	if (res.truncated) throw new ServerProblem('down', say('server_no_panel'));
	try {
		return JSON.parse(res.text);
	} catch {
		throw new ServerProblem('down', say('server_no_panel'));
	}
}

export async function askServer(url: string, key: string): Promise<Answer> {
	const figures = figuresOut.safeParse(await read(url, key, '/server'));
	// a panel from before this feature knows the address, but not what is asked
	if (!figures.success) throw new ServerProblem('down', say('server_too_old'));
	const alerts = alertsOut.safeParse(await read(url, key, '/alerts'));
	if (!alerts.success) throw new ServerProblem('down', say('server_too_old'));
	return { figures: figures.data, alerts: alerts.data };
}
