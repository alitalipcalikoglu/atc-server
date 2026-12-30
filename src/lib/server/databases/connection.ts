// "Test the connection": what an app needs to reach a managed database.
import { connect } from 'node:net';
import { agent } from '#lib/server/agent/client.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { ENGINES } from '#lib/databases.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { errMessage } from '#lib/shared/error-message.js';

/** How an app reaches the database, from another container and from the server itself. */
export function connectionInfo(row: DatabaseRow, secrets: { password: string }) {
	const { port } = ENGINES[row.engine];
	const engine = engineOf(row);
	const { user, dbName } = engine.names(row);
	const auth = `${encodeURIComponent(user ?? '')}:${encodeURIComponent(secrets.password)}`;
	const url = (host: string): string =>
		`${engine.scheme}://${auth}@${host}${dbName ? `/${dbName}` : ''}${engine.urlOptions ? `?${engine.urlOptions}` : ''}`;
	return {
		dockerHost: row.containerName,
		dockerPort: port,
		hostPort: row.port,
		user,
		dbName,
		password: secrets.password,
		urlDocker: url(`${row.containerName}:${port}`),
		urlHost: row.port ? url(`127.0.0.1:${row.port}`) : null
	};
}

/** Whether something answers on the loopback port within `ms`. */
export function portAnswers(port: number, ms = 3000): Promise<boolean> {
	return new Promise((resolve) => {
		const s = connect({ host: '127.0.0.1', port });
		const done = (ok: boolean) => {
			s.destroy();
			resolve(ok);
		};
		s.setTimeout(ms, () => done(false));
		s.once('connect', () => done(true));
		s.once('error', () => done(false));
	});
}

export type ConnectionTest = {
	/** The login with the app's user and password worked. */
	login: boolean;
	/** The loopback port host apps use answers; null when the database has none. */
	hostPort: boolean | null;
	/** The client's last words when the login failed (never the password). */
	detail: string | null;
};

/** The app's own login, as a command inside the container. */
export const signInTo = (row: DatabaseRow) => ({
	id: row.containerName,
	...engineOf(row).signIn(row, secretsOf(row))
});

/** Tests what an app needs: the login inside the container, and the loopback port when there is one. */
export async function testConnection(
	row: DatabaseRow,
	a: AgentLike = agent
): Promise<ConnectionTest> {
	const lines: string[] = [];
	const [r, hostPort] = await Promise.all([
		a
			.call(
				'docker.exec',
				{ ...signInTo(row), timeoutMs: 15_000 },
				{
					timeoutMs: 30_000,
					onEvent: (e, d) => {
						if (e === 'log') lines.push(String((d as { line: string }).line));
					}
				}
			)
			.catch((e: unknown) => ({ exitCode: -1, error: errMessage(e) })),
		row.port === null ? Promise.resolve(null) : portAnswers(row.port)
	]);
	const login = r.exitCode === 0;
	const last = 'error' in r ? r.error : (lines.filter((l) => l.trim()).at(-1) ?? null);
	return { login, hostPort, detail: login ? null : (last?.slice(0, 300) ?? null) };
}
