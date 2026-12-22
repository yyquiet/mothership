// One clean retry, plus native shutdown, patch preparation and extension verification.
export const nativeReadyMs = 60_000;
export const runtimeStartMs = 2 * nativeReadyMs + 30_000;
