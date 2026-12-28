export interface ProtectedCloseState {
  closing: boolean;
}

export function claimProtectedWindowClose(
  event: Pick<Event, "preventDefault">,
  state: ProtectedCloseState
): boolean {
  event.preventDefault();
  if (state.closing) return false;
  state.closing = true;
  return true;
}

export function createDeferredCleanup() {
  let disposed = false;
  let cleanup: (() => void) | undefined;
  return {
    assign(next: () => void) {
      if (disposed) next();
      else cleanup = next;
    },
    dispose() {
      disposed = true;
      cleanup?.();
      cleanup = undefined;
    },
    isDisposed() {
      return disposed;
    }
  };
}
