-- Aula Virtual: no convertir fechas de emisión/registro ni duraciones ambiguas
-- en créditos. La fuente actual no publica una fecha de finalización contractual:
-- cursos tienen cert_data NULL y validFrom/validTo de voluntariado son vigencias.
-- Esta migración preserva certificados y el contrato del RPC (integer), pero
-- deja pendiente cualquier certificado cuya elegibilidad no pueda demostrarse.

create table if not exists public.creditos_aula_revision (
  certificate_code text primary key,
  source_certificate_id bigint,
  collegiate_number text,
  linked_record_hash text,
  review_status text not null default 'pending'
    check (review_status in ('pending', 'reviewed', 'resolved', 'not_eligible')),
  reason_codes text[] not null default '{}',
  source_evidence jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  admin_note text
);

alter table public.creditos_aula_revision enable row level security;
revoke all on public.creditos_aula_revision from anon;
revoke all on public.creditos_aula_revision from authenticated;
grant select on public.creditos_aula_revision to authenticated;

drop policy if exists creditos_aula_revision_admin_read on public.creditos_aula_revision;
create policy creditos_aula_revision_admin_read on public.creditos_aula_revision
  for select to authenticated using (
    exists (
      select 1 from public.perfiles p
      where p.user_id = auth.uid() and p.is_admin is true
    )
    or exists (
      select 1 from aulacaeduc.cpg_admin_users a
      where lower(trim(a.email)) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
        and a.active is true and a.role in ('admin', 'super_admin')
    )
  );

create index if not exists creditos_aula_revision_pending_idx
  on public.creditos_aula_revision (last_seen_at desc)
  where review_status = 'pending';

create table if not exists private.creditos_aula_origen_validado (
  certificate_code text primary key,
  source_signature text not null
);
alter table private.creditos_aula_origen_validado enable row level security;
revoke all on private.creditos_aula_origen_validado from public, anon, authenticated;

