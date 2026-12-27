// The release signing keys as install/release-signing.pub lists them, an OpenSSH allowed-signers
// file with a comment above each key naming its role and the GitHub Actions secret that holds it:
//   # active: RELEASE_SIGNING_KEY        <- signs the releases
//   atc-server-release namespaces=… ssh-ed25519 …
//   # next: RELEASE_SIGNING_KEY_NEXT     <- trusted already, takes over at a rotation; its private
//                                            half is not on GitHub until then
//   atc-server-release namespaces=… ssh-ed25519 …
// An installation trusts every key its release lists. A rotation makes the next key the active one
// and a new key the next one, in the slot the retired key leaves: a server that updates signature by
// signature always trusts the key of the release after its own.

export const SLOTS = ['RELEASE_SIGNING_KEY', 'RELEASE_SIGNING_KEY_NEXT'];

/** @typedef {{ role: 'active' | 'next', slot: string, line: string }} SignerEntry */

/** The keys of a release-signing.pub text, active first; a file without comments is one active key. */
export function parseSigners(text) {
	/** @type {SignerEntry[]} */
	const out = [];
	let pending = null;
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		const head = /^#\s*(active|next):\s*(\S+)$/.exec(line);
		if (head) {
			pending = { role: head[1], slot: head[2] };
			continue;
		}
		if (line.startsWith('#')) continue;
		out.push({ role: pending?.role ?? 'active', slot: pending?.slot ?? SLOTS[0], line });
		pending = null;
	}
	if (out.filter((e) => e.role === 'active').length !== 1)
		throw new Error('release-signing.pub must hold exactly one active key');
	return out.sort((a, b) => (a.role === b.role ? 0 : a.role === 'active' ? -1 : 1));
}

/** The file text of `entries`. */
export function formatSigners(entries) {
	return entries.map((e) => `# ${e.role}: ${e.slot}\n${e.line}\n`).join('');
}

/** Adds a next key in the free slot; refused when there is one already. */
export function withNext(entries, line) {
	if (entries.some((e) => e.role === 'next')) throw new Error('there is a next key already');
	const used = new Set(entries.map((e) => e.slot));
	const slot = SLOTS.find((s) => !used.has(s));
	if (!slot) throw new Error('no free secret slot');
	return [...entries, { role: 'next', slot, line }];
}

/** Another next key in the place of the one that is there; the active key stays. */
export function replacedNext(entries, line) {
	const next = entries.find((e) => e.role === 'next');
	if (!next) throw new Error('there is no next key; --add-next');
	return entries.map((e) => (e === next ? { ...e, line } : e));
}

/** The next key becomes the active one; `line` (a new key) the next one, in the retired key's slot. */
export function rotated(entries, line) {
	const active = entries.find((e) => e.role === 'active');
	const next = entries.find((e) => e.role === 'next');
	if (!active || !next) throw new Error('a rotation needs a next key (--add-next first)');
	return [
		{ role: 'active', slot: next.slot, line: next.line },
		{ role: 'next', slot: active.slot, line }
	];
}

/**
 * Why a rotation must wait, or null: the key that becomes the active one has to be in the list of
 * the newest published release, because an installation checks an update with the keys of the
 * release it runs. A second rotation before the first was released made a key the active one that
 * no server knew, with the private half of the one they knew already overwritten.
 * @param {SignerEntry[]} entries the list as it is now
 * @param {string | null} published install/release-signing.pub of the newest published release
 */
export function rotationProblem(entries, published) {
	const next = entries.find((e) => e.role === 'next');
	if (!next) return 'no next key to rotate to; --add-next first';
	if (published === null) return 'the keys of the newest published release could not be read';
	const known = published.split('\n').map((l) => l.trim());
	return known.includes(next.line.trim())
		? null
		: 'the next key is not in the newest published release yet: no installation would take an update signed with it. Release the current list first, then rotate.';
}

/** install.sh with its embedded copy of the file replaced (between the SIGNERS markers). */
export function embedSigners(installSh, text) {
	const re = /(RELEASE_SIGNERS="\$\(cat <<'SIGNERS'\n)[\s\S]*?(\nSIGNERS\n\)")/;
	if (!re.test(installSh)) throw new Error('install.sh has no RELEASE_SIGNERS block');
	return installSh.replace(re, (_, a, b) => `${a}${text.trimEnd()}${b}`);
}

/** The copy embedded in install.sh. */
export function embeddedSigners(installSh) {
	return (
		/RELEASE_SIGNERS="\$\(cat <<'SIGNERS'\n([\s\S]*?)\nSIGNERS\n\)"/.exec(installSh)?.[1] ?? null
	);
}

// The copy in README.md and docs/KURULUM.md, which an administrator checks install.sh with before
// running it: a heredoc between the release-signers markers.
const DOC_BLOCK =
	/(<!-- release-signers -->\n\n```bash\ncat > allowed_signers <<'EOF'\n)([\s\S]*?)(\nEOF\n```\n\n<!-- \/release-signers -->)/;

/** A Markdown text with its copy of the keys replaced. */
export function embedDocSigners(md, text) {
	if (!DOC_BLOCK.test(md)) throw new Error('no release-signers block');
	return md.replace(DOC_BLOCK, (_, a, _b, c) => `${a}${text.trimEnd()}${c}`);
}

/** The copy of the keys in a Markdown text. */
export function docSigners(md) {
	return DOC_BLOCK.exec(md)?.[2] ?? null;
}
