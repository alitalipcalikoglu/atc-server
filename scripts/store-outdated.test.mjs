import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exactPins, newerTag } from './store-outdated.mjs';

test('only an exact version is a pin that has to be moved by hand', () => {
	const yaml = [
		'services:',
		'  a:',
		'    image: grafana/grafana:12.3.0',
		'  b:',
		'    image: "listmonk/listmonk:v5.0.0"',
		'  c:',
		'    image: postgres:17-alpine',
		'  d:',
		'    image: x/y:1.7.7-apache@sha256:00'
	].join('\n');
	assert.deepEqual(exactPins(yaml), [
		{ name: 'grafana/grafana', tag: '12.3.0' },
		{ name: 'listmonk/listmonk', tag: 'v5.0.0' },
		{ name: 'x/y', tag: '1.7.7-apache' }
	]);
});

test('a newer version is one of the same kind', () => {
	const tags = ['latest', '12.3.0', '12.10.1', '12.9.9', '13.0.0-ubuntu', 'v14.0.0', '12.10'];
	assert.equal(newerTag('12.3.0', tags), '12.10.1');
	assert.equal(newerTag('12.10.1', tags), null);
	assert.equal(newerTag('12.0.0-ubuntu', tags), '13.0.0-ubuntu');
});
