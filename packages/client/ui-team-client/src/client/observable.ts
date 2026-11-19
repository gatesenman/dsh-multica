/** Minimal observable snapshot: stable reference between changes, synchronous notification. */

export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export class SnapshotSource<T> implements Observable<T> {
  private value: T
  private readonly listeners = new Set<() => void>()

  /**
   * @param initial - first snapshot.
   * @param onFirstSubscribe - runs once, when the first framework subscriber attaches (lazy start).
   */
  constructor(initial: T, private readonly onFirstSubscribe?: () => void) {
    this.value = initial
  }

  getSnapshot = (): T => this.value

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.onFirstSubscribe?.()
    return () => { this.listeners.delete(listener) }
  }

  /** Replace the snapshot (a new reference) and notify. */
  update(mutate: (value: T) => T): void {
    const next = mutate(this.value)
    if (next === this.value) return
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
}
