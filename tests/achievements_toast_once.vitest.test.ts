import { describe, it, expect, beforeEach } from 'vitest';
import { takeUnannounced } from '@/lib/hooks/use-achievements';

describe('takeUnannounced', () => {
  beforeEach(() => localStorage.clear());

  it('announces a badge only once per device', () => {
    expect(takeUnannounced('achievements_v2_u1', ['hat_trick', 'race_winner'])).toEqual(['hat_trick', 'race_winner']);
    expect(takeUnannounced('achievements_v2_u1', ['hat_trick'])).toEqual([]);
    expect(takeUnannounced('achievements_v2_u1', ['hat_trick', 'champion'])).toEqual(['champion']);
  });

  it('keeps players separate', () => {
    takeUnannounced('achievements_v2_u1', ['hat_trick']);
    expect(takeUnannounced('achievements_v2_u2', ['hat_trick'])).toEqual(['hat_trick']);
  });
});
