// Makes the release signing key: the private half goes straight from memory to the repository's
// GitHub Actions secret RELEASE_SIGNING_KEY (through gh's standard input, never a file, an argument
// or the output); the public half is written to install/release-signing.pub, which every release
// carries and install.sh embeds. Once only; --rotate makes a new one (releases signed with the old
// key then no longer install as updates).
//   GH_TOKEN=… node scripts/release-key.mjs [--repo owner/name] [--rotate]
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { allowedSigner, ed25519KeyPair } from './lib/ssh-key.mjs';

const PUB = 'install/release-signing.pub';
const args = process.argv.slice(2);
const at = args.indexOf('--repo');
const repo = at >= 0 ? args[at + 1] : 'alitalipcalikoglu/atc-server';
if (existsSync(PUB) && !args.includes('--rotate')) {
	console.error(`${PUB} exists; pass --rotate to make a new key`);
	process.exit(1);
}
const { privateKey, publicKey } = ed25519KeyPair();
const gh = spawnSync('gh', ['secret', 'set', 'RELEASE_SIGNING_KEY', '--repo', repo], {
	input: privateKey,
	stdio: ['pipe', 'ignore', 'inherit']
});
if (gh.status !== 0) {
	console.error('gh secret set failed; nothing written');
	process.exit(1);
}
writeFileSync(PUB, `${allowedSigner(publicKey)}\n`);
// install.sh carries the same line for a first installation, before any release is on the machine
const install = readFileSync('install.sh', 'utf8').replace(
	/^RELEASE_SIGNER_LINE=.*$/m,
	`RELEASE_SIGNER_LINE='${allowedSigner(publicKey)}'`
);
writeFileSync('install.sh', install);
console.log(`release signing key set on ${repo}; public key in ${PUB} and install.sh`);
