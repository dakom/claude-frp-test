import type { Signal, Mutable, Listener } from "./types";

// ============================================================
// Global Reactive Runtime State
// ============================================================

/** Monotonically increasing counter — each mutation gets a unique stamp. */
let globalEpoch = 0;

/**
 * Points to the ComputedImpl currently being evaluated. When a signal's
 * .value is read, it registers itself as a dependency of this node.
 * Null when no computation is in progress.
 */
let activeComputation: ComputedImpl<unknown> | null = null;

/** onChanged bindings scheduled to fire on the next microtask. */
const pendingNotifications = new Set<ChangedBinding>();

/** Guards against scheduling multiple flush microtasks. */
let flushScheduled = false;

// ============================================================
// Flush Scheduler
// ============================================================

/**
 * Enqueue a single microtask to fire all pending onChanged callbacks.
 * Multiple synchronous mutations coalesce into one flush pass.
 */
function scheduleFlush(): void {
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(flush);
  }
}

/**
 * Fire all queued onChanged callbacks. Each callback may read signal
 * values, which lazily recomputes any dirty computed signals.
 */
function flush(): void {
  flushScheduled = false;
  // Snapshot and clear first — callbacks may schedule new notifications
  const bindings = [...pendingNotifications];
  pendingNotifications.clear();
  for (const binding of bindings) {
    if (binding.active) {
      binding.callback();
    }
  }
}

// ============================================================
// ChangedBinding — internal subscription handle
// ============================================================

/**
 * Represents a single onChanged subscription. Stored by the owning
 * signal and added to pendingNotifications when the signal is dirtied.
 */
class ChangedBinding implements Listener {
  active = true;

  constructor(
    readonly callback: () => void,
    private owner: SignalBase<unknown>,
  ) {}

  cancel(): void {
    if (this.active) {
      this.active = false;
      this.owner.removeBinding(this);
    }
  }
}

// ============================================================
// SignalBase — shared behaviour for Mutable and Computed
// ============================================================

/**
 * Abstract base providing the reactive wiring shared by both mutable
 * and computed signals: consumer tracking, onChanged subscriptions,
 * and dirty-propagation helpers.
 */
abstract class SignalBase<A> implements Signal<A> {
  epoch = 0;

  /**
   * Downstream computed signals that depend on this signal, held via
   * WeakRef so that unreferenced computeds can be garbage-collected
   * even if this source signal remains alive.
   */
  protected consumers = new Set<WeakRef<ComputedImpl<unknown>>>();

  /** Active onChanged subscriptions on this signal. */
  protected bindings = new Set<ChangedBinding>();

  abstract get value(): A;

  hasChanged(epoch: number): boolean {
    return this.epoch > epoch;
  }

  onChanged(f: () => void): Listener {
    const binding = new ChangedBinding(f, this as SignalBase<unknown>);
    this.bindings.add(binding);
    return binding;
  }

  /** Register a computed signal as a downstream consumer (via its cached WeakRef). */
  addConsumer(ref: WeakRef<ComputedImpl<unknown>>): void {
    this.consumers.add(ref);
  }

  /** Remove a downstream consumer's WeakRef (called when dependencies are re-tracked). */
  removeConsumer(ref: WeakRef<ComputedImpl<unknown>>): void {
    this.consumers.delete(ref);
  }

  /** Remove an onChanged binding (called on Listener.cancel()). */
  removeBinding(binding: ChangedBinding): void {
    this.bindings.delete(binding);
  }

  /**
   * If a computation is currently being evaluated, register this
   * signal as one of its source dependencies.
   */
  protected trackAccess(): void {
    if (activeComputation) {
      activeComputation.recordSource(this as SignalBase<unknown>);
    }
  }

  /**
   * Notify downstream consumers and onChanged subscribers that
   * this signal's value has (or may have) changed.
   *
   * - Computed consumers are marked dirty (propagating transitively).
   * - onChanged bindings are enqueued for the next microtask flush.
   */
  protected propagate(): void {
    for (const ref of this.consumers) {
      const consumer = ref.deref();
      if (consumer) {
        consumer.markDirty();
      } else {
        // Consumer was garbage-collected — prune the dead WeakRef
        this.consumers.delete(ref);
      }
    }
    if (this.bindings.size > 0) {
      for (const binding of this.bindings) {
        pendingNotifications.add(binding);
      }
      scheduleFlush();
    }
  }
}

