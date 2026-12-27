// Who has an account, who is an administrator and how they sign in are changed one at a time. Each
// change that takes something away first looks whether somebody is left who can sign in; two such
// looks side by side each counted on the administrator the other one was about to remove.
import { oneAtATime } from '../one-at-a-time.ts';

/** Not from inside itself: the inner one would wait for the outer one for ever. */
export const inAccountsTurn = <T>(work: () => Promise<T>): Promise<T> =>
	oneAtATime('accounts', work);
