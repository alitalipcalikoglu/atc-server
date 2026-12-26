/** Single quotes for the shell: everything literal, a quote closed, escaped and reopened. */
export const shellQuote = (v: string): string => `'${v.replace(/'/g, `'\\''`)}'`;
