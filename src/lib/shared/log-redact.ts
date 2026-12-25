/**
 * Fields that hold a secret wherever they turn up in a logged object, for the panel's log and the
 * agent's. The call sites keep secrets out of their lines; this is the net under them.
 */
export const REDACT_PATHS = [
	'password',
	'token',
	'secret',
	'authorization',
	'cookie',
	'botToken'
].flatMap((k) => [k, `*.${k}`, `*.*.${k}`]);
