/**
 * Stand-in for the generated `Path` type in `resolve(localizeHref(x) as ResolvablePath)`. `Path` is
 * the union of every route pathname; past a size TypeScript cannot match that union against
 * `resolve()`'s tuple overloads and the call stops compiling. The value is a plain string at
 * runtime, so one valid literal is enough to select the single-argument overload.
 */
export type ResolvablePath = '/theme';
