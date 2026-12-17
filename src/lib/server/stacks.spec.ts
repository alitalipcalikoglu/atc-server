import { describe, expect, it } from 'vitest';
import { composeServices, groupByProject } from './stacks.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

describe('composeServices', () => {
	it('lists the top-level service names and ignores nested keys and other sections', () => {
		const yaml = [
			'services:',
			'  web:',
			'    image: nginx',
			'    ports:',
			'      - "8080:80"',
			'  db:',
			'    image: postgres',
			'volumes:',
			'  data:',
			''
		].join('\n');
		expect(composeServices(yaml)).toEqual(['web', 'db']);
		expect(composeServices('version: "3"\n')).toEqual([]);
	});
});

describe('groupByProject', () => {
	it('groups containers by their compose project and skips loose ones', () => {
		const c = (name: string, composeProject: string | null): DockerContainer => ({
			id: name,
			name,
			image: 'x',
			state: 'running',
			status: 'Up',
			created: '',
			labels: {},
			ports: [],
			managed: false,
			composeProject,
			addresses: [],
			hostNetwork: false,
			imageUpdate: false
		});
		const g = groupByProject([c('a-web-1', 'a'), c('a-db-1', 'a'), c('loose', null)]);
		expect([...g.keys()]).toEqual(['a']);
		expect(g.get('a')?.map((x) => x.name)).toEqual(['a-web-1', 'a-db-1']);
	});
});
