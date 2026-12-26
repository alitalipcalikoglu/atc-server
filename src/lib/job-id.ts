/**
 * The job an action started; null when it answered without one. Written by hand where it was needed,
 * a missing id became the job "undefined" (quality review 2026-12-26).
 */
export const jobIdOf = (data: Record<string, unknown> | undefined): string | null =>
	typeof data?.jobId === 'string' && data.jobId !== '' ? data.jobId : null;
