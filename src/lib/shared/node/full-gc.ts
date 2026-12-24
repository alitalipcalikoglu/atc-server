// For tests that measure memory: a full collection first, so that a reading shows what is kept and
// not what is not freed yet. How much garbage waits at a given moment depends on how busy the
// machine is, and a test that reads the heap without this fails on a loaded one.
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

/** Collects everything nothing refers to, now. */
export const fullGc = (): void => gc();

/** Bytes of the heap that are in use after a full collection. */
export const liveHeap = (): number => (gc(), process.memoryUsage().heapUsed);
