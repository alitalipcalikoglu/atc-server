// Turns "path version" lines of `go list` into a CycloneDX list of components.
// Usage: go list … | node go-sbom.mjs <name> <version> <version of Go>
import { readFileSync } from 'node:fs';

const [name, version, go] = process.argv.slice(2);
if (!name || !version || !go) throw new Error('usage: go-sbom.mjs <name> <version> <go version>');
const component = (path, v) => ({
	type: 'library',
	name: path,
	version: v,
	purl: `pkg:golang/${path}@${v}`,
	'bom-ref': `pkg:golang/${path}@${v}`
});
const modules = readFileSync(0, 'utf8')
	.split('\n')
	.map((line) => line.trim().split(' '))
	// the module being built has no version
	.filter(([path, v]) => path && v)
	.map(([path, v]) => component(path, v));
if (!modules.length) throw new Error('no modules were given');
const main = { type: 'application', name, version, 'bom-ref': `${name}@${version}` };
const bom = {
	bomFormat: 'CycloneDX',
	specVersion: '1.5',
	version: 1,
	metadata: { component: main },
	// the standard library is in the program too
	components: [component('stdlib', go.replace(/^go/, 'v')), ...modules]
};
process.stdout.write(JSON.stringify(bom, null, 2) + '\n');
