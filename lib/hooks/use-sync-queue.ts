'use client';

import { useEffect, useCallback, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/components/AuthProvider';
import { useNotification } from '@/components/Notification';
import { flushSyncQueue, getSyncQueue, SYNC_REQUEST_EVENT } from '@/lib/utils/sync-queue';

/**
 * Global hook to handle background synchronization of offline predictions.
 * Runs on mount and whenever the app comes back online.
 */
export function useSyncQueue() {
  const supabase = createClient();
  const { session } = useAuth();
  const { showNotification } = useNotification();
  const syncInProgressRef = useRef(false);

  const performSync = useCallback(async () => {
    if (!session || syncInProgressRef.current) return;
    
    const queue = getSyncQueue();
    if (Object.keys(queue).length === 0) return;

    try {
      syncInProgressRef.current = true;
      console.log('SyncQueue: Starting background flush...');
      
      const count = await flushSyncQueue(
        supabase,
        (raceId) => {
          console.log(`SyncQueue: Successfully synced prediction for race ${raceId}`);
        },
        (raceId, outcome) => {
          if (outcome === 'pending') {
            showNotification('Your pick didn\'t sync before the race locked, so it\'s been sent to the admins to approve.', 'warning');
          } else if (outcome === 'already_saved' || outcome === 'not_locked') {
            // Nothing lost: a pick is already on the leaderboard.
          } else if (outcome !== 'failed') {
            showNotification(`Prediction for race ${raceId} was locked and could not be synced.`, 'warning');
          }
        }
      );

      if (count > 0) {
        showNotification(`Successfully synced ${count} offline prediction(s)!`, 'success');
      }
    } catch (err) {
      console.error('SyncQueue: Flush error:', err);
    } finally {
      syncInProgressRef.current = false;
    }
  }, [session, supabase, showNotification]);

  useEffect(() => {
    // 1. Flush on mount/auth change
    if (session) {
      performSync();
    }

    // 2. Flush when coming back online
    const handleOnline = () => {
      console.log('SyncQueue: Network restored, triggering sync...');
      performSync();
    };

    window.addEventListener('online', handleOnline);

    // 3. Flush when the app or tab comes back to the foreground, and keep
    // retrying every minute while something is still waiting.
    const handleVisible = () => {
      if (document.visibilityState === 'visible') performSync();
    };
    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener(SYNC_REQUEST_EVENT, handleOnline);
    const interval = window.setInterval(() => {
      if (Object.keys(getSyncQueue()).length > 0) performSync();
    }, 60_000);

    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener(SYNC_REQUEST_EVENT, handleOnline);
      window.clearInterval(interval);
    };
  }, [session, performSync]);

  return { triggerSync: performSync };
}
