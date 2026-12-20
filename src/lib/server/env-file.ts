// Many projects expect a `.env` next to their package.json (`node --env-file=.env`, dotenv, Vite). The
// file is git-ignored, so a fresh release never has it: the panel writes one from the app's variables.
// A `.env` the release brings itself is never touched. It runs as a job step, as the app user; the
// values travel in the step's environment, not on its command line.

export const ENV_FILE_STEP = 'env-file';
/** Comma-separated names of the variables to write. */
export const ENV_KEYS_VAR = 'ATC_ENV_KEYS';

// A backslash means something in double quotes: for a value with one they are the last choice.
export const ENV_FILE_SCRIPT = `
const fs = require('fs'), head = '# written by ATC Server from the app settings';
let own = true;
try { own = fs.lstatSync('.env').isFile() && fs.readFileSync('.env', 'utf8').startsWith(head); }
catch (e) { if (e.code !== 'ENOENT') throw e; }
if (!own) { console.log('.env of the release kept'); process.exit(0); }
const keys = (process.env.${ENV_KEYS_VAR} || '').split(',').filter(Boolean);
const quote = (v) => { const q = (v.includes('\\\\') ? ["'", '\`', '"'] : ["'", '"', '\`']).find((c) => !v.includes(c)); return q ? q + v + q : v; };
fs.writeFileSync('.env', [head, ...keys.map((k) => k + '=' + quote(process.env[k] || ''))].join('\\n') + '\\n', { mode: 0o600 });
console.log('.env written, variables: ' + keys.length);
`.trim();

export const envFileStep = (nodeBin: string, cwd: string) => ({
	name: ENV_FILE_STEP,
	cmd: nodeBin,
	args: ['-e', ENV_FILE_SCRIPT],
	cwd,
	timeoutMs: 30_000,
	okCodes: [0]
});
