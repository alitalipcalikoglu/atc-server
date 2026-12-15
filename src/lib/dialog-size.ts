// Three preset sizes for dialogs that show a log: the compact default, and two larger ones for
// reading. The content class widens the dialog; the log class gives the log pane its height.
export const DIALOG_SIZES = ['sm', 'md', 'lg'] as const;
export type DialogSize = (typeof DIALOG_SIZES)[number];
export const DIALOG_SIZE_CLASSES: Record<DialogSize, { content: string; log: string }> = {
	sm: { content: '', log: 'h-56' },
	md: { content: 'sm:max-w-3xl', log: 'h-[60vh] min-h-64' },
	lg: { content: 'sm:max-w-[min(96vw,90rem)]', log: 'h-[78vh] min-h-64' }
};
