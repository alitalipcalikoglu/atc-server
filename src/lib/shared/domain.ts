// What a domain name looks like, for the panel and the agent alike. Names with letters outside
// ASCII are kept in their ASCII form (`xn--…`, as DNS and certificates carry them); an ending may
// be such a form too (`.xn--p1ai` is `.рф`), which a pattern of letters alone refused.

/** The last part of a name: letters, or the ASCII form of an international ending. */
const ENDING = '(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})';

/** A served name, with `*.` in front for a wildcard. */
export const DOMAIN = new RegExp(`^(?!-)(\\*\\.)?([a-z0-9-]{1,63}\\.)+${ENDING}$`);

/** A whole host name without wildcard, every part beginning and ending with a letter or digit. */
export const HOST_NAME = new RegExp(
	`^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+${ENDING}$`
);
