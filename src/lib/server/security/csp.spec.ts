import { describe, expect, it } from 'vitest';
import { cspFor, mergeKitScriptSrc } from './csp.js';

describe('cspFor', () => {
	it('emits the strict default policy', () => {
		const csp = cspFor('/');
		for (const d of [
			"default-src 'self'",
			"script-src 'self'",
			"style-src 'self'",
			"img-src 'self' data:",
			"font-src 'self'",
			"connect-src 'self'",
			"frame-ancestors 'none'",
			"base-uri 'self'",
			"form-action 'self'"
		]) {
			expect(csp.split('; ')).toContain(d);
		}
		expect(csp).not.toContain('unsafe-inline');
		// Inline style attributes are blocked except the one SvelteKit announcer hash.
		expect(csp).toMatch(/style-src-attr 'unsafe-hashes' 'sha256-[A-Za-z0-9+/=]+'/);
	});

	it('allows inline styles only on the terminal route', () => {
		expect(cspFor('/terminal')).toContain("style-src 'self' 'unsafe-inline'");
		expect(cspFor('/terminal')).toContain("style-src-attr 'unsafe-inline'");
		expect(cspFor('/')).not.toContain("style-src-attr 'unsafe-inline'");
		// the per-response nonce lets the code editor's runtime style sheets through, nothing else
		expect(cspFor('/', undefined, 'abc123')).toContain("style-src 'self' 'nonce-abc123';");
		expect(cspFor('/', undefined, 'abc123')).not.toContain('unsafe-inline');
		expect(cspFor('/terminal', 'panel.test:443')).toContain(
			"connect-src 'self' ws://panel.test:443 wss://panel.test:443"
		);
		expect(cspFor('/', 'panel.test')).toContain("connect-src 'self';");
		expect(cspFor('/en/terminal/abc')).toContain("style-src 'self' 'unsafe-inline'");
		expect(cspFor('/settings')).not.toContain('unsafe-inline');
		expect(cspFor('/terminals')).not.toContain('unsafe-inline');
		// the container console lives on the container detail page
		expect(cspFor('/docker/abc123')).toContain("style-src-attr 'unsafe-inline'");
		expect(cspFor('/docker')).not.toContain('unsafe-inline');
	});
});

describe('mergeKitScriptSrc', () => {
	it("takes SvelteKit's script-src and keeps the rest", () => {
		const merged = mergeKitScriptSrc(
			cspFor('/'),
			"script-src 'self' 'sha256-abc'; style-src 'self'"
		);
		expect(merged).toContain("script-src 'self' 'sha256-abc'");
		expect(merged).toContain("img-src 'self' data:");
		expect(merged.match(/script-src/g)).toHaveLength(1);
	});

	it('is a no-op without a SvelteKit header', () => {
		expect(mergeKitScriptSrc(cspFor('/'), null)).toBe(cspFor('/'));
	});
});
