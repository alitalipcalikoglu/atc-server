/** The words of an error as they are, for logs and the audit log; whatever was thrown. */
export const errMessage = (err: unknown): string =>
	err instanceof Error ? err.message : String(err);
