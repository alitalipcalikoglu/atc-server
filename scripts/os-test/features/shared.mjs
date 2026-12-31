// What the cases of the features test share: the projects they install and how each is asked.
import { randomBytes } from 'node:crypto';
import { sh, until, zip } from '../kit.mjs';
import { page } from '../panel.mjs';

export const PASSWORD = 'Os-test-2026-panel';
export const SITE_PASSWORD = 'Open-sesame-26';
export const basic = (password, user = 'guest') =>
	`Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
export const node = '/opt/atc-server/runtime/node/bin/node';

/** The form fields the "Depoyu incele" suggestions fill in, as the create dialog posts them. */
export function suggested(seen) {
	if (!seen.profile) throw new Error(`inspect: ${seen.reason}`);
	const fields = {};
	if (seen.node?.version) fields.nodeVersion = seen.node.version;
	const env = seen.profile.env
		.map((v) => [v.key, v.secret ? randomBytes(24).toString('hex') : v.example])
		.filter(([, value]) => value !== '');
	if (env.length) fields.env = env.map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n');
	if (seen.profile.sharedPaths.length)
		fields.sharedPaths = seen.profile.sharedPaths.map((x) => x.path).join('\n');
	return fields;
}

/** Public projects, installed as they are: a wrong page is as bad as none. */
export const PROJECTS = [
	{
		id: 'git-express',
		repo: 'https://github.com/render-examples/express-hello-world.git',
		branch: 'main',
		text: 'Hello from Render'
	},
	{
		id: 'git-sveltekit',
		repo: 'https://github.com/render-examples/sveltekit.git',
		branch: 'main',
		text: 'SvelteKit'
	},
	{
		id: 'git-next',
		repo: 'https://github.com/render-examples/nextjs-hello-world.git',
		branch: 'main',
		text: 'Hello World.'
	},
	{
		id: 'git-pnpm',
		repo: 'https://github.com/antfu/vitesse-nuxt.git',
		branch: 'main',
		text: 'Vitesse'
	},
	{
		id: 'git-astro',
		repo: 'https://github.com/withastro/blog-tutorial-demo.git',
		branch: 'complete',
		text: 'Astro'
	}
];
export const GITEA = {
	host: 'gitea.test',
	port: 3443,
	projects: [
		{ id: 'gitea-mono', repo: 'mono', fields: { rootDir: 'apps/web' }, text: 'monorepo web' },
		{ id: 'gitea-sub', repo: 'sub', fields: { submodules: '1' }, text: 'from the private library' },
		{ id: 'gitea-lfs', repo: 'lfs', fields: {}, text: 'served from LFS' },
		{
			id: 'gitea-py',
			repo: 'py',
			fields: { startMode: 'command', startCommand: 'python3 -m http.server $PORT' },
			text: 'python here'
		}
	]
};
export const STATIC = {
	repo: 'https://github.com/mdn/beginner-html-site-styled.git',
	branch: 'main',
	text: 'Mozilla is cool'
};

export const appZip = (version) =>
	zip(`/root/os-test/app-${version}`, {
		'package.json': JSON.stringify({
			name: 'os-test',
			version: '1.0.0',
			scripts: {
				start: 'node server.js',
				build: "node -e \"require('fs').writeFileSync('built', 'yes')\""
			},
			dependencies: { 'is-odd': '3.0.1' }
		}),
		'server.js': `const odd = require('is-odd');
require('http').createServer((q, r) => r.end(['${version}', process.env.GREETING, odd(3), require('fs').existsSync('built')].join(' '))).listen(process.env.PORT);`
	});
export const releases = async (path) =>
	(await page(`${path}?tab=releases`)).releases.filter((d) => d.status === 'ok');

export const ENGINES = {
	postgres: {
		write: (c, d, v) =>
			`docker exec ${c} psql -U ${d.dbUser} -d ${d.dbName} -qc "create table if not exists t(v text); truncate t; insert into t values ('${v}')"`,
		read: (c, d) => `docker exec ${c} psql -U ${d.dbUser} -d ${d.dbName} -Atc "select v from t"`
	},
	mariadb: {
		write: (c, d, v) =>
			`docker exec ${c} sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" ${d.dbName} -e "create table if not exists t(v text); delete from t; insert into t values (\\"${v}\\")"'`,
		read: (c, d) =>
			`docker exec ${c} sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" ${d.dbName} -Ne "select v from t"'`
	},
	redis: { cli: 'redis-cli' },
	valkey: { cli: 'valkey-cli' }
};
export const password = async (id) => (await page(`/databases/${id}`)).connection.password;
export async function data(id) {
	const { database } = await page(`/databases/${id}`);
	const c = database.containerName;
	const e = ENGINES[database.engine];
	if (!e.cli)
		return { write: (v) => sh(e.write(c, database, v)), read: () => sh(e.read(c, database)) };
	const cli = `docker exec -e REDISCLI_AUTH='${await password(id)}' ${c} ${e.cli}`;
	return { write: (v) => sh(`${cli} set t ${v}`), read: () => sh(`${cli} get t`) };
}
export const answers = async (id, value) => {
	const d = await data(id);
	await until(() => d.read() === value, `${id} does not hold "${value}"`, 90_000);
};
export const dumps = async (id) => (await page(`/databases/${id}?tab=dumps`)).dumps;

export const STACK = `services:
  web:
    image: nginx:alpine
    restart: unless-stopped
    ports: ["127.0.0.1:8099:80"]
    volumes: ["content:/usr/share/nginx/html"]
  cache:
    image: redis:8-alpine
    restart: unless-stopped
volumes:
  content:
`;
export const stackPage = () => sh('curl -fsS http://127.0.0.1:8099/');

/** What under the installation is not root's; nothing when all is. The build works in a folder of its own account. */
export const notRoots = () =>
	sh(
		'find /opt/atc-server -xdev -path /opt/atc-server/.build-home -prune -o ! -user root -print | head -5'
	);
