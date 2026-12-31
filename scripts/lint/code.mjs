// The rules of one TypeScript file of the panel or the agent.
import { norm, isComment, allowed, closing } from './text.mjs';
import { TEST_FILE } from './project.mjs';

// os-specific: one distribution's programs, files and names belong to agent/src/os (the agent asks
// platform()), and no text of the panel names a distribution.
const OS_WORDS =
	/'(?:apt|apt-get|apt-cache|apt-config|apt-mark|dpkg|dpkg-query|ufw|unattended-upgrades?|locale-gen|dnf|yum|rpm|firewall-cmd|zypper|pacman|apk)'|\/etc\/(?:apt|yum\.repos\.d|default\/locale|locale\.conf|sysconfig)\b|\/var\/(?:lib|log)\/(?:apt|dpkg|unattended-upgrades)\b|\/usr\/share\/(?:distro-info|i18n)\b|\b(?:ubuntu|debian|fedora|rhel|centos|rocky|alpine)\b/i;

export function checkOsWords(path, text) {
	const p = norm(path);
	if (!p.startsWith('agent/src/') || p.startsWith('agent/src/os/') || /\.test\.ts$/.test(p))
		return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		OS_WORDS.test(line) && !isComment(line.trim()) && !allowed(lines, i, 'os-specific')
			? [
					{
						path,
						line: i + 1,
						rule: 'os-specific',
						message: 'belongs to one operating system; ask platform() and put it in agent/src/os'
					}
				]
			: []
	);
}

// loose-rename: a file of the server written beside itself and renamed into place by hand is whole
// after a crash of the agent, not after a power cut; writeDurable (agent/src/os/system-file.ts)
// forces the content and the folder to the disk as well.
const LOOSE_RENAME = /\brename\(\s*(?:tmp\b|`[^`]*\.(?:tmp|new)`)/;

export function checkDurableWrites(path, text) {
	const p = norm(path);
	if (!p.startsWith('agent/src/') || p === 'agent/src/os/system-file.ts' || /\.test\.ts$/.test(p))
		return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		LOOSE_RENAME.test(line) && !isComment(line.trim()) && !allowed(lines, i, 'loose-rename')
			? [
					{
						path,
						line: i + 1,
						rule: 'loose-rename',
						message:
							'a temporary file renamed into place by hand; use writeDurable (os/system-file.ts)'
					}
				]
			: []
	);
}

// unit-state: how a unit of systemd stands is asked through agent/src/os/units.ts (isActive,
// activeState, showUnit). Asked by hand in thirteen places, an unknown unit was an error in two of
// them and "does not run" in the others.
const UNIT_ASKED = /(?:'systemctl',\s*|\b\w*ctl\()\[\s*'(?:is-active|show)'/g;

export function checkUnitState(path, text) {
	const p = norm(path);
	if (!p.startsWith('agent/src/') || p === 'agent/src/os/units.ts' || TEST_FILE.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return [...text.matchAll(UNIT_ASKED)].flatMap((found) => {
		const i = text.slice(0, found.index).split('\n').length - 1;
		return isComment(lines[i].trim()) || allowed(lines, i, 'unit-state')
			? []
			: [
					{
						path,
						line: i + 1,
						rule: 'unit-state',
						message: 'use isActive, activeState or showUnit (os/units.ts)'
					}
				];
	});
}

// own-envelope: who did something and from where, the line of the audit log and the shape of the
// answer come from platform/action-kit.ts (guarded, startAudited, auditBy, Outcome). Written again
// beside it, one place left the failure out of the log and another the reason out of the answer.
const BY_HAND = /(?<![\w.])audit\(\s*(?:signedIn\(|[^;]*?(?<![\w.])event\.getClientAddress\(\))/g;
const OWN_OUTCOME = /^type \w*Outcome\w* =\s*\|?\s*\{\s*kind: string;\s*ok: (?:true|false)\b/gm;

export function checkEnvelopes(path, text) {
	const p = norm(path);
	if (!p.startsWith('src/') || TEST_FILE.test(p)) return [];
	if (p === 'src/lib/server/platform/action-kit.ts') return [];
	const lines = text.split(/\r?\n/);
	const found = (re, message) =>
		[...text.matchAll(re)].flatMap((hit) => {
			const i = text.slice(0, hit.index).split('\n').length - 1;
			if (isComment(lines[i].trim()) || allowed(lines, i, 'own-envelope')) return [];
			return [{ path, line: i + 1, rule: 'own-envelope', message }];
		});
	return [
		...found(
			BY_HAND,
			'names the person and the address by hand; use guarded, startAudited or auditBy'
		),
		...found(OWN_OUTCOME, 'an answer type of its own; use Outcome of platform/action-kit.ts')
	];
}

// bare-poll: a page that asks the server again after a while does so through src/lib/visible.ts
// (everyVisible, laterVisible): a bare timer goes on asking from a tab nobody looks at.
const BARE_POLL = /\bset(?:Timeout|Interval)\(.*\b(?:invalidate(?:All)?|poll)\(/;

export function checkBarePolls(path, text) {
	const p = norm(path);
	if (!/^src\/(?:lib|routes)\//.test(p) || /^src\/lib\/server\//.test(p)) return [];
	if (/\.(?:spec|server)\.ts$/.test(p) || p === 'src/lib/visible.ts') return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		BARE_POLL.test(line) && !isComment(line.trim()) && !allowed(lines, i, 'bare-poll')
			? [
					{
						path,
						line: i + 1,
						rule: 'bare-poll',
						message:
							'a timer that asks the server again; use everyVisible or laterVisible (visible.ts)'
					}
				]
			: []
	);
}

// own-lookup: the panel resolves names in one place (src/lib/server/platform/names.ts: a limit, a bounded
// number at a time, shared questions) and asks other servers through safeFetch (an allowlist, a
// body limit). A `dns.lookup` or a bare `fetch` of the server anywhere else has neither.
const OWN_DNS = /from\s+['"](?:node:)?dns(?:\/promises)?['"]/;

const OWN_FETCH = /(?<![\w.$])fetch\(\s*(?:['"`]https?:|new URL\()/;

