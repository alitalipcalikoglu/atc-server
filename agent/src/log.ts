import pino from 'pino';

// stdout only: systemd/journald collects it.
/**
 * Fields that hold a secret wherever they turn up in a logged object. The call sites keep secrets
 * out of their lines; this is the net under them (review: there was none).
 */
export const REDACT_PATHS = [
	'password',
	'token',
	'secret',
	'authorization',
	'cookie',
	'botToken'
].flatMap((k) => [k, `*.${k}`, `*.*.${k}`]);

export const log = pino({
	level: process.env.LOG_LEVEL ?? 'info',
	base: { svc: 'atc-agent' },
	redact: { paths: REDACT_PATHS, censor: '[redacted]' }
});
