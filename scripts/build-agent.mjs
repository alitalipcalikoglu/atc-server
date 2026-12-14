// Bundles the root agent into one file: build-agent/agent.mjs (node is the only runtime dependency).
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
await build({
	entryPoints: ['agent/src/main.ts'],
	bundle: true,
	platform: 'node',
	target: 'node26',
	format: 'esm',
	outfile: 'build-agent/agent.mjs',
	sourcemap: true,
	external: ['node-pty', 'pm2'], // native addon; stays in node_modules of the release
	banner: {
		js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);'
	},
	define: { __AGENT_VERSION__: JSON.stringify(pkg.version) },
	logLevel: 'info'
});
