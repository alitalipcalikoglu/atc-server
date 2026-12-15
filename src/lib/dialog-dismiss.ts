// Dialogs, sheets and confirms close on Escape or on a *double* click outside: a single stray
// click beside a modal keeps it open (a form in progress is not lost), a second click within
// DOUBLE_CLICK_MS lets bits-ui dismiss it as usual. The handler is pure so it can be unit-tested.

export const DOUBLE_CLICK_MS = 400;

export function outsideDoubleClick(now: () => number = () => Date.now()) {
	let last = Number.NEGATIVE_INFINITY;
	return (event: { preventDefault(): void }) => {
		const t = now();
		if (t - last <= DOUBLE_CLICK_MS) {
			last = Number.NEGATIVE_INFINITY;
			return; // second click of a pair: let the layer close
		}
		last = t;
		event.preventDefault();
	};
}
