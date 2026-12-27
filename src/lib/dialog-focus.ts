// Where the focus goes when a window opens. The first thing in every window is its size switch, and
// that is what got it: who types had to tab past three letters to the first field each time.

const FIELD = [
	'input:not([type="hidden"]):not([type="file"]):not([disabled]):not([readonly])',
	'textarea:not([disabled]):not([readonly])',
	'[data-slot="select-trigger"]:not([disabled])'
].join(',');

/**
 * For `onOpenAutoFocus`: the first field, or the window itself when there is none. By touch always
 * the window: a field would open the keyboard over what is to be read first.
 */
export function focusFirstField(
	event: Pick<Event, 'preventDefault'>,
	content: HTMLElement | null,
	touch = matchMedia('(pointer: coarse)').matches
): void {
	if (!content) return;
	event.preventDefault();
	// a field that asked for it (`autofocus`) has it already
	if (content !== document.activeElement && content.contains(document.activeElement)) return;
	const field = touch ? null : content.querySelector<HTMLElement>(FIELD);
	(field ?? content).focus({ preventScroll: true });
}
