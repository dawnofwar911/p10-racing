import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getSyncQueue, addToSyncQueue, removeFromSyncQueue, flushSyncQueue } from '@/lib/utils/sync-queue';
import { STORAGE_KEYS } from '@/lib/utils/storage';
import { http, HttpResponse } from 'msw';
import { server } from './setup';

// Mock Capacitor plugins
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: vi.fn(() => Promise.resolve({ display: 'granted' })),
    schedule: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
  },
}));

describe('Sync Queue Logic Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('should start with an empty queue', () => {
    const queue = getSyncQueue();
    expect(queue).toEqual({});
  });

  it('should add to the sync queue and persist to localStorage', async () => {
    const payload = {
      user_id: 'user1',
      race_id: '2026_1',
      p10_driver_id: 'verstappen',
      dnf_driver_id: 'perez',
      updated_at: new Date().toISOString()
    };

    await addToSyncQueue(payload);
    
    const queue = getSyncQueue();
    expect(queue['2026_1']).toEqual(payload);
    expect(localStorage.getItem(STORAGE_KEYS.SYNC_QUEUE)).toContain('verstappen');
  });

  it('should remove from the sync queue', async () => {
    const payload = {
      user_id: 'user1',
      race_id: '2026_1',
      p10_driver_id: 'verstappen',
      dnf_driver_id: 'perez',
      updated_at: new Date().toISOString()
    };

    await addToSyncQueue(payload);
    expect(getSyncQueue()['2026_1']).toBeDefined();

    await removeFromSyncQueue('2026_1');
    expect(getSyncQueue()['2026_1']).toBeUndefined();
  });

  it('should flush the queue to Supabase via MSW', async () => {
    const payload = {
      user_id: 'user1',
      race_id: '2026_1',
      p10_driver_id: 'verstappen',
      dnf_driver_id: 'perez',
      updated_at: new Date().toISOString()
    };

    await addToSyncQueue(payload);

    // Mock Supabase upsert
    server.use(
      http.post('*/rest/v1/predictions', () => {
        return new HttpResponse(null, { status: 201 });
      })
    );

    const mockSupabase = {
      from: vi.fn().mockReturnThis(),
      upsert: vi.fn().mockResolvedValue({ error: null })
    } as any;

    const onSuccess = vi.fn();
    const onLocked = vi.fn();

    const count = await flushSyncQueue(mockSupabase, onSuccess, onLocked);

    expect(count).toBe(1);
    expect(onSuccess).toHaveBeenCalledWith('2026_1');
    expect(getSyncQueue()).toEqual({});
  });

  it('should dispatch SYNC_COMPLETE_EVENT on successful flush', async () => {
    const { SYNC_COMPLETE_EVENT } = await import('@/lib/utils/sync-queue');
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    
    const payload = {
      user_id: 'user1',
      race_id: '2026_1',
      p10_driver_id: 'verstappen',
      dnf_driver_id: 'perez',
      updated_at: new Date().toISOString()
    };

    await addToSyncQueue(payload);

    const mockSupabase = {
      from: vi.fn().mockReturnThis(),
      upsert: vi.fn().mockResolvedValue({ error: null })
    } as any;

    await flushSyncQueue(mockSupabase, vi.fn(), vi.fn());

    expect(dispatchSpy).toHaveBeenCalled();
    const event = dispatchSpy.mock.calls
      .map(c => c[0] as CustomEvent)
      .find(e => e.type === SYNC_COMPLETE_EVENT) as CustomEvent;
    expect(event.type).toBe(SYNC_COMPLETE_EVENT);
    expect(event.detail.count).toBe(1);
    
    dispatchSpy.mockRestore();
  });

  it('should handle locked predictions during flush', async () => {
    const payload = {
      user_id: 'user1',
      race_id: '2026_1',
      p10_driver_id: 'verstappen',
      dnf_driver_id: 'perez',
      updated_at: new Date().toISOString()
    };

    await addToSyncQueue(payload);

    const rpc = vi.fn().mockResolvedValue({ data: 'pending', error: null });
    const mockSupabase = {
      from: vi.fn().mockReturnThis(),
      upsert: vi.fn().mockResolvedValue({ 
        error: { message: 'Predictions are locked for this race' } 
      }),
      rpc,
    } as any;

    const onSuccess = vi.fn();
    const onLocked = vi.fn();

    const count = await flushSyncQueue(mockSupabase, onSuccess, onLocked);

    expect(count).toBe(0);
    // Sent to the admins with the time the pick was made on the device
    expect(rpc).toHaveBeenCalledWith('submit_late_pick', {
      p_race_id: '2026_1',
      p_p10_driver_id: 'verstappen',
      p_dnf_driver_id: 'perez',
      p_claimed_at: payload.updated_at,
    });
    expect(onLocked).toHaveBeenCalledWith('2026_1', 'pending');
    expect(getSyncQueue()).toEqual({}); // Removed once the request is filed
  });

  it('keeps a locked pick queued if the late-pick request fails to send', async () => {
    const payload = {
      user_id: 'user1',
      race_id: '2026_2',
      p10_driver_id: 'gasly',
      dnf_driver_id: 'stroll',
      updated_at: new Date().toISOString()
    };
    await addToSyncQueue(payload);

    const mockSupabase = {
      from: vi.fn().mockReturnThis(),
      upsert: vi.fn().mockResolvedValue({ error: { message: 'Predictions are locked.' } }),
      rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'network' } }),
    } as any;

    const onLocked = vi.fn();
    await flushSyncQueue(mockSupabase, vi.fn(), onLocked);

    expect(onLocked).toHaveBeenCalledWith('2026_2', 'failed');
    expect(getSyncQueue()['2026_2']).toEqual(payload);
  });

  describe('withTimeout Utility', () => {
    it('should resolve if the promise completes before timeout', async () => {
      const { withTimeout } = await import('@/lib/utils/sync-queue');
      const promise = Promise.resolve('success');
      const result = await withTimeout(promise, 100);
      expect(result).toBe('success');
    });

    it('should reject if the promise takes too long', async () => {
      const { withTimeout } = await import('@/lib/utils/sync-queue');
      const slowPromise = new Promise(resolve => setTimeout(() => resolve('too slow'), 200));
      
      await expect(withTimeout(slowPromise, 50)).rejects.toThrow('Request timed out');
    });
  });

  it('refreshes the session and retries once when the token has expired', async () => {
    const { flushSyncQueue, addToSyncQueue, isPendingSync } = await import('@/lib/utils/sync-queue');
    await addToSyncQueue({ user_id: 'u1', race_id: '2026_23', p10_driver_id: 'gasly', dnf_driver_id: 'stroll', updated_at: 'now' });
    expect(isPendingSync('2026_23')).toBe(true);
    const upsert = vi.fn()
      .mockResolvedValueOnce({ error: { message: 'JWT expired', code: 'PGRST301' } })
      .mockResolvedValueOnce({ error: null });
    const refreshSession = vi.fn().mockResolvedValue({ error: null });
    const supabase = { from: vi.fn(() => ({ upsert })), auth: { refreshSession } };
    const onSuccess = vi.fn();
    const count = await flushSyncQueue(supabase as never, onSuccess, vi.fn());
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(count).toBe(1);
    expect(onSuccess).toHaveBeenCalledWith('2026_23');
    expect(isPendingSync('2026_23')).toBe(false);
  });

  it('classifies auth errors separately from other errors', async () => {
    const { isAuthError } = await import('@/lib/utils/sync-queue');
    expect(isAuthError({ code: 'PGRST301', message: 'JWT expired' })).toBe(true);
    expect(isAuthError({ message: 'This race has already started. Predictions are locked.' })).toBe(false);
    expect(isAuthError(null)).toBe(false);
  });
});
