// Why a deploy (or any job with build output) failed, in words a person can act on. Reads the log
// the way someone would: the first known cause wins, ordered from the most to the least specific.
// General rules only; the raw log stays below the explanation.

export type Diagnosis =
	| { code: 'env_missing'; name: string }
	| { code: 'node_version'; want: string | null }
	| { code: 'lockfile' }
	| { code: 'memory' }
	| { code: 'disk' }
	| { code: 'disk_limit' }
	| { code: 'networks' }
	| { code: 'port_busy'; port: string }
	| { code: 'not_listening' }
	| { code: 'module_missing'; name: string }
	| { code: 'git_access' };

const ENV_NAME = '([A-Z][A-Z0-9_]{1,63})';
const RULES: ((log: string) => Diagnosis | null)[] = [
	(log) => {
		const m =
			new RegExp(`Environment variable not found: ${ENV_NAME}`).exec(log) ??
			new RegExp(
				`[Mm]issing (?:required )?(?:environment|env)(?:ironment)? (?:variable|var)s?[:\\s]+["'\`]?${ENV_NAME}`
			).exec(log) ??
			new RegExp(
				`(?:process\\.env\\.)?\\b${ENV_NAME}\\b["'\`]? (?:is not set|is not defined|is required|must be set|is undefined|is missing)`
			).exec(log);
		return m ? { code: 'env_missing', name: m[1] } : null;
	},
	(log) => {
		if (
			!/EBADENGINE|Unsupported engine|engine "node" is incompatible|requires Node(\.js)?\b/.test(
				log
			)
		)
			return null;
		const want =
			/required: \{ ?node: '([^']+)'/.exec(log)?.[1] ??
			/Expected version "([^"]+)"/.exec(log)?.[1] ??
			/requires Node(?:\.js)? (?:version )?([<>=^~]*\s*v?\d[\w.]*(?:\s*(?:\|\||-)\s*v?\d[\w.]*)*)/.exec(
				log
			)?.[1] ??
			null;
		return { code: 'node_version', want: want?.trim() ?? null };
	},
	(log) =>
		/can only install packages when your package\.json and package-lock\.json|ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_LOCKFILE|lockfile needs to be updated|YN0028|Invalid package-lock/i.test(
			log
		)
			? { code: 'lockfile' }
			: null,
	// the app's own limit (kernel quota), not the server's disk
	(log) => (/EDQUOT|Disk quota exceeded/i.test(log) ? { code: 'disk_limit' } : null),
	(log) => (/ENOSPC|No space left on device/.test(log) ? { code: 'disk' } : null),
	(log) =>
		/JavaScript heap out of memory|ENOMEM|Allocation failed|exit 137\b|SIGKILL|^Killed$/m.test(log)
			? { code: 'memory' }
			: null,
	(log) =>
		/address pools have been fully subnetted|non-overlapping IPv4 address pool/.test(log)
			? { code: 'networks' }
			: null,
	(log) => {
		const m = /EADDRINUSE[^\n]*?:(\d{2,5})/.exec(log);
		return m ? { code: 'port_busy', port: m[1] } : null;
	},
	(log) =>
		/Permission denied \(publickey\)|[Rr]epository not found|could not read Username|Authentication failed for/.test(
			log
		)
			? { code: 'git_access' }
			: null,
	(log) => {
		const m = /Cannot find (?:module|package) '([^']+)'/.exec(log);
		return m ? { code: 'module_missing', name: m[1] } : null;
	},
	(log) => (/health check failed \(status none/.test(log) ? { code: 'not_listening' } : null)
];

/** The cause of a failed run, or null when the log names none the rules know. */
export function diagnose(log: string, error: string | null = null): Diagnosis | null {
	const text = error ? `${log}\n${error}` : log;
	for (const rule of RULES) {
		const d = rule(text);
		if (d) return d;
	}
	return null;
}

/** What a host that did not answer for a moment leaves in a build's output. */
const NETWORK =
	/ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ENETUNREACH|socket hang up|fetch failed|network (?:error|timeout)|\b50[0234]\b[^\n]{0,40}(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out)/i;
/** What the code itself is wrong about: the same at every try. */
const IN_THE_CODE =
	/error TS\d+|Type error:|SyntaxError|ReferenceError|TypeError:|ERR_MODULE_NOT_FOUND|Module not found|Can't resolve '|Could not resolve "|Failed to compile|is not exported (?:by|from)|Unexpected token/;

/**
 * Whether a build that failed with this output would fail the same way at the next try: an error
 * in the code or a cause the rules above know (a missing variable or module, the lock file, no
 * memory, no room). A build is tried again for hosts that did not answer; a type error ran the
 * whole build three times and showed up three times later. Output that names
 * a network trouble is tried again whatever else it says, and so is output that says nothing known.
 */
export function failsAgain(output: string): boolean {
	if (NETWORK.test(output)) return false;
	return IN_THE_CODE.test(output) || diagnose(output) !== null;
}
