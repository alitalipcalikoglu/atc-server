// audit 2026-12-23: the review went by lines and passed over what it could not read
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { builtinTemplates } from '#lib/server/store/templates.js';
import { findingsOf, forgetReviews, learnReview, reviewOf, reviewText } from './compose-review.js';

const brief = (yaml: string) =>
	reviewText(yaml).map((x) => [x.service, x.code, x.blocked, x.detail]);

describe('security review of a compose file', () => {
	it('lists root, host namespaces, privileges, devices, the socket and folders of the server', () => {
		const yaml = `services:
  web:
    image: nginx
    user: "0:0"
    network_mode: host
    cap_add: [NET_ADMIN]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ./conf:/etc/nginx/conf.d:ro
      - data:/data
  worker:
    image: busybox@sha256:${'a'.repeat(64)}
    user: "1000"
    privileged: true
    pid: host
    ipc: host
    cap_add:
      - SYS_ADMIN
    devices:
      - /dev/fuse:/dev/fuse
    security_opt:
      - apparmor:unconfined
    volumes:
      - type: bind
        source: /etc
        target: /host-etc
      - ../other:/x
  plain:
    image: alpine
volumes:
  data:
`;
		expect(brief(yaml)).toEqual([
			['web', 'host_network', true, ''],
			['web', 'docker_socket', true, '/var/run/docker.sock'],
			['worker', 'privileged', true, ''],
			['worker', 'host_pid', true, ''],
			['worker', 'host_ipc', true, ''],
			['worker', 'cap_add', true, 'SYS_ADMIN'],
			['worker', 'devices', true, '/dev/fuse:/dev/fuse'],
			['worker', 'security_opt', true, 'apparmor:unconfined'],
			['worker', 'host_path', true, '/etc'],
			['worker', 'host_path', true, '../other'],
			['web', 'root', false, '0:0'],
			['web', 'cap_add', false, 'NET_ADMIN'],
			['web', 'project_path', false, './conf'],
			['plain', 'image_user', false, ''],
			['compose.yaml', 'image_tag', false, 'nginx, alpine']
		]);
		expect(reviewText('version: "3"\n')).toEqual([]);
	});

	it('finds server folders and files behind volumes, secrets and configs', () => {
		const yaml = `services:
  web:
    image: nginx@sha256:${'a'.repeat(64)}
    user: '1000'
volumes:
  data:
    driver_opts:
      type: none
      o: bind
      device: /etc # all of it
  flow: { driver_opts: { type: none, device: "/root", o: bind } }
  nfs:
    driver_opts: { type: nfs, device: ':/x' }
  plain:
secrets:
  key:
    file: /etc/shadow
  own:
    file: ./key.txt
`;
		expect(reviewText(yaml)).toEqual([
			{ code: 'host_path', service: 'data', detail: '/etc', blocked: true },
			{ code: 'host_path', service: 'flow', detail: '/root', blocked: true },
			{ code: 'host_path', service: 'key', detail: '/etc/shadow', blocked: true }
		]);
	});

	// the same setting, written four ways: found each time, or said to be unread
	it.each([
		[
			'as a block',
			'services:\n  web:\n    image: x@sha256:1\n    user: "1"\n    privileged: true\n'
		],
		['on one line', 'services:\n  web: { image: "x@sha256:1", user: "1", privileged: true }\n'],
		[
			'through an anchor',
			'x-base: &base\n  privileged: true\n  user: "1"\nservices:\n  web:\n    <<: *base\n    image: x@sha256:1\n'
		],
		[
			'as an alias of the whole service',
			'x-web: &web { image: "x@sha256:1", user: "1", privileged: true }\nservices:\n  web: *web\n'
		]
	])('finds a setting written %s', (_way, yaml) => {
		expect(brief(yaml)).toEqual([['web', 'privileged', true, '']]);
	});

	it('says what it could not read instead of passing it over', () => {
		expect(
			brief(
				'services:\n  web:\n    image: x@sha256:1\n    user: "1"\n    extends: { file: base.yaml, service: app }\n'
			)
		).toEqual([['web', 'unreadable', false, 'extends']]);
		expect(brief('include: [more.yaml]\nservices: {}\n')).toEqual([
			['compose.yaml', 'unreadable', false, 'include']
		]);
		expect(
			brief(
				'services:\n  web:\n    image: x@sha256:1\n    user: "1"\n    volumes: ["${DATA}:/data"]\n    network_mode: ${MODE}\n'
			)
		).toEqual([['web', 'unreadable', false, 'network_mode, volumes']]);
		expect(brief('services:\n  web: [unclosed\n')[0]?.slice(0, 3)).toEqual([
			'compose.yaml',
			'unreadable',
			false
		]);
	});

	it('names what the agent refuses and has no line of its own, and what comes from outside', () => {
		const config = {
			services: {
				web: {
					image: `x@sha256:${'a'.repeat(64)}`,
					user: '1',
					build: { context: '/s', ssh: ['default'] },
					pre_start: [{ image: 'y', privileged: true }],
					teleport: true
				},
				cloud: { provider: { type: 'awesomecloud' } }
			},
			networks: { front: { name: 'proxy', external: true }, out: { name: 'host', external: true } },
			volumes: { theirs: { name: 'blog_uploads', external: true } },
			plugins: {}
		};
		expect(findingsOf(config, '/s').map((x) => [x.service, x.code, x.blocked, x.detail])).toEqual([
			['compose.yaml', 'refused', true, 'unknown setting at the top of the file: plugins'],
			['web', 'refused', true, 'unknown setting teleport'],
			['web', 'refused', true, 'build: ssh'],
			['web', 'refused', true, 'pre_start: privileged'],
			['cloud', 'refused', true, 'provider'],
			['out', 'refused', true, 'the network of the server'],
			['theirs', 'outside', false, 'blog_uploads'],
			['front', 'outside', false, 'proxy'],
			['out', 'outside', false, 'host']
		]);
	});

	it('finds nothing the agent would refuse in the built-in templates', () => {
		for (const t of builtinTemplates())
			expect(
				reviewText(t.compose).filter((x) => x.blocked),
				t.id
			).toEqual([]);
	});
});

