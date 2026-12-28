export class KeyedTaskCoordinator<T> {
  private readonly active = new Map<string, Promise<T>>();

  run(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.active.get(key);
    if (existing) return existing;
    const operation = task();
    const tracked = operation.finally(() => {
      if (this.active.get(key) === tracked) this.active.delete(key);
    });
    this.active.set(key, tracked);
    return tracked;
  }
}

export async function drainDirtySaves(
  isDirty: () => boolean,
  saveOnce: () => Promise<boolean>
): Promise<boolean> {
  while (isDirty()) {
    if (!(await saveOnce())) return false;
  }
  return true;
}
