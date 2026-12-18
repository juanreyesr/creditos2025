-- Additive annual eligibility, manual review, and Aula exclusion workflow.
-- No existing records are removed; all legacy rows default to approved.
begin;
create schema if not exists private;

create or replace function private.creditos_es_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    coalesce((select p.is_admin from public.perfiles p where p.user_id=auth.uid()),false)
    or exists(select 1 from aulacaeduc.cpg_admin_users a where lower(trim(a.email))=lower(trim(coalesce(auth.jwt()->>'email',''))) and a.active is true and a.role in ('admin','super_admin'))
  )
$$;
create or replace function public.creditos_soy_admin()
returns boolean language sql stable security definer set search_path = '' as $$ select private.creditos_es_admin() $$;
revoke all on function public.creditos_soy_admin() from public,anon;
grant execute on function public.creditos_soy_admin() to authenticated;
revoke all on function private.creditos_es_admin() from public,anon,authenticated;

alter table public.perfiles
  add column if not exists identity_verified_at timestamptz,
  add column if not exists identity_source text,
  add column if not exists identity_number text;

-- Record the pre-existing account/number pairs once, inside the same
-- transaction that removes direct profile writes. This is continuity for
-- manual submissions, not proof of the holder's official identity.
do $$
begin
  if to_regclass('private.creditos_perfiles_previos') is null then
    create table private.creditos_perfiles_previos (
      user_id uuid primary key references public.perfiles(user_id) on delete cascade,
      colegiado_numero text not null
    );
    alter table private.creditos_perfiles_previos enable row level security;
    revoke all on private.creditos_perfiles_previos from public, anon, authenticated;
    insert into private.creditos_perfiles_previos(user_id, colegiado_numero)
      select user_id, trim(colegiado_numero)
      from public.perfiles
      where trim(colegiado_numero) ~ '^[0-9]{1,20}$'
        and trim(colegiado_numero) <> '100000';
  end if;
end $$;

alter table public.registros
  add column if not exists review_status text not null default 'approved',
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz,
  add column if not exists review_reason text;
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='public.registros'::regclass and conname='registros_review_status_check') then
    alter table public.registros add constraint registros_review_status_check check(review_status in ('pending','approved','rejected')) not valid;
    alter table public.registros validate constraint registros_review_status_check;
  end if;
end $$;