describe('the review the agent makes', () => {
	beforeEach(() => forgetReviews());
	const YAML = 'services:\n  web:\n    image: nginx:1\n    extends: { service: base }\n';
	const agentSays = (result: object) => {
		const asked: unknown[] = [];
		const via: AgentLike = {
			call: ((op: string, params: unknown) => {
				asked.push([op, params]);
				return Promise.resolve(result);
			}) as never
		};
		return { via, asked };
	};

	it('goes by the file as Compose resolves it, and is made once for a file', async () => {
		const { via, asked } = agentSays({
			resolved: JSON.stringify({
				services: {
					web: {
						image: 'nginx:1',
						user: '1',
						privileged: true,
						volumes: [{ type: 'bind', source: '/tmp/atc-review-x/conf', target: '/c' }]
					}
				}
			}),
			dir: '/tmp/atc-review-x',
			raw: [],
			error: null
		});
		// until the agent has been asked: the text, with what it cannot know
		expect(reviewOf(YAML).map((f) => f.code)).toContain('unreadable');
		const found = await learnReview(YAML, "A='1'\n", via);
		expect(found.map((x) => [x.service, x.code, x.detail])).toEqual([
			['web', 'privileged', ''],
			['web', 'project_path', './conf'],
			['compose.yaml', 'image_tag', 'nginx:1']
		]);
		expect(asked).toEqual([['docker.compose.review', { yaml: YAML, env: "A='1'\n" }]]);
		expect(reviewOf(YAML)).toEqual(found);
		await learnReview(YAML, '', via);
		expect(asked).toHaveLength(1);
	});

	it('says why a file was not resolved', async () => {
		const { via } = agentSays({
			resolved: null,
			dir: '',
			raw: ['takes in other files (include, or extends with a file)'],
			error: null
		});
		expect((await learnReview(YAML, '', via)).slice(0, 1)).toEqual([
			{
				code: 'refused',
				service: 'compose.yaml',
				detail: 'takes in other files (include, or extends with a file)',
				blocked: true
			}
		]);
		forgetReviews();
		const broken = agentSays({ resolved: null, dir: '', raw: [], error: 'required variable X' });
		expect((await learnReview(YAML, '', broken.via))[0]).toMatchObject({
			code: 'unreadable',
			detail: 'required variable X'
		});
	});

	it('leaves the reading of the text when the agent cannot be asked', async () => {
		const via: AgentLike = { call: () => Promise.reject(new Error('agent is away')) };
		await expect(learnReview(YAML, '', via)).rejects.toThrow('agent is away');
		expect(reviewOf(YAML).map((f) => f.code)).toContain('unreadable');
	});
});
