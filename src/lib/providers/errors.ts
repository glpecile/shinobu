import * as Data from 'effect/Data';

import type { ErrorSourceId } from './types';

/**
 * Tagged error vocabulary shared by every provider adapter. Each error carries
 * the `provider` it came from so the fan-out (`useLogMedia`) can surface
 * per-provider partial failure — never a collapsed boolean/throw.
 * Adapters map raw transport failures into one of these before anything above
 * `lib/providers/` sees them.
 *
 * A call ends in one of four results: a value, gone (`ProviderGoneError`),
 * blocked (`ProviderBlockedError`), or failed (every other error here). Each
 * provider's HTTP module reads the status once, and callers match the tag.
 */
// Each subclass defines a `message` getter so the value survives the trip
// through the fan-out, which reads `error.message` (fan-out.ts) — without it
// `Data.TaggedError` yields an empty message and every failure collapses to a
// generic "Failed on <provider>" with no cause. The message is diagnostic
// (carries the provider id + specifics); friendly copy lives at the UI layer.
export class ProviderAuthError extends Data.TaggedError('ProviderAuthError')<{
  readonly provider: ErrorSourceId;
  /** True once a token refresh was attempted and also failed — session is dead. */
  readonly refreshFailed: boolean;
}> {
  get message() {
    return `${this.provider}: session expired or was rejected — reconnect ${this.provider}`;
  }
}

export class ProviderRateLimitError extends Data.TaggedError('ProviderRateLimitError')<{
  readonly provider: ErrorSourceId;
  /** From the provider's Retry-After (or equivalent), when it sends one. */
  readonly retryAfterMs?: number;
}> {
  get message() {
    return `${this.provider}: rate limited — try again shortly`;
  }
}

export class ProviderNetworkError extends Data.TaggedError('ProviderNetworkError')<{
  readonly provider: ErrorSourceId;
  readonly cause: unknown;
  /** The HTTP status of the answer. Absent for DNS, timeout and abort. */
  readonly status?: number;
  /** A provider can report a permanent request rejection with a 5xx status. */
  readonly retryable?: boolean;
}> {
  get message() {
    const detail = this.cause instanceof Error ? this.cause.message : String(this.cause);
    return `${this.provider}: network error — ${detail}`;
  }

  /** No answer arrived. */
  get offline(): boolean {
    return this.status == null;
  }

  /** No answer, or a 5xx: the provider may or may not have handled the request. */
  get inconclusive(): boolean {
    return this.status == null || this.status >= 500;
  }
}

/** The provider has no such item, or has it no longer. */
export class ProviderGoneError extends Data.TaggedError('ProviderGoneError')<{
  readonly provider: ErrorSourceId;
  readonly cause: Error;
}> {
  get message() {
    return `${this.provider}: ${this.cause.message}`;
  }
}

/** A wall in front of the provider refused this client. The item may exist. */
export class ProviderBlockedError extends Data.TaggedError('ProviderBlockedError')<{
  readonly provider: ErrorSourceId;
  readonly cause: Error;
}> {
  get message() {
    return `${this.provider}: ${this.cause.message}`;
  }
}

/** A response that failed to decode into the `NormalizedMediaItem` contract. */
export class ProviderDecodeError extends Data.TaggedError('ProviderDecodeError')<{
  readonly provider: ErrorSourceId;
  readonly detail: string;
}> {
  get message() {
    return `${this.provider}: ${this.detail}`;
  }
}

export type ProviderError =
  | ProviderAuthError
  | ProviderRateLimitError
  | ProviderNetworkError
  | ProviderDecodeError
  | ProviderGoneError
  | ProviderBlockedError;

/** The error for an answer that is not ok: gone for a 404 or a 410, else failed. */
export function responseFailure(failure: {
  provider: ErrorSourceId;
  status: number;
  cause: Error;
  retryable?: boolean;
}): ProviderGoneError | ProviderNetworkError {
  const { provider, status, cause } = failure;
  return status === 404 || status === 410
    ? new ProviderGoneError({ provider, cause })
    : new ProviderNetworkError(failure);
}
