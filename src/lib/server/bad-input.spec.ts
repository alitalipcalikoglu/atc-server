// Text that comes from outside, broken in every way: nothing that reads it may throw past its own
// refusal, run away in a pattern, or let out what it is there to hold back.
import { describe, expect, it } from 'vitest';
import { parseEvent } from '#lib/server/apps/deploy-hooks.js';
import { parseLsRemote } from '#lib/server/apps/deploy-steps.js';
import { parseProbe } from '#lib/server/apps/repo-probe.js';
import { cleanFolder, folderField } from '#lib/server/apps/source-input.js';
import { parsePackageScripts, parsePackageStart } from '#lib/server/apps/start-plan.js';
import { parseSharedPaths } from '#lib/server/apps/app-input.js';
import { parseAllow } from '#lib/server/api/keys.js';
import { domainSchema, isUpstream } from '#lib/server/caddy/site-schema.js';
import { readCsv, readXml } from '#lib/server/databases/data/answers.js';
import { readSql } from '#lib/server/databases/data/sql-text.js';
import { readServices } from '#lib/server/docker/stacks.js';
import { isValidCron } from '#lib/server/platform/cron.js';
import {
	composeFields,
	containerPort,
	importCompose,
	listsPort
} from '#lib/server/store/compose-import.js';
import { resolvedImages, serviceCopies } from '#lib/server/docker/compose-config.js';
import { serviceImages } from '#lib/server/docker/compose-pins.js';
import { reviewText } from '#lib/server/store/compose-review.js';
import { parseRefs, parseSource } from '#lib/server/store/source.js';
import { confinePath, normalizePath } from '#lib/files.js';
import { parseEnv } from '#lib/env-text.js';
import { readRefusal } from '#lib/mail-refusal.js';
import { isAddressOrCidr } from '#lib/security.js';
import { troubles } from '#lib/shared/bad-input-testing.js';

const COMPOSE = [
	`services:
  web:
    image: nginx:\${TAG:-alpine}
    container_name: web
    ports: ["8080:80", "127.0.0.1:9000:9000/udp"]
    environment:
      SECRET: \${SECRET:?set it}
      OTHER: \${OTHER-none}
    volumes:
      - ./data:/data
      - type: bind
        source: \${FOLDER:-./x}
        target: /x
    deploy: {replicas: 2}
volumes:
  data:
`,
	`x-common: &common
  restart: always
services:
  "db":
    <<: *common
    image: postgres:17
    command: >
      postgres -c a=b
  worker:
    extends: {service: db}
    env_file: [.env]
    expose:
    - 80
`
];
const RESOLVED = [
	JSON.stringify({
		services: { web: { image: 'nginx:1', deploy: { replicas: 2 }, scale: 3 }, db: { image: null } }
	})
];
const PATHS = [
	'/srv/apps/web/current/a.txt',
	'/srv/../etc/passwd',
	'/srv/a/./b//c/',
	'/',
	'relative/x'
];
const PKT = (() => {
	const line = (s: string) => (Buffer.byteLength(s) + 4).toString(16).padStart(4, '0') + s;
	const sha = 'a'.repeat(40);
	return `${line('# service=git-upload-pack\n')}0000${line(`${sha} HEAD\0symref=HEAD:refs/heads/main agent=x\n`)}${line(`${sha} refs/heads/çiçek/a\n`)}${line(`${sha} refs/tags/v1\n`)}0000`;
})();
const PUSH = JSON.stringify({ ref: 'refs/heads/main', after: 'b'.repeat(40), deleted: false });

/** For readers that refuse what is no JSON, each in its own words. */
function ifJson<T>(text: string, read: (text: string) => T): T | null {
	try {
		JSON.parse(text);
	} catch {
		return null;
	}
	return read(text);
}

/** What `path` is once the disk has looked at it is under `root`. */
const isUnder = (root: string, path: string) =>
	path === root || (path.startsWith(`${root}/`) && !path.split('/').includes('..'));

