-- Late pick requests
-- When a pick made before the lock fails to sync (e.g. an expired session)
-- and only reaches the server after the race has locked, the client sends it
-- here instead of dropping it. The time the player says they made it is only a
-- claim (anything on the device can be edited), so it never counts on its own:
-- an admin reviews it and approves or rejects. Admins get a push notification.

CREATE TABLE IF NOT EXISTS public.late_pick_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  race_id TEXT NOT NULL,
  p10_driver_id TEXT NOT NULL,
  dnf_driver_id TEXT NOT NULL,
  claimed_at TIMESTAMP WITH TIME ZONE NOT NULL,
  submitted_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by UUID REFERENCES public.profiles(id),
  reviewed_at TIMESTAMP WITH TIME ZONE,
  UNIQUE (user_id, race_id)
);

ALTER TABLE public.late_pick_requests ENABLE ROW LEVEL SECURITY;

-- Players see their own; admins see all. Writes only go through the RPCs below.
DROP POLICY IF EXISTS "Players see own late picks" ON public.late_pick_requests;
CREATE POLICY "Players see own late picks" ON public.late_pick_requests
  FOR SELECT USING (
    auth.uid() = user_id
    OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin IS TRUE)
  );

-- Player: submit a pick that missed the lock.
CREATE OR REPLACE FUNCTION public.submit_late_pick(
  p_race_id TEXT,
  p_p10_driver_id TEXT,
  p_dnf_driver_id TEXT,
  p_claimed_at TIMESTAMP WITH TIME ZONE
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_start TIMESTAMP WITH TIME ZONE;
  v_lock TIMESTAMP WITH TIME ZONE;
  v_name TEXT;
  v_race TEXT;
  v_id UUID;
  v_admin RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_p10_driver_id, '') = '' OR coalesce(p_dnf_driver_id, '') = '' THEN
    RAISE EXCEPTION 'Both P10 and DNF picks are required';
  END IF;

  SELECT start_time, race_name INTO v_start, v_race FROM public.races WHERE id = p_race_id;
  IF v_start IS NULL THEN
    RAISE EXCEPTION 'Unknown race';
  END IF;
  v_lock := v_start + INTERVAL '2 minutes';

  -- Only for races that are actually locked, and only for a week after.
  IF now() <= v_lock THEN
    RETURN 'not_locked';
  END IF;
  IF now() > v_start + INTERVAL '7 days' THEN
    RETURN 'too_late';
  END IF;
  -- The claim has to be before the lock and can't be in the future.
  IF p_claimed_at IS NULL OR p_claimed_at > v_lock OR p_claimed_at > now() THEN
    RETURN 'claim_after_lock';
  END IF;
  -- A pick already on the leaderboard wins.
  IF EXISTS (SELECT 1 FROM public.predictions WHERE user_id = v_uid AND race_id = p_race_id) THEN
    RETURN 'already_saved';
  END IF;
  -- Don't reopen a request an admin already decided.
  IF EXISTS (SELECT 1 FROM public.late_pick_requests
             WHERE user_id = v_uid AND race_id = p_race_id AND status <> 'pending') THEN
    RETURN 'already_reviewed';
  END IF;

  INSERT INTO public.late_pick_requests (user_id, race_id, p10_driver_id, dnf_driver_id, claimed_at)
  VALUES (v_uid, p_race_id, p_p10_driver_id, p_dnf_driver_id, p_claimed_at)
  ON CONFLICT (user_id, race_id) DO UPDATE
    SET p10_driver_id = EXCLUDED.p10_driver_id,
        dnf_driver_id = EXCLUDED.dnf_driver_id,
        claimed_at = EXCLUDED.claimed_at,
        submitted_at = timezone('utc'::text, now())
  RETURNING id INTO v_id;

  SELECT coalesce(username, 'A player') INTO v_name FROM public.profiles WHERE id = v_uid;

  -- One notification per admin; the notifications insert trigger sends the push.
  FOR v_admin IN SELECT id FROM public.profiles WHERE is_admin IS TRUE LOOP
    INSERT INTO public.notifications (user_id, title, body, type, data)
    VALUES (
      v_admin.id,
      'Late pick to review',
      v_name || '''s ' || coalesce(v_race, p_race_id) || ' pick didn''t sync before the lock. Tap to review.',
      'late_pick',
      jsonb_build_object('url', '/admin', 'request_id', v_id::text, 'race_id', p_race_id)
    );
  END LOOP;

  RETURN 'pending';
END;
$$;

REVOKE ALL ON FUNCTION public.submit_late_pick(TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_late_pick(TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) TO authenticated;

-- Admin: approve (adds the prediction past the lock) or reject.
CREATE OR REPLACE FUNCTION public.admin_review_late_pick(
  p_request_id UUID,
  p_approve BOOLEAN
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.late_pick_requests;
  v_race TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin IS TRUE) THEN
    RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req FROM public.late_pick_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Request not found';
  END IF;
  IF v_req.status <> 'pending' THEN
    RETURN v_req.status;
  END IF;

  IF p_approve THEN
    PERFORM public.admin_upsert_prediction(v_req.user_id, v_req.race_id, v_req.p10_driver_id, v_req.dnf_driver_id);
  END IF;

  UPDATE public.late_pick_requests
    SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
        reviewed_by = auth.uid(),
        reviewed_at = timezone('utc'::text, now())
    WHERE id = p_request_id;

  SELECT race_name INTO v_race FROM public.races WHERE id = v_req.race_id;
  INSERT INTO public.notifications (user_id, title, body, type, data)
  VALUES (
    v_req.user_id,
    CASE WHEN p_approve THEN 'Your pick was accepted' ELSE 'Your late pick wasn''t accepted' END,
    CASE WHEN p_approve
      THEN 'Your ' || coalesce(v_race, v_req.race_id) || ' pick is on the leaderboard.'
      ELSE 'Your ' || coalesce(v_race, v_req.race_id) || ' pick arrived after the lock and wasn''t counted.'
    END,
    'late_pick_result',
    jsonb_build_object('url', '/leaderboard', 'race_id', v_req.race_id)
  );

  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_late_pick(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_late_pick(UUID, BOOLEAN) TO authenticated;
