import pino from 'pino';
import { REDACT_PATHS } from '../../src/lib/shared/log-redact.ts';

// stdout only: systemd/journald collects it.
export const log = pino({
	level: process.env.LOG_LEVEL ?? 'info',
	base: { svc: 'atc-agent' },
	redact: { paths: REDACT_PATHS, censor: '[redacted]' }
});
