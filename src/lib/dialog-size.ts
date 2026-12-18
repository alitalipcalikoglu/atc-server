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
/** The whole screen below `sm` (the frame); its body starts at the top, clear of the phone's bars. */
export const DIALOG_PHONE_FULL_CLASS =
	'max-sm:top-[calc(var(--app-h,100dvh)/2)] max-sm:h-[var(--app-h,100dvh)] max-sm:max-h-[var(--app-h,100dvh)] max-sm:max-w-full max-sm:rounded-none';
export const DIALOG_PHONE_FULL_BODY_CLASS =
	'max-sm:h-full max-sm:content-start max-sm:p-4 max-sm:pt-[calc(1.5rem+env(safe-area-inset-top))] max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))]';
/** Log pane height that follows the dialog size. */
export const DIALOG_LOG_CLASS = 'h-56 group-data-[size=md]:h-[55vh] group-data-[size=lg]:h-[66vh]';
