import pino from 'pino';

// stdout only: systemd/journald collects it.
export const log = pino({ level: process.env.LOG_LEVEL ?? 'info', base: { svc: 'atc-agent' } });
