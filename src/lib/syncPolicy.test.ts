import { describe, expect, it } from 'vitest';

import { shouldBackgroundSync, type SyncPolicyInput } from './syncPolicy';

const NOW = new Date('2026-07-28T12:00:00Z').getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function input(patch: Partial<SyncPolicyInput> = {}): SyncPolicyInput {
  return {
    connected: true,
    intervalMinutes: 15,
    visible: true,
    inFlight: false,
    lastSyncAt: ago(20),
    now: NOW,
    ...patch,
  };
}

describe('shouldBackgroundSync', () => {
  it('runs on a normal tick', () => {
    expect(shouldBackgroundSync(input())).toBe(true);
  });

  it('stops once the session is gone, so a revoked grant is not polled forever', () => {
    expect(shouldBackgroundSync(input({ connected: false }))).toBe(false);
  });

  it('respects polling being switched off', () => {
    expect(shouldBackgroundSync(input({ intervalMinutes: 0 }))).toBe(false);
    expect(shouldBackgroundSync(input({ intervalMinutes: -5 }))).toBe(false);
  });

  it('skips a hidden tab', () => {
    expect(shouldBackgroundSync(input({ visible: false }))).toBe(false);
  });

  it('never starts a second sync on top of a running one', () => {
    expect(shouldBackgroundSync(input({ inFlight: true }))).toBe(false);
  });

  describe('catch-up on returning to the tab', () => {
    it('syncs when a full period has passed', () => {
      expect(shouldBackgroundSync(input({ requireOverdue: true, lastSyncAt: ago(16) }))).toBe(true);
    });

    it('does nothing when the last sync is still recent', () => {
      expect(shouldBackgroundSync(input({ requireOverdue: true, lastSyncAt: ago(3) }))).toBe(false);
    });

    it('treats "never synced" as overdue', () => {
      expect(shouldBackgroundSync(input({ requireOverdue: true, lastSyncAt: undefined }))).toBe(
        true,
      );
    });

    it('is exact at the period boundary', () => {
      expect(shouldBackgroundSync(input({ requireOverdue: true, lastSyncAt: ago(15) }))).toBe(true);
      expect(
        shouldBackgroundSync(input({ requireOverdue: true, lastSyncAt: ago(14.9) })),
      ).toBe(false);
    });
  });
});
