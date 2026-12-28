/** Coalesces concurrent requests while guaranteeing one trailing run. */
export class TrailingTaskCoordinator {
  private active: Promise<void> | null = null;
  private rerunRequested = false;

  request(task: () => Promise<void>): Promise<void> {
    if (this.active) {
      this.rerunRequested = true;
      return this.active;
    }
    const operation = (async () => {
      do {
        this.rerunRequested = false;
        await task();
      } while (this.rerunRequested);
    })();
    const tracked = operation.finally(() => {
      if (this.active === tracked) this.active = null;
    });
    this.active = tracked;
    return tracked;
  }

  /** Resolves once the current run, including any trailing run already requested, has finished. */
  settled(): Promise<void> {
    return this.active ?? Promise.resolve();
  }
}
