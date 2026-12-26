// Archives by their name: the page offers to open exactly what the agent opens.
export type ArchiveKind = 'zip' | 'tar';

const TAR = /\.(tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar\.zst)$/i;

/** Null: not an archive that can be opened here. */
export const archiveKind = (name: string): ArchiveKind | null =>
	/\.zip$/i.test(name) ? 'zip' : TAR.test(name) ? 'tar' : null;

/** File name without its archive extension ("a.tar.gz" -> "a"). */
export const archiveBase = (name: string): string =>
	name.replace(/\.zip$/i, '').replace(TAR, '') || name;
