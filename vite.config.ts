import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			// Hashes for the inline hydration script; the full policy is assembled in src/hooks.server.ts.
			csp: { mode: 'hash', directives: { 'script-src': ['self'] } },
			// the origin of every write is checked in src/hooks.server.ts (isForeignWrite), by host
			csrf: { trustedOrigins: ['*'] }
		}),

		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			strategy: ['url', 'cookie', 'baseLocale'],
			emitTsDeclarations: true
		})
	],
	// the way back from what the server ran to the source (.github/workflows/coverage.yml)
	// (hidden: a line in every file that names its map would count against the budgets of the pages)
	build: { sourcemap: process.env.E2E_COVERAGE ? 'hidden' : false },
	test: {
		expect: { requireAssertions: true },
		globalSetup: ['scripts/lib/test-tmp.mjs'],
		// regression: a machine of CI stood still for some seconds as programs were started, and two tests
		// that take a fifth of a second passed the usual limit of 5 s; one that hangs still fails
		...(process.env.CI && { testTimeout: 20_000 }),
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'server',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: [
						'src/**/*.svelte.{test,spec}.{js,ts}',
						// needs an ACME server (scripts/pebble.sh)
						...(process.env.ATC_PEBBLE_URL ? [] : ['src/**/*.pebble.spec.ts'])
					]
				}
			},
			{
				extends: './vite.config.ts',
				test: { name: 'agent', environment: 'node', include: ['agent/src/**/*.test.ts'] }
			}
		]
	}
});
