import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';

import type { ProviderId } from '@/lib/providers/types';

import { ReadCancelled } from './env';

export interface ProviderFailure {
  provider: ProviderId;
  message: string;
}

export interface ProviderContribution<Input> {
  inputs: Input[];
  errors: ProviderFailure[];
}

/** The message a failed read shows, from its own error. */
export function failureMessage(failure: unknown): string {
  const error = failure instanceof ReadCancelled ? failure.cause : failure;
  return error instanceof Error ? error.message : String(error);
}

/** A leg of a provider that has nothing to read. */
export function none<Input>(): Effect.Effect<ProviderContribution<Input>> {
  return Effect.succeed({ inputs: [], errors: [] });
}

/** One provider's inputs, with its failure as data. */
export function settle<Input>(
  provider: ProviderId,
  read: Effect.Effect<Input[], unknown>,
): Effect.Effect<ProviderContribution<Input>> {
  return read.pipe(
    Effect.map((inputs) => ({ inputs, errors: [] as ProviderFailure[] })),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.succeed({
            inputs: [] as Input[],
            errors: [{ provider, message: failureMessage(Cause.squash(cause)) }],
          }),
    ),
  );
}

type Settled<Legs extends readonly unknown[]> = { [K in keyof Legs]: Legs[K] | undefined };

/** Parallel legs and how they merge. A leg that has not answered is `undefined`. */
export interface Gather<Legs extends readonly unknown[], Merged> {
  legs: { [K in keyof Legs]: Effect.Effect<Legs[K]> };
  merge: (settled: Settled<Legs>) => Merged;
  /** Whether a merge of some legs is worth yielding before the rest answer. */
  worthShowing: (partial: Merged) => boolean;
}

/** The merge of every leg. */
export function gather<Legs extends readonly unknown[], Merged>(
  plan: Gather<Legs, Merged>,
): Effect.Effect<Merged> {
  const legs = plan.legs as readonly Effect.Effect<unknown>[];
  return Effect.all(legs, { concurrency: 'unbounded' }).pipe(
    Effect.map((settled) => plan.merge(settled as unknown as Settled<Legs>)),
  );
}

/** Yields partial merges when `worthShowing` holds, and always yields the final merge last. */
export async function* streamGather<Legs extends readonly unknown[], Merged>({
  legs,
  merge,
  worthShowing,
}: Gather<Legs, Merged>): AsyncGenerator<Merged> {
  const settled: unknown[] = legs.map(() => undefined);
  if (settled.length === 0) yield merge(settled as Settled<Legs>);
  let settledCount = 0;
  let shownCount = 0;
  const pending = new Map(
    (legs as readonly Effect.Effect<unknown>[]).map((leg, index) => [
      index,
      Effect.runPromise(leg).then((value) => {
        settled[index] = value;
        settledCount += 1;
        return index;
      }),
    ]),
  );
  while (pending.size > 0) {
    pending.delete(await Promise.race(pending.values()));
    if (settledCount === shownCount) continue;
    const merged = merge([...settled] as Settled<Legs>);
    if (settledCount === legs.length || worthShowing(merged)) {
      shownCount = settledCount;
      yield merged;
    }
  }
}
