import { describe, expect, test } from 'bun:test';
import { assertNoTunnelSession } from './index';

describe('stacktape tunnel delete', () => {
  test('refuses when it cannot read the lease, and says why', async () => {
    const refusal = await assertNoTunnelSession({
      name: 'shop',
      readLease: () => Promise.reject(new Error('Rate exceeded')),
      now: Date.now
    }).catch((error: Error) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect((refusal as Error).message).toContain('Cannot tell whether a session serves the tunnel `shop`');
    expect((refusal as Error).message).toContain('Rate exceeded');
  });

  test('refuses while a session serves the tunnel, and goes on when none does', async () => {
    const now = Date.now();
    const live = { session: 's', label: 'Jane (laptop, ~/shop)', since: now - 60_000, expiresAt: now + 30_000 };
    const refusal = await assertNoTunnelSession({ name: 'shop', readLease: async () => live, now: () => now }).catch(
      (error: Error) => error
    );
    expect((refusal as Error).message).toContain('served by a running session: Jane (laptop, ~/shop)');
    await assertNoTunnelSession({ name: 'shop', readLease: async () => undefined, now: () => now });
    await assertNoTunnelSession({
      name: 'shop',
      readLease: async () => ({ ...live, expiresAt: now - 1 }),
      now: () => now
    });
  });
});
