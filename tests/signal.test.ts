import { describe, it, expect } from "vitest";
import { mutable, signal, listen } from "../src";

describe("reactive signals", () => {
  /**
   * Core integration test from the spec. Verifies:
   * - Lazy evaluation of computed signals
   * - Automatic dependency tracking through diamond graphs
   * - Batched async notifications via microtask
   * - Correct change-count propagation
   */
  it("should propagate changes through a diamond dependency graph", async () => {
    const a = mutable(5);
    const b = mutable(10);

    let c_changed = 0;
    const c = signal(() => {
      ++c_changed;
      return b.value + 30;
    });

    let d_changed = 0;
    const d = signal(() => {
      ++d_changed;
      return a.value + b.value * c.value;
    });

    // Computed signals are lazy — not evaluated until first read
    expect(c_changed).toBe(0);
    expect(d_changed).toBe(0);

    let listen_changed = 0;

    listen(d, (value) => {
      ++listen_changed;

      if (listen_changed === 1) {
        // Initial evaluation: d = 5 + 10 * (10 + 30) = 405
        expect(value).toBe(405);
        expect(c_changed).toBe(1);
        expect(d_changed).toBe(1);
      } else if (listen_changed === 2) {
        // After batch: d = 53 + 22 * (22 + 30) = 53 + 22*52 = 1197
        expect(value).toBe(1197);
        expect(c_changed).toBe(2);
        expect(d_changed).toBe(2);
      } else {
        expect.unreachable("listener called more than twice");
      }
    });

    // After listen, d (and transitively c) should be evaluated exactly once
    expect(c_changed).toBe(1);
    expect(d_changed).toBe(1);
    expect(listen_changed).toBe(1);

    // Reading values doesn't trigger recomputation when clean
    expect(a.value).toBe(5);
    expect(b.value).toBe(10);
    expect(c.value).toBe(40);
    expect(d.value).toBe(405);
    expect(c_changed).toBe(1);
    expect(d_changed).toBe(1);
    expect(listen_changed).toBe(1);

    // Mutate two sources — changes are batched, listener doesn't fire yet
    a.value = 53;
    b.value = 22;

    expect(a.value).toBe(53);
    expect(b.value).toBe(22);
    expect(c_changed).toBe(1);
    expect(d_changed).toBe(1);
    expect(listen_changed).toBe(1);

    // Wait for microtask flush
    await Promise.resolve();

    expect(listen_changed).toBe(2);
  });

  it("should not evaluate computed signals until read", () => {
    let evaluated = false;
    const s = signal(() => {
      evaluated = true;
      return 42;
    });

    expect(evaluated).toBe(false);
    expect(s.value).toBe(42);
    expect(evaluated).toBe(true);
  });

  it("should cache computed values when clean", () => {
    let count = 0;
    const a = mutable(1);
    const b = signal(() => {
      ++count;
      return a.value * 2;
    });

    expect(b.value).toBe(2);
    expect(count).toBe(1);

    // Second read should return cached value without re-evaluating
    expect(b.value).toBe(2);
    expect(count).toBe(1);
  });

  it("should support listener cancellation", async () => {
    const a = mutable(1);
    let callCount = 0;

    const listener = listen(a, () => {
      ++callCount;
    });

    expect(callCount).toBe(1); // immediate call

    listener.cancel();

    a.value = 2;
    await Promise.resolve();

    // Callback should not have fired again after cancellation
    expect(callCount).toBe(1);
  });

  it("should track epoch correctly", () => {
    const a = mutable(10);
    const startEpoch = a.epoch;

    a.value = 20;
    expect(a.epoch).toBeGreaterThan(startEpoch);
    expect(a.hasChanged(startEpoch)).toBe(true);
    expect(a.hasChanged(a.epoch)).toBe(false);
  });

  it("should not propagate when value is identical (Object.is)", async () => {
    const a = mutable(1);
    let count = 0;

    listen(a, () => {
      ++count;
    });

    expect(count).toBe(1);

    // Setting the same value should be a no-op
    a.value = 1;
    await Promise.resolve();

    expect(count).toBe(1);
  });

  it("should support onChanged directly", async () => {
    const a = mutable("hello");
    let fired = false;

    a.onChanged(() => {
      fired = true;
    });

    a.value = "world";
    await Promise.resolve();

    expect(fired).toBe(true);
  });

  /**
   * Verbatim transcription of the spec test from
   * .claude/instructions/unit-tests.md — uses setTimeout like
   * the original to prove the microtask flush fires before it.
   */
  it("spec: exact test from instructions (setTimeout variant)", () =>
    new Promise<void>((resolve, reject) => {
      try {
        const a = mutable(5);
        const b = mutable(10);

        let c_changed = 0;

        const c = signal(() => {
          ++c_changed;
          return b.value + 30;
        });

        let d_changed = 0;

        const d = signal(() => {
          ++d_changed;
          return a.value + b.value * c.value;
        });

        expect(c_changed).toBe(0);
        expect(d_changed).toBe(0);

        let listen_changed = 0;

        listen(d, (value) => {
          ++listen_changed;

          if (listen_changed === 1) {
            expect(value).toBe(405);
            expect(c_changed).toBe(1);
            expect(d_changed).toBe(1);
          } else if (listen_changed === 2) {
            expect(value).toBe(1197);
            expect(c_changed).toBe(2);
            expect(d_changed).toBe(2);
          } else {
            expect.unreachable("listener fired more than twice");
          }
        });

        expect(c_changed).toBe(1);
        expect(d_changed).toBe(1);
        expect(listen_changed).toBe(1);
        expect(a.value).toBe(5);
        expect(b.value).toBe(10);
        expect(c.value).toBe(40);
        expect(d.value).toBe(405);
        expect(c_changed).toBe(1);
        expect(d_changed).toBe(1);
        expect(listen_changed).toBe(1);

        a.value = 53;
        b.value = 22;

        expect(a.value).toBe(53);
        expect(b.value).toBe(22);
        expect(c_changed).toBe(1);
        expect(d_changed).toBe(1);
        expect(listen_changed).toBe(1);

        setTimeout(() => {
          try {
            expect(listen_changed).toBe(2);
            resolve();
          } catch (e) {
            reject(e);
          }
        }, 1000);
      } catch (e) {
        reject(e);
      }
    }));

  /**
   * Push-pull optimisation: when an intermediate computed produces the
   * same value after recomputation, downstream signals should NOT
   * recompute and listeners should NOT fire.
   */
  it("should skip downstream recomputation when intermediate value is unchanged", async () => {
    const source = mutable(5);

    let intermediateCount = 0;
    const intermediate = signal(() => {
      ++intermediateCount;
      // Coarse-grained: many source values map to the same output
      return source.value > 0 ? "positive" : "negative";
    });

    let downstreamCount = 0;
    const downstream = signal(() => {
      ++downstreamCount;
      return intermediate.value + "!";
    });

    let listenerCalls = 0;
    let lastValue = "";
    listen(downstream, (v) => {
      ++listenerCalls;
      lastValue = v;
    });

    expect(intermediateCount).toBe(1);
    expect(downstreamCount).toBe(1);
    expect(listenerCalls).toBe(1);
    expect(lastValue).toBe("positive!");

    // Source changes, but intermediate produces the same value ("positive")
    source.value = 10;
    await Promise.resolve();

    // Intermediate MUST recompute (its direct source changed)
    expect(intermediateCount).toBe(2);
    // Downstream should NOT recompute (intermediate value unchanged)
    expect(downstreamCount).toBe(1);
    // Listener should NOT fire (no actual value change)
    expect(listenerCalls).toBe(1);
    expect(lastValue).toBe("positive!");

    // Now actually change the intermediate's output
    source.value = -1;
    await Promise.resolve();

    expect(intermediateCount).toBe(3);
    expect(downstreamCount).toBe(2);
    expect(listenerCalls).toBe(2);
    expect(lastValue).toBe("negative!");
  });

  it("should re-track dependencies on recomputation", async () => {
    const toggle = mutable(true);
    const left = mutable("L");
    const right = mutable("R");

    let evalCount = 0;
    const derived = signal(() => {
      ++evalCount;
      return toggle.value ? left.value : right.value;
    });

    let lastValue = "";
    listen(derived, (v) => {
      lastValue = v;
    });

    expect(lastValue).toBe("L");
    expect(evalCount).toBe(1);

    // Changing right shouldn't trigger recomputation (not a dependency)
    right.value = "R2";
    await Promise.resolve();
    expect(evalCount).toBe(1);
    expect(lastValue).toBe("L");

    // Switch branch — now right becomes a dependency
    toggle.value = false;
    await Promise.resolve();
    expect(lastValue).toBe("R2");

    // Now left changes shouldn't trigger (no longer a dependency)
    const prevEval = evalCount;
    left.value = "L2";
    await Promise.resolve();
    expect(evalCount).toBe(prevEval);
    expect(lastValue).toBe("R2");
  });
});