type Wrong = (answer: unknown, text: string) => string | null | false;
const READERS: [
	string,
	readonly string[],
	Parameters<typeof troubles>[1],
	((a: never, t: string) => string | null | false)?
][] = [
	[
		'parseSource',
		[
			'https://github.com/a/b/blob/feature/x/docker/compose.yaml',
			'https://gitlab.com/a/b/c/-/tree/main/x?ref_type=heads',
			'https://git.example.test/a/b.git',
			'https://example.test/%C3%A7/compose.yaml'
		],
		parseSource
	],
	['parseRefs', [PKT], parseRefs],
	['importCompose', COMPOSE, importCompose],
	['composeFields', COMPOSE, composeFields],
	['listsPort', COMPOSE, (t) => listsPort(t, 'web', 80)],
	['serviceImages', COMPOSE, serviceImages],
	['readServices', COMPOSE, readServices],
	['reviewText', COMPOSE, reviewText],
	[
		'containerPort',
		['127.0.0.1:8080:80/tcp', '80', '[::1]:80:80', '8000-8010:80-90'],
		containerPort,
		(a: { port: number } | null) =>
			a !== null && !(a.port >= 1 && a.port <= 65535) && 'gives a port that is none'
	],
	['resolvedImages', RESOLVED, (t) => ifJson(t, resolvedImages)],
	['serviceCopies', RESOLVED, (t) => ifJson(t, serviceCopies)],
	[
		'parseEnv',
		['A=1\nexport B="x\\ny"\n# c\nC=\'d\'\nD=a # b\n', 'A="multi\nline"'],
		parseEnv,
		(a: { env: object }) =>
			Object.getPrototypeOf(a.env) !== Object.prototype &&
			Object.getPrototypeOf(a.env) !== null &&
			'changed the prototype'
	],
	[
		'parseEvent',
		[PUSH, `payload=${encodeURIComponent(PUSH)}`],
		(t) =>
			parseEvent(
				new Headers({
					'x-github-event': 'push',
					'content-type': t.startsWith('p')
						? 'application/x-www-form-urlencoded'
						: 'application/json'
				}),
				Buffer.from(t)
			)
	],
	['parseLsRemote', [`${'a'.repeat(40)}\trefs/heads/main\n`], parseLsRemote],
	['parseProbe', ['a.txt\0package.json\0{"name":"x"}\0'], parseProbe],
	[
		'parsePackageScripts',
		[JSON.stringify({ scripts: { start: 'node x.js', build: 'vite build' }, main: 'x.js' })],
		(t) => ifJson(t, parsePackageScripts)
	],
	[
		'parsePackageStart',
		[JSON.stringify({ scripts: { start: 'node --require "./a b" x.js' } })],
		(t) => ifJson(t, parsePackageStart)
	],
	['parseSharedPaths', ['data\nuploads/a\n../x\n/etc'], parseSharedPaths],
	[
		'cleanFolder',
		['apps/web', './a/../b', '/x'],
		(t) => folderField.safeParse(cleanFolder(t)),
		(a: { success: boolean; data?: string }) =>
			a.success && (a.data ?? '').split('/').includes('..') && 'lets a folder out'
	],
	['parseAllow', ['203.0.113.7', '2001:db8::/32', '10.0.0.0/8'], parseAllow],
	['isAddressOrCidr', ['203.0.113.7', '2001:db8::/32', '::ffff:1.2.3.4'], isAddressOrCidr],
	[
		'domainSchema',
		['example.test', '*.example.test', 'çiçek.example.test'],
		(t) => domainSchema.safeParse(t),
		(a: { success: boolean; data?: string }) =>
			a.success && /[\s{}"\\/]/.test(a.data ?? '') && 'lets a sign of the configuration through'
	],
	['isUpstream', ['127.0.0.1:80', 'https://a.test:443'], isUpstream],
	['isValidCron', ['*/5 1-3,7 * * 1-5', '0 3 * * *'], isValidCron],
	['readCsv', ['a,b\n1,"x ""y"" z"\n,\n'], (t) => readCsv(t, '')],
	[
		'readXml',
		[
			'<resultset><row><field name="a">1 &lt; 2</field><field name="b" xsi:nil="true" /></row></resultset>'
		],
		readXml
	],
	[
		'readSql',
		["select 'a''b', $$x$$, \"c\" /* n /* m */ */ from t; -- end\ndelete from x;"],
		(t) => readSql(t, 'postgres')
	],
	[
		'readRefusal',
		['550 5.7.26 Unauthenticated email from example.test is not accepted'],
		readRefusal
	],
	[
		'normalizePath',
		PATHS.slice(0, 4),
		normalizePath,
		(a: string) => a.includes('//') && 'leaves an empty part'
	],
	[
		'confinePath',
		PATHS,
		(t) => confinePath('/srv/apps/web', t),
		(a: string) => !isUnder('/srv/apps/web', a) && 'leaves its folder'
	]
];

describe('text from outside, broken in every way', () => {
	it.each(READERS)('%s stands it', (_name, samples, read, wrong) => {
		expect(troubles(samples, read, wrong as Wrong)).toEqual([]);
	});
});