// ============================================================
// MutableImpl
// ============================================================

/**
 * A leaf signal whose value is set directly. Writing a new value
 * (that differs by Object.is) increments the global epoch and
 * propagates dirtiness through the reactive graph.
 */
class MutableImpl<A> extends SignalBase<A> implements Mutable<A> {
  constructor(private _value: A) {
    super();
  }

  get value(): A {
    this.trackAccess();
    return this._value;
  }

  set value(newValue: A) {
    if (Object.is(this._value, newValue)) return;
    this._value = newValue;
    this.epoch = ++globalEpoch;
    this.propagate();
  }
}

// ============================================================
// ComputedImpl
// ============================================================

/**
 * A derived signal whose value is lazily computed from a function
 * that may read other signals. Dependencies are automatically
 * tracked during evaluation and re-tracked on each recomputation,
 * so dynamic dependency graphs are supported.
 */
class ComputedImpl<A> extends SignalBase<A> {
  private _value: A | undefined = undefined;
  private dirty = true;

  /** The set of signals this computed reads from (its upstream sources). */
  private sources = new Set<SignalBase<unknown>>();

  /**
   * A single cached WeakRef to this instance, shared across all source
   * subscriptions. Sources store this ref (not a strong pointer), so
   * the computed can be GC'd when user code drops its reference.
   */
  private readonly selfRef: WeakRef<ComputedImpl<unknown>>;

  constructor(private fn: () => A) {
    super();
    this.selfRef = new WeakRef(this as ComputedImpl<unknown>);
  }

  get value(): A {
    this.trackAccess();
    if (this.dirty) {
      this.recompute();
    }
    return this._value as A;
  }

  /**
   * Record a signal as a source dependency. Called by trackAccess()
   * on the source signal when this computed is the activeComputation.
   */
  recordSource(source: SignalBase<unknown>): void {
    this.sources.add(source);
    source.addConsumer(this.selfRef);
  }

  /**
   * Mark this computed as needing recomputation and propagate
   * dirtiness to downstream consumers. Short-circuits if already
   * dirty to avoid redundant traversal in diamond dependency graphs.
   */
  markDirty(): void {
    if (this.dirty) return;
    this.dirty = true;
    this.propagate();
  }

  /**
   * Re-evaluate the computation function. Old source subscriptions
   * are torn down first, then new ones are established by tracking
   * which signals are read during fn().
   */
  private recompute(): void {
    // Unsubscribe from previous sources using our cached WeakRef
    for (const source of this.sources) {
      source.removeConsumer(this.selfRef);
    }
    this.sources.clear();

    // Evaluate with dependency tracking
    const prev = activeComputation;
    activeComputation = this as ComputedImpl<unknown>;
    try {
      const newValue = this.fn();
      if (!Object.is(this._value, newValue)) {
        this._value = newValue;
        this.epoch = ++globalEpoch;
      }
    } finally {
      activeComputation = prev;
      this.dirty = false;
    }
  }
}

// ============================================================
// Public API
// ============================================================

/** Create a mutable (writable) signal with the given initial value. */
export function mutable<A>(value: A): Mutable<A> {
  return new MutableImpl(value);
}

/**
 * Create a computed (derived) signal. The function f is evaluated
 * lazily — only when .value is read — and its dependencies are
 * automatically tracked so it recomputes when they change.
 */
export function signal<A>(f: () => A): Signal<A> {
  return new ComputedImpl(f);
}

/** Alias for signal() — creates a computed/derived signal. */
export const computed: <A>(f: () => A) => Signal<A> = signal;

/**
 * Subscribe to a signal's value. The callback fires immediately
 * with the current value, then again (asynchronously, via microtask
 * batch) whenever the value changes. Returns a Listener handle
 * for unsubscribing.
 */
export function listen<A>(sig: Signal<A>, f: (value: A) => void): Listener {
  // Immediate invocation with current value
  f(sig.value);
  // Asynchronous change subscription
  return sig.onChanged(() => f(sig.value));
}