const LOOKUP_HOMES = new Set([
	'src/lib/server/platform/names.ts',
	'src/lib/server/platform/safe-fetch.ts'
]);

export function checkOwnLookups(path, text) {
	const p = norm(path);
	if (!/^src\/(?:lib\/server\/|hooks\.server\.ts$|routes\/.*[.+]server\.ts$)/.test(p)) return [];
	if (LOOKUP_HOMES.has(p) || /\.spec\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		(OWN_DNS.test(line) || OWN_FETCH.test(line)) &&
		!isComment(line.trim()) &&
		!allowed(lines, i, 'own-lookup')
			? [
					{
						path,
						line: i + 1,
						rule: 'own-lookup',
						message:
							'a name resolved or a server asked on its own; use resolveName (names.ts) or safeFetch'
					}
				]
			: []
	);
}

// early-load: the libraries of what few servers ever do are loaded when first used, with
// `await import(...)`: imported at the top of a module they were in the panel's memory from its
// start on, for good. A type-only import loads nothing.
const LATE_LIBRARIES = ['acme-client', 'nodemailer', 'web-push'];

const EARLY_LOAD = new RegExp(
	`^\\s*import\\s+(?!type\\b)[^;]*from\\s+['"](?:${LATE_LIBRARIES.join('|')})['"]`
);

export function checkEarlyLoads(path, text) {
	const p = norm(path);
	if (!/^src\//.test(p) || /\.spec\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		EARLY_LOAD.test(line) && !allowed(lines, i, 'early-load')
			? [
					{
						path,
						line: i + 1,
						rule: 'early-load',
						message: 'a library few servers use is loaded with the panel; use await import(...)'
					}
				]
			: []
	);
}

// op-table: what a page imports is sent to the browser. The agent's op table (and the schema
// library with it) is the server's: a page takes types from it, never a value. One constant taken
// from there brought the whole table into three pages.
const OP_TABLE_IMPORT = /^\s*import\s+(?!type\b)[^;]*from\s+['"]#lib\/shared\/agent\/[^'"]*['"]/;

