/**
 * When a background sync is allowed to run.
 *
 * Pulled out of the React effect so the rules can be tested directly — the
 * failure modes here (polling a revoked session forever, two syncs writing at
 * once, burning quota on a hidden tab) are all silent ones.
 */

import { MINUTE } from './time';

export interface SyncPolicyInput {
  /** Google session is live. Cleared on an auth failure, which stops polling. */
  connected: boolean;
  /** Configured period. 0 or less means the user turned polling off. */
  intervalMinutes: number;
  /** Whether the tab is currently on screen. */
  visible: boolean;
  /** A sync is already running. */
  inFlight: boolean;
  /** ISO timestamp of the last completed sync, if any. */
  lastSyncAt?: string;
  now: number;
  /**
   * Only sync if a full period has elapsed. Used by the "returned to the tab"
   * path, so re-focusing repeatedly does not hammer the API.
   */
  requireOverdue?: boolean;
}

export function shouldBackgroundSync(input: SyncPolicyInput): boolean {
  const { connected, intervalMinutes, visible, inFlight, lastSyncAt, now, requireOverdue } = input;

  if (!connected) return false;
  if (intervalMinutes <= 0) return false;
  if (!visible) return false;
  if (inFlight) return false;

  if (requireOverdue) {
    // No recorded sync means never synced, which is as overdue as it gets.
    const age = lastSyncAt ? now - new Date(lastSyncAt).getTime() : Number.POSITIVE_INFINITY;
    if (age < intervalMinutes * MINUTE) return false;
  }

  return true;
}
