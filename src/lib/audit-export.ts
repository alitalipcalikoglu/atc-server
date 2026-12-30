// Where the lines of the audit log go besides the panel's own database (Settings › Audit log).
export const AUDIT_EXPORT_KINDS = ['syslog', 'https'] as const;
export type AuditExportKind = (typeof AUDIT_EXPORT_KINDS)[number];
/** Syslog over TLS (RFC 5425). */
export const SYSLOG_TLS_PORT = 6514;

export type AuditExportView = {
	kind: AuditExportKind;
	url: string;
	host: string;
	port: number;
	tls: boolean;
	allowPrivate: boolean;
	hasToken: boolean;
	ca: string;
	/** When the last lines went out; null: none yet. */
	at: string | null;
	/** Why the lines wait; null: none do. */
	error: string | null;
	waiting: number;
	/** Lines the full log let go before they could be sent. */
	lost: number;
};
