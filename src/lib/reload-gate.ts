// How often the live stream may have a page load its data again. There was no lower bound: an
// app that crashed and came up every second had every open page load its data every second, for
// as long as it went on (audit 2026-12-23). Each scope keeps a gap after a reload; a reload that
// comes as soon as the gap allows doubles it, a quiet time puts it back.

export const MIN_GAP_MS = 3000;
export const MAX_GAP_MS = 30_000;
/** A reload this close to the end of the gap was one that waited for it. */
const SLACK_MS = 500;

export type ReloadGate = {
	/** How long `scope` still has to wait at `now`; 0 when it may load. */
	wait(scope: string, now: number): number;
	/** `scope` was loaded at `now`. */
	done(scope: string, now: number): void;
	/** The gap `scope` keeps after its last reload (tests). */
	gap(scope: string): number;
};

export function createReloadGate(): ReloadGate {
	const last = new Map<string, { at: number; gap: number }>();
	return {
		wait(scope, now) {
			const l = last.get(scope);
			return l ? Math.max(0, l.at + l.gap - now) : 0;
		},
		done(scope, now) {
			const l = last.get(scope);
			let gap = MIN_GAP_MS;
			if (l) {
				const since = now - l.at;
				if (since <= l.gap + SLACK_MS) gap = Math.min(l.gap * 2, MAX_GAP_MS);
				else if (since < l.gap * 2) gap = l.gap;
			}
			last.set(scope, { at: now, gap });
		},
		gap: (scope) => last.get(scope)?.gap ?? MIN_GAP_MS
	};
}
