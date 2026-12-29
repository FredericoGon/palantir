/**
 * How long a test may wait, in milliseconds. Starting processes is much slower on macOS than on Linux, so every limit
 * is longer there. Use it for each limit a test sets itself; the limits in `vitest.config.ts` don't reach those.
 */
export const timeLimit = (ms: number): number => (process.platform === "darwin" ? ms * 4 : ms);