create table if not exists public.creditos_exclusion_solicitudes (
 id uuid primary key default gen_random_uuid(),
 registro_id uuid not null references public.registros(id) on delete restrict,
 usuario_id uuid not null references auth.users(id) on delete restrict,
 motivo text not null check(length(trim(motivo)) between 5 and 2000),
 estado text not null default 'pending' check(estado in ('pending','approved','rejected','restored')),
 solicitado_en timestamptz not null default now(), resuelto_por uuid references auth.users(id),
 resuelto_en timestamptz, resolucion text
);
create unique index if not exists creditos_exclusion_unica_activa on public.creditos_exclusion_solicitudes(registro_id) where estado in ('pending','approved');
create or replace function public.creditos_aula_revision_pending(p_hash text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_pending boolean:=false;
begin
 if to_regclass('public.creditos_aula_revision') is not null then
   execute 'select exists(select 1 from public.creditos_aula_revision where certificate_code=$1 and review_status in (''pending'',''not_eligible''))' into v_pending using p_hash;
 end if;
 return coalesce(v_pending,false);
end $$;
revoke all on function public.creditos_aula_revision_pending(text) from public,anon;
grant execute on function public.creditos_aula_revision_pending(text) to authenticated;
create or replace function public.creditos_exclusion_aprobada(p_registro_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.creditos_exclusion_solicitudes x where x.registro_id=p_registro_id and x.estado='approved')
$$;
revoke all on function public.creditos_exclusion_aprobada(uuid) from public,anon;
grant execute on function public.creditos_exclusion_aprobada(uuid) to authenticated;
create table if not exists private.creditos_parametros (
 clave text primary key, valor jsonb not null, actualizado_por uuid references auth.users(id), actualizado_en timestamptz not null default now()
);
insert into private.creditos_parametros(clave,valor) values('horas_por_credito','16'::jsonb) on conflict(clave) do nothing;
revoke all on private.creditos_parametros from public,anon,authenticated;

create table if not exists public.creditos_auditoria (
 id bigint generated always as identity primary key, actor_id uuid references auth.users(id),
 accion text not null, entidad text not null, entidad_id text not null,
 detalles jsonb not null default '{}'::jsonb, creado_en timestamptz not null default now()
);
alter table public.creditos_exclusion_solicitudes enable row level security;
alter table public.creditos_auditoria enable row level security;
drop policy if exists creditos_exclusion_select_propietario_admin on public.creditos_exclusion_solicitudes;
create policy creditos_exclusion_select_propietario_admin on public.creditos_exclusion_solicitudes for select to authenticated using(usuario_id=auth.uid() or public.creditos_soy_admin());
drop policy if exists creditos_auditoria_select_admin on public.creditos_auditoria;
create policy creditos_auditoria_select_admin on public.creditos_auditoria for select to authenticated using(public.creditos_soy_admin());
revoke all on public.creditos_exclusion_solicitudes,public.creditos_auditoria from public,anon,authenticated;
grant select on public.creditos_exclusion_solicitudes,public.creditos_auditoria to authenticated;

create or replace function public.creditos_update_profile(p_payload jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid:=auth.uid();
begin
 if v_uid is null then raise exception 'authentication required' using errcode='42501'; end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' or (p_payload - array['nombre','telefono'])<>'{}'::jsonb then raise exception 'unsupported profile fields'; end if;
 if length(coalesce(p_payload->>'nombre',''))>200 or length(coalesce(p_payload->>'telefono',''))>60 then raise exception 'profile field too long'; end if;
 update public.perfiles set
   nombre=case when identity_verified_at is not null then nombre else coalesce(nullif(trim(p_payload->>'nombre'),''),nombre) end,
   telefono=coalesce(nullif(trim(p_payload->>'telefono'),''),telefono)
 where user_id=v_uid;
 if not found then raise exception 'verified profile required' using errcode='42501'; end if;
end $$;
revoke all on function public.creditos_update_profile(jsonb) from public,anon;
grant execute on function public.creditos_update_profile(jsonb) to authenticated;

create or replace function public.creditos_submit_manual(p_payload jsonb)
returns uuid language plpgsql security definer set search_path = public,pg_catalog as $$
declare v_uid uuid:=auth.uid(); v_profile public.perfiles%rowtype; v_id uuid; v_fecha date; v_horas numeric; v_tipo text:=p_payload->>'tipo'; v_path text:=nullif(trim(p_payload->>'archivo_url'),''); v_divisor numeric;
begin
 if v_uid is null then raise exception 'authentication required' using errcode='42501'; end if;
 select * into v_profile from public.perfiles where user_id=v_uid;
 if not found or nullif(trim(v_profile.colegiado_numero),'') is null then
   raise exception 'member profile required' using errcode='42501';
 end if;
 if not (v_profile.identity_verified_at is not null and v_profile.identity_number is not distinct from v_profile.colegiado_numero)
    and not exists (
      select 1 from private.creditos_perfiles_previos p
      where p.user_id=v_uid and p.colegiado_numero=trim(v_profile.colegiado_numero)
    ) then
   raise exception 'verified member profile required' using errcode='42501';
 end if;
 if v_tipo is null or v_tipo not in ('Teórica','Práctica','Voluntariado profesional') then raise exception 'invalid activity type'; end if;
 begin v_fecha:=(p_payload->>'fecha')::date; exception when others then raise exception 'valid activity date required'; end;
 if v_fecha is null or v_fecha > (now() at time zone 'America/Guatemala')::date then raise exception 'valid activity date required'; end if;
 begin v_horas:=(p_payload->>'horas')::numeric; exception when others then raise exception 'valid hours required'; end;
 if v_horas is null or v_horas<0.5 or v_horas>500 then raise exception 'hours must be between 0.5 and 500'; end if;
 select (valor #>> '{}')::numeric into v_divisor from private.creditos_parametros where clave='horas_por_credito';
 if coalesce(v_divisor,0)<=0 then raise exception 'credit parameter is not configured'; end if;
 if nullif(trim(p_payload->>'actividad'),'') is null or nullif(trim(p_payload->>'institucion'),'') is null then raise exception 'activity and institution are required'; end if;
 if v_path is null or split_part(v_path,'/',1)<>v_uid::text then raise exception 'attachment must belong to authenticated user' using errcode='42501'; end if;
 if not exists(select 1 from storage.objects o where o.bucket_id='comprobantes' and o.name=v_path) then raise exception 'attachment not found'; end if;
 perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || v_fecha::text, 0));
 if exists(select 1 from public.registros r where r.usuario_id=v_uid and r.fecha=v_fecha and r.tipo=v_tipo
   and lower(trim(r.actividad))=lower(trim(p_payload->>'actividad'))
   and lower(trim(r.institucion))=lower(trim(p_payload->>'institucion'))
   and r.deleted_at is null and r.review_status in ('pending','approved')) then
   raise exception 'Esta actividad ya tiene una solicitud activa.' using errcode='23505';
 end if;
 insert into public.registros(usuario_id,nombre,telefono,colegiado_numero,colegiado_activo,actividad,institucion,tipo,fecha,horas,creditos,observaciones,archivo_url,archivo_mime,hash,review_status)
 values(v_uid,coalesce(v_profile.nombre,''),coalesce(v_profile.telefono,''),v_profile.colegiado_numero,case when v_profile.colegiado_activo then 'Sí' else 'No' end,
 trim(p_payload->>'actividad'),trim(p_payload->>'institucion'),v_tipo,v_fecha,v_horas,round(v_horas/v_divisor,2),nullif(trim(p_payload->>'observaciones'),''),
 v_path,coalesce(nullif(trim(p_payload->>'archivo_mime'),''),'application/octet-stream'),gen_random_uuid()::text,'pending') returning id into v_id;
 return v_id;
end $$;
revoke all on function public.creditos_submit_manual(jsonb) from public,anon;
grant execute on function public.creditos_submit_manual(jsonb) to authenticated;

create or replace function public.creditos_review_submission(p_id uuid,p_decision text,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old public.registros%rowtype; v_uid uuid:=auth.uid();
begin
 if not private.creditos_es_admin() then raise exception 'admin required' using errcode='42501'; end if;
 if p_decision is null or p_decision not in ('approved','rejected') then raise exception 'decision must be approved or rejected'; end if;
 if p_decision='rejected' and length(trim(coalesce(p_reason,'')))<3 then raise exception 'rejection reason required'; end if;
 select * into v_old from public.registros where id=p_id for update;
 if not found or v_old.review_status<>'pending' then raise exception 'submission is not pending'; end if;
 update public.registros set review_status=p_decision,reviewed_by=v_uid,reviewed_at=now(),review_reason=nullif(trim(p_reason),'') where id=p_id;
 insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles) values(v_uid,'submission_'||p_decision,'registros',p_id::text,jsonb_build_object('reason',p_reason));
end $$;
revoke all on function public.creditos_review_submission(uuid,text,text) from public,anon;
grant execute on function public.creditos_review_submission(uuid,text,text) to authenticated;

create or replace function public.creditos_request_exclusion(p_registro_id uuid,p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid:=auth.uid(); v_id uuid;
begin
 if v_uid is null then raise exception 'authentication required' using errcode='42501'; end if;
 if length(trim(coalesce(p_reason,'')))<5 or length(p_reason)>2000 then raise exception 'exclusion reason required'; end if;
 if not exists(select 1 from public.registros r where r.id=p_registro_id and r.usuario_id=v_uid and r.deleted_at is null and r.review_status='approved' and exists(select 1 from aulacaeduc.cpg_certificates c where c.certificate_code=r.hash)) then raise exception 'Aula record not found' using errcode='42501'; end if;
 if exists(select 1 from public.creditos_exclusion_solicitudes x where x.registro_id=p_registro_id and x.estado in ('pending','approved')) then raise exception 'active exclusion request already exists'; end if;
 insert into public.creditos_exclusion_solicitudes(registro_id,usuario_id,motivo) values(p_registro_id,v_uid,trim(p_reason)) returning id into v_id;
 insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles) values(v_uid,'exclusion_requested','registros',p_registro_id::text,jsonb_build_object('request_id',v_id,'reason',p_reason));
 return v_id;
end $$;
revoke all on function public.creditos_request_exclusion(uuid,text) from public,anon;
grant execute on function public.creditos_request_exclusion(uuid,text) to authenticated;

create or replace function public.creditos_resolve_exclusion(p_request_id uuid,p_decision text,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid:=auth.uid(); v_req public.creditos_exclusion_solicitudes%rowtype;
begin
 if not private.creditos_es_admin() then raise exception 'admin required' using errcode='42501'; end if;
 if p_decision is null or p_decision not in ('approved','rejected','restored') then raise exception 'invalid decision'; end if;
 select * into v_req from public.creditos_exclusion_solicitudes where id=p_request_id for update;
 if not found or v_req.estado not in ('pending','approved') then raise exception 'exclusion request is not resolvable'; end if;
 if p_decision='restored' and v_req.estado<>'approved' then raise exception 'only approved exclusions can be restored'; end if;
 if p_decision<>'restored' and v_req.estado<>'pending' then raise exception 'only pending exclusions can be resolved'; end if;
 update public.creditos_exclusion_solicitudes set estado=p_decision,resuelto_por=v_uid,resuelto_en=now(),resolucion=nullif(trim(p_reason),'') where id=p_request_id;
 insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles) values(v_uid,'exclusion_'||p_decision,'creditos_exclusion_solicitudes',p_request_id::text,jsonb_build_object('reason',p_reason,'registro_id',v_req.registro_id));
end $$;
revoke all on function public.creditos_resolve_exclusion(uuid,text,text) from public,anon;
grant execute on function public.creditos_resolve_exclusion(uuid,text,text) to authenticated;

create or replace view public.creditos_registros_elegibles with (security_invoker=true) as
 select r.* from public.registros r where r.deleted_at is null and r.fecha is not null and r.review_status='approved'
 and not public.creditos_exclusion_aprobada(r.id)
 and not public.creditos_aula_revision_pending(r.hash);
revoke all on public.creditos_registros_elegibles from public,anon;
grant select on public.creditos_registros_elegibles to authenticated;

create or replace function public.creditos_totales_por_anio(p_anio integer default null)
returns table(anio integer,horas numeric,creditos numeric,actividades bigint) language plpgsql stable security definer set search_path = '' as $$
begin
 if auth.uid() is null then raise exception 'authentication required' using errcode='42501'; end if;
 return query select extract(year from r.fecha)::integer,coalesce(sum(r.horas),0)::numeric,coalesce(sum(r.creditos),0)::numeric,count(*)::bigint
 from public.registros r where r.deleted_at is null and r.fecha is not null and r.review_status='approved'
 and r.usuario_id=auth.uid()
 and not exists(select 1 from public.creditos_exclusion_solicitudes x where x.registro_id=r.id and x.estado='approved')
 and not public.creditos_aula_revision_pending(r.hash)
 and (p_anio is null or extract(year from r.fecha)::integer=p_anio)
 group by extract(year from r.fecha) order by 1 desc;
end $$;
revoke all on function public.creditos_totales_por_anio(integer) from public,anon;
grant execute on function public.creditos_totales_por_anio(integer) to authenticated;
create or replace function public.creditos_obtener_parametros()
returns jsonb language sql stable security definer set search_path = '' as $$
 select coalesce(jsonb_object_agg(clave,valor),'{}'::jsonb) from private.creditos_parametros
$$;
revoke all on function public.creditos_obtener_parametros() from public,anon;
grant execute on function public.creditos_obtener_parametros() to authenticated;
create or replace function public.creditos_actualizar_parametros(p_patch jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid:=auth.uid(); v_divisor numeric;
begin
 if not private.creditos_es_admin() then raise exception 'admin required' using errcode='42501'; end if;
 if p_patch is null or jsonb_typeof(p_patch)<>'object' or (p_patch - 'horas_por_credito')<>'{}'::jsonb then raise exception 'unsupported parameter'; end if;
 begin v_divisor:=(p_patch->>'horas_por_credito')::numeric; exception when others then raise exception 'invalid hours_per_credit'; end;
 if v_divisor<=0 or v_divisor>1000 then raise exception 'hours_per_credit out of range'; end if;
 insert into private.creditos_parametros(clave,valor,actualizado_por,actualizado_en) values('horas_por_credito',to_jsonb(v_divisor),v_uid,now())
 on conflict(clave) do update set valor=excluded.valor,actualizado_por=excluded.actualizado_por,actualizado_en=excluded.actualizado_en;
 insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles) values(v_uid,'parameter_updated','creditos_parametros','horas_por_credito',jsonb_build_object('value',v_divisor));
end $$;
revoke all on function public.creditos_actualizar_parametros(jsonb) from public,anon;
grant execute on function public.creditos_actualizar_parametros(jsonb) to authenticated;

-- Credit account administration is restricted to a profile superadmin. Aula admins
-- can review records but cannot grant account-level superadmin or confirm emails.
create or replace function private.creditos_es_superadmin()
returns boolean language sql stable security definer set search_path = '' as $$
 select coalesce((select p.is_admin from public.perfiles p where p.user_id=auth.uid()),false)
$$;
revoke all on function private.creditos_es_superadmin() from public,anon,authenticated;
create or replace function public.creditos_superadmin_set(p_email text,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid:=auth.uid(); v_target uuid;
begin
 if not private.creditos_es_superadmin() then raise exception 'superadmin required' using errcode='42501'; end if;
 if nullif(trim(p_email),'') is null or p_enabled is null then raise exception 'email and status required'; end if;
 select id into v_target from auth.users where lower(email)=lower(trim(p_email)) limit 1;
 if v_target is null then return jsonb_build_object('success',false,'message','User not found'); end if;
 update public.perfiles set is_admin=p_enabled where user_id=v_target;
 if not found then raise exception 'member profile required'; end if;
 insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles) values(v_uid,case when p_enabled then 'superadmin_granted' else 'superadmin_removed' end,'perfiles',v_target::text,jsonb_build_object('email',lower(trim(p_email))));
 return jsonb_build_object('success',true,'message',case when p_enabled then 'Superadmin granted' else 'Superadmin removed' end);
end $$;
revoke all on function public.creditos_superadmin_set(text,boolean) from public,anon;
grant execute on function public.creditos_superadmin_set(text,boolean) to authenticated;

-- Revoke direct browser execution of legacy account-administration and bypass
-- helpers. Internal SECURITY DEFINER/trigger callers remain usable as their owner.
do $$ declare f record; begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('get_auth_users_for_admin','make_user_admin','remove_user_admin','check_user_status','activate_user_by_email','next_correlativo','soft_delete_by_correlativo')
 loop execute format('revoke all on function %s from public, anon, authenticated',f.signature); end loop;
end $$;

-- Owner-written legacy profiles are useful for presentation only. Restrict
-- browser writes before the verified identity and review decisions are used.
revoke insert, update, delete, truncate on public.perfiles, public.registros from public, anon, authenticated;
revoke create on schema public from public, anon, authenticated;
drop policy if exists "registros select own or colegiado or admin" on public.registros;
drop policy if exists "registros update own or colegiado or admin" on public.registros;
drop policy if exists creditos_registros_read on public.registros;
create policy creditos_registros_read on public.registros for select to authenticated
  using (usuario_id = (select auth.uid()) or (select public.creditos_soy_admin()));

create unique index if not exists creditos_perfiles_identidad_verificada
  on public.perfiles (identity_number) where identity_verified_at is not null;

create or replace function public.creditos_vincular_identidad(p_email text, p_numero text, p_nombre text, p_activo boolean, p_evidencia text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_target uuid;
begin
  if not private.creditos_es_superadmin() then raise exception 'superadmin required' using errcode = '42501'; end if;
  if coalesce(p_numero,'') !~ '^[0-9]{1,20}$' or p_numero = '100000' or
     length(trim(coalesce(p_nombre,''))) not between 3 and 120 or p_activo is null or
     length(trim(coalesce(p_evidencia,''))) not between 8 and 500 then
    raise exception 'member identity and evidence reference required';
  end if;
  select id into v_target from auth.users where lower(email) = lower(trim(p_email)) and email_confirmed_at is not null;
  if not found then raise exception 'confirmed account required'; end if;
  insert into public.perfiles (user_id, nombre, colegiado_numero, colegiado_activo, identity_verified_at, identity_number, identity_source)
    values (v_target, trim(p_nombre), p_numero, p_activo, now(), p_numero, 'caeduc_admin')
  on conflict (user_id) do update set nombre = excluded.nombre, colegiado_numero = excluded.colegiado_numero,
    colegiado_activo = excluded.colegiado_activo, identity_verified_at = excluded.identity_verified_at,
    identity_number = excluded.identity_number, identity_source = excluded.identity_source
    where perfiles.identity_verified_at is null or perfiles.identity_number = excluded.identity_number;
  if not found then raise exception 'account already verified for a different member'; end if;
  insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles)
    values(auth.uid(),'identity_verified','perfiles',v_target::text,jsonb_build_object('reference',trim(p_evidencia),'number',p_numero));
end $$;
revoke all on function public.creditos_vincular_identidad(text,text,text,boolean,text) from public, anon;
grant execute on function public.creditos_vincular_identidad(text,text,text,boolean,text) to authenticated;

create or replace function public.creditos_archivar_registro(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.creditos_es_admin() then raise exception 'admin required' using errcode = '42501'; end if;
  update public.registros set deleted_at = now() where id = p_id and deleted_at is null;
  if not found then raise exception 'active record required'; end if;
  insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id)
    values(auth.uid(),'registro_archivado','registros',p_id::text);
end $$;
revoke all on function public.creditos_archivar_registro(uuid) from public, anon;
grant execute on function public.creditos_archivar_registro(uuid) to authenticated;

notify pgrst,'reload schema';
commit;
