'use client';

import { useCallback, useEffect, useState } from 'react';
import { Card, Spinner } from 'react-bootstrap';
import type { SupabaseClient } from '@supabase/supabase-js';
import HapticButton from '@/components/HapticButton';
import { triggerSuccessHaptic } from '@/lib/utils/haptics';
import { withTimeout } from '@/lib/utils/sync-queue';

interface Props {
  supabase: SupabaseClient;
  drivers: { id: string; name: string }[];
  onStatus: (s: { message: string; variant: string }) => void;
}

interface LatePick {
  id: string;
  user_id: string;
  race_id: string;
  p10_driver_id: string;
  dnf_driver_id: string;
  claimed_at: string;
  submitted_at: string;
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Picks that were made on a device before the lock but only reached the server
 * after it. The device time is a claim, so an admin decides.
 */
export default function AdminLatePicks({ supabase, drivers, onStatus }: Props) {
  const [items, setItems] = useState<LatePick[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [races, setRaces] = useState<Record<string, { name: string; start: string }>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await withTimeout(supabase
      .from('late_pick_requests')
      .select('id, user_id, race_id, p10_driver_id, dnf_driver_id, claimed_at, submitted_at')
      .eq('status', 'pending')
      .order('submitted_at', { ascending: true }));
    const rows = (data || []) as LatePick[];
    setItems(rows);
    if (rows.length === 0) return;
    const [{ data: profiles }, { data: raceRows }] = await Promise.all([
      withTimeout(supabase.from('profiles').select('id, username').in('id', [...new Set(rows.map(r => r.user_id))])),
      withTimeout(supabase.from('races').select('id, race_name, start_time').in('id', [...new Set(rows.map(r => r.race_id))])),
    ]);
    setNames(Object.fromEntries((profiles || []).map((p: { id: string; username: string | null }) => [p.id, p.username || 'Player'])));
    setRaces(Object.fromEntries((raceRows || []).map((r: { id: string; race_name: string; start_time: string }) => [r.id, { name: r.race_name, start: r.start_time }])));
  }, [supabase]);

  useEffect(() => {
    load().catch(e => console.error('Admin: load late picks failed', e));
  }, [load]);

  const driverName = (id: string) => drivers.find(d => d.id === id)?.name || id;

  const review = async (item: LatePick, approve: boolean) => {
    setBusy(item.id);
    const { error } = await supabase.rpc('admin_review_late_pick', { p_request_id: item.id, p_approve: approve });
    setBusy(null);
    const who = names[item.user_id] || 'Player';
    if (error) {
      onStatus({ message: `Couldn't update ${who}'s pick: ${error.message}`, variant: 'danger' });
      return;
    }
    triggerSuccessHaptic();
    setItems(prev => prev.filter(i => i.id !== item.id));
    onStatus({
      message: approve ? `Approved ${who}'s pick. It's on the leaderboard.` : `Rejected ${who}'s late pick.`,
      variant: approve ? 'success' : 'secondary',
    });
  };

  if (items.length === 0) return null;

  return (
    <Card className="f1-glass-card border-warning border-opacity-50 mb-4" data-testid="admin-late-picks">
      <div className="f1-card-header text-white">Late Picks to Review ({items.length})</div>
      <Card.Body className="p-3">
        {items.map(item => {
          const race = races[item.race_id];
          const minsBefore = race ? Math.round((new Date(race.start).getTime() - new Date(item.claimed_at).getTime()) / 60000) : null;
          return (
            <div key={item.id} className="border border-secondary border-opacity-50 rounded-3 p-3 mb-3">
              <div className="fw-bold text-white">{names[item.user_id] || 'Player'} · {race?.name || item.race_id}</div>
              <div className="small text-warning fw-bold">P10 {driverName(item.p10_driver_id)} · DNF {driverName(item.dnf_driver_id)}</div>
              <div className="extra-small text-muted mt-1">
                Made on device {fmt(item.claimed_at)}
                {minsBefore !== null && minsBefore > 0 ? ` (${minsBefore >= 120 ? `${Math.round(minsBefore / 60)}h` : `${minsBefore}m`} before lights out)` : ''}
                {' · '}Reached server {fmt(item.submitted_at)}
              </div>
              <div className="extra-small text-muted opacity-75">The device time can&apos;t be verified, so only approve if it looks genuine.</div>
              <div className="d-flex gap-2 mt-2">
                <HapticButton haptic="medium" variant="outline-success" size="sm" className="fw-bold rounded-pill flex-fill"
                  disabled={busy === item.id} onClick={() => review(item, true)}>
                  {busy === item.id ? <Spinner animation="border" size="sm" /> : 'APPROVE'}
                </HapticButton>
                <HapticButton haptic="light" variant="outline-danger" size="sm" className="fw-bold rounded-pill flex-fill"
                  disabled={busy === item.id} onClick={() => review(item, false)}>
                  REJECT
                </HapticButton>
              </div>
            </div>
          );
        })}
      </Card.Body>
    </Card>
  );
}
