-- Fix: an account from before the migration was refused ("numero_en_uso")
-- when another old account had the same number. Replaces only this function.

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

notify pgrst, 'reload schema';
