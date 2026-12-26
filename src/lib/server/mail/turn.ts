// What changes the mail server, its records or its files does so one after another: an edit, a
// set-up with its taking back, the writing of the files at a start, the forgetting after a removal.
import { oneAtATime } from '#lib/server/one-at-a-time.js';

/** Never wait for a job of the mail server inside a turn: the job takes a turn of its own. */
export const inMailTurn = oneAtATime();
