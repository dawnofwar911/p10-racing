/**
 * P10 Racing - Achievement System Definitions
 */

import { calculateRacePoints, calculateSeasonPoints, UserPredictions } from './scoring';
import { SimplifiedResults } from './types';

export interface Achievement {
  id: string;
  name: string;
  description: string;
  icon: string; // Emoji or Lucide icon name
  color: string;
}

export const ACHIEVEMENTS: Achievement[] = [
  {
    id: 'bullseye',
    name: 'Bullseye',
    description: 'Guess the exact P10 finisher (25 pts) for the first time.',
    icon: '🎯',
    color: '#e10600'
  },
  {
    id: 'perfect_weekend',
    name: 'Perfect Weekend',
    description: 'Guess both P10 and First DNF correctly in a single race.',
    icon: '🏆',
    color: '#e10600'
  },
  {
    id: 'midfield_master',
    name: 'Midfield Master',
    description: 'Guess the exact P10 finisher in 3 different races.',
    icon: '👑',
    color: '#FFD700'
  },
  {
    id: 'midfield_streak',
    name: 'Midfield Streak',
    description: 'Finish in the "Midfield Zone" (P8–P12) for 3 consecutive races.',
    icon: '🔥',
    color: '#FF8C00'
  },
  {
    id: 'season_pro',
    name: 'Season Professional',
    description: 'Earn double-digit points (10+) in 10 different races.',
    icon: '📈',
    color: '#1E90FF'
  },
  {
    id: 'centurion',
    name: 'The Centurion',
    description: 'Reach 100 total points in a single season.',
    icon: '💯',
    color: '#4CAF50'
  },
  {
    id: 'survivor',
    name: 'Survivor',
    description: 'Correctly predict a DNF in a race with at least 3 retirements.',
    icon: '🛠️',
    color: '#8B0000'
  },
  {
    id: 'race_winner',
    name: 'Race Winner',
    description: 'Top-score the global leaderboard on a Grand Prix weekend.',
    icon: '🥇',
    color: '#DAA520'
  },
  {
    id: 'hat_trick',
    name: 'Hat-trick',
    description: 'Top-score the global leaderboard on 3 Grand Prix weekends.',
    icon: '🎩',
    color: '#9C27B0'
  },
  {
    id: 'champion',
    name: 'Champion',
    description: 'Finish 1st in the final global standings of a season.',
    icon: '🏅',
    color: '#FFD700'
  },
  {
    id: 'back_to_back',
    name: 'Back-to-Back',
    description: 'Win 2 global season titles.',
    icon: '✌️',
    color: '#C0C0C0'
  },
  {
    id: 'dynasty',
    name: 'Dynasty',
    description: 'Win 3 global season titles.',
    icon: '🏰',
    color: '#6A0DAD'
  }
];

export interface UnlockedAchievement {
  achievementId: string;
  unlockedAt: string; // ISO Date
  round?: string; // Round where it was unlocked
}

/**
 * Evaluates a player's history to find newly unlocked achievements.
 */
export function evaluateAchievements(
  history: { 
    round: string, 
    points: number, 
    p10Pos: number, 
    dnfCorrect: boolean,
    totalSoFar: number 
  }[]
): string[] {
  const unlockedIds: string[] = [];

  // 1. Bullseye (First exact P10)
  if (history.some(h => h.p10Pos === 10)) {
    unlockedIds.push('bullseye');
  }

  // 2. Perfect Weekend
  if (history.some(h => h.p10Pos === 10 && h.dnfCorrect)) {
    unlockedIds.push('perfect_weekend');
  }

  // 3. Midfield Master (3 exact P10s)
  const exactP10Count = history.filter(h => h.p10Pos === 10).length;
  if (exactP10Count >= 3) {
    unlockedIds.push('midfield_master');
  }

  // 4. Midfield Streak (3 consecutive races within 2 pos of P10)
  let consecutiveMidfield = 0;
  let maxConsecutive = 0;
  history.forEach(h => {
    // Distance of 2 from P10 (P8-P12)
    if (Math.abs(h.p10Pos - 10) <= 2) { // Criteria: P10 position within +/- 2 (P8-P12)
      consecutiveMidfield++;
      maxConsecutive = Math.max(maxConsecutive, consecutiveMidfield);
    } else {
      consecutiveMidfield = 0;
    }
  });
  if (maxConsecutive >= 3) {
    unlockedIds.push('midfield_streak');
  }

  // 5. Season Professional (10 total races within 4 pos of P10)
  const totalRacesHighQuality = history.filter(h => Math.abs(h.p10Pos - 10) <= 4).length; // Criteria: P10 position within +/- 4 (P6-P14)
  if (totalRacesHighQuality >= 10) {
    unlockedIds.push('season_pro');
  }

  // 6. The Centurion (100 total points)
  if (history.length > 0 && history[history.length - 1].totalSoFar >= 100) {
    unlockedIds.push('centurion');
  }

  return unlockedIds;
}

