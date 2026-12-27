// Installs the panel on another server over SSH and takes that server into the list. The login is
// used for this one job: it is in no table, no log line and no result.
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { hostname } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { renderText } from '#lib/server/notify/text.js';
import { compareVersions, CURRENT_VERSION, getSource } from '#lib/server/panel/updates.js';
import { errText } from '#lib/server/platform/error-text.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import { publishScopes } from '#lib/server/platform/live.js';
import type { RemoteLogin } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { askServer, ServerProblem, type Answer } from './ask.js';
import { alreadyHere } from './server-actions.js';
import { addServer } from './servers.js';

const JOB = 'servers.install';
/** The first release that can be asked for a key (`atc pair`). */
export const PAIRS_SINCE = '1.77.0';

/** The panel that was just started, and a certificate that is being issued, take their time. */
export const answerWait = { ms: 5000, tries: 36 };

/** What a refused or failed connection means to the person who typed the login. */
export function sshText(err: unknown): string {
	if (!(err instanceof AgentError)) return errText(err);
	const reason = err.message;
	if (err.code === 'forbidden') return m.servers_ssh_refused({ reason });
	if (err.code === 'conflict') return m.servers_ssh_key_changed();
	if (err.code === 'unavailable') return m.servers_ssh_unreachable({ reason });
	return errText(err);
}
const overSsh = <T>(work: Promise<T>): Promise<T> =>
	work.catch((err: unknown) => {
		throw new Error(sshText(err), { cause: err });
	});

async function firstAnswer(url: string, key: string): Promise<Answer> {
	for (let left = answerWait.tries; ; left--) {
		try {
			return await askServer(url, key);
		} catch (e) {
			if (!(e instanceof ServerProblem)) throw e;
			if (e.kind === 'refused' || left <= 1)
				throw new Error(m.servers_install_no_answer({ url, reason: renderText(e.reason) }), {
					cause: e
				});
			await sleep(answerWait.ms);
		}
	}
}

export type InstallInput = {
	name: string;
	login: RemoteLogin;
	domain: string | null;
	/** The key of a server without a domain goes over plain http: said and accepted in the form. */
	insecure: boolean;
};

/** Done again after a failure it goes on where it stopped: a panel that is there is not installed. */
export function installServer({ name, login, domain, insecure }: InstallInput): Job {
	return startJob(
		`${JOB}:${login.host}`,
		async (emit) => {
			const there = await overSsh(agent.call('remote.check', login, { timeoutMs: 70_000 }));
			emit(there.os);
			if (there.root === 'none') throw new Error(m.servers_install_no_root({ user: login.user }));
			if (there.installed === null)
				await overSsh(
					agent.call(
						'remote.install',
						{ ...login, release: `v${CURRENT_VERSION}`, repo: getSource().repo, domain },
						{
							timeoutMs: 46 * 60_000,
							onEvent: (event, data) => {
								if (event === 'log') emit((data as { line: string }).line);
							}
						}
					)
				);
			else if (compareVersions(there.installed, PAIRS_SINCE) < 0)
				throw new Error(m.servers_install_old({ version: there.installed, needed: PAIRS_SINCE }));
			else emit(m.servers_install_there({ version: there.installed }));

			// the name of the key on that server: it is told there whose key it is
			const asker =
				hostname()
					.replace(/[^A-Za-z0-9._-]/g, '-')
					.slice(0, 40) || 'panel';
			const pair = await overSsh(
				agent.call('remote.pair', { ...login, name: asker }, { timeoutMs: 70_000 })
			);
			const url = pair.url ?? `http://${login.host}`;
			if (url.startsWith('http:') && !insecure) throw new Error(m.servers_install_plain({ url }));
			emit(m.servers_install_asking({ url }));
			const answer = await firstAnswer(url, pair.token);
			const twice = alreadyHere(answer);
			if (twice) throw new Error(twice);
			addServer({ name, url, key: pair.token, setupToken: pair.setupToken }, answer);
			publishScopes(['servers']);
			return { name };
		},
		{ exclusive: true }
	);
}
