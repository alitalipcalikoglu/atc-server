// What a volume holds, as far as somebody looked, and whether that alone keeps it: the agent asks
// before it removes one, the panel before it offers that.

export type Holds = 'database' | 'unknown' | null;

/** One nobody gave a name says nothing of itself: any store in it stays. Of the others, the unread. */
export const staysBehind = (name: string, holds: Holds): boolean =>
	holds === 'unknown' || (holds === 'database' && /^[0-9a-f]{64}$/.test(name));
