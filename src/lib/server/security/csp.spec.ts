import { describe, expect, it } from 'vitest';
import { cspFor, mergeKitScriptSrc } from './csp.js';

describe('cspFor', () => {
	it('emits the strict default policy', () => {
		const csp = cspFor();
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

	it('lets only style sheets with the nonce of the response through', () => {
		expect(cspFor(undefined, 'abc123')).toContain("style-src 'self' 'nonce-abc123';");
		expect(cspFor('panel.test', 'abc123')).not.toContain('unsafe-inline');
	});

	it('names the socket origin of the terminal', () => {
		expect(cspFor('panel.test:443')).toContain(
			"connect-src 'self' ws://panel.test:443 wss://panel.test:443"
		);
	});
});

describe('mergeKitScriptSrc', () => {
	it('keeps the sandbox of a route that hands out a file', () => {
		const own = "sandbox; default-src 'none'";
		expect(mergeKitScriptSrc(cspFor(), own)).toBe(own);
	});
	it("takes SvelteKit's script-src and keeps the rest", () => {
		const merged = mergeKitScriptSrc(cspFor(), "script-src 'self' 'sha256-abc'; style-src 'self'");
		expect(merged).toContain("script-src 'self' 'sha256-abc'");
		expect(merged).toContain("img-src 'self' data:");
		expect(merged.match(/script-src/g)).toHaveLength(1);
	});

	it('is a no-op without a SvelteKit header', () => {
		expect(mergeKitScriptSrc(cspFor(), null)).toBe(cspFor());
	});
});
