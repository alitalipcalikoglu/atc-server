// A text field of the browser and the editor know one line end only, `\n`.

/** `text` with the line ends `before` had, when all of those were the ones of Windows. */
export const withLineEnds = (text: string, before: string | null): string =>
	before && /\r\n/.test(before) && !/(?:^|[^\r])\n/.test(before)
		? text.replace(/\r?\n/g, '\r\n')
		: text;

/** The text as an editor holds it. */
export const plainLineEnds = (text: string): string => text.replace(/\r\n?/g, '\n');
