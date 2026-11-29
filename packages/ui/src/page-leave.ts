export type PageLeaveState = { dirty: boolean; pending: boolean };

/** Tracks mounted work surfaces without depending on any router or application package. */
export function createPageLeaveRegistry() {
  const surfaces = new Map<string, PageLeaveState>();
  let confirming = false;
  function status(): PageLeaveState {
    return { dirty: [...surfaces.values()].some(surface => surface.dirty),
      pending: [...surfaces.values()].some(surface => surface.pending) };
  }
  return {
    register(id: string, state: PageLeaveState) { surfaces.set(id, state); },
    unregister(id: string) { surfaces.delete(id); },
    status,
    /** Serializes discard decisions and rechecks pending submissions before allowing departure. */
    async request(confirmDiscard: () => Promise<boolean>): Promise<boolean> {
      if (confirming || status().pending) return false;
      if (!status().dirty) return true;
      confirming = true;
      try { return await confirmDiscard() && !status().pending; }
      finally { confirming = false; }
    },
  };
}

export type PageLeaveRegistry = ReturnType<typeof createPageLeaveRegistry>;
