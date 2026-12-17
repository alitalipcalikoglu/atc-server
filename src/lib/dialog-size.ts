// Three preset sizes every dialog can switch between from its title bar: the compact default and
// two larger ones for reading a log. The content class widens the dialog; panes inside it grow
// through the `group-data-[size=…]` variants (see LogView callers).
export const DIALOG_SIZES = ['sm', 'md', 'lg'] as const;
export type DialogSize = (typeof DIALOG_SIZES)[number];
export const DIALOG_SIZE_CLASSES: Record<DialogSize, string> = {
	sm: '',
	md: 'sm:max-w-3xl',
	lg: 'sm:max-w-[min(96vw,90rem)]'
};
/** The whole screen below `sm`, from the top, with room for the phone's own bars. */
export const DIALOG_PHONE_FULL_CLASS =
	'max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-full max-sm:content-start max-sm:rounded-none max-sm:p-4 max-sm:pt-6';
/** Log pane height that follows the dialog size. */
export const DIALOG_LOG_CLASS = 'h-56 group-data-[size=md]:h-[55vh] group-data-[size=lg]:h-[66vh]';
