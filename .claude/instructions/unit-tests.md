# Unit tests

This file contains unit tests for the core functionality of the reactive programming library. It tests the behavior of mutable signals, derived signals, and listeners to ensure that changes propagate correctly through the dependency graph.

The following tests MUST pass without any assertion errors:

```typescript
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

assert(c_changed === 0);
assert(d_changed === 0);

let listen_changed = 0;

listen(d, (value) => {
    ++listen_changed;

    if (listen_changed === 1) {
        assert(value === 405);
        assert(c_changed === 1);
        assert(d_changed === 1);

    } else if (listen_changed === 2) {
        assert(value === 1197);
        assert(c_changed === 2);
        assert(d_changed === 2);

    } else {
        assert(false);
    }
});

assert(c_changed === 1);
assert(d_changed === 1);
assert(listen_changed === 1);
assert(a.value === 5);
assert(b.value === 10);
assert(c.value === 40);
assert(d.value === 405);
assert(c_changed === 1);
assert(d_changed === 1);
assert(listen_changed === 1);

a.value = 53;
b.value = 22;

assert(a.value === 53);
assert(b.value === 22);
assert(c_changed === 1);
assert(d_changed === 1);
assert(listen_changed === 1);

setTimeout(() => {
    assert(listen_changed === 2);
}, 1000);
```
