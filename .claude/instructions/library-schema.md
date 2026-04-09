# Library Schema

Our library will revolve around the concept of reactive signals, which represent values that can change over time and can be observed for changes. Below is the TypeScript interface definitions for our library:

```typescript
export interface Listener {
    cancel(): void;
}

export interface Signal<A> {
    get value(): A;

    epoch: number;

    hasChanged(epoch: number): boolean;

    onChanged(f: () => void): Listener;
}

export interface Mutable<A> extends Signal<A> {
    set value(newValue: A);
}

export declare function mutable<A>(value: A): Mutable<A>;

export declare function computed<A>(f: () => A): Signal<A>;

export declare function listen<A>(signal: Signal<A>, f: (value: A) => void): Listener;
```
