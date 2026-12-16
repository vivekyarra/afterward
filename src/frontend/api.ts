import { invoke as bridgeInvoke } from '@forge/bridge';

/**
 * Typed thin wrapper around @forge/bridge invoke. Resolver results are returned directly; if the
 * bridge wraps them with metadata ({ body, metadata }) we unwrap body.
 */
export async function invoke<T>(functionKey: string, payload?: Record<string, unknown>): Promise<T> {
  const res = (await bridgeInvoke(functionKey, payload as never)) as unknown;
  if (res && typeof res === 'object' && 'body' in res && 'metadata' in res) {
    return (res as { body: T }).body;
  }
  return res as T;
}
