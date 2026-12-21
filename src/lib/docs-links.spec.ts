import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DOCS, docUrl } from './docs-links.js';

describe('docs links', () => {
	it('points only at documents the project has', () => {
		for (const file of Object.values(DOCS)) expect(existsSync(`docs/${file}`), file).toBe(true);
	});
	it('reads the document of the running release', () => {
		expect(docUrl('vpn', '1.40.0')).toBe(
			'https://github.com/alitalipcalikoglu/atc-server/blob/v1.40.0/docs/vpn.md'
		);
		expect(docUrl('api', null)).toMatch(/\/blob\/main\/docs\/api\.md$/);
	});
});
