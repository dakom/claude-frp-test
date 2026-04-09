/**
 * Handle returned by signal subscriptions. Call cancel() to
 * unsubscribe and prevent further callback invocations.
 */
export interface Listener {
  cancel(): void;
}

/**
 * A reactive value that can be observed for changes. Signals are the
 * fundamental building block of the reactive graph — they can be
 * mutable (leaf nodes) or computed (derived from other signals).
 */
export interface Signal<A> {
  /** Current value. For computed signals, triggers lazy evaluation if dirty. */
  get value(): A;

  /** Version stamp incremented each time the value changes. */
  epoch: number;

  /** Returns true if this signal has changed since the given epoch. */
  hasChanged(epoch: number): boolean;

  /**
   * Register a callback that fires asynchronously (via microtask batch)
   * whenever this signal's value changes. Returns a Listener handle
   * that can be used to unsubscribe.
   */
  onChanged(f: () => void): Listener;
}

/**
 * A writable signal. Setting .value triggers change propagation
 * through all dependent computed signals and listeners.
 */
export interface Mutable<A> extends Signal<A> {
  get value(): A;
  set value(newValue: A);
}
