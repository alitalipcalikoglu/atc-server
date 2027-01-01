/**
 * How full a disk is for the programs on it, as `df` says it: what root alone may still use (ext4
 * keeps 5 % back) is no free room. Before: a disk no app could write to any more was "95 % full".
 */
export function diskPercent(d: { usedBytes: number; availableBytes: number }): number {
	const room = d.usedBytes + d.availableBytes;
	return room > 0 ? (d.usedBytes / room) * 100 : 0;
}
