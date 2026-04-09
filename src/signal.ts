import type { Signal, Mutable, Listener } from "./types";

// ============================================================
// Signal State (push-pull reactivity)
// ============================================================

/**
 * Three-state lifecycle for computed signals:
 *
 *   CLEAN ──(push)──► CHECK ──(pull: source changed)──► DIRTY
 *     ▲                │                                   │
 *     │                └──(pull: no change)─────────────────┘
 *     └─────────────(recompute / verify)───────────────────┘
 *
 * - CLEAN: cached value is current — return immediately.
 * - CHECK: an upstream source *may* have changed. Pull each source
 *   to verify; if none actually changed, transition back to CLEAN
 *   without recomputing (this is the key optimisation).
 * - DIRTY: the signal definitely needs recomputation (either it has
 *   never been evaluated, or a source was verified to have changed).
 */
const enum SignalState {
  CLEAN = 0,
  CHECK = 1,
  DIRTY = 2,
}

// ============================================================
// Global Reactive Runtime State
// ============================================================

/** Monotonically increasing counter — each value change gets a unique stamp. */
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
 * values, which lazily triggers the pull phase for dirty/check signals.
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
 * and change-propagation helpers.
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

  /**
   * Ensure this signal's value is fully up-to-date. No-op for
   * mutables (always current); overridden by ComputedImpl to
   * trigger the pull-phase verification.
   */
  ensureUpToDate(): void {
    /* Mutables are always current — nothing to do. */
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
   * Push-phase: notify downstream consumers and onChanged subscribers
   * that this signal's value has (or may have) changed.
   *
   * - Computed consumers receive a CHECK mark (propagating transitively).
   * - onChanged bindings are enqueued for the next microtask flush.
   */
  protected propagate(): void {
    for (const ref of this.consumers) {
      const consumer = ref.deref();
      if (consumer) {
        consumer.markCheck();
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
 * pushes CHECK notifications through the reactive graph.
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
 * that may read other signals.
 *
 * Uses push-pull reactivity:
 * - **Push**: when an upstream source changes, this signal is marked
 *   CHECK (not immediately recomputed). CHECK propagates transitively
 *   to all downstream consumers.
 * - **Pull**: when .value is read, the signal walks its source list
 *   to verify whether any source actually produced a new value. If
 *   no source changed, the signal transitions directly back to CLEAN
 *   without re-executing fn() — avoiding unnecessary recomputation
 *   in deep/wide graphs.
 */
class ComputedImpl<A> extends SignalBase<A> {
  private _value: A | undefined = undefined;
  private state: SignalState = SignalState.DIRTY;

  /**
   * Maps each upstream source to the epoch we last observed when
   * evaluating fn(). During the pull phase we compare each source's
   * current epoch against its recorded epoch to decide whether a
   * recomputation is actually necessary.
   */
  private sourceVersions = new Map<SignalBase<unknown>, number>();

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
    // Update BEFORE tracking: the parent computation must record
    // our post-update epoch, not a stale pre-evaluation epoch.
    if (this.state !== SignalState.CLEAN) {
      this.update();
    }
    this.trackAccess();
    return this._value as A;
  }

  /**
   * Ensure this computed's value is fully up-to-date (pull phase).
   * Called by downstream computeds verifying their sources, and
   * by the value getter.
   */
  override ensureUpToDate(): void {
    if (this.state !== SignalState.CLEAN) {
      this.update();
    }
  }

  /**
   * Record a signal as a source dependency. Called by trackAccess()
   * on the source signal when this computed is the activeComputation.
   * Stores the source's current epoch for later verification.
   */
  recordSource(source: SignalBase<unknown>): void {
    this.sourceVersions.set(source, source.epoch);
    source.addConsumer(this.selfRef);
  }

  /**
   * Push-phase entry point: mark this computed as potentially stale.
   * Only transitions from CLEAN → CHECK; if already CHECK or DIRTY,
   * short-circuits to prevent redundant traversal in diamond graphs.
   */
  markCheck(): void {
    if (this.state !== SignalState.CLEAN) return;
    this.state = SignalState.CHECK;
    this.propagate();
  }

  /**
   * Pull-phase: verify whether this signal actually needs to recompute.
   *
   * CHECK path:
   *   1. Recursively ensure each source is up-to-date (pull).
   *   2. Compare each source's epoch against the recorded snapshot.
   *   3. If ANY source changed → transition to DIRTY and recompute.
   *   4. If NO source changed → transition directly to CLEAN (skip fn()).
   *
   * DIRTY path:
   *   Recompute unconditionally (initial evaluation, or verified stale).
   */
  private update(): void {
    if (this.state === SignalState.CHECK) {
      // Pull: walk sources to see if any actually changed
      for (const [source, lastEpoch] of this.sourceVersions) {
        // Recursively ensure the source is current before inspecting
        source.ensureUpToDate();
        if (source.hasChanged(lastEpoch)) {
          // At least one source produced a new value — must recompute
          this.state = SignalState.DIRTY;
          break;
        }
      }
    }

    if (this.state === SignalState.DIRTY) {
      this.recompute();
    }

    this.state = SignalState.CLEAN;
  }

  /**
   * Re-evaluate the computation function. Old source subscriptions
   * are torn down first, then new ones are established by tracking
   * which signals are read during fn(). Each source's epoch is
   * recorded for future pull-phase comparisons.
   */
  private recompute(): void {
    // Unsubscribe from previous sources using our cached WeakRef
    for (const source of this.sourceVersions.keys()) {
      source.removeConsumer(this.selfRef);
    }
    this.sourceVersions.clear();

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
 * batch) whenever the value changes. Consecutive notifications
 * with the same value (by Object.is) are suppressed.
 *
 * Returns a Listener handle for unsubscribing.
 */
export function listen<A>(sig: Signal<A>, f: (value: A) => void): Listener {
  // Immediate invocation with current value
  let lastValue = sig.value;
  f(lastValue);
  // Asynchronous change subscription with deduplication
  return sig.onChanged(() => {
    const newValue = sig.value;
    if (!Object.is(newValue, lastValue)) {
      lastValue = newValue;
      f(newValue);
    }
  });
}
