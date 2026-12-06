import { STORAGE_KEYS } from './storage';

/**
 * Cached "is the season over?" state, keyed by season.
 *
 * Season completion is only known after the results fetch resolves, so pages that
 * start from `false` render their in-season UI first ("Predictions Closed", no FINAL
 * badge, no champion card) and then swap to the season-end UI a moment later. Reading
 * this cache synchronously in the initial state lets every page render its final
 * state on the first paint; the async check still runs and corrects it.
 */
export interface SeasonStatus {
  season: number;
  finished: boolean;
  champion: string | null;
}

export function readSeasonStatus(season: number): SeasonStatus | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CACHE_SEASON_STATUS);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SeasonStatus>;
    if (!parsed || parsed.season !== season || typeof parsed.finished !== 'boolean') return null;
    return {
      season,
      finished: parsed.finished,
      champion: parsed.finished && typeof parsed.champion === 'string' ? parsed.champion : null,
    };
  } catch {
    return null;
  }
}

/**
 * Store the season status. When `champion` is omitted, an already cached champion
 * for the same finished season is kept, so pages that only know completion (rankings,
 * leagues) don't wipe the champion the home page worked out.
 */
export function writeSeasonStatus(season: number, finished: boolean, champion?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const previous = readSeasonStatus(season);
    const nextChampion = !finished
      ? null
      : champion !== undefined
        ? champion
        : previous?.champion ?? null;
    const next: SeasonStatus = { season, finished, champion: nextChampion };
    localStorage.setItem(STORAGE_KEYS.CACHE_SEASON_STATUS, JSON.stringify(next));
  } catch {
    // Storage full or unavailable: the page simply falls back to the async check.
  }
}
