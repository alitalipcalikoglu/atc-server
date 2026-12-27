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
import { ownIdentity } from '#lib/server/backup/backup-owner.js';
import { addServer, listServers, renewKey } from './servers.js';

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

/**
 * The name of the key on that server. It tells there whose key it is, and pairing again replaces the
 * key of this name: the identity keeps two panels on machines of one name apart.
 */
export const askerName = (): string => {
	const host = hostname().replace(/[^A-Za-z0-9._-]/g, '-');
	return `${host.slice(0, 23) || 'panel'}-${ownIdentity().id}`;
};

/** A pairing that came to nothing leaves no key there that nobody uses. */
async function leaveNoKey(
	key: RemoteLogin & { name: string },
	made: { url: string; token: string; machine?: string },
	emit: (line: string) => void
): Promise<void> {
	// the server is in the list already: the new key took the place of the one its row has
	const row = listServers().find((r) =>
		made.machine ? r.machine === made.machine : r.url === made.url
	);
	// the identity is what the other side says of itself: only the server at the row's own address may
	// confirm it, or any machine could put a key of its own in the place of another server's
	const same =
		row &&
		(await askServer(row.url, made.token).then(
			(a) => a.figures.id === row.machine,
			() => false
		));
	if (same) return renewKey(row, made.token);
	try {
		await agent.call('remote.unpair', key, { timeoutMs: 70_000 });
	} catch (e) {
		emit(m.servers_install_key_left({ name: key.name, reason: sshText(e) }));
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
		async (emit, signal) => {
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
							signal,
							onEvent: (event, data) => {
								if (event === 'log') emit((data as { line: string }).line);
							}
						}
					)
				);
			else if (compareVersions(there.installed, PAIRS_SINCE) < 0)
				throw new Error(m.servers_install_old({ version: there.installed, needed: PAIRS_SINCE }));
			else emit(m.servers_install_there({ version: there.installed }));

			// stopped: done again it goes on where it was, and there is no key yet nobody would use
			signal.throwIfAborted();
			const key = { ...login, name: askerName() };
			const pair = await overSsh(agent.call('remote.pair', key, { timeoutMs: 70_000 }));
			const url = pair.url ?? `http://${login.host}`;
			let answer: Answer | null = null;
			try {
				if (url.startsWith('http:') && !insecure) throw new Error(m.servers_install_plain({ url }));
				emit(m.servers_install_asking({ url }));
				answer = await firstAnswer(url, pair.token);
				addServer({ name, url, key: pair.token, setupToken: pair.setupToken }, answer);
			} catch (e) {
				await leaveNoKey(key, { url, token: pair.token, machine: answer?.figures.id }, emit);
				throw e;
			}
			publishScopes(['servers']);
			return { name };
		},
		{ exclusive: true, cancellable: true }
	);
}
