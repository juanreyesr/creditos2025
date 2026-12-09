-- Annual academic-credit certificates. Additive: no existing rows are changed.
-- Requires public.creditos_registros_elegibles and private.is_admin() from the
-- annual-credit schema migration.

create schema if not exists private;

create sequence if not exists private.creditos_constancia_anual_seq;

create table if not exists private.creditos_constancias_anuales (
  id uuid primary key default gen_random_uuid(),
  token uuid not null unique default gen_random_uuid(),
  numero text not null unique,
  usuario_id uuid not null references auth.users(id),
  anio_academico integer not null check (anio_academico between 1900 and 9999),
  emitida date not null,
  vence date not null,
  snapshot jsonb not null,
  revocada_en timestamptz,
  revocada_por uuid references auth.users(id),
  motivo_revocacion text,
  created_at timestamptz not null default now(),
  check (vence > emitida),
  check ((revocada_en is null and revocada_por is null and motivo_revocacion is null)
      or (revocada_en is not null and revocada_por is not null))
);

create index if not exists creditos_constancias_anuales_user_idx
  on private.creditos_constancias_anuales (usuario_id, anio_academico desc, created_at desc);
create index if not exists creditos_constancias_anuales_year_idx
  on private.creditos_constancias_anuales (anio_academico desc, created_at desc);

create or replace function private.creditos_constancia_snapshot_inmutable()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then raise exception 'Issued certificate snapshots cannot be deleted'; end if;
  if new.id is distinct from old.id
     or new.token is distinct from old.token
     or new.numero is distinct from old.numero
     or new.usuario_id is distinct from old.usuario_id
     or new.anio_academico is distinct from old.anio_academico
     or new.emitida is distinct from old.emitida
     or new.vence is distinct from old.vence
     or new.snapshot is distinct from old.snapshot
     or new.created_at is distinct from old.created_at then
    raise exception 'Issued certificate snapshot is immutable';
  end if;
  return new;
end;
$$;
revoke all on function private.creditos_constancia_snapshot_inmutable() from public, anon, authenticated;
drop trigger if exists creditos_constancia_snapshot_inmutable on private.creditos_constancias_anuales;
create trigger creditos_constancia_snapshot_inmutable
  before update or delete on private.creditos_constancias_anuales
  for each row execute function private.creditos_constancia_snapshot_inmutable();

alter table private.creditos_constancias_anuales enable row level security;
revoke all on private.creditos_constancias_anuales from public, anon, authenticated;
revoke all on sequence private.creditos_constancia_anual_seq from public, anon, authenticated;

create or replace function public.creditos_constancia_anual_emitir(p_year integer)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_horas numeric;
  v_creditos numeric;
  v_total integer;
  v_nombre text;
  v_colegiado text;
  v_identity_number text;
  v_identity_verified_at timestamptz;
  v_emitida date := (now() at time zone 'America/Guatemala')::date;
  v_vence date;
  v_numero text;
  v_token uuid;
  v_snapshot jsonb;
begin
  if v_uid is null then raise exception 'Authentication required'; end if;
  if p_year is null or p_year < 1900 or p_year > 9999 then raise exception 'Invalid academic year'; end if;
  perform pg_advisory_xact_lock(hashtext(v_uid::text || ':' || p_year::text));

  select coalesce(sum(e.horas), 0), coalesce(sum(e.creditos), 0), count(*)
    into v_horas, v_creditos, v_total
    from public.creditos_registros_elegibles e
   where e.usuario_id = v_uid
     and e.fecha >= make_date(p_year, 1, 1)
     and e.fecha < make_date(p_year + 1, 1, 1);
  if v_total = 0 then raise exception 'No eligible academic records for year %', p_year; end if;

  select p.nombre, p.colegiado_numero, p.identity_number, p.identity_verified_at
    into v_nombre, v_colegiado, v_identity_number, v_identity_verified_at
    from public.perfiles p where p.user_id = v_uid;
  if not found or coalesce(trim(v_nombre), '') = '' or coalesce(trim(v_colegiado), '') = '' then
    raise exception 'Complete member profile required';
  end if;
  if v_identity_verified_at is null or v_identity_number is distinct from v_colegiado then
    raise exception 'Verified member identity required';
  end if;
  if exists (
    select 1 from private.creditos_constancias_anuales c
     where c.usuario_id = v_uid and c.anio_academico = p_year
       and c.revocada_en is null
       and (now() at time zone 'America/Guatemala')::date <= c.vence
  ) then raise exception 'An unexpired certificate already exists for year %', p_year; end if;

  -- Add 3 calendar months in Guatemala, clamping to the last day of the target month.
  v_vence := (date_trunc('month', v_emitida::timestamp) + interval '3 months'
              + (least(extract(day from v_emitida)::integer,
                       extract(day from (date_trunc('month', v_emitida::timestamp) + interval '4 months' - interval '1 day'))::integer) - 1) * interval '1 day')::date;
  v_numero := 'CPG-CA-' || p_year::text || '-' ||
    case when length(nextval('private.creditos_constancia_anual_seq')::text) < 6
      then lpad(currval('private.creditos_constancia_anual_seq')::text, 6, '0')
      else currval('private.creditos_constancia_anual_seq')::text end;
  v_token := gen_random_uuid();
  v_snapshot := jsonb_build_object(
    'nombre', v_nombre,
    'colegiado_numero', v_colegiado,
    'anio_academico', p_year,
    'periodo_inicio', make_date(p_year, 1, 1),
    'periodo_fin', make_date(p_year, 12, 31),
    'horas', round(v_horas, 2),
    'creditos', round(v_creditos, 2),
    'numero', v_numero,
    'emitida', v_emitida,
    'vence', v_vence,
    'token', v_token
  );
  insert into private.creditos_constancias_anuales
    (token, numero, usuario_id, anio_academico, emitida, vence, snapshot)
  values (v_token, v_numero, v_uid, p_year, v_emitida, v_vence, v_snapshot);
  return v_snapshot || jsonb_build_object('id', v_token, 'estado', 'Vigente');
