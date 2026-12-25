import pino from 'pino';
import { REDACT_PATHS } from '#lib/shared/log-redact.js';
import { config } from './config.js';

export const log = pino({
	level: config.LOG_LEVEL,
	base: { app: 'atc-server' },
	redact: { paths: REDACT_PATHS, censor: '[redacted]' }
});