/**
 * Global (leaderboard-wide) achievements need every player's scores, not just
 * the current player's history. One entry per season that has verified results.
 */
export interface GlobalSeasonData {
  season: number;
  /** Same rule as the leaderboard FINAL badge: every calendar round has results. */
  isComplete: boolean;
  /** Grand Prix results keyed by round (verified_results only hold GP rounds, never sprints). */
  raceResultsMap: { [round: string]: SimplifiedResults };
  /** Predictions for this season keyed by user id (see mapPredictionsByUser). */
  predictionsByUser: Record<string, UserPredictions>;
  /** Players ranked on the global leaderboard (test accounts already filtered out). */
  eligibleUserIds: string[];
}

export interface GlobalAchievementUnlock {
  id: string;
  /** Where it was first earned: "<season>_<round>" for race wins, "<season>" for titles. */
  round?: string;
}

/**
 * Top scorer(s) for every round with results, among eligible players who made a
 * prediction for that round. Ties: every tied top scorer is a winner.
 */
export function computeRaceWinners(
  raceResultsMap: { [round: string]: SimplifiedResults },
  predictionsByUser: Record<string, UserPredictions>,
  eligibleUserIds: string[]
): Record<string, string[]> {
  const winners: Record<string, string[]> = {};
  Object.keys(raceResultsMap).forEach(round => {
    const results = raceResultsMap[round];
    if (!results) return;
    let best = -1;
    let roundWinners: string[] = [];
    eligibleUserIds.forEach(userId => {
      const prediction = predictionsByUser[userId]?.[round];
      if (!prediction) return;
      const { total } = calculateRacePoints(prediction, results);
      if (total > best) {
        best = total;
        roundWinners = [userId];
      } else if (total === best) {
        roundWinners.push(userId);
      }
    });
    if (roundWinners.length > 0) winners[round] = roundWinners;
  });
  return winners;
}

/**
 * Season champion(s): the top of the final global standings, using the same
 * calculateSeasonPoints totals the leaderboard ranks by. Only for completed
 * seasons. Ties for the top total are co-champions. Nobody wins a season in
 * which no one scored.
 */
export function computeSeasonChampions(season: GlobalSeasonData): string[] {
  if (!season.isComplete) return [];
  let best = 0;
  let champions: string[] = [];
  season.eligibleUserIds.forEach(userId => {
    const { totalPoints } = calculateSeasonPoints(season.predictionsByUser[userId] || {}, season.raceResultsMap);
    if (totalPoints <= 0) return;
    if (totalPoints > best) {
      best = totalPoints;
      champions = [userId];
    } else if (totalPoints === best) {
      champions.push(userId);
    }
  });
  return champions;
}

/**
 * Evaluates the global achievements (race wins and season titles) for one player
 * across every season provided. Retroactive: it looks at all completed rounds and
 * seasons, so anyone who already qualifies unlocks on their next sync.
 */
export function evaluateGlobalAchievements(
  userId: string,
  seasons: GlobalSeasonData[]
): GlobalAchievementUnlock[] {
  const unlocks: GlobalAchievementUnlock[] = [];
  const raceWins: string[] = [];
  const titles: string[] = [];

  [...seasons].sort((a, b) => a.season - b.season).forEach(season => {
    if (!season.eligibleUserIds.includes(userId)) return;

    const winners = computeRaceWinners(season.raceResultsMap, season.predictionsByUser, season.eligibleUserIds);
    Object.keys(winners)
      .sort((a, b) => parseInt(a) - parseInt(b))
      .forEach(round => {
        if (winners[round].includes(userId)) raceWins.push(`${season.season}_${round}`);
      });

    if (computeSeasonChampions(season).includes(userId)) titles.push(`${season.season}`);
  });

  if (raceWins.length >= 1) unlocks.push({ id: 'race_winner', round: raceWins[0] });
  if (raceWins.length >= 3) unlocks.push({ id: 'hat_trick', round: raceWins[2] });
  if (titles.length >= 1) unlocks.push({ id: 'champion', round: titles[0] });
  if (titles.length >= 2) unlocks.push({ id: 'back_to_back', round: titles[1] });
  if (titles.length >= 3) unlocks.push({ id: 'dynasty', round: titles[2] });

  return unlocks;
}
