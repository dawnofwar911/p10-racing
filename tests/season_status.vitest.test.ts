import { describe, it, expect, beforeEach } from 'vitest';
import { readSeasonStatus, writeSeasonStatus } from '@/lib/utils/season-status';
import { STORAGE_KEYS } from '@/lib/utils/storage';

describe('season status cache', () => {
  beforeEach(() => localStorage.clear());

  it('returns null when nothing is cached', () => {
    expect(readSeasonStatus(2026)).toBeNull();
  });

  it('round-trips a finished season with its champion', () => {
    writeSeasonStatus(2026, true, 'JamesB');
    expect(readSeasonStatus(2026)).toEqual({ season: 2026, finished: true, champion: 'JamesB' });
  });

  it('ignores a cache from another season', () => {
    writeSeasonStatus(2025, true, 'Someone');
    expect(readSeasonStatus(2026)).toBeNull();
  });

  it('keeps the cached champion when a page only knows completion', () => {
    writeSeasonStatus(2026, true, 'JamesB');
    writeSeasonStatus(2026, true);
    expect(readSeasonStatus(2026)?.champion).toBe('JamesB');
  });

  it('clears the champion when the season is not finished', () => {
    writeSeasonStatus(2026, true, 'JamesB');
    writeSeasonStatus(2026, false);
    expect(readSeasonStatus(2026)).toEqual({ season: 2026, finished: false, champion: null });
  });

  it('survives corrupt storage', () => {
    localStorage.setItem(STORAGE_KEYS.CACHE_SEASON_STATUS, '{not json');
    expect(readSeasonStatus(2026)).toBeNull();
  });
});
