-- Automatic member-number link. Additive: no rows are changed on apply.
-- The edge function consultar-colegiado calls this with the service role after
-- it validates a signed, fresh lookup in the CPG directory and the account's
-- confirmed email. Browsers cannot call it.
-- Requires 2026-12-09_creditos_revisiones_anuales.sql.

create or replace function public.creditos_vincular_automatico(
  p_user uuid, p_numero text, p_nombre text, p_activo boolean)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_numero text := trim(coalesce(p_numero, ''));
  v_profile public.perfiles%rowtype;
begin
  if p_user is null or v_numero !~ '^[0-9]{1,20}$' or v_numero = '100000'
     or length(trim(coalesce(p_nombre, ''))) not between 3 and 200 or p_activo is null then
    raise exception 'member identity required';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is not null) then
    return 'cuenta_no_confirmada';
  end if;
  -- Serialize claims on the same number.
  perform pg_advisory_xact_lock(hashtext('creditos_vinculo:' || v_numero));

  select * into v_profile from public.perfiles where user_id = p_user for update;
  if found and v_profile.identity_verified_at is not null then
    if v_profile.identity_number = v_numero then return 'ya_vinculado'; end if;
    return 'numero_distinto';
  end if;
  if found and nullif(trim(v_profile.colegiado_numero), '') is not null
     and trim(v_profile.colegiado_numero) <> v_numero then
    return 'numero_distinto';
  end if;
  -- The first verified account keeps the number. Accounts from before the
  -- migration keep priority over new ones, but several old accounts can share a
  -- number (duplicates, typos), so any of them may link it while it is free.
  if exists (select 1 from public.perfiles p where p.identity_number = v_numero
               and p.identity_verified_at is not null and p.user_id <> p_user)
     or (exists (select 1 from private.creditos_perfiles_previos pp
                  where pp.colegiado_numero = v_numero and pp.user_id <> p_user)
         and not exists (select 1 from private.creditos_perfiles_previos pp
                  where pp.colegiado_numero = v_numero and pp.user_id = p_user)) then
    return 'numero_en_uso';
  end if;

  insert into public.perfiles (user_id, nombre, colegiado_numero, colegiado_activo,
                               identity_verified_at, identity_number, identity_source)
  values (p_user, trim(p_nombre), v_numero, p_activo, now(), v_numero, 'cpg_directorio')
  on conflict (user_id) do update set
    nombre = coalesce(nullif(trim(perfiles.nombre), ''), excluded.nombre),
    colegiado_numero = excluded.colegiado_numero,
    colegiado_activo = excluded.colegiado_activo,
    identity_verified_at = excluded.identity_verified_at,
    identity_number = excluded.identity_number,
    identity_source = excluded.identity_source;

  insert into public.creditos_auditoria (actor_id, accion, entidad, entidad_id, detalles)
  values (p_user, 'identity_auto_verified', 'perfiles', p_user::text,
          jsonb_build_object('number', v_numero, 'source', 'cpg_directorio'));
  return 'vinculado';
end $$;
revoke all on function public.creditos_vincular_automatico(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.creditos_vincular_automatico(uuid, text, text, boolean) to service_role;

-- A CAEDUC link wins over an automatic one, so a wrong claim can be corrected.
create or replace function public.creditos_vincular_identidad(p_email text, p_numero text, p_nombre text, p_activo boolean, p_evidencia text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_target uuid; v_released uuid;
begin
  if not private.creditos_es_superadmin() then raise exception 'superadmin required' using errcode = '42501'; end if;
  if coalesce(p_numero,'') !~ '^[0-9]{1,20}$' or p_numero = '100000' or
     length(trim(coalesce(p_nombre,''))) not between 3 and 120 or p_activo is null or
     length(trim(coalesce(p_evidencia,''))) not between 8 and 500 then
    raise exception 'member identity and evidence reference required';
  end if;
  select id into v_target from auth.users where lower(email) = lower(trim(p_email)) and email_confirmed_at is not null;
  if not found then raise exception 'confirmed account required'; end if;
  perform pg_advisory_xact_lock(hashtext('creditos_vinculo:' || p_numero));
  for v_released in
    update public.perfiles set identity_verified_at = null, identity_number = null, identity_source = null
     where identity_number = p_numero and identity_verified_at is not null
       and identity_source is distinct from 'caeduc_admin' and user_id <> v_target
    returning user_id
  loop
    insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles)
      values(auth.uid(),'identity_auto_released','perfiles',v_released::text,jsonb_build_object('number',p_numero));
  end loop;
  insert into public.perfiles (user_id, nombre, colegiado_numero, colegiado_activo, identity_verified_at, identity_number, identity_source)
    values (v_target, trim(p_nombre), p_numero, p_activo, now(), p_numero, 'caeduc_admin')
  on conflict (user_id) do update set nombre = excluded.nombre, colegiado_numero = excluded.colegiado_numero,
    colegiado_activo = excluded.colegiado_activo, identity_verified_at = excluded.identity_verified_at,
    identity_number = excluded.identity_number, identity_source = excluded.identity_source
    where perfiles.identity_verified_at is null or perfiles.identity_number = excluded.identity_number
       or perfiles.identity_source is distinct from 'caeduc_admin';
  if not found then raise exception 'account already verified for a different member'; end if;
  insert into public.creditos_auditoria(actor_id,accion,entidad,entidad_id,detalles)
    values(auth.uid(),'identity_verified','perfiles',v_target::text,jsonb_build_object('reference',trim(p_evidencia),'number',p_numero));
end $$;
revoke all on function public.creditos_vincular_identidad(text,text,text,boolean,text) from public, anon;
grant execute on function public.creditos_vincular_identidad(text,text,text,boolean,text) to authenticated;

notify pgrst, 'reload schema';
