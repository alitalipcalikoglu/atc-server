import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { outsideVolumes } from '#lib/server/backup/restore-docker-check.js';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DockerContainer, OpResult } from '#lib/shared/agent/ops.js';

type Detail = OpResult<'docker.container.inspect'>;
import {
	DUMP_SCRIPT,
	LOAD_SCRIPT,
	OTHER_SCHEMAS_SCRIPT,
	otherSchemas,
	dockerSources,
	dumpStdin,
	engineOf,
	parseDockerSources
} from './backup-docker.js';

const container = (
	name: string,
	image: string,
	labels: Record<string, string>,
	state = 'running'
): DockerContainer => ({
	id: name,
	name,
	image,
	state,
	status: '',
	created: '',
	labels,
	ports: [],
	managed: false,
	composeProject: labels['com.docker.compose.project'] ?? null,
	addresses: [],
	hostNetwork: false,
	imageUpdate: false
});
const service = (stack: string, name: string, image: string, state?: string) =>
	container(
		`${stack}-${name}-1`,
		image,
		{ 'com.docker.compose.project': stack, 'com.docker.compose.service': name },
		state
	);
const volume = (name: string, stack?: string) => ({
	name,
	driver: 'local',
	mountpoint: `/v/${name}`,
	created: null,
	labels: (stack ? { 'com.docker.compose.project': stack } : {}) as Record<string, string>,
	inUse: true
});
const mount = (source: string, destination: string) => ({ type: 'volume', source, destination });

