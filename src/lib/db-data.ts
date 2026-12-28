// What the data view of a database shows and sends: the same shapes for a table, a collection and the
// keys of a key/value store, so that one table and one window draw them all.

/** Rows on one page of the data view. */
export const ROWS_PAGE = 50;
/** Rows of a query's answer that are shown. */
export const QUERY_ROWS = 500;
/** Rows are counted up to here: counting a table of millions takes as long as reading it. */
export const COUNT_MAX = 100_000;
/** Characters of a value in the table; the window of the row has all of it. */
export const CELL_CHARS = 200;
/** Characters of a query. */
export const QUERY_CHARS = 100_000;

/** Null is the database's own "no value", not an empty text. */
export type Cell = string | null;

/** A table, a view, a collection, or one numbered database of a key/value store. */
export type DataObject = {
	/** What the address of the page and the requests name it by. */
	id: string;
	name: string;
	kind: 'table' | 'view' | 'collection' | 'keyspace';
	/** The server's own estimate; null: it has none yet. */
	rows: number | null;
	size: number | null;
};
export type DataColumn = {
	name: string;
	type: string;
	nullable: boolean;
	default: string | null;
	/** Part of the primary key. */
	key: boolean;
	/** The server fills it; it cannot be written. */
	generated: boolean;
};
export type DataIndex = { name: string; definition: string; unique: boolean };
export type Structure = { columns: DataColumn[]; indexes: DataIndex[] };

export const FILTER_OPS = ['contains', 'eq', 'null', 'notnull'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export type RowsQuery = {
	page: number;
	/** Where a store without pages goes on (`RowsPage.next`). */
	cursor?: string;
	sort?: { column: string; order: 'asc' | 'desc' };
	filter?: { column: string; op: FilterOp; value: string };
	/** The filter of a store without columns: a query document or a pattern of keys. */
	match?: string;
};
export type DataRow = {
	cells: Cell[];
	/** Names the row in a request; null: it cannot be named, so it is only read. */
	key: string | null;
};
export type RowsPage = {
	columns: string[];
	rows: DataRow[];
	/** Rows there are with this filter, at most `COUNT_MAX + 1`; null: not counted. */
	total: number | null;
	/** Where the next page starts, for a store without pages. */
	next: string | null;
};
/** One value in the window of a row. */
export type DataField = {
	name: string;
	type: string;
	value: Cell;
	nullable: boolean;
	/** Why it can only be read is said by the window; false: it can only be read. */
	editable: boolean;
	/** Only the first of its items are read. */
	first?: { shown: number; total: number };
};
export type QueryResult = {
	columns: string[];
	rows: Cell[][];
	/** There was more than is shown. */
	cut: boolean;
	/** Rows a change touched; null: the statement says nothing of it. */
	changed: number | null;
	ms: number;
};
/** What a value typed into the window becomes: absent fields stay as they are. */
export type Values = Record<string, Cell>;

export const EXPORT_FORMATS = ['csv', 'json'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
