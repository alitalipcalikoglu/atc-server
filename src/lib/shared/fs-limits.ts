// Limits of a file listing that the pages show as well. Apart from the op table: a page that
// imports a value from there gets the whole table sent to the browser (audit 2026-12-23).

/**
 * Most entries a listing keeps in memory to put them in order. A bigger directory is read as a
 * stream (`opendir`) and paged in the order it is stored on disk: memory stays at one page, however
 * many entries it has; the panel says the listing is not sorted.
 */
export const FS_SORT_MAX = 20_000;