describe('what of Docker is backed up', () => {
	it('knows a database by its image', () => {
		expect(engineOf('postgres:18')).toBe('postgres');
		expect(engineOf('registry.example.com:5000/x/postgis:16-3.4')).toBe('postgres');
		expect(engineOf('mariadb@sha256:abc')).toBe('mysql');
		expect(engineOf('postgres-exporter:1')).toBe('postgres');
		expect(engineOf('wordpress:latest')).toBeNull();
	});

	const volumes = [volume('shop_db', 'shop'), volume('shop_html', 'shop'), volume('mine')];
	const detail = (name: string, mounts: ReturnType<typeof mount>[]) => ({
		id: name,
		name,
		image: 'x/notes',
		state: 'running',
		status: '',
		created: '',
		startedAt: null,
		exitCode: null,
		restartPolicy: 'always',
		env: ['PATH=/bin', 'URL=http://a/?b=c'],
		imageEnv: ['PATH=/bin'],
		cmd: [],
		labels: {},
		ports: [
			{ ip: '127.0.0.1', host: 8080, container: 80, proto: 'tcp' },
			{ ip: '::1', host: 8080, container: 80, proto: 'tcp' },
			{ ip: null, host: null, container: 443, proto: 'tcp' }
		],
		mounts,
		networks: ['atc'],
		tty: false,
		health: null
	});
	const mounts = new Map([
		['shop-db-1', detail('shop-db-1', [mount('shop_db', '/var/lib/mysql')])],
		['shop-web-1', detail('shop-web-1', [mount('shop_html', '/var/www/html')])],
		['notes', detail('notes', [mount('mine', '/data')])],
		['by-hand', detail('by-hand', [mount('mine', '/data')])]
	]);
	const all = (state = 'running') => [
		service('shop', 'db', 'mariadb:lts', state),
		service('shop', 'web', 'wordpress:latest', state),
		container('notes', 'x/notes', { 'atc.kind': 'container' }),
		container('by-hand', 'x/notes', {})
	];

	it('takes stacks and panel containers, and nothing made by hand', () => {
		const got = dockerSources([{ name: 'shop' }], all(), volumes, mounts);
		expect(got.map((s) => [s.kind, s.name, s.volumes.map((v) => v.name)])).toEqual([
			['stack', 'shop', ['shop_db', 'shop_html']],
			['container', 'notes', ['mine']]
		]);
		expect(got[0].databases).toEqual([
			{ service: 'db', containerName: 'shop-db-1', engine: 'mysql', volumes: ['shop_db'] }
		]);
		// a single container has no compose file: its settings come along
		expect(got[1].spec).toEqual({
			name: 'notes',
			image: 'x/notes',
			cmd: [],
			env: { URL: 'http://a/?b=c' },
			ports: [{ container: 80, host: 8080, proto: 'tcp' }],
			volumes: [{ name: 'mine', path: '/data' }],
			restartPolicy: 'always',
			networks: ['atc'],
			// no limits set: none come back
			memoryBytes: 0,
			nanoCpus: 0
		});
		expect(dockerSources([], [all()[3]], [volume('mine')], mounts)).toEqual([]);
	});
	// regression: a volume with driver options is an empty folder while none of its
	// containers runs; nothing in the backup's list of sources said which volumes those are
	it('marks the volumes whose data Docker mounts from elsewhere', () => {
		const nfs = { ...volume('shop_html', 'shop'), options: { type: 'nfs', device: ':/x' } };
		const got = dockerSources([{ name: 'shop' }], all(), [volume('shop_db', 'shop'), nfs], mounts);
		expect(got[0].volumes).toEqual([
			{ name: 'shop_db', path: '/v/shop_db' },
			{ name: 'shop_html', path: '/v/shop_html', outside: true }
		]);
		// a restore does not put such a volume back in place, whether the backup or this server
		// says that it is one
		const [shop] = got;
		expect(outsideVolumes(shop, [])).toEqual(['shop_html']);
		const plain = { ...shop, volumes: shop.volumes.map((v) => ({ name: v.name, path: v.path })) };
		expect(outsideVolumes(plain, [])).toEqual([]);
		expect(outsideVolumes(plain, [{ name: 'shop_db', options: { device: '/dev/sdb1' } }])).toEqual([
			'shop_db'
		]);
		expect(outsideVolumes(plain, [{ name: 'shop_db', options: {} }, { name: 'other' }])).toEqual(
			[]
		);
	});

	// the backup knew the tags only: a restore after the tag moved on created another version
	it('writes down the images by digest, per service and per container', () => {
		const D = (c: string) => `sha256:${c.repeat(64)}`;
		const withDigest = new Map<string, Detail>();
		for (const [name, d] of mounts) {
			const labels: Record<string, string> =
				name === 'shop-db-1' ? { 'com.docker.compose.service': 'db' } : {};
			const repo = name === 'notes' ? 'x/notes' : 'mariadb';
			withDigest.set(name, {
				...d,
				image: name === 'notes' ? 'x/notes' : 'mariadb:lts',
				labels,
				imageDigests: name === 'shop-web-1' ? [] : [`${repo}@${D('a')}`]
			});
		}
		const got = dockerSources([{ name: 'shop' }], all(), volumes, withDigest);
		expect(got[0].images).toEqual({ db: `mariadb@${D('a')}` });
		expect(got[1].images).toEqual({ notes: `x/notes@${D('a')}` });
		// an agent from before digests were read: nothing pinned, nothing breaks
		expect(dockerSources([{ name: 'shop' }], all(), volumes, mounts)[0].images).toBeUndefined();
	});
	it('copies the files of a stopped database, and the volumes of a stack that is down', () => {
		expect(dockerSources([{ name: 'shop' }], all('exited'), volumes, mounts)[0].databases).toEqual(
			[]
		);
		expect(dockerSources([{ name: 'shop' }], [], volumes, mounts)[0].volumes).toHaveLength(2);
	});
	it('sees a database on a folder of the server and a volume made by hand, and names what has no dump', () => {
		const bind = (source: string, destination: string) => ({ type: 'bind', source, destination });
		const nameless = 'a'.repeat(64);
		const list = [
			service('cloud', 'db', 'postgres:18'),
			service('cloud', 'web', 'nextcloud:32'),
			service('cloud', 'docs', 'mongo:8')
		];
		const about = new Map([
			['cloud-db-1', detail('cloud-db-1', [bind('/srv/pg', '/var/lib/postgresql')])],
			[
				'cloud-web-1',
				detail('cloud-web-1', [
					mount('media', '/media'),
					mount(nameless, '/tmp/x'),
					mount('shop_html', '/other')
				])
			],
			['cloud-docs-1', detail('cloud-docs-1', [])]
		]);
		const [got] = dockerSources(
			[{ name: 'cloud' }],
			list,
			[volume('media'), volume(nameless), volume('shop_html', 'shop')],
			about
		);
		expect(got.databases).toEqual([
			{
				service: 'db',
				containerName: 'cloud-db-1',
				engine: 'postgres',
				volumes: [],
				folders: ['/srv/pg']
			}
		]);
		// not the nameless one, and not the one of another stack
		expect(got.volumes).toEqual([{ name: 'media', path: '/v/media', external: true }]);
		expect(got.live).toEqual(['docs']);
	});
	it('does not count an image that only sounds like a database', () => {
		const exporter = service('shop', 'metrics', 'postgres-exporter:1');
		expect(dockerSources([{ name: 'shop' }], [exporter], [], new Map())[0].databases).toEqual([]);
	});
	// regression: a database with another name or with its data elsewhere was copied file by
	// file while it wrote, unmarked, and the backup said "ok"
	it('knows a database by the files it keeps, whatever the image is called and wherever they lie', () => {
		const bind = (source: string, destination: string) => ({ type: 'bind', source, destination });
		const list = [
			service('erp', 'store', 'bitnami/postgresql:17'),
			service('erp', 'sql', 'lscr.io/linuxserver/mariadb:11'),
			service('erp', 'own', 'registry.example.com/team/warehouse:3'),
			service('erp', 'cache', 'registry.example.com/team/index:1'),
			service('erp', 'web', 'registry.example.com/team/web:1'),
			service('erp', 'metrics', 'postgres-exporter:1')
		];
		const about = new Map([
			['erp-store-1', detail('erp-store-1', [mount('erp_pg', '/bitnami/postgresql')])],
			['erp-sql-1', detail('erp-sql-1', [bind('/srv/erp/sql', '/config')])],
			['erp-own-1', detail('erp-own-1', [mount('erp_own', '/data')])],
			['erp-cache-1', detail('erp-cache-1', [mount('erp_index', '/index')])],
			['erp-web-1', detail('erp-web-1', [mount('erp_files', '/files')])],
			['erp-metrics-1', detail('erp-metrics-1', [mount('erp_files', '/files')])]
		]);
		const volumes = ['erp_pg', 'erp_own', 'erp_index', 'erp_files'].map((v) => volume(v, 'erp'));
		const kinds = new Map([
			['/v/erp_pg', 'postgres'],
			['/srv/erp/sql', 'mysql'],
			['/v/erp_own', 'postgres'],
			['/v/erp_index', 'other']
		] as const);
		const [got] = dockerSources([{ name: 'erp' }], list, volumes, about, kinds);
		expect(got.databases).toEqual([
			{ service: 'store', containerName: 'erp-store-1', engine: 'postgres', volumes: ['erp_pg'] },
			{
				service: 'sql',
				containerName: 'erp-sql-1',
				engine: 'mysql',
				volumes: [],
				folders: ['/srv/erp/sql']
			},
			// no name to go by at all: the files say what it is
			{ service: 'own', containerName: 'erp-own-1', engine: 'postgres', volumes: ['erp_own'] }
		]);
		// a store with no dump here is named, so that its copy is marked; an application and an
		// exporter are neither
		expect(got.live).toEqual(['cache']);
		// without a word on the files (an agent from before this) it is as it was
		const before = dockerSources([{ name: 'erp' }], list, volumes, about)[0];
		expect(before.databases).toEqual([]);
		expect(before.live).toBeUndefined();
	});
	it('knows the images of others that keep the name of the engine in theirs', () => {
		expect(engineOf('bitnami/postgresql:17')).toBe('postgres');
		expect(engineOf('tensorchord/pgvecto-rs:pg16')).toBe('postgres');
		expect(engineOf('percona-server:8')).toBe('mysql');
		// MongoDB of the same maker is no MySQL
		expect(engineOf('percona-server-mongodb:7')).toBeNull();
	});
	it('gives the password to pg_dumpall where the image asks for one on its own socket', () => {
		const run = (env: Record<string, string>) =>
			spawnSync(
				'sh',
				['-c', DUMP_SCRIPT.postgres.replace('exec pg_dumpall', 'echo "pw=${PGPASSWORD-unset}" #')],
				{
					env: { PATH: '/usr/bin:/bin', ...env },
					encoding: 'utf8'
				}
			).stdout.trim();
		expect(run({})).toBe('pw=');
		expect(run({ POSTGRES_PASSWORD: 'a' })).toBe('pw=a');
		expect(run({ POSTGRESQL_PASSWORD: 'b' })).toBe('pw=b');
		expect(run({ POSTGRESQL_PASSWORD: 'b', POSTGRESQL_POSTGRES_PASSWORD: 'c' })).toBe('pw=c');
	});
	it('reads the password inside the container', () => {
		const { stdinCommand: command } = dumpStdin({
			service: 'db',
			containerName: 'shop-db-1',
			engine: 'mysql',
			volumes: []
		});
		expect(command.slice(0, 5)).toEqual(['docker', 'exec', 'shop-db-1', 'sh', '-c']);
		expect(command[5]).toContain('MYSQL_PWD');
	});
});