end;
$$;
revoke all on function public.creditos_constancia_anual_emitir(integer) from public, anon;
grant execute on function public.creditos_constancia_anual_emitir(integer) to authenticated;

create or replace function public.creditos_constancias_anuales_mias()
returns setof jsonb
language sql security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
  select c.snapshot || jsonb_build_object(
    'id', c.token,
    'estado', case when c.revocada_en is not null then 'Revocada'
                   when (now() at time zone 'America/Guatemala')::date > c.vence then 'Vencida'
                   else 'Vigente' end,
    'revocada_en', c.revocada_en,
    'motivo_revocacion', c.motivo_revocacion
  )
  from private.creditos_constancias_anuales c
  where c.usuario_id = auth.uid()
  order by c.created_at desc
$$;
revoke all on function public.creditos_constancias_anuales_mias() from public, anon;
grant execute on function public.creditos_constancias_anuales_mias() to authenticated;

create or replace function public.creditos_constancias_anuales_admin(p_year integer default null, p_search text default null)
returns setof jsonb
language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
begin
  if auth.uid() is null or not private.creditos_es_admin() then raise exception 'Admin access required'; end if;
  return query
    select c.snapshot || jsonb_build_object(
      'id', c.token,
      'estado', case when c.revocada_en is not null then 'Revocada'
                     when (now() at time zone 'America/Guatemala')::date > c.vence then 'Vencida'
                     else 'Vigente' end,
      'revocada_en', c.revocada_en,
      'motivo_revocacion', c.motivo_revocacion
    )
    from private.creditos_constancias_anuales c
    where (p_year is null or c.anio_academico = p_year)
      and (coalesce(trim(p_search), '') = ''
        or c.numero ilike '%' || trim(p_search) || '%'
        or c.snapshot->>'nombre' ilike '%' || trim(p_search) || '%'
        or c.snapshot->>'colegiado_numero' ilike '%' || trim(p_search) || '%')
    order by c.created_at desc;
end;
$$;
revoke all on function public.creditos_constancias_anuales_admin(integer, text) from public, anon;
grant execute on function public.creditos_constancias_anuales_admin(integer, text) to authenticated;

create or replace function public.creditos_constancia_anual_revocar(p_id uuid, p_reason text)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
begin
  if auth.uid() is null or not private.creditos_es_admin() then raise exception 'Admin access required'; end if;
  if coalesce(length(trim(p_reason)), 0) < 5 then raise exception 'A revocation reason is required'; end if;
  update private.creditos_constancias_anuales
     set revocada_en = now(), revocada_por = auth.uid(), motivo_revocacion = trim(p_reason)
   where token = p_id and revocada_en is null;
  return found;
end;
$$;
revoke all on function public.creditos_constancia_anual_revocar(uuid, text) from public, anon;
grant execute on function public.creditos_constancia_anual_revocar(uuid, text) to authenticated;

-- Public endpoint exposes only document validity facts, never the personal snapshot.
create or replace function public.verificar_constancia_anual(p_token uuid)
returns table(numero text, anio_academico integer, periodo_inicio date, periodo_fin date,
              emitida date, vence date, horas numeric, creditos numeric, estado text,
              emisor text, unidad_emisora text)
language sql security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
  select c.numero, c.anio_academico,
         (c.snapshot->>'periodo_inicio')::date, (c.snapshot->>'periodo_fin')::date,
         c.emitida, c.vence,
         (c.snapshot->>'horas')::numeric, (c.snapshot->>'creditos')::numeric,
         case when c.revocada_en is not null then 'Revocada'
              when (now() at time zone 'America/Guatemala')::date > c.vence then 'Vencida'
              else 'Vigente' end,
         'Colegio de Psicólogos de Guatemala', 'Comisión de Acreditación y Educación Continua'
    from private.creditos_constancias_anuales c
   where c.token = p_token
$$;
revoke all on function public.verificar_constancia_anual(uuid) from public;
grant execute on function public.verificar_constancia_anual(uuid) to anon, authenticated;

comment on table private.creditos_constancias_anuales is
  'Private immutable snapshots of annual academic-credit certificates. Public verification returns a minimal projection.';

notify pgrst, 'reload schema';

-- Preserve the original QR route while stripping record-level personal/activity
-- fields from its legacy public response. Annual QR documents use the UUID API above.
create or replace function public.verify_constancia(c text, h text)
returns table(correlativo text, nombre text, actividad text, institucion text,
              tipo text, fecha date, horas numeric, creditos numeric)
language sql security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select r.correlativo, null::text, null::text, null::text, null::text,
         r.fecha, r.horas, r.creditos
    from public.registros r
   where r.correlativo = c and r.hash = h
     and r.deleted_at is null
   limit 1
$$;
revoke all on function public.verify_constancia(text, text) from public;
grant execute on function public.verify_constancia(text, text) to anon, authenticated;
