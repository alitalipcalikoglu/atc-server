/**
 * What a step that takes something back does, as data: a restore cut short by the panel's end is
 * taken back at the next start from these. A step that cannot be written as data (containers, a
 * database to provision again) is only named, and the admin is told to look at it.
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
	| { op: 'note' };
export type JournalStep = UndoStep & { label: string };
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

	/** Every step is tried, whatever happens to the others; what failed and why. */
	async rollback(emit: (line: string) => void): Promise<string[]> {
		const failed: string[] = [];
		for (const step of this.steps.splice(0).reverse()) {
			emit(`-- undo: ${step.label}`);
			try {
				await step.run();
			} catch (e) {
				const line = `${step.label}: ${e instanceof Error ? e.message : String(e)}`;
				emit(`!! ${line}`);
				failed.push(line);
			}
		}
		return failed;
	}
}