describe('which login dumps a MySQL or MariaDB', () => {
	let dir: string;
	beforeEach(() => {
		dir = tempDir('atc-dump-');
		writeFileSync(join(dir, 'mariadb-dump'), '#!/bin/sh\necho "$MYSQL_PWD $*"\n');
		chmodSync(join(dir, 'mariadb-dump'), 0o755);
		writeFileSync(join(dir, 'secret'), 'from-file');
	});
	const run = (env: Record<string, string>) =>
		spawnSync('sh', ['-c', DUMP_SCRIPT.mysql], {
			env: { PATH: `${dir}:/usr/bin:/bin`, ...env },
			encoding: 'utf8'
		}).stdout.trim();

	it('is root when its password is known, also from a file', () => {
		expect(run({ MYSQL_ROOT_PASSWORD: 'a b$c' })).toMatch(/^a b\$c -uroot .*--all-databases$/);
		expect(run({ MARIADB_ROOT_PASSWORD_FILE: join(dir, 'secret') })).toMatch(/^from-file -uroot /);
		expect(run({ MYSQL_ALLOW_EMPTY_PASSWORD: '1', MYSQL_USER: 'u' })).toMatch(/^-uroot /);
	});
	it('is the application when the root password was made up by the image', () => {
		const env = { MYSQL_USER: 'wp', MYSQL_PASSWORD: 'pw', MYSQL_DATABASE: 'blog' };
		expect(run({ ...env, MYSQL_RANDOM_ROOT_PASSWORD: '1' })).toMatch(
			/^pw -uwp .*--databases blog$/
		);
	});
});

