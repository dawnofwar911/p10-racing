import { describe, it, expect } from 'vitest';
import {
  ACHIEVEMENTS,
  computeRaceWinners,
  computeSeasonChampions,
  evaluateGlobalAchievements,
  GlobalSeasonData
} from '@/lib/achievements';
import { isSeasonComplete } from '@/lib/utils/races';
import { SimplifiedResults } from '@/lib/types';
import { UserPredictions } from '@/lib/scoring';

// Grid where driver "dN" finishes PN; firstDnf defaults to d20.
const grid = (firstDnf: string | null = 'd20'): SimplifiedResults => ({
  positions: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`d${i + 1}`, i + 1])),
  firstDnf
});

const season = (overrides: Partial<GlobalSeasonData> & { predictionsByUser: Record<string, UserPredictions> }): GlobalSeasonData => ({
  season: 2026,
  isComplete: true,
  raceResultsMap: { '1': grid(), '2': grid(), '3': grid() },
  eligibleUserIds: Object.keys(overrides.predictionsByUser),
  ...overrides
});

describe('Global achievement definitions', () => {
  it('defines every new tier with a unique id', () => {
    const ids = ACHIEVEMENTS.map(a => a.id);
    ['champion', 'back_to_back', 'dynasty', 'race_winner', 'hat_trick'].forEach(id => expect(ids).toContain(id));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('computeRaceWinners', () => {
  it('picks the top scorer of each round', () => {
    const preds: Record<string, UserPredictions> = {
      alice: { '1': { p10: 'd10', dnf: 'd1' } },   // 25
      bob: { '1': { p10: 'd9', dnf: 'd1' } }       // 18
    };
    expect(computeRaceWinners({ '1': grid() }, preds, ['alice', 'bob'])).toEqual({ '1': ['alice'] });
  });

  it('counts every tied top scorer as a winner', () => {
    const preds: Record<string, UserPredictions> = {
      alice: { '1': { p10: 'd9', dnf: 'd1' } },   // 18
      bob: { '1': { p10: 'd11', dnf: 'd1' } },    // 18
      cara: { '1': { p10: 'd1', dnf: 'd2' } }     // 1
    };
    expect(computeRaceWinners({ '1': grid() }, preds, ['alice', 'bob', 'cara'])['1'].sort()).toEqual(['alice', 'bob']);
  });

  it('includes DNF points in the race score', () => {
    const preds: Record<string, UserPredictions> = {
      alice: { '1': { p10: 'd10', dnf: 'd1' } },  // 25
      bob: { '1': { p10: 'd12', dnf: 'd20' } }    // 15 + 25 = 40
    };
    expect(computeRaceWinners({ '1': grid('d20') }, preds, ['alice', 'bob'])['1']).toEqual(['bob']);
  });

  it('only considers eligible players who predicted that round', () => {
    const preds: Record<string, UserPredictions> = {
      tester: { '1': { p10: 'd10', dnf: 'd20' } },
      alice: { '1': { p10: 'd9', dnf: 'd1' }, '2': { p10: 'd1', dnf: 'd2' } }
    };
    const winners = computeRaceWinners({ '1': grid(), '2': grid(), '3': grid() }, preds, ['alice']);
    expect(winners).toEqual({ '1': ['alice'], '2': ['alice'] });
  });
});

describe('computeSeasonChampions', () => {
  const preds: Record<string, UserPredictions> = {
    alice: { '1': { p10: 'd10', dnf: 'd1' }, '2': { p10: 'd10', dnf: 'd1' } }, // 50
    bob: { '1': { p10: 'd9', dnf: 'd1' }, '2': { p10: 'd9', dnf: 'd1' } }      // 36
  };

  it('crowns the top of the final standings', () => {
    expect(computeSeasonChampions(season({ predictionsByUser: preds }))).toEqual(['alice']);
  });

  it('crowns nobody while the season is unfinished', () => {
    expect(computeSeasonChampions(season({ predictionsByUser: preds, isComplete: false }))).toEqual([]);
  });

  it('treats a tie for first as co-champions', () => {
    const tied = { ...preds, cara: preds.alice };
    expect(computeSeasonChampions(season({ predictionsByUser: tied })).sort()).toEqual(['alice', 'cara']);
  });

  it('ignores ineligible (test) accounts', () => {
    const withTester = { ...preds, tester: { '1': { p10: 'd10', dnf: 'd20' }, '2': { p10: 'd10', dnf: 'd20' } } };
    expect(computeSeasonChampions(season({ predictionsByUser: withTester, eligibleUserIds: ['alice', 'bob'] }))).toEqual(['alice']);
  });
});

describe('evaluateGlobalAchievements', () => {
  it('awards race_winner with the first winning round, and hat_trick after 3 wins', () => {
    const preds: Record<string, UserPredictions> = {
      alice: { '1': { p10: 'd10', dnf: 'd1' }, '2': { p10: 'd10', dnf: 'd1' }, '3': { p10: 'd10', dnf: 'd1' } },
      bob: { '1': { p10: 'd9', dnf: 'd1' }, '2': { p10: 'd9', dnf: 'd1' }, '3': { p10: 'd9', dnf: 'd1' } }
    };
    const unlocks = evaluateGlobalAchievements('alice', [season({ predictionsByUser: preds, isComplete: false })]);
    expect(unlocks).toEqual([
      { id: 'race_winner', round: '2026_1' },
      { id: 'hat_trick', round: '2026_3' }
    ]);
    expect(evaluateGlobalAchievements('bob', [season({ predictionsByUser: preds, isComplete: false })])).toEqual([]);
  });

  it('does not award hat_trick for only 2 race wins', () => {
    const preds: Record<string, UserPredictions> = {
      alice: { '1': { p10: 'd10', dnf: 'd1' }, '2': { p10: 'd10', dnf: 'd1' }, '3': { p10: 'd1', dnf: 'd2' } },
      bob: { '1': { p10: 'd9', dnf: 'd1' }, '2': { p10: 'd9', dnf: 'd1' }, '3': { p10: 'd9', dnf: 'd1' } }
    };
    const ids = evaluateGlobalAchievements('alice', [season({ predictionsByUser: preds, isComplete: false })]).map(u => u.id);
    expect(ids).toContain('race_winner');
    expect(ids).not.toContain('hat_trick');
  });

  it('awards champion, back_to_back and dynasty by number of titles across seasons', () => {
    const preds: Record<string, UserPredictions> = {
      alice: { '1': { p10: 'd10', dnf: 'd1' } },
      bob: { '1': { p10: 'd9', dnf: 'd1' } }
    };
    const s = (year: number, isComplete = true) => season({ season: year, isComplete, raceResultsMap: { '1': grid() }, predictionsByUser: preds });

    const ids = (seasons: GlobalSeasonData[]) => evaluateGlobalAchievements('alice', seasons).map(u => u.id);
    expect(ids([s(2026)])).toEqual(['race_winner', 'champion']);
    expect(ids([s(2026), s(2027)])).toEqual(['race_winner', 'champion', 'back_to_back']);
    // Race wins accumulate across seasons too (3 wins = hat-trick)
    expect(ids([s(2028), s(2026), s(2027)])).toEqual(['race_winner', 'hat_trick', 'champion', 'back_to_back', 'dynasty']);
    // An unfinished season is not a title
    expect(ids([s(2026), s(2027, false)])).not.toContain('back_to_back');

    const unlocks = evaluateGlobalAchievements('alice', [s(2027), s(2026)]);
    expect(unlocks.find(u => u.id === 'champion')?.round).toBe('2026');
    expect(unlocks.find(u => u.id === 'back_to_back')?.round).toBe('2027');
  });

  it('never awards an ineligible player', () => {
    const preds: Record<string, UserPredictions> = { tester: { '1': { p10: 'd10', dnf: 'd1' } } };
    expect(evaluateGlobalAchievements('tester', [season({ predictionsByUser: preds, raceResultsMap: { '1': grid() }, eligibleUserIds: [] })])).toEqual([]);
  });
});

describe('isSeasonComplete', () => {
  it('needs results for every calendar round', () => {
    expect(isSeasonComplete(23, 23)).toBe(true);
    expect(isSeasonComplete(22, 23)).toBe(false);
    expect(isSeasonComplete(0, 0)).toBe(false);
    expect(isSeasonComplete(5, 0)).toBe(false);
  });
});
