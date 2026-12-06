-- Applied live 2026-12-06 20:44 GMT. Drops client writes of personal achievements the player has not earned from their own picks.
-- Keep earned_personal_achievement in sync with lib/scoring.ts and lib/achievements.ts.
create or replace function public.earned_personal_achievement(p_user uuid, p_ach text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  s record; h record;
  exact int; quality int; streak int; best int; total int; perfect boolean;
  dist int; pts int;
begin
  for s in select distinct split_part(race_id,'_',1) season from predictions where user_id = p_user loop
    exact := 0; quality := 0; streak := 0; best := 0; total := 0; perfect := false;
    for h in
      select coalesce((v.data->'positions'->>p.p10_driver_id)::int, 20) pos,
             (p.dnf_driver_id is not null and p.dnf_driver_id <> '' and p.dnf_driver_id = v.data->>'firstDnf') dnf_ok
      from predictions p join verified_results v on v.id = p.race_id
      where p.user_id = p_user and split_part(p.race_id,'_',1) = s.season
      order by split_part(p.race_id,'_',2)::int
    loop
      dist := abs(h.pos - 10);
      pts := case dist when 0 then 25 when 1 then 18 when 2 then 15 when 3 then 12 when 4 then 10
                       when 5 then 8 when 6 then 6 when 7 then 4 when 8 then 2 when 9 then 1 else 1 end
             + case when h.dnf_ok then 25 else 0 end;
      total := total + pts;
      if dist = 0 then exact := exact + 1; if h.dnf_ok then perfect := true; end if; end if;
      if dist <= 4 then quality := quality + 1; end if;
      if dist <= 2 then streak := streak + 1; best := greatest(best, streak); else streak := 0; end if;
    end loop;
    if (p_ach = 'bullseye' and exact >= 1) or (p_ach = 'perfect_weekend' and perfect)
       or (p_ach = 'midfield_master' and exact >= 3) or (p_ach = 'midfield_streak' and best >= 3)
       or (p_ach = 'season_pro' and quality >= 10) or (p_ach = 'centurion' and total >= 100) then
      return true;
    end if;
  end loop;
  return false;
end $$;

create or replace function public.tg_guard_user_achievements()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Only police client writes; service role / admin SQL (auth.uid() null) passes through.
  if auth.uid() is null then return new; end if;
  if new.achievement_id in ('bullseye','perfect_weekend','midfield_master','midfield_streak','season_pro','centurion')
     and not public.earned_personal_achievement(new.user_id, new.achievement_id) then
    return null; -- silently drop: older app versions mis-evaluated against other players' picks
  end if;
  return new;
end $$;

drop trigger if exists tr_guard_user_achievements on public.user_achievements;
create trigger tr_guard_user_achievements before insert or update on public.user_achievements
for each row execute function public.tg_guard_user_achievements();
