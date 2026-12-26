export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'muted';

/** How full a disk may be before it is said: a warning, then a danger. */
export const diskTone = (usedPercent: number): 'ok' | 'warn' | 'err' =>
	usedPercent >= 90 ? 'err' : usedPercent >= 80 ? 'warn' : 'ok';
