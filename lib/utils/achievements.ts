import { createClient } from '@/lib/supabase/client';
import { STORAGE_KEYS } from './storage';
import {
  UnlockedAchievement,
  evaluateAchievements,
  GlobalSeasonData,
  GlobalAchievementUnlock
} from '@/lib/achievements';
import { fetchCalendar, ApiCalendarRace } from '@/lib/api';
import { CURRENT_SEASON } from '@/lib/data';
import { mapPredictionsByUser } from '@/lib/scoring';
import { DbPrediction, SimplifiedResults } from '@/lib/types';
import { isTestAccount } from './profiles';
import { isSeasonComplete } from './races';

/**
 * Loads unlocked achievements from localStorage or Supabase.
 */
export async function getUnlockedAchievements(userId?: string): Promise<UnlockedAchievement[]> {
  // 1. Try local cache first
  const cacheKey = userId ? `${STORAGE_KEYS.CACHE_ACHIEVEMENTS}_${userId}` : STORAGE_KEYS.CACHE_ACHIEVEMENTS;
  const cached = localStorage.getItem(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (e) {
      console.warn('Failed to parse cached achievements', e);
    }
  }

  // 2. If Auth user, fetch from Supabase
  if (userId) {
    const supabase = createClient();
    const { data, error } = await supabase
      .from('user_achievements')
      .select('achievement_id, unlocked_at, round')
      .eq('user_id', userId);

    if (data && !error) {
      const achievements: UnlockedAchievement[] = data.map(d => ({
        achievementId: d.achievement_id,
        unlockedAt: d.unlocked_at,
        round: d.round
      }));
      localStorage.setItem(cacheKey, JSON.stringify(achievements));
      return achievements;
    }
  }

  return [];
}

/**
 * Saves a new achievement.
 */
export async function unlockAchievement(achievementId: string, userId?: string, round?: string): Promise<void> {
  const newAchievement: UnlockedAchievement = {
    achievementId,
    unlockedAt: new Date().toISOString(),
    round
  };

  // 1. Update local cache
  const cacheKey = userId ? `${STORAGE_KEYS.CACHE_ACHIEVEMENTS}_${userId}` : STORAGE_KEYS.CACHE_ACHIEVEMENTS;
  const current = await getUnlockedAchievements(userId);
  if (current.some(a => a.achievementId === achievementId)) return; // Already unlocked

  const updated = [...current, newAchievement];
  localStorage.setItem(cacheKey, JSON.stringify(updated));

  // 2. If Auth user, sync to Supabase
  if (userId) {
    const supabase = createClient();
    await supabase.from('user_achievements').upsert({
      user_id: userId,
      achievement_id: achievementId,
      unlocked_at: newAchievement.unlockedAt,
      round
    }, { onConflict: 'user_id, achievement_id' });
  }
}

/**
 * Evaluates and syncs achievements based on race history.
 */
export async function syncAchievements(
  history: { round: string, points: number, p10Pos: number, dnfCorrect: boolean, totalSoFar: number }[],
  userId?: string,
  globalUnlocks: GlobalAchievementUnlock[] = []
): Promise<string[]> {
  const newlyUnlocked: string[] = [];
  const existing = await getUnlockedAchievements(userId);
  const existingIds = new Set(existing.map(a => a.achievementId));

  const evaluated: GlobalAchievementUnlock[] = [
    ...evaluateAchievements(history).map(id => ({ id })),
    ...globalUnlocks
  ];

  for (const { id, round } of evaluated) {
    if (!existingIds.has(id)) {
      await unlockAchievement(id, userId, round);
      existingIds.add(id);
      newlyUnlocked.push(id);
    }
  }

  return newlyUnlocked;
}

async function fetchSeasonCalendar(season: number): Promise<ApiCalendarRace[]> {
  const races = await fetchCalendar(season);
  if (races.length > 0 || season !== CURRENT_SEASON || typeof window === 'undefined') return races;
  // Same offline fallback fetchAllSimplifiedResults uses for the current season.
  try {
    const cached = localStorage.getItem(STORAGE_KEYS.CACHE_CALENDAR);
    const parsed = cached ? JSON.parse(cached) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Gathers what the global achievements need: every leaderboard player's predictions
 * and the verified results for the current season (already fetched by the caller)
 * plus any earlier seasons held in verified_results. Players are filtered exactly as
 * the global leaderboard does (test accounts hidden unless it is the current user).
 */
export async function fetchGlobalSeasonData(
  currentUserId: string,
  currentSeasonResults: { [round: string]: SimplifiedResults }
): Promise<GlobalSeasonData[]> {
  const supabase = createClient();

  const [{ data: profiles }, { data: pastVerified }] = await Promise.all([
    supabase.from('profiles').select('id, username'),
    supabase.from('verified_results').select('id, data').not('id', 'like', `${CURRENT_SEASON}_%`)
  ]);
  if (!profiles) return [];

  const eligibleUserIds = (profiles as { id: string; username: string }[])
    .filter(p => !isTestAccount(p.username) || p.id === currentUserId)
    .map(p => p.id);

  const resultsBySeason: Record<number, { [round: string]: SimplifiedResults }> = {
    [CURRENT_SEASON]: currentSeasonResults
  };
  (pastVerified as { id: string; data: SimplifiedResults }[] | null)?.forEach(v => {
    const [seasonStr, round] = v.id.split('_');
    const season = parseInt(seasonStr);
    if (!season || !round || season >= CURRENT_SEASON) return;
    if (!resultsBySeason[season]) resultsBySeason[season] = {};
    resultsBySeason[season][round] = v.data;
  });

  const seasons = Object.keys(resultsBySeason).map(Number);
  return Promise.all(seasons.map(async season => {
    const raceResultsMap = resultsBySeason[season];
    const [calendar, { data: predictions }] = await Promise.all([
      fetchSeasonCalendar(season),
      supabase.from('predictions').select('*').ilike('race_id', `${season}_%`) as unknown as Promise<{ data: DbPrediction[] | null }>
    ]);
    return {
      season,
      isComplete: isSeasonComplete(Object.keys(raceResultsMap).length, calendar.length),
      raceResultsMap,
      predictionsByUser: mapPredictionsByUser(predictions),
      eligibleUserIds
    };
  }));
}
