// A new WordPress: a PHP app whose files come from wordpress.org, its database, and the first run
// of its installer. The installer is run here: left open, whoever finds the address first becomes
// the administrator.
import { randomBytes } from 'node:crypto';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { follow, startJob, type Job } from '#lib/server/platform/jobs.js';
import { createApp, deleteAppRow, type AppRow } from '#lib/server/apps/apps.js';
import { destroyApp, provisionApp } from '#lib/server/apps/app-account.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { uploadAndDeploy } from '#lib/server/apps/deploy-jobs.js';
import { WORDPRESS_DIR, wordpressArchive } from '#lib/server/apps/wordpress-files.js';
import { destroyDatabase, provisionDatabase } from '#lib/server/databases/containers.js';
import {
	busyDbPorts,
	createDatabase,
	deleteDatabaseRow,
	getDatabase,
	listDatabases,
	recordedPorts,
	secretsOf
} from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { appPorts, busyPorts } from '#lib/server/host/host-ports.js';
import { errText } from '#lib/server/platform/error-text.js';
import { PHP_VERSION_IDS } from '#lib/shared/php.js';
import { z } from 'zod';

/** What WordPress keeps its content in; an app on the server reaches it by its loopback port. */
export const wordpressDatabases = (): { id: string; name: string }[] =>
	listDatabases()
		.filter((d) => (d.engine === 'mariadb' || d.engine === 'mysql') && d.port !== null && d.made)
		.map(({ id, name }) => ({ id, name }));

export const wordpressInput = z
	.object({
		name: appInput.shape.name,
		phpVersion: z.enum(PHP_VERSION_IDS),
		/** One of `wordpressDatabases`; empty: a new one is made. */
		databaseId: z.string().max(100).default(''),
		adminUser: z
			.string()
			.trim()
			.regex(/^[\w.-]{3,60}$/),
		adminEmail: z.email().max(100),
		adminPassword: z.string().min(12).max(200)
	})
	.strict();
export type WordpressInput = z.infer<typeof wordpressInput>;

export function wordpressEnv(
	db: Pick<DatabaseRow, 'port' | 'dbName' | 'dbUser'>,
	password: string,
	prefix: string
): Record<string, string> {
	return {
		WORDPRESS_DB_HOST: `127.0.0.1:${db.port}`,
		WORDPRESS_DB_NAME: db.dbName ?? '',
		WORDPRESS_DB_USER: db.dbUser ?? '',
		WORDPRESS_DB_PASSWORD: password,
		WORDPRESS_TABLE_PREFIX: prefix,
		WORDPRESS_SECRET: randomBytes(32).toString('base64url')
	};
}

/** The one page of the installer that writes; it says so when the tables were there already. */
export async function runInstaller(
	port: number,
	input: Pick<WordpressInput, 'name' | 'adminUser' | 'adminEmail' | 'adminPassword'>,
	send: typeof fetch = fetch
): Promise<void> {
	const res = await send(`http://127.0.0.1:${port}/wp-admin/install.php?step=2`, {
		method: 'POST',
		body: new URLSearchParams({
			weblog_title: input.name,
			user_name: input.adminUser,
			admin_password: input.adminPassword,
			admin_password2: input.adminPassword,
			pw_weak: 'on',
			admin_email: input.adminEmail,
			blog_public: '1'
		}),
		signal: AbortSignal.timeout(180_000)
	});
	await res.text();
	// the login page sends to the installer for as long as nothing is installed
	const login = await send(`http://127.0.0.1:${port}/wp-login.php`, {
		redirect: 'manual',
		signal: AbortSignal.timeout(60_000)
	});
	const page = await login.text();
	if (!res.ok || login.status !== 200 || !page.includes('loginform'))
		throw new Error(m.apps_wp_error_installer());
}

/** Makes the records and the account at once, the rest as a job; answers both. */
export async function installWordpress(
	input: WordpressInput,
	actor: string
): Promise<{ id: string; job: Job }> {
	const made = input.databaseId
		? null
		: createDatabase(
				{ name: input.name, engine: 'mariadb', expose: true },
				undefined,
				await busyDbPorts(recordedPorts())
			);
	let row: AppRow | null = null;
	try {
		const database = made ?? getDatabase(input.databaseId);
		if (!database?.port) throw new Error(m.apps_wp_error_database());
		const busy = await busyPorts(appPorts());
		const settings = appInput.parse({
			name: input.name,
			source: { kind: 'archive' },
			php: { version: input.phpVersion, dir: WORDPRESS_DIR },
			recipe: [],
			sharedPaths: [WORDPRESS_DIR],
			env: wordpressEnv(
				database,
				secretsOf(database).password,
				// beside the tables a database has already
				made ? 'wp_' : `wp_${randomBytes(3).toString('hex')}_`
			)
		});
		row = createApp(settings, undefined, [...appPorts(), ...busy]);
		await provisionApp(row);
		return { id: row.id, job: installJob(row, made, input, actor) };
	} catch (err) {
		if (row) deleteAppRow(row.id);
		if (made) deleteDatabaseRow(made.id);
		throw err;
	}
}

function installJob(
	app: AppRow,
	made: DatabaseRow | null,
	input: WordpressInput,
	actor: string
): Job {
	const language = getLocale();
	return startJob(
		`app.wordpress:${app.id}`,
		async (emit) => {
			try {
				if (made) await follow(provisionDatabase(made), emit);
				const { version, size, body } = await wordpressArchive(language);
				emit(`-- WordPress ${version}`);
				const deploy = await uploadAndDeploy('app', app.id, body, {
					name: `wordpress-${version}.tar.gz`,
					size,
					actor
				});
				await follow(deploy, emit);
				emit('-- wp-admin/install.php');
				await runInstaller(app.port, input);
				emit('== done');
				return { id: app.id };
			} catch (err) {
				// half a WordPress is of no use to anybody: the form is sent again
				emit(`!! ${errText(err)}`);
				await undo(app, made, emit);
				throw err;
			}
		},
		{ exclusive: true }
	);
}

async function undo(
	app: AppRow,
	made: DatabaseRow | null,
	emit: (line: string) => void
): Promise<void> {
	const left = (what: string) => (e: unknown) => emit(`!! ${what} stayed: ${errText(e)}`);
	await destroyApp(app).catch(left(`app ${app.id}`));
	if (made) await destroyDatabase(made, { removeVolume: true }).catch(left(`database ${made.id}`));
	emit('-- what was made is removed again');
}
