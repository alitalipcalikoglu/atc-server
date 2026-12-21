/**
 * What a step that takes something back does, as data: a restore cut short by the panel's end is
 * taken back at the next start from these. A step that cannot be written as data (the old
 * containers of a stack, with volumes set aside; an app started on its old release) is only named,
 * and the admin is told to look at it.
 */
export type UndoStep =
	| { op: 'rename'; from: string; to: string }
	| { op: 'remove'; path: string }
	| {
			op: 'row';
			table: 'site' | 'app' | 'database';
			id: string;
			before: Record<string, unknown> | null;
	  }
	| { op: 'caddy' }
	/** The records and settings of a part of the panel as they were (`tables` in the part's order). */
	| {
			op: 'panel';
			part: string;
			tables: Record<string, unknown>[][];
			settings: Record<string, unknown>[];
	  }
	/** A record the restore added. */
	| { op: 'delete'; table: 'stack' | 'storeInstall' | 'storeTemplate'; key: string }
	/** A database's container made again from its record (after the record is the old one). */
	| { op: 'db-provision'; id: string }
	/** A container the restore made, with the volume made for it. */
	| { op: 'container-remove'; name: string; volume?: string }
	/** The containers of a stack the restore started. */
	| { op: 'compose-down'; project: string; dir: string }
	/** The processes of an app the restore started. */
	| { op: 'pm2-remove'; app: string }
	| { op: 'note' };
/** `done`: already taken back; a second try after a cut first one leaves it alone. */
export type JournalStep = UndoStep & { label: string; done?: boolean };
/** Where the steps are kept while the work runs; `saved` resolves once they are on the disk. */
export type UndoJournal = { save: (steps: JournalStep[]) => void; saved: () => Promise<void> };

/** A step to take back with what it does written as data, for the journal. */
export type DataStep = { run: () => unknown; step: UndoStep };

/** Steps that take back what was done so far; run in reverse when a later step fails. */
export class Undo {
	private steps: { label: string; run: () => unknown; step: UndoStep }[] = [];

	constructor(private journal: UndoJournal | null = null) {}

	add(label: string, run: (() => unknown) | DataStep, step?: UndoStep): void {
		const s =
			typeof run === 'function'
				? { label, run, step: step ?? ({ op: 'note' } as const) }
				: { label, ...run };
		this.steps.push(s);
		this.journal?.save(this.steps.map((x) => ({ label: x.label, ...x.step })));
	}

	/** Resolves once the steps added so far are on the disk: before a change they would take back. */
	saved(): Promise<void> {
		return this.journal?.saved() ?? Promise.resolve();
	}

	/**
	 * Every step is tried, whatever happens to the others; what failed and why. Each step taken back
	 * is written down as done before the next one runs: a panel that ends in the middle of this does
	 * not take it back a second time at its next start (a folder removed again after the old one
	 * came back in its place). When that cannot be written the rest wait: they may depend on the
	 * step whose end is not on the disk, and the journal takes them back at the next start.
	 */
	async rollback(emit: (line: string) => void): Promise<string[]> {
		const failed: string[] = [];
		const all = this.steps.splice(0);
		const done = new Set<number>();
		const write = async () => {
			if (!this.journal) return;
			this.journal.save(
				all.map((x, i) => ({ label: x.label, ...x.step, ...(done.has(i) ? { done: true } : {}) }))
			);
			await this.journal.saved();
		};
		for (let i = all.length - 1; i >= 0; i--) {
			const step = all[i];
			emit(`-- undo: ${step.label}`);
			try {
				await step.run();
			} catch (e) {
				const line = `${step.label}: ${e instanceof Error ? e.message : String(e)}`;
				emit(`!! ${line}`);
				failed.push(line);
				continue;
			}
			done.add(i);
			const unwritten = await write().then(
				() => null,
				(e: unknown) => (e instanceof Error ? e.message : String(e))
			);
			if (unwritten !== null) {
				emit(`!! journal: ${unwritten}`);
				for (let j = i - 1; j >= 0; j--)
					failed.push(`${all[j].label}: waits, the journal could not be written (${unwritten})`);
				break;
			}
		}
		return failed;
	}
}
