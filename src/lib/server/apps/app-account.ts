// The Linux account, the folders, the deploy key and the processes of an application: made with it
// and taken away with it.
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { ownsProcess } from '#lib/server/apps/app-names.js';
import { changeProcess, inAppTurn } from '#lib/server/apps/app-turn.js';
import {
	AppError,
	type AppRow,
	appSource,
	deleteAppRow,
	setAppSource
} from '#lib/server/apps/apps.js';
import { generateDeployKey } from '#lib/server/apps/deploy-key.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { followWalls } from '#lib/server/walls/limits.js';
import { because, retried } from '#lib/server/platform/retry.js';
import { notThere, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { APPS_DIR } from '#lib/shared/paths.js';

/** Creates the unix user and the directory layout; idempotent. */
export async function provisionApp(
	row: AppRow,
	a: Pick<typeof agent, 'call'> = agent
): Promise<void> {
	const users = (await a.call('users.list', {})).users;
	const account = users.find((u) => u.name === row.user);
	// an account of the server, or of something else on it, is never taken over
	if (account && !account.home.startsWith(`${APPS_DIR}/`))
		throw new AppError('name', m.apps_error_user_taken({ user: row.user }));
	if (!account) {
		await a.call(
			'users.create',
			{ name: row.user, home: row.dir, shell: '/usr/sbin/nologin', system: true },
			{ timeoutMs: 60_000 }
		);
	}
	for (const sub of ['', '/releases', '/shared', '/shared/.ssh', '/logs']) {
		await a.call('fs.mkdir', { path: `${row.dir}${sub}` }).catch(() => undefined);
	}
	await a.call('fs.chown', { path: row.dir, user: row.user, group: row.user, recursive: true });
	await a.call('fs.chmod', { path: `${row.dir}/shared/.ssh`, mode: 0o700, recursive: false });
	// last: the steps above hand everything in it to the app's account
	await a.call('apps.secure', { dir: row.dir, user: row.user });
	// the account is known from here on: what it may reach holds before anything of the app runs
	if (row.reach !== null || row.egress !== null) followWalls(undefined, a);
}

/** Generates the app's deploy key once and stores the public half in the source. */
export async function ensureDeployKey(row: AppRow, db: Db = getDb()): Promise<string> {
	const source = appSource(row);
	if (source.kind !== 'git') throw new AppError('source', 'not a git source');
	if (source.publicKey) return source.publicKey;
	const pub = await generateDeployKey(agent, row.user, row.dir);
	setAppSource(row.id, { ...source, publicKey: pub }, db);
	return pub;
}

/** pm2 says it has no such process: for a removal that is the wanted end, not a failure. */
const noSuchProcess = (err: unknown): boolean => notThere(err);

/**
 * Takes one pm2 process away. One pm2 does not have counts as taken; any other answer, and no
 * answer after three tries, is thrown with the name: a process that stays goes on running the old
 * code while the panel shows it gone.
 */
export async function deleteProcess(
	name: string,
	a: Pick<typeof agent, 'call'> = agent
): Promise<void> {
	try {
		await retried(() => changeProcess(a, 'pm2.action', { name, action: 'delete' }), {
			final: noSuchProcess
		});
	} catch (err) {
		if (noSuchProcess(err)) return;
		throw new Error(because(`process ${name} was not removed`, err), { cause: err });
	}
}

/** The names of the app's processes pm2 holds now; throws when pm2 did not say. */
export async function ownProcessNames(
	id: string,
	a: Pick<typeof agent, 'call'> = agent
): Promise<string[]> {
	try {
		const r = await retried(() => a.call('pm2.list', {}, { timeoutMs: 15_000 }));
		return r.processes.map((p) => p.name).filter((n) => ownsProcess(id, n));
	} catch (err) {
		throw new Error(because('the processes could not be listed', err), { cause: err });
	}
}

/**
 * Takes every pm2 process of the app away; its files stay. Throws when pm2 did not list them or
 * one of them stays.
 */
export async function removeProcesses(
	id: string,
	a: Pick<typeof agent, 'call'> = agent
): Promise<void> {
	for (const name of await ownProcessNames(id, a)) await deleteProcess(name, a);
}

/** Removes the process, the directory and the user. */
export async function destroyApp(
	row: AppRow,
	db: Db = getDb(),
	a: Pick<typeof agent, 'call'> = agent,
	{ emit = () => undefined, signal }: { emit?: (line: string) => void; signal?: AbortSignal } = {}
): Promise<void> {
	emit('stopping the processes');
	// a deploy or a restart at its last steps would start them again
	await inAppTurn(row.id, () => removeNow(row, db, a, emit, signal));
}

async function removeNow(
	row: AppRow,
	db: Db,
	a: Pick<typeof agent, 'call'>,
	emit: (line: string) => void,
	signal?: AbortSignal
): Promise<void> {
	await removeProcesses(row.id, a);
	emit(`removing the user ${row.user}`);
	await a
		.call('users.delete', { name: row.user, removeHome: false }, { timeoutMs: 60_000 })
		// an account that is gone already answers like this too: said, and the work goes on
		.catch((err: unknown) => emit(`-- ${because(`the user ${row.user} was not removed`, err)}`));
	emit(`deleting ${row.dir}`);
	// stopped or failed here, the record stays: deleting the app again finishes the work. Only a
	// folder that is gone counts as deleted; one the disk or the agent kept would otherwise stay
	// where no page shows it.
	await removeGone(a, row.dir, { recursive: true, timeoutMs: UNLIMITED_MS, signal });
	signal?.throwIfAborted();
	deleteAppRow(row.id, db);
	// another app of this name later is not held to the list of this one
	if (row.egress !== null || row.reach !== null) followWalls(db);
	emit('removed the record');
}
