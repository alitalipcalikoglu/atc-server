// audit 2026-12-23: what a Compose file takes from other files was read by nobody
import { describe, expect, it } from 'vitest';
import { composeRefs, parseCompose, standsAlone } from './compose-raw.ts';

const DIR = '/srv/stacks/shop';
const refs = (text: string, fileDir = DIR) => {
	const { docs, error } = parseCompose(text);
	expect(error).toBeNull();
	return composeRefs(docs[0], fileDir, DIR);
};

describe('a Compose file as it is written', () => {
	it('is read with its anchors and merges, whichever way a setting is written', () => {
		const ways = [
			'services:\n  web:\n    image: x\n    privileged: true\n',
			'services:\n  web: { image: x, privileged: true }\n',
			'x-common: &common\n  privileged: true\nservices:\n  web:\n    <<: *common\n    image: x\n',
			'services: {"web": {"image": "x", "privileged": yes}}\n'
		];
		for (const text of ways.slice(0, 3)) {
			const { docs } = parseCompose(text);
			expect((docs[0] as { services: { web: unknown } }).services.web).toEqual({
				image: 'x',
				privileged: true
			});
		}
		// YAML 1.2, as Compose reads it: `yes` is a word
		expect(
			(parseCompose(ways.at(3) ?? '').docs[0] as { services: { web: { privileged: unknown } } })
				.services.web.privileged
		).toBe('yes');
	});

	it('is not read at all when it could be read two ways', () => {
		expect(parseCompose('services:\n  a: {image: x}\n  a: {image: y}\n').error).toMatch(/unique/i);
		expect(parseCompose('services:\n  a: [unclosed\n').error).not.toBeNull();
		expect(parseCompose('a: 1\n'.repeat(60_000)).error).toBe('the file is too long');
		// aliases that multiply
		const bomb =
			'a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c]\n';
		expect(parseCompose(bomb).error).toMatch(/alias/i);
	});

	it('reads every document of a file', () => {
		const { docs } = parseCompose('services: {}\n---\ninclude: [other.yaml]\n');
		expect(docs).toHaveLength(2);
		expect(standsAlone(docs[0])).toBe(true);
		expect(standsAlone(docs[1])).toBe(false);
	});

	it('takes in other files of the project only', () => {
		expect(
			refs(
				'include:\n  - parts/db.yaml\n  - path: [parts/web.yml, ./more.yaml]\n    env_file: parts/.env\n    project_directory: parts\nservices:\n  a:\n    extends: { file: base/common.yaml, service: app }\n  b:\n    extends: a\n  c:\n    extends: { service: a }\n'
			)
		).toEqual({
			dangers: [],
			files: [
				`${DIR}/parts/db.yaml`,
				`${DIR}/parts/web.yml`,
				`${DIR}/more.yaml`,
				`${DIR}/base/common.yaml`
			],
			envFiles: [`${DIR}/parts/.env`]
		});
		// from a file in a folder of the project: its own folder is where its paths start
		expect(refs('include: [../db.yaml]\n', `${DIR}/parts`).files).toEqual([`${DIR}/db.yaml`]);
	});

	it.each([
		['include: [https://github.com/a/b.git]\n', 'include: not a file of the project'],
		['include: [git@github.com:a/b.git]\n', 'include: not a file of the project'],
		['include: [github.com/a/b]\n', 'include: not a file of the project'],
		['include: ["oci://registry.example/a/b:1"]\n', 'include: not a file of the project'],
		['include: [/etc/other.yaml]\n', 'include: outside the project'],
		['include: [../other/compose.yaml]\n', 'include: outside the project'],
		['include: [~/compose.yaml]\n', 'include: outside the project'],
		['include: ["${WHERE}/compose.yaml"]\n', 'include: has a variable in it'],
		['include: [parts]\n', 'include: not a .yaml file'],
		['include: [{ env_file: .env }]\n', 'include: names no file'],
		[
			'include: [{ path: a.yaml, env_file: /etc/atc-server/panel.env }]\n',
			'include: env_file: outside the project'
		],
		[
			'include: [{ path: a.yaml, env_file: [ok.env, ../../x.env] }]\n',
			'include: env_file: outside the project'
		],
		[
			'include: [{ path: a.yaml, project_directory: / }]\n',
			'include: project_directory: outside the project'
		],
		[
			'include: [{ path: a.yaml, project_directory: ../.. }]\n',
			'include: project_directory: outside the project'
		],
		[
			'services: { a: { extends: { file: /etc/x.yaml, service: s } } }\n',
			'a: extends: outside the project'
		],
		[
			'services: { a: { extends: { file: "https://example.com/x.yaml", service: s } } }\n',
			'a: extends: not a file of the project'
		],
		[
			'jobs: { j: { extends: { file: ../x.yaml, service: s } } }\n',
			'j: extends: outside the project'
		],
		['x-a: &inc [/etc/other.yaml]\ninclude: *inc\n', 'include: outside the project']
	])('refuses %s', (text, danger) => {
		const found = refs(text).dangers;
		expect(found).toHaveLength(1);
		expect(found[0]).toContain(danger);
	});
});