export function checkOpTable(path, text) {
	const p = norm(path);
	if (!/^src\//.test(p) || /\.spec\.ts$/.test(p)) return [];
	if (/^src\/lib\/(server|shared)\//.test(p) || /(\.server\.ts|\/\+server\.ts)$/.test(p)) return [];
	if (/^src\/(hooks\.server\.ts|routes\/api\/)/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		// `import { type A, type B }` loads nothing either
		OP_TABLE_IMPORT.test(line) &&
		!/^\s*import\s+\{(\s*type\s+\w+\s*,?)+\}/.test(line) &&
		!allowed(lines, i, 'op-table')
			? [
					{
						path,
						line: i + 1,
						rule: 'op-table',
						message:
							"a value from the agent's op table goes to the browser with the whole table; import only types, keep constants in a module of their own"
					}
				]
			: []
	);
}

// lost-doc: two doc comments in a row. Something was put between a comment and what it describes, and
// the first now stands over a stranger (before: 36 of them).
export function checkLostDocs(path, text) {
	if (!/\.(ts|js|mjs|svelte)$/.test(path)) return [];
	const out = [];
	for (const m of text.matchAll(/^[ \t]*\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*(?=\/\*\*)/gm))
		// types written in a comment describe nothing below them
		if (!/@(?:typedef|import)\b/.test(m[0]))
			out.push({
				path,
				line: text.slice(0, m.index).split('\n').length,
				rule: 'lost-doc',
				message: 'a doc comment over another one; move it to what it describes'
			});
	return out;
}

// notice-literal: what a notification or a channel's reason says is a message (say('id')), shown in
// the reader's language; a sentence written there stays in one language.
const NOTICE_MESSAGE = "hard-coded notification text; add a message and use say('id')";
const NOTICE_LITERAL = /\b(?:title|body|error):\s*(['"`])((?:(?!\1).)*)\1/g;

export function checkNoticeText(path, text) {
	const p = norm(path);
	if (!p.startsWith('src/lib/server/') || /\.spec\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	const found = (line) => ({ path, line, rule: 'notice-literal', message: NOTICE_MESSAGE });
	// the title a notification is given, one word of it too
	const titles = [
		...text.matchAll(/\b(?:fire|notify|resolve|resolveMissing)\((?:(?!\n\t*\}\)|;\n)[^])*/g)
	]
		.map((m) => ({ at: m[0].search(/\btitle:\s*['`]/), from: m.index }))
		.filter((m) => m.at >= 0)
		.map((m) => text.slice(0, m.from + m.at).split('\n').length)
		.filter((line) => !allowed(lines, line - 1, 'notice-literal'));
	if (!p.startsWith('src/lib/server/notify/')) return titles.map(found);
	const sentences = lines.flatMap((line, i) =>
		[...line.matchAll(NOTICE_LITERAL)]
			// two words in a row of fixed text: "HTTP ${status}" and codes pass
			.filter((m) => /\p{L}{2,} \p{L}{2,}/u.test(m[2].replace(/\$\{[^}]*\}/g, '#')))
			.filter(() => !isComment(line.trim()) && !allowed(lines, i, 'notice-literal'))
			.map(() => i + 1)
	);
	return [...new Set([...titles, ...sentences])].map(found);
}

// cookie-options: every cookie is written and removed through src/lib/server/auth/cookies.ts, where
// its Secure flag follows SESSION_SECURE. A call anywhere else names its own options or none, and
// SvelteKit then marks the cookie Secure: on a panel that runs on plain http the browser ignores the
// line, a removal too. A cookie the browser's own script writes cannot follow the setting at all.
export function checkCookies(path, text) {
	const p = norm(path);
	if (!p.startsWith('src/') || p === 'src/lib/server/auth/cookies.ts' || /\.spec\.ts$/.test(p))
		return [];
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, i) =>
		/\bcookies\.(?:set|delete)\(|\bdocument\.cookie\s*=/.test(line) &&
		!isComment(line.trim()) &&
		!allowed(lines, i, 'cookie-options')
			? [
					{
						path,
						line: i + 1,
						rule: 'cookie-options',
						message:
							'write and remove cookies with setCookie/setReadableCookie/dropCookie (auth/cookies.ts)'
					}
				]
			: []
	);
}

// strict-input: what a request brings to an API route (its query, its body) is read through a schema
// that refuses a field it does not know (§6); `z.object({…})` alone passes it over in silence.
export function checkLooseSchemas(path, text) {
	const p = norm(path);
	if (!/^src\/routes\/api\/.*\+server\.ts$/.test(p)) return [];
	const lines = text.split(/\r?\n/);
	const out = [];
	for (const m of text.matchAll(/\bz\s*\.object\(/g)) {
		const end = closing(text, m.index + m[0].length - 1);
		if (end > 0 && /^\s*\.strict\(\)/.test(text.slice(end))) continue;
		const i = text.slice(0, m.index).split('\n').length - 1;
		if (isComment(lines[i].trim()) || allowed(lines, i, 'strict-input')) continue;
		out.push({
			path,
			line: i + 1,
			rule: 'strict-input',
			message: 'a schema for what a request brings ends in .strict(): unknown fields are refused'
		});
	}
	return out;
}

// error-message: `errMessage` (src/lib/shared/error-message.ts) gives the words of an error; the same
// expression stood written out in ninety places.
export function checkErrorMessage(path, text) {
	if (norm(path) === 'src/lib/shared/error-message.ts') return [];
	return [
		...text.matchAll(/\b(\w+)\s+instanceof\s+Error\s*\?\s*\1\.message\s*:\s*String\(\1\)/g)
	].map((m) => ({
		path,
		line: text.slice(0, m.index).split('\n').length,
		rule: 'error-message',
		message: 'use errMessage() from src/lib/shared/error-message.ts'
	}));
}

// signed-in: who sent a request comes from signedIn(), which answers 401 when nobody did;
// db-cast: a function called inside a transaction takes DbOrTx. A transaction called a Db has no
// `$client`, and the cast hid that from the compiler.
const HABITS = [
	['signed-in', /\blocals\.user!/g, 'use signedIn(event) from src/lib/server/auth/signed-in.ts'],
	['db-cast', /\bas unknown as Db\b/g, 'let the called function take DbOrTx (src/lib/server/db)']
];

export function checkHabits(path, text) {
	if (!/^src\/.*\.ts$/.test(norm(path)) || TEST_FILE.test(path)) return [];
	return HABITS.flatMap(([rule, re, message]) =>
		[...text.matchAll(re)].map((m) => ({
			path,
			line: text.slice(0, m.index).split('\n').length,
			rule,
			message
		}))
	);
}

// report-tag: a comment says what went wrong and why the code is so; the report that found it is not
// in the repository, and a reader could not open it.
const REPORT_TAG = /(?:\/\/|\*|<!--|#).*?\b(?:(?:audit|review) (?:of )?20\d\d-\d\d|user report\b)/;

export function checkReportTags(path, text) {
	return text.split(/\r?\n/).flatMap((line, i) =>
		REPORT_TAG.test(line)
			? [
					{
						path,
						line: i + 1,
						rule: 'report-tag',
						message: 'names a report nobody can open; keep the reason, drop the tag'
					}
				]
			: []
	);
}

// hand-sleep: a wait is `sleep` of node:timers/promises. Written by hand nobody could tell whether a
// missing unref() was meant; there it says `{ ref: false }`.
const HAND_SLEEP = /new Promise(?:<[^>]*>)?\(\(?(\w+)\)? =>\s*(?:void )?setTimeout\(\1,/g;

export function checkHandSleep(path, text) {
	if (!/^(?:src\/lib\/server|agent\/src)\/.*\.ts$/.test(norm(path)) || TEST_FILE.test(path))
		return [];
	return [...text.matchAll(HAND_SLEEP)].map((m) => ({
		path,
		line: text.slice(0, m.index).split('\n').length,
		rule: 'hand-sleep',
		message: "use `setTimeout as sleep` from 'node:timers/promises'"
	}));
}
