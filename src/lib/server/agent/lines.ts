/** The `log` lines and the progress of an agent operation as lines of a job. */
export const toLines = (emit: (line: string) => void) => (event: string, data: unknown) => {
	if (event === 'log') emit(String((data as { line?: string }).line ?? ''));
	else if (event === 'progress') emit(`download ${(data as { pct: number }).pct}%`);
};
