-- Security hardening (audit 2026-12-21). Closes ways to spam pushes, edit locked picks,
-- self-award global trophies and join private leagues without the code.

-- 1. Notification helpers: nobody signed out, and only admins from the app.
drop function if exists public.send_broadcast_notification(text, text, text, text);
create or replace function public.send_broadcast_notification(
  p_title text, p_body text, p_type text, p_url text default null, p_target_package text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated')
     and not exists (select 1 from public.profiles where id = auth.uid() and is_admin is true) then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  -- p_target_package limits delivery to one Android package (e.g. the old com.p10racing.app).
  insert into public.notifications (user_id, title, body, type, data)
  values (null, p_title, p_body, p_type,
          jsonb_strip_nulls(jsonb_build_object('url', p_url, 'target_package', p_target_package)));
end $$;

create or replace function public.send_test_notification(p_user_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated')
     and not exists (select 1 from public.profiles where id = auth.uid() and is_admin is true) then
    raise exception 'Admin only' using errcode = '42501';
  end if;
  perform public.send_notification_to_user(p_user_id, 'Test Notification',
    'If you see this, push notifications are working!', 'test', jsonb_build_object('url', '/'));
end $$;

alter function public.send_notification_to_user(uuid, text, text, text, jsonb) set search_path = public;
alter function public.mark_reminder_sent(text, uuid) set search_path = public;
alter function public.check_and_mark_notification_sent(text) set search_path = public;

revoke execute on function public.send_broadcast_notification(text, text, text, text, text) from public, anon;
revoke execute on function public.send_test_notification(uuid) from public, anon;
revoke execute on function public.send_notification_to_user(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.mark_reminder_sent(text, uuid) from public, anon, authenticated;
revoke execute on function public.check_and_mark_notification_sent(text) from public, anon, authenticated;
revoke execute on function public.delete_user_data() from public, anon;
grant execute on function public.send_broadcast_notification(text, text, text, text, text) to authenticated, service_role;
grant execute on function public.send_test_notification(uuid) to authenticated, service_role;
grant execute on function public.send_notification_to_user(uuid, text, text, text, jsonb) to service_role;
grant execute on function public.mark_reminder_sent(text, uuid) to service_role;
grant execute on function public.check_and_mark_notification_sent(text) to service_role;
grant execute on function public.delete_user_data() to authenticated, service_role;

-- 2. Pick lock: round 1 was never in races, and a race with published results is always locked.
insert into public.races (id, start_time, race_name)
values ('2026_1', '2026-03-08 04:00:00+00', 'Australian Grand Prix')
on conflict (id) do nothing;

create or replace function public.ensure_prediction_not_locked()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_start_time timestamptz;
begin
  if current_setting('p10.admin_override', true) = 'on' then
    return new;
  end if;
  if exists (select 1 from public.verified_results where id = new.race_id) then
    raise exception 'This race has already started. Predictions are locked.';
  end if;
  select start_time into v_start_time from public.races where id = new.race_id;
  if v_start_time is not null and now() > (v_start_time + interval '2 minutes') then
    raise exception 'This race has already started. Predictions are locked.';
  end if;
  return new;
end $$;

-- 3. Global trophies: checked against the global leaderboard, same rules as lib/achievements.ts
-- (ties count, test accounts excluded except when checking themselves, titles only for finished seasons).
create or replace function public.earned_global_achievement(p_user uuid, p_ach text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  s record;
  wins int := 0; titles int := 0;
  v_races int; v_results int; v_best int; v_mine int;
begin
  for s in select distinct split_part(race_id, '_', 1) season from predictions where user_id = p_user loop
    -- Race wins: top round score among eligible players who picked that round.
    select count(*) into v_mine from (
      select r.race_id, r.user_id, r.pts, max(r.pts) over (partition by r.race_id) best
      from (
        select p.race_id, p.user_id,
          case abs(coalesce((v.data->'positions'->>p.p10_driver_id)::int, 20) - 10)
            when 0 then 25 when 1 then 18 when 2 then 15 when 3 then 12 when 4 then 10
            when 5 then 8 when 6 then 6 when 7 then 4 when 8 then 2 else 1 end
          + case when coalesce(p.dnf_driver_id, '') <> '' and p.dnf_driver_id = v.data->>'firstDnf' then 25 else 0 end pts
        from predictions p
        join verified_results v on v.id = p.race_id
        join profiles pr on pr.id = p.user_id
        where split_part(p.race_id, '_', 1) = s.season
          and (pr.id = p_user or coalesce(pr.username, '') !~* '\m(tester|reviewer)\M')
      ) r
    ) x where x.user_id = p_user and x.pts = x.best;
    wins := wins + v_mine;

    -- Titles: only when every synced race of the season has results.
    select count(*) into v_races from races where split_part(id, '_', 1) = s.season;
    select count(*) into v_results from races r join verified_results v on v.id = r.id
      where split_part(r.id, '_', 1) = s.season;
    if v_races > 0 and v_races = v_results then
      with totals as (
        select p.user_id, sum(
          case abs(coalesce((v.data->'positions'->>p.p10_driver_id)::int, 20) - 10)
            when 0 then 25 when 1 then 18 when 2 then 15 when 3 then 12 when 4 then 10
            when 5 then 8 when 6 then 6 when 7 then 4 when 8 then 2 else 1 end
          + case when coalesce(p.dnf_driver_id, '') <> '' and p.dnf_driver_id = v.data->>'firstDnf' then 25 else 0 end) total
        from predictions p
        join verified_results v on v.id = p.race_id
        join profiles pr on pr.id = p.user_id
        where split_part(p.race_id, '_', 1) = s.season
          and (pr.id = p_user or coalesce(pr.username, '') !~* '\m(tester|reviewer)\M')
        group by p.user_id
      )
      select max(total), max(total) filter (where user_id = p_user) into v_best, v_mine from totals;
      if v_best > 0 and v_mine = v_best then titles := titles + 1; end if;
    end if;
  end loop;

  return (p_ach = 'race_winner' and wins >= 1) or (p_ach = 'hat_trick' and wins >= 3)
      or (p_ach = 'champion' and titles >= 1) or (p_ach = 'back_to_back' and titles >= 2)
      or (p_ach = 'dynasty' and titles >= 3);
end $$;

revoke execute on function public.earned_global_achievement(uuid, text) from public, anon, authenticated;
revoke execute on function public.earned_personal_achievement(uuid, text) from public, anon, authenticated;

create or replace function public.tg_guard_user_achievements()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Only police client writes; service role / admin SQL (auth.uid() null) passes through.
  if auth.uid() is null then return new; end if;
  if new.achievement_id in ('bullseye','perfect_weekend','midfield_master','midfield_streak','season_pro','centurion')
     and not public.earned_personal_achievement(new.user_id, new.achievement_id) then
    return null;
  end if;
  if new.achievement_id in ('race_winner','hat_trick','champion','back_to_back','dynasty')
     and not public.earned_global_achievement(new.user_id, new.achievement_id) then
    return null;
  end if;
  if new.achievement_id = 'survivor' then
    return null; -- never awarded
  end if;
  return new;
end $$;

-- 4. Leagues: the app only adds you directly to a league you just created; anything else goes through join_league_by_code.
create or replace function public.p10_is_league_creator(l_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.leagues where id = l_id and created_by = auth.uid());
$$;
revoke execute on function public.p10_is_league_creator(uuid) from public, anon;
grant execute on function public.p10_is_league_creator(uuid) to authenticated, service_role;

drop policy if exists members_insert on public.league_members;
create policy members_insert on public.league_members for insert
  with check (user_id = auth.uid() and public.p10_is_league_creator(league_id));

-- 5. Secrets out of plain SQL.
-- Before applying, by hand: copy the service-role key from the old trigger into Vault as 'push_service_key'
-- and rotate 'cron_secret' in Vault (and the CRON_SECRET edge function secret to match). Never commit either value.
create or replace function public.tg_send_push()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_key text;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'push_service_key' limit 1;
  if v_key is null then
    raise warning 'push_service_key missing from Vault; push not sent';
    return new;
  end if;
  perform net.http_post(
    url := 'https://cpfhwfomcautyutiaeah.supabase.co/functions/v1/push-notifications-sender',
    body := jsonb_build_object('type', 'INSERT', 'table', 'notifications', 'schema', 'public', 'record', to_jsonb(new)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    timeout_milliseconds := 5000
  );
  return new;
end $$;
revoke execute on function public.tg_send_push() from public, anon, authenticated;

drop trigger if exists "send-push-notification" on public.notifications;
create trigger "send-push-notification" after insert on public.notifications
for each row execute function public.tg_send_push();

-- The results job read the cron secret from its own text; read it from Vault like the relay job.
select cron.alter_job(
  (select jobid from cron.job where jobname = 'check-f1-results-job'),
  command := $cmd$
  select net.http_post(
    url := 'https://cpfhwfomcautyutiaeah.supabase.co/functions/v1/check-f1-results',
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Cron-Secret', public.f1_cron_secret()),
    body := '{}'::jsonb
  )
  $cmd$
);
