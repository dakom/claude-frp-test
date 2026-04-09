import { describe, it, expect, beforeAll } from "vitest";
import { mutable, signal, listen } from "../src";
import type { Signal, Mutable } from "../src";

// ============================================================
// Helpers
// ============================================================

/**
 * Create a computed signal that depends on `source`, evaluate it
 * to establish the dependency, and return only a WeakRef. After
 * this call returns, the computed has zero strong references.
 */
function createOrphanComputed(source: Mutable<number>): WeakRef<Signal<number>> {
  const c = signal(() => source.value * 2);
  c.value; // force evaluation → registers as consumer of source
  return new WeakRef(c);
}

/**
 * Attempt to force garbage collection. Requires Node's --expose-gc.
 * Multiple passes with yielding improve reliability across V8 versions.
 */
async function forceGC(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    global.gc!();
    await new Promise((r) => setTimeout(r, 0));
  }
}

// ============================================================
// Tests
// ============================================================

describe("memory management", () => {
  beforeAll(() => {
    if (typeof global.gc !== "function") {
      throw new Error(
        "These tests require --expose-gc. " +
          "Ensure vitest.config.ts passes it via poolOptions.",
      );
    }
  });

  it("computed signal should be GC-eligible when unreferenced", async () => {
    const source = mutable(1);
    const ref = createOrphanComputed(source);

    // Sanity: the WeakRef target is alive before GC
    expect(ref.deref()).toBeDefined();

    await forceGC();

    // After GC the computed should have been collected.
    // FAILS if source's internal consumer set holds a strong reference.
    expect(ref.deref()).toBeUndefined();
  });

  it("source should remain functional after its consumer is GC'd", async () => {
    const source = mutable(1);
    createOrphanComputed(source); // create and immediately drop

    await forceGC();

    // The source must still work — setting values and creating
    // new dependents should not throw or behave incorrectly.
    source.value = 42;
    expect(source.value).toBe(42);

    const fresh = signal(() => source.value + 1);
    expect(fresh.value).toBe(43);
  });

  it("GC'd computed should not recompute when source changes", async () => {
    const source = mutable(1);
    let evalCount = 0;

    function createTracked(): WeakRef<Signal<number>> {
      const c = signal(() => {
        ++evalCount;
        return source.value * 2;
      });
      c.value; // evalCount → 1
      return new WeakRef(c);
    }

    const ref = createTracked();
    expect(evalCount).toBe(1);

    await forceGC();
    expect(ref.deref()).toBeUndefined();

    // Mutating the source must not resurrect or re-evaluate the
    // collected computed signal.
    source.value = 99;
    await Promise.resolve(); // flush microtask
    expect(evalCount).toBe(1);
  });

  it("chain of computed signals should all be GC'd when dropped", async () => {
    const source = mutable(1);

    function createChain(): WeakRef<Signal<number>>[] {
      const a = signal(() => source.value + 1);
      const b = signal(() => a.value * 2);
      const c = signal(() => b.value - 3);
      c.value; // evaluate entire chain, establishing all dependencies
      return [new WeakRef(a), new WeakRef(b), new WeakRef(c)];
    }

    const refs = createChain();

    await forceGC();

    for (const ref of refs) {
      expect(ref.deref()).toBeUndefined();
    }
  });

  it("cancelled listener should not prevent signal cleanup", async () => {
    const source = mutable(1);

    function createAndCancel(): WeakRef<Signal<number>> {
      const c = signal(() => source.value * 3);
      const listener = listen(c, () => {});
      listener.cancel();
      return new WeakRef(c);
    }

    const ref = createAndCancel();

    await forceGC();

    expect(ref.deref()).toBeUndefined();
  });
});
