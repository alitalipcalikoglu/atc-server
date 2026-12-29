// The text of a TXT record. Providers give and take it plain, or quoted in pieces as a zone file does.

/** The longest piece (RFC 1035). */
const PIECE = 255;

/** A text as a zone file writes it: quoted pieces of 255 bytes. */
export function quotedTxt(text: string): string {
	const bytes = Buffer.from(text, 'utf8');
	const pieces: string[] = [];
	for (let at = 0; at === 0 || at < bytes.length; at += PIECE)
		pieces.push(
			`"${[...bytes.subarray(at, at + PIECE)]
				.map((b) => {
					if (b === 0x22 || b === 0x5c) return `\\${String.fromCharCode(b)}`;
					return b < 0x20 || b > 0x7e ? `\\${String(b).padStart(3, '0')}` : String.fromCharCode(b);
				})
				.join('')}"`
		);
	return pieces.join(' ');
}
/** What a record says as one text; one that is not quoted is taken as it stands. */
export function plainTxt(value: string): string {
	const text = value.trim();
	if (!/^("(\\.|[^"\\])*"\s*)+$/s.test(text)) return text;
	const pieces = text.match(/"(?:\\.|[^"\\])*"/gs) ?? [];
	const bytes = pieces.flatMap((p) =>
		[...p.slice(1, -1).matchAll(/\\(\d{3})|\\(.)|([^\\]+)/gs)].flatMap(([, code, sign, plain]) =>
			code ? [Number(code)] : [...Buffer.from(sign ?? plain, 'utf8')]
		)
	);
	return Buffer.from(bytes).toString('utf8');
}
