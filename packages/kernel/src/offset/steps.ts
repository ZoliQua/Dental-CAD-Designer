// packages/kernel/src/offset/steps.ts
//
// Long computations that can pause. They are written once, as generators, and
// run either in one go or in pieces with progress and cancellation. Pausing
// changes no computed value: the result is the same to the last bit.

/** Yields the finished fraction, 0 to 1, wherever the work may pause. */
export type Steps<T> = Generator<number, T, void>;

export interface StepHooks {
  /** Called with the finished fraction, 0 to 1. */
  readonly onProgress?: (fraction: number) => void;
  /** Awaited at every pause; throws to cancel. */
  readonly checkCancel?: () => Promise<void>;
}

/** Runs the work in one go. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Runs the work and lets the event loop turn at every pause, so that a cancel
 * message can arrive. */
export async function runStepsCooperatively<T>(steps: Steps<T>, hooks: StepHooks = {}): Promise<T> {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    hooks.onProgress?.(step.value);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await hooks.checkCancel?.();
  }
}

/** Runs a part of the work whose progress fills `from` to `to` of the whole. */
export function* within<T>(steps: Steps<T>, from: number, to: number): Steps<T> {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    yield from + (to - from) * step.value;
  }
}
