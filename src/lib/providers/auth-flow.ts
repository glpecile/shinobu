/** The PKCE material of one connect in flight. */
export interface AuthFlow {
  verifier: string;
  state: string;
}

/** Holds one connect's `AuthFlow` from the authorize URL to the code exchange. */
export interface AuthFlowStore {
  get(): AuthFlow | null;
  set(flow: AuthFlow): void;
  clear(): void;
}
