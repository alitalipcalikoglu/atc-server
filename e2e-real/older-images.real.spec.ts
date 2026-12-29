import { expect, it } from 'vitest';
import { olderTag } from './older-images.js';

it.each([
	['v2.18.0', ['v2.18.0', 'v2.17.0', 'v2.17.3', '2.17.9', 'v2.17.4-rc.1', 'latest'], 'v2.17.3'],
	['7.0.3', ['7.0.3', '7.0.2', '6.9.1'], '6.9.1'],
	['6', ['6', '6.2.1', '6.2.0', '6.1.5', '5.9.9'], '6.1.5'],
	['1.25', ['1.25.3', '1.24.7', '1.24.6-rootless'], '1.24.7'],
	['6.2.2-apache', ['6.2.2-apache', '6.1.0', '6.1.0-apache'], '6.1.0-apache'],
	['apache-2.57.0', ['apache-2.56.0', 'fpm-2.56.1'], 'apache-2.56.0'],
	['3', ['3.0.1'], null],
	['32-apache', ['32.0.4-apache', '32.0.3-apache', '32.0.3', '31.0.9-apache'], '32.0.3-apache'],
	['latest', ['1.2.3'], null]
])('%s was before', (tag, tags, older) => {
	expect(olderTag(tag, tags)).toBe(older);
});