// regression: a database the image had made already kept the collation of the server
describe('loading a dump into the MySQL or MariaDB of a stack', () => {
	it('gives every database the collation the dump names', () => {
		const dir = tempDir('atc-load-');
		writeFileSync(
			join(dir, 'mariadb'),
			'#!/bin/sh\ncase "$*" in *collations*) echo utf8mb4_turkish_ci;; *) cat;; esac\n',
			{ mode: 0o755 }
		);
		const made = (name: string, sort: string) =>
			`CREATE DATABASE /*!32312 IF NOT EXISTS*/ \`${name}\` /*!40100 DEFAULT CHARACTER SET utf8mb4 COLLATE ${sort} */;\n`;
		const dump = `${made('shop', 'utf8mb4_turkish_ci')}USE \`shop\`;\n${made('mysql', 'utf8mb4_turkish_ci')}${made('blog', 'utf8mb4_strange_ci')}INSERT INTO t VALUES ('ü');\n`;
		const r = spawnSync('sh', ['-c', LOAD_SCRIPT.mysql], {
			input: dump,
			env: { PATH: `${dir}:/usr/bin:/bin`, MYSQL_ROOT_PASSWORD: 'x' },
			encoding: 'utf8'
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(
			`${dump.replace('USE `shop`', 'ALTER DATABASE `shop` CHARACTER SET utf8mb4 COLLATE utf8mb4_turkish_ci;\nUSE `shop`')}FLUSH PRIVILEGES;\n`
		);
		expect(r.stderr).toContain('does not know the collation utf8mb4_strange_ci');
	});
});

describe('the schemas a dump leaves out', () => {
	it('are named out of the data folder, empty ones and the server own aside', () => {
		const dir = tempDir('atc-schemas-');
		for (const d of [
			'mysql',
			'sys',
			'performance_schema',
			'#innodb_temp',
			'blog',
			'shop@002done',
			'none'
		])
			mkdirSync(join(dir, d));
		for (const d of ['blog', 'shop@002done', 'sys']) writeFileSync(join(dir, d, 't.ibd'), 'x');
		writeFileSync(join(dir, 'none', 'db.opt'), 'x');
		const run = (env: Record<string, string>) => {
			const r = spawnSync('sh', ['-c', OTHER_SCHEMAS_SCRIPT], {
				env: { PATH: '/usr/bin:/bin', MYSQL_DATA_DIRS: `/nowhere ${dir}`, ...env },
				encoding: 'utf8'
			});
			return otherSchemas(r.stdout.split('\n'));
		};
		const login = { MYSQL_USER: 'wp', MYSQL_PASSWORD: 'pw', MYSQL_DATABASE: 'Blog' };
		expect(run(login)).toEqual(['shop-one']);
		expect(run({ MYSQL_ROOT_PASSWORD: 'known', MYSQL_DATA_DIRS: '' })).toEqual([]);
		// no data folder to look into: not known
		expect(run({ ...login, MYSQL_DATA_DIRS: '/nowhere' })).toBeNull();
	});
});

// review (whole-project analysis): what a backup knew about Docker was used without a look
describe('parseDockerSources', () => {
	it('keeps what reads, leaves out one damaged entry and refuses no list at all', () => {
		const good = { kind: 'stack', name: 'shop', volumes: [], databases: [], later: 'field' };
		// regression: what did not read was left out without a word
		expect(parseDockerSources(JSON.stringify([good, { kind: 'stack' }, null]))).toEqual({
			sources: [good],
			unreadable: 2
		});
		expect(() => parseDockerSources('{}')).toThrow();
	});
});

// regression: grep ended at the first letter that is no UTF-8; every row of a LATIN1 database from
// there on was missing after a restore that called itself done
describe('loading a PostgreSQL dump', () => {
	// regression: the dump gave the password the container has, its load did not: a database that asks
	// for one also from inside could be saved and never put back
	it('gives the password of the container, from its file too', () => {
		const bin = tempDir('atc-load-');
		try {
			writeFileSync(
				join(bin, 'psql'),
				`#!/bin/sh\nprintf %s "$PGPASSWORD" > "${bin}/got"\ncat >/dev/null\n`
			);
			chmodSync(join(bin, 'psql'), 0o755);
			writeFileSync(join(bin, 'secret'), 'from-a-file\n');
			const load = (env: Record<string, string>) => {
				spawnSync('sh', ['-c', LOAD_SCRIPT.postgres], {
					...{ input: 'SELECT 1;\n', env: { PATH: `${bin}:${process.env.PATH}`, ...env } }
				});
				return readFileSync(join(bin, 'got'), 'utf8');
			};
			expect(load({ POSTGRES_PASSWORD: 'plain' })).toBe('plain');
			expect(load({ POSTGRES_PASSWORD_FILE: join(bin, 'secret') })).toBe('from-a-file');
		} finally {
			rmSync(bin, { recursive: true, force: true });
		}
	});

	it('hands over every byte but the lines of its own role', () => {
		const bin = tempDir('atc-load-');
		try {
			writeFileSync(join(bin, 'psql'), `#!/bin/sh\ncat > "${bin}/got"\n`);
			chmodSync(join(bin, 'psql'), 0o755);
			const rows = Buffer.concat([
				Buffer.from('1\tJos'),
				Buffer.from([0xe9]),
				Buffer.from('\n2\tM'),
				Buffer.from([0xfc]),
				Buffer.from('ller\n3\tplain\n')
			]);
			const r = spawnSync('sh', ['-c', LOAD_SCRIPT.postgres], {
				input: Buffer.concat([Buffer.from('CREATE ROLE postgres;\nCREATE ROLE shop;\n'), rows]),
				env: { PATH: `${bin}:${process.env.PATH}`, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }
			});
			expect([r.status, String(r.stderr)]).toEqual([0, '']);
			expect(readFileSync(join(bin, 'got'))).toEqual(
				Buffer.concat([Buffer.from('CREATE ROLE shop;\n'), rows])
			);
		} finally {
			rmSync(bin, { recursive: true, force: true });
		}
	});
});
