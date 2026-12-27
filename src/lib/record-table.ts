import type { Component, Snippet } from 'svelte';

/** Screen width below which a column is left out. */
export type HideBelow = 'sm' | 'md' | 'lg' | '2xl';

/** What a table without records shows. */
export interface EmptyInfo {
	title: string;
	description?: string;
	icon?: Component<{ class?: string }>;
	action?: Snippet;
}

/** One column of `RecordTable`. The header and the cells take their layout from the same entry. */
export interface RecordColumn<T> {
	label: string;
	/** The cell as markup; `text` is enough when it is a plain value. */
	cell?: Snippet<[T]>;
	text?: (row: T) => string | number | null | undefined;
	/** The column that names the record: takes the free width and stacks its lines. */
	main?: boolean;
	hideBelow?: HideBelow;
	right?: boolean;
	mono?: boolean;
	/** The text stands for a value that is not there (NULL). */
	absent?: (row: T) => boolean;
	muted?: boolean;
	/** Long values break into lines instead of widening the table. */
	wrap?: boolean;
	/** A cell of several lines (an address, a date): keeps a readable width beside a `main` column. */
	wide?: boolean;
	/** One line of limited width ending in "…"; pair it with `title`. */
	truncate?: boolean;
	title?: (row: T) => string;
	/** A sortable header; `href` carries the next sort state. */
	sort?: { active: boolean; order: 'asc' | 'desc'; href: string };
	/** Replaces the header text, e.g. with a "select all" box; `label` stays its name. */
	head?: Snippet;
}