create or replace function private.creditos_aula_origen_protegido()
returns boolean language sql stable set search_path = '' as $$
  select not (has_table_privilege('anon', 'aulacaeduc.cpg_certificates', 'INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'aulacaeduc.cpg_certificates', 'INSERT,UPDATE,DELETE')
    or has_any_column_privilege('anon', 'aulacaeduc.cpg_certificates', 'INSERT,UPDATE')
    or has_any_column_privilege('authenticated', 'aulacaeduc.cpg_certificates', 'INSERT,UPDATE'))
$$;
revoke all on function private.creditos_aula_origen_protegido() from public, anon, authenticated;

-- Only evidence metadata needed for review is retained; recipient names and
-- the full cert_data payload are intentionally not copied into the queue.
create or replace function public.creditos_aula_revision_registrar(
  p_certificate_code text,
  p_reason_codes text[],
  p_linked_record_hash text default null
)
returns void language plpgsql security definer set search_path = public as $$
declare
  c aulacaeduc.cpg_certificates%rowtype;
  v_keys jsonb := '[]'::jsonb;
begin
  if coalesce(trim(p_certificate_code), '') = '' then return; end if;
  select * into c from aulacaeduc.cpg_certificates
    where certificate_code = p_certificate_code limit 1;
  if not found then return; end if;

  if jsonb_typeof(c.cert_data) = 'object' then
    select coalesce(jsonb_agg(k), '[]'::jsonb) into v_keys
      from jsonb_object_keys(c.cert_data) as keys(k);
  end if;

  insert into public.creditos_aula_revision (
    certificate_code, source_certificate_id, collegiate_number,
    linked_record_hash, reason_codes, source_evidence
  ) values (
    c.certificate_code, c.id, c.collegiate_number, p_linked_record_hash,
    coalesce(p_reason_codes, '{}'), jsonb_build_object(
      'cert_type', c.cert_type,
      'source_status', c.status,
      'issued_at', c.issued_at,
      'created_at', c.created_at,
      'video_duration', c.video_duration,
      'activity_id', c.video_id,
      'activity_title', c.video_title,
      'completion_date', c.cert_data ->> 'completionDate',
      'total_hours', c.cert_data ->> 'totalHours',
      'credit_eligible', c.cert_data -> 'creditEligible',
      'cert_data_keys', v_keys
    )
  )
  on conflict (certificate_code) do update set
    source_certificate_id = excluded.source_certificate_id,
    collegiate_number = excluded.collegiate_number,
    linked_record_hash = coalesce(excluded.linked_record_hash, creditos_aula_revision.linked_record_hash),
    reason_codes = excluded.reason_codes,
    source_evidence = excluded.source_evidence,
    last_seen_at = now();
end $$;

revoke all on function public.creditos_aula_revision_registrar(text, text[], text)
  from public, anon, authenticated;

-- Replace the production importer with an evidence-gated implementation.
-- The current Aula schema does not prove completion date, duration unit or
-- academic eligibility, so it records a traceable review item and imports no
-- credit. The trigger still cannot block Aula certificate issuance.
create or replace function public.creditos_registrar_certificado(p_code text, p_usuario uuid default null)
returns boolean language plpgsql security definer set search_path = pg_catalog, public, pg_temp set timezone = 'UTC' as $$
declare
  c aulacaeduc.cpg_certificates%rowtype;
  r public.registros%rowtype;
  p public.perfiles%rowtype;
  v_date_text text;
  v_date date;
  v_hours_text text;
  v_hours numeric;
  v_divisor numeric;
  v_profile_count integer := 0;
  v_has_record boolean := false;
  v_review_state text;
  v_reasons text[] := '{}';
  v_new_record uuid;
  v_auto_source boolean := false;
  v_legacy_auto boolean := false;
begin
  if coalesce(trim(p_code), '') = '' then return false; end if;
  perform pg_advisory_xact_lock(hashtext('creditos_cert:' || p_code));

  select * into c from aulacaeduc.cpg_certificates
    where certificate_code = p_code limit 1;
  if not found or coalesce(trim(c.collegiate_number), '') = '' then return false; end if;

  select review_status into v_review_state from public.creditos_aula_revision
    where certificate_code = p_code;
  if v_review_state in ('resolved', 'not_eligible') then return false; end if;

  -- The legacy source currently permits browser writes. Automatic credit is
  -- available only after its producer is isolated from ordinary client roles.
  if not private.creditos_aula_origen_protegido() or not exists (
    select 1 from private.creditos_aula_origen_validado
    where certificate_code=p_code and source_signature=md5(to_jsonb(c)::text)
  ) then
    v_reasons := array_append(v_reasons, 'fuente_requiere_validacion_institucional');
  end if;

  -- Accept only the explicit forward contract; `issued_at`, `created_at`,
  -- `video_duration`, and `validFrom`/`validTo` never substitute for these.
  v_date_text := nullif(trim(c.cert_data ->> 'completionDate'), '');
  if v_date_text ~ '^\d{4}-\d{2}-\d{2}$' then
    begin
      v_date := v_date_text::date;
      if to_char(v_date, 'YYYY-MM-DD') <> v_date_text then v_date := null; end if;
    exception when others then v_date := null;
    end;
  elsif v_date_text ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$' then
    begin
      v_date := (v_date_text::timestamptz at time zone 'America/Guatemala')::date;
    exception when others then v_date := null;
    end;
  end if;
  if v_date is null or v_date > (now() at time zone 'America/Guatemala')::date then
    v_reasons := array_append(v_reasons, 'fecha_finalizacion_no_verificada');
  end if;

  v_hours_text := nullif(trim(c.cert_data ->> 'totalHours'), '');
  if jsonb_typeof(c.cert_data -> 'totalHours') in ('number', 'string')
     and v_hours_text ~ '^\d+(\.\d+)?$' then
    begin v_hours := v_hours_text::numeric; exception when others then v_hours := null; end;
  end if;
  if v_hours is null or v_hours <= 0 or v_hours > 500 then
    v_reasons := array_append(v_reasons, 'horas_o_unidad_no_verificadas');
  end if;
  if c.cert_data -> 'creditEligible' is distinct from 'true'::jsonb then
    v_reasons := array_append(v_reasons, 'elegibilidad_academica_no_verificada');
  end if;
  if lower(coalesce(c.cert_type, '')) not in ('course', 'volunteer') then
    v_reasons := array_append(v_reasons, 'tipo_certificado_no_clasificado');
  end if;
  if upper(coalesce(c.status, '')) <> 'ACTIVO' then
    v_reasons := array_append(v_reasons, 'estado_fuente_requiere_revision');
  end if;
  if coalesce(c.video_id, 0) <= 0 or coalesce(trim(c.video_title), '') = '' then
    v_reasons := array_append(v_reasons, 'actividad_fuente_no_identificada');
  end if;

  -- A directory lookup alone is not ownership. The profile must carry the
  -- server-stamped Aula-email identity proof for this exact member number.
  select count(*) into v_profile_count from public.perfiles
   where colegiado_numero = c.collegiate_number
     and identity_verified_at is not null
     and identity_number = c.collegiate_number
     and identity_source = 'caeduc_admin';
  if v_profile_count <> 1 then
    v_reasons := array_append(v_reasons, 'identidad_aula_no_verificada_o_ambigua');
  else
    select * into p from public.perfiles
     where colegiado_numero = c.collegiate_number
       and identity_verified_at is not null
       and identity_number = c.collegiate_number
       and identity_source = 'caeduc_admin';
    if p_usuario is not null and p.user_id <> p_usuario then
      v_reasons := array_append(v_reasons, 'certificado_no_corresponde_a_sesion');
    end if;
  end if;

  -- Keep a pointer to earlier rows, including tombstones. They are never
  -- recreated; an active legacy row is corrected only after source proof exists.
  select * into r from public.registros where hash = p_code
    order by (deleted_at is null) desc, created_at desc nulls last limit 1;
  v_has_record := found;
  if v_has_record then
    v_auto_source := coalesce(r.observaciones, '') ilike 'Agregado automáticamente desde Aula Virtual CPG%'
      or coalesce(r.observaciones, '') ilike 'Importado desde Aula Virtual CPG%';
    if not v_auto_source then return false; end if;
    v_legacy_auto := true;
    if r.deleted_at is not null then
      v_reasons := array_append(v_reasons, 'registro_retirado_no_reimportar');
    end if;
  end if;

  if cardinality(v_reasons) > 0 then
    if v_legacy_auto and r.deleted_at is null then
      v_reasons := array_append(v_reasons, 'registro_historico_importado_sin_validacion');
    end if;
    perform public.creditos_aula_revision_registrar(
      p_code, v_reasons, case when v_has_record then p_code else null end
    );
    return false;
  end if;

  -- Credits use the currently configured institutional divisor. Missing or
  -- invalid configuration leaves the source item pending instead of guessing.
  if to_regclass('private.creditos_parametros') is not null then
    execute 'select (valor #>> ''{}'')::numeric from private.creditos_parametros where clave = $1'
      into v_divisor using 'horas_por_credito';
  end if;
  if v_divisor is null or v_divisor <= 0 then
    perform public.creditos_aula_revision_registrar(p_code, array['parametro_horas_por_credito_no_disponible'],
      case when v_has_record then p_code else null end);
    return false;
  end if;

  if v_has_record then
    update public.registros set
      fecha = v_date,
      horas = v_hours,
      creditos = round(v_hours / v_divisor, 2),
      actividad = c.video_title,
      review_status = 'approved',
      reviewed_at = now(),
      review_reason = null
    where id = r.id and deleted_at is null;
    v_new_record := r.id;
  else
    insert into public.registros (
      usuario_id, nombre, telefono, colegiado_numero, colegiado_activo,
      actividad, institucion, tipo, fecha, horas, creditos, observaciones,
      hash, archivo_url, archivo_mime, review_status, reviewed_at, review_reason
    ) values (
      p.user_id,
      coalesce(nullif(trim(p.nombre), ''), nullif(trim(c.recipient_name), ''), '—'),
      coalesce(p.telefono, ''),
      c.collegiate_number,
      case when p.colegiado_activo then 'Sí' else 'No' end,
      c.video_title,
      'CAEDUC - Aula Virtual CPG',
      case when lower(c.cert_type) = 'volunteer' then 'Voluntariado profesional' else 'Teórica' end,
      v_date,
      v_hours,
      round(v_hours / v_divisor, 2),
      'Agregado automáticamente desde Aula Virtual CPG; video_id=' || c.video_id,
      p_code, null, null, 'approved', now(), null
    ) returning id into v_new_record;
  end if;

  perform public.creditos_aula_revision_registrar(p_code, '{}', p_code);
  update public.creditos_aula_revision set
    review_status = 'resolved', reason_codes = '{}', reviewed_at = now(),
    linked_record_hash = p_code, last_seen_at = now()
  where certificate_code = p_code;

  if to_regclass('public.creditos_auditoria') is not null then
    execute 'insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles) '
      || 'values($1,$2,$3,$4,$5)'
      using auth.uid(), 'aula_certificate_imported', 'registros', v_new_record::text,
        jsonb_build_object('certificate_code', p_code, 'source_activity_id', c.video_id,
          'completion_date', v_date, 'total_hours', v_hours,
          'evidence_source', 'cpg_certificates.cert_data');
  end if;
  return not v_has_record;
end $$;

revoke all on function public.creditos_registrar_certificado(text, uuid)
  from public, anon, authenticated;

-- Preserve the existing authenticated RPC contract and exact-number scoping.
-- It reports only newly imported rows; currently unresolved certificates return 0.
create or replace function public.creditos_sincronizar_aula()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_col text;
  v_code text;
  n integer := 0;
begin
  if auth.uid() is null then return 0; end if;
  select colegiado_numero into v_col from public.perfiles where user_id = auth.uid();
  if coalesce(v_col, '') = '' then return 0; end if;

  for v_code in
    select c.certificate_code
      from aulacaeduc.cpg_certificates c
     where c.collegiate_number = v_col
       and coalesce(c.certificate_code, '') <> ''
     order by c.issued_at nulls last, c.id
  loop
    begin
      if public.creditos_registrar_certificado(v_code, auth.uid()) then n := n + 1; end if;
    exception when others then
      raise warning 'creditos_sincronizar_aula %: %', v_code, sqlerrm;
    end;
  end loop;
  return n;
end $$;

revoke all on function public.creditos_sincronizar_aula() from public, anon;
grant execute on function public.creditos_sincronizar_aula() to authenticated;

-- Retain the existing fail-open trigger behavior; audit failures never block Aula.
create or replace function public.creditos_certificado_emitido()
returns trigger language plpgsql security definer set search_path = pg_catalog, public, pg_temp set timezone = 'UTC' as $$
begin
  begin
    if private.creditos_aula_origen_protegido() and nullif(trim(new.certificate_code),'') is not null then
      insert into private.creditos_aula_origen_validado(certificate_code,source_signature)
      values(new.certificate_code,md5(to_jsonb(new)::text)) on conflict do nothing;
    end if;
    perform public.creditos_registrar_certificado(new.certificate_code, null);
  exception when others then
    raise warning 'creditos_certificado_emitido %: %', new.certificate_code, sqlerrm;
  end;
  return null;
end $$;

revoke all on function public.creditos_certificado_emitido() from public, anon, authenticated;

create or replace function public.creditos_aula_resolver(p_code text, p_date date, p_hours numeric, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  c aulacaeduc.cpg_certificates%rowtype;
  pr public.perfiles%rowtype;
  v_record public.registros%rowtype;
  v_id uuid;
  v_divisor numeric;
begin
  if not private.creditos_es_admin() then raise exception 'admin required' using errcode='42501'; end if;
  if p_date is null or p_date > (now() at time zone 'America/Guatemala')::date or
     p_hours is null or p_hours not between 0.5 and 500 or length(trim(coalesce(p_evidence,''))) not between 8 and 500 then
    raise exception 'activity date, hours and evidence reference required';
  end if;
  perform pg_advisory_xact_lock(hashtext('creditos_cert:' || p_code));
  select * into strict c from aulacaeduc.cpg_certificates where certificate_code=p_code;
  if c.cert_type not in ('course','volunteer') or c.cert_type is null or coalesce(c.video_id,0)<=0 or nullif(trim(c.video_title),'') is null then
    raise exception 'activity source is incomplete';
  end if;
  if not exists(select 1 from public.creditos_aula_revision where certificate_code=p_code and review_status='pending') then
    raise exception 'pending review required';
  end if;
  select * into strict pr from public.perfiles where identity_number=c.collegiate_number
    and identity_number=colegiado_numero and identity_verified_at is not null and identity_source='caeduc_admin';
  select (valor #>> '{}')::numeric into strict v_divisor from private.creditos_parametros where clave='horas_por_credito';
  select * into v_record from public.registros where hash=p_code limit 1;
  if found then
    if v_record.usuario_id <> pr.user_id or v_record.deleted_at is not null then raise exception 'historical record needs manual reconciliation'; end if;
    update public.registros set fecha=p_date,horas=p_hours,creditos=round(p_hours/v_divisor,2),
      review_status='approved',reviewed_by=auth.uid(),reviewed_at=now() where id=v_record.id returning id into v_id;
  else
    insert into public.registros (usuario_id,nombre,telefono,colegiado_numero,colegiado_activo,actividad,institucion,tipo,
      fecha,horas,creditos,observaciones,hash,review_status,reviewed_by,reviewed_at)
      values (pr.user_id,pr.nombre,coalesce(pr.telefono,''),pr.identity_number,case when pr.colegiado_activo then 'Sí' else 'No' end,
        c.video_title,'CAEDUC - Aula Virtual CPG',case when c.cert_type='volunteer' then 'Voluntariado profesional' else 'Teórica' end,
        p_date,p_hours,round(p_hours/v_divisor,2),'Aula Virtual validada por CAEDUC',p_code,'approved',auth.uid(),now()) returning id into v_id;
  end if;
  update public.creditos_aula_revision set review_status='resolved',reviewed_at=now(),reviewed_by=auth.uid(),
    admin_note=trim(p_evidence),linked_record_hash=p_code where certificate_code=p_code;
  insert into public.creditos_auditoria (actor_id,accion,entidad,entidad_id,detalles)
    values(auth.uid(),'aula_validada','registros',v_id::text,jsonb_build_object('reference',trim(p_evidence),'certificate_code',p_code));
  return v_id;
end $$;
revoke all on function public.creditos_aula_resolver(text,date,numeric,text) from public,anon;
grant execute on function public.creditos_aula_resolver(text,date,numeric,text) to authenticated;

-- Backfill an administrative review pointer for earlier auto-imports without
-- rewriting any historical record. Users may continue to see their records;
-- review can decide eligibility once the source data contract is established.
do $$
declare
  r record;
begin
  for r in
    select c.certificate_code
      from aulacaeduc.cpg_certificates c
      join public.registros g on g.hash = c.certificate_code
     where coalesce(g.observaciones, '') ilike 'Agregado automáticamente desde Aula Virtual CPG%'
  loop
    perform public.creditos_aula_revision_registrar(
      r.certificate_code,
      array[
        'fecha_finalizacion_no_verificada',
        'horas_o_unidad_no_verificadas',
        'elegibilidad_academica_no_verificada',
        'registro_historico_importado_sin_validacion'
      ],
      r.certificate_code
    );
  end loop;
end $$;

notify pgrst, 'reload schema';

-- Reversión: restaurar funciones desde 2026-11-11_certificados_aula_automaticos.sql,
-- retirar la política y borrar la cola solo después de cerrar su revisión.
-- drop policy if exists creditos_aula_revision_admin_read on public.creditos_aula_revision;
-- drop table if exists public.creditos_aula_revision;
