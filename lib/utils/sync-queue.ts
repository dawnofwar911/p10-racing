import { SupabaseClient } from '@supabase/supabase-js';
import { STORAGE_KEYS } from './storage';

export interface SyncPayload {
  user_id: string;
  race_id: string;
  p10_driver_id: string;
  dnf_driver_id: string;
  updated_at: string;
}

const QUEUE_KEY = STORAGE_KEYS.SYNC_QUEUE;
export const SYNC_COMPLETE_EVENT = 'p10:sync_complete';
export const SYNC_QUEUE_CHANGED_EVENT = 'p10:sync_queue_changed';
export const SYNC_REQUEST_EVENT = 'p10:sync_request';

/** Asks the global sync hook to flush the queue now. */
export function requestSyncNow() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SYNC_REQUEST_EVENT));
  }
}

function notifyQueueChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SYNC_QUEUE_CHANGED_EVENT));
  }
}

/**
 * True when a Supabase/PostgREST error means the access token was expired or
 * rejected (not a network problem). These are fixed by refreshing the session.
 */
export function isAuthError(error: { message?: string; code?: string; status?: number } | null | undefined): boolean {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  return error.code === 'PGRST301' || error.code === 'PGRST302' || error.status === 401 ||
    msg.includes('jwt') || msg.includes('token is expired') || msg.includes('invalid claim');
}

/**
 * Upserts a prediction, refreshing the session once and retrying if the
 * access token had expired.
 */
export async function upsertPredictionWithRefresh(supabase: SupabaseClient, payload: SyncPayload) {
  let { error } = await supabase.from('predictions').upsert(payload, { onConflict: 'user_id, race_id' });
  if (error && isAuthError(error)) {
    const { error: refreshError } = await supabase.auth.refreshSession();
    if (!refreshError) {
      ({ error } = await supabase.from('predictions').upsert(payload, { onConflict: 'user_id, race_id' }));
    }
  }
  return { error };
}

/**
 * True when the given race id (e.g. "2026_23") has a prediction waiting to sync.
 */
export function isPendingSync(raceId: string): boolean {
  return !!getSyncQueue()[raceId];
}

/**
 * Atomic helper to get the current sync queue from localStorage.
 */
export function getSyncQueue(): Record<string, SyncPayload> {
  if (typeof window === 'undefined') return {};
  const queueRaw = localStorage.getItem(QUEUE_KEY);
  if (!queueRaw) return {};
  try {
    return JSON.parse(queueRaw);
  } catch (e) {
    console.error('Failed to parse sync queue', e);
    return {};
  }
}

/**
 * Atomic helper to save a prediction to the sync queue.
 */
export async function addToSyncQueue(payload: SyncPayload) {
  const queue = getSyncQueue();
  queue[payload.race_id] = payload;
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  notifyQueueChanged();
  
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const hasPermission = await LocalNotifications.checkPermissions();
    if (hasPermission.display === 'granted') {
      const notificationId = parseInt(payload.race_id.replace(/[^0-9]/g, '')) || Math.floor(Math.random() * 100000);
      await LocalNotifications.schedule({
        notifications: [
          {
            title: 'Unsynced Prediction!',
            body: 'You have a pending offline prediction. Open P10 Racing while connected to the internet to sync it before the race!',
            id: notificationId,
            schedule: { at: new Date(Date.now() + 1000 * 60 * 15) }
          }
        ]
      });
    }
  } catch (err) {
    console.log('Local Notifications not available', err);
  }
}

/**
 * Atomic helper to remove from queue.
 */
export async function removeFromSyncQueue(raceId: string) {
  const queue = getSyncQueue();
  if (queue[raceId]) {
    delete queue[raceId];
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    notifyQueueChanged();
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      const notificationId = parseInt(raceId.replace(/[^0-9]/g, '')) || Math.floor(Math.random() * 100000);
      await LocalNotifications.cancel({ notifications: [{ id: notificationId }] });
    } catch { /* ignore */ }
  }
}

export type LatePickOutcome =
  | 'pending'
  | 'not_locked'
  | 'too_late'
  | 'claim_after_lock'
  | 'already_saved'
  | 'already_reviewed'
  | 'failed';

/**
 * A queued pick that only reached the server after the lock. Sends it to the
 * admins for review instead of dropping it. The time on the device is only a
 * claim, so it never counts until an admin approves it.
 */
export async function submitLatePick(supabase: SupabaseClient, payload: SyncPayload): Promise<LatePickOutcome> {
  const { data, error } = await supabase.rpc('submit_late_pick', {
    p_race_id: payload.race_id,
    p_p10_driver_id: payload.p10_driver_id,
    p_dnf_driver_id: payload.dnf_driver_id,
    p_claimed_at: payload.updated_at,
  });
  if (error) {
    console.error('Late pick submit failed', error);
    return 'failed';
  }
  return (data as LatePickOutcome) || 'failed';
}

/**
 * Atomic helper to process the entire queue.
 */
export async function flushSyncQueue(
  supabase: SupabaseClient, 
  onSuccess: (raceId: string) => void,
  onLocked: (raceId: string, outcome: LatePickOutcome) => void
): Promise<number> {
  const queue = getSyncQueue();
  const raceIds = Object.keys(queue);
  if (raceIds.length === 0) return 0;

  let successCount = 0;
  for (const raceId of raceIds) {
    const payload = queue[raceId];
    const { error } = await upsertPredictionWithRefresh(supabase, payload);
    
    if (!error) {
      await removeFromSyncQueue(raceId);
      successCount++;
      onSuccess(raceId);
    } else if (error.message.includes('Predictions are locked')) {
      const outcome = await submitLatePick(supabase, payload);
      // Keep it queued only if the request itself didn't reach the server.
      if (outcome !== 'failed' && outcome !== 'not_locked') await removeFromSyncQueue(raceId);
      onLocked(raceId, outcome);
    }
  }
  
  if (successCount > 0) {
    window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT, { detail: { count: successCount } }));
  }
  
  return successCount;
}

/**
 * Dispatches a manual sync complete event.
 */
export function dispatchSyncComplete() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SYNC_COMPLETE_EVENT, { detail: { count: 0, manual: true } }));
  }
}

/**
 * Wraps a promise or thenable with a timeout.
 */
export async function withTimeout<T>(promise: Promise<T> | PromiseLike<T>, timeoutMs = 10000): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  
  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => {
      console.warn(`Request timed out after ${timeoutMs}ms`);
      reject(new Error('Request timed out'));
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([promise, timeoutPromise]);
    if (timeoutId) clearTimeout(timeoutId);
    return result;
  } catch (error) {
    if (timeoutId) clearTimeout(timeoutId);
    throw error;
  }
}
