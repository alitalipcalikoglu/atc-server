// Support dates from the distro-info-data package, which the security updates keep current.
/** distro-info's CSV → the support dates of one release; unknown releases have none. */
export function parseSupportDates(
	csv: string,
	series: string
): { supportEnd: string | null; extendedSupportEnd: string | null } {
	const [head, ...rows] = csv.split('\n').map((l) => l.trim().split(','));
	const row = series ? rows.find((r) => r[head?.indexOf('series') ?? -1] === series) : undefined;
	const date = (column: string): string | null => {
		const value = row?.[head?.indexOf(column) ?? -1];
		return value && /^\d{4}-\d\d-\d\d$/.test(value) ? value : null;
	};
	return {
		supportEnd: date('eol-server') ?? date('eol-lts') ?? date('eol'),
		extendedSupportEnd: date('eol-esm')
	};
}
