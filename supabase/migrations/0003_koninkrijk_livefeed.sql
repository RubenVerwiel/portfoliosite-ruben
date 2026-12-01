-- Live-feed van het AI-koninkrijk op de portfoliosite.
-- Het koninkrijk (op Ruben's Mac) stuurt korte, geschoonde gebeurtenissen; de site toont ze live.
-- Er wordt NOOIT vrije tekst opgeslagen: alleen een gebouw, een vast soort gebeurtenis en eventueel een aantal.

-- Gebeurtenissen (alleen vaste codes, geen namen, mails, bedragen of teksten).
create table if not exists public.kingdom_events (
  id bigint generated always as identity primary key,
  building text not null,
  kind text not null,
  n int,
  created_at timestamptz not null default now()
);
create index if not exists kingdom_events_tijd on public.kingdom_events (created_at desc);

-- Status: wanneer was het koninkrijk voor het laatst online, en in welke stand stond de schakelaar.
create table if not exists public.kingdom_status (
  id int primary key default 1 check (id = 1),
  mode text,
  last_seen timestamptz
);

-- De hash van de geheime sleutel van het koninkrijk. Alleen wie de sleutel heeft, mag gebeurtenissen sturen.
create table if not exists public.kingdom_feed_key (
  id int primary key default 1 check (id = 1),
  token_hash text not null
);

alter table public.kingdom_events enable row level security;
alter table public.kingdom_status enable row level security;
alter table public.kingdom_feed_key enable row level security;
-- Geen policies: niemand kan rechtstreeks bij deze tabellen, alleen via de functies hieronder.
revoke all on public.kingdom_events, public.kingdom_status, public.kingdom_feed_key from anon, authenticated;

-- Toegestane combinaties van gebouw en gebeurtenis (moet gelijk blijven aan api/kingdom.js en js/kingdom.js).
create or replace function public.kingdom_allowed(p_building text, p_kind text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_building in ('bootverhuur', 'airbnb', 'koetshuis')
      then p_kind in ('scout_zoekt', 'scout_vond', 'creator_video', 'sales_pitch')
    when p_building = 'rechtshuis' then p_kind in ('toets_ok', 'toets_tegen')
    when p_building = 'kasteel' then p_kind in ('koning_check')
    when p_building = 'uitkijktoren' then p_kind in ('duif', 'wacht')
    when p_building = 'ruben' then p_kind in ('goedgekeurd')
    when p_building = 'kelder' then p_kind in ('deal', 'factuur')
    else false
  end;
$$;

-- Gebeurtenissen ontvangen. Een lege lijst telt als "ik ben online" (hartslag).
create or replace function public.kingdom_push(p_token text, p_events json, p_mode text default null)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
  v_e json;
  v_count int := 0;
  v_day int;
begin
  select token_hash into v_hash from public.kingdom_feed_key where id = 1;
  if v_hash is null or p_token is null
     or encode(pg_catalog.sha256(convert_to(p_token, 'UTF8')), 'hex') <> v_hash then
    return json_build_object('ok', false, 'reason', 'unauthorized');
  end if;

  -- Rem tegen een op hol geslagen koninkrijk: max. 3000 gebeurtenissen per dag.
  select count(*) into v_day from public.kingdom_events where created_at > now() - interval '1 day';

  if p_events is not null and json_typeof(p_events) = 'array' and v_day < 3000 then
    for v_e in select * from json_array_elements(p_events) limit 20 loop
      if public.kingdom_allowed(v_e->>'building', v_e->>'kind') then
        insert into public.kingdom_events (building, kind, n)
        values (
          v_e->>'building',
          v_e->>'kind',
          case when (v_e->>'n') ~ '^\d{1,4}$' then least((v_e->>'n')::int, 999) else null end
        );
        v_count := v_count + 1;
      end if;
    end loop;
  end if;

  insert into public.kingdom_status (id, mode, last_seen)
  values (1, case when p_mode in ('test', 'zelf', 'live') then p_mode else null end, now())
  on conflict (id) do update
    set last_seen = excluded.last_seen,
        mode = coalesce(excluded.mode, public.kingdom_status.mode);

  -- Opruimen: gebeurtenissen ouder dan 7 dagen zijn niet meer nodig.
  delete from public.kingdom_events where created_at < now() - interval '7 days';

  return json_build_object('ok', true, 'accepted', v_count);
end;
$$;

-- Openbare feed voor de site: laatste gebeurtenissen, status en het aantal van vandaag.
create or replace function public.kingdom_feed(p_limit int default 20)
returns json
language sql
security definer
set search_path = ''
as $$
  select json_build_object(
    'last_seen', (select last_seen from public.kingdom_status where id = 1),
    'mode', (select mode from public.kingdom_status where id = 1),
    'today', (select count(*) from public.kingdom_events where created_at > now() - interval '1 day'),
    'events', coalesce((
      select json_agg(e order by e.created_at desc) from (
        select building, kind, n, created_at from public.kingdom_events
        order by created_at desc
        limit least(greatest(coalesce(p_limit, 20), 1), 50)
      ) e
    ), '[]'::json)
  );
$$;

revoke all on function public.kingdom_push(text, json, text) from public;
revoke all on function public.kingdom_feed(int) from public;
grant execute on function public.kingdom_push(text, json, text) to anon, authenticated;
grant execute on function public.kingdom_feed(int) to anon, authenticated;
