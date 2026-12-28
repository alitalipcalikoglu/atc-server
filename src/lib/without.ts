// A record without some of its fields, typed as such.

export function without<T extends object, K extends keyof T>(row: T, ...keys: K[]): Omit<T, K> {
	const out = { ...row };
	for (const k of keys) delete out[k];
	return out;
}
