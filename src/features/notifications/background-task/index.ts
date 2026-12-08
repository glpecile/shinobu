// Bare index.ts (not index.web.ts) keeps typecheck working without pulling native task modules into web.

export async function registerNotificationsBackgroundTask(): Promise<void> {}

export async function unregisterNotificationsBackgroundTask(): Promise<void> {}
