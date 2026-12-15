// Case-insensitive substring match used by the list search boxes: an empty query matches everything,
// otherwise at least one of the fields must contain the query.
export function matchesQuery(
	query: string,
	...fields: (string | number | null | undefined)[]
): boolean {
	const q = query.trim().toLowerCase();
	if (q === '') return true;
	return fields.some((f) => f !== null && f !== undefined && String(f).toLowerCase().includes(q));
}
