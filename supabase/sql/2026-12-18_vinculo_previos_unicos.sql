-- One pre-migration account per member number.
-- Several legacy accounts shared a number (duplicates or typos). For each such
-- number, keep the account with the most recent activity and set the others
-- aside. Nothing is deleted from accounts, profiles or records: the set-aside
-- rows are kept in private.creditos_perfiles_previos_descartados.
-- Priority: a CAEDUC-verified account, then a verified account, then the
-- latest activity (sign-in, record submitted, verification), then the number of
-- records, then the newest account.
-- Requires 2026-12-18_vinculo_automatico.sql.
begin;

create table if not exists private.creditos_perfiles_previos_descartados (
  user_id uuid not null,
  colegiado_numero text not null,
  conservado_user_id uuid not null,
  descartado_en timestamptz not null default now(),
  primary key (user_id, colegiado_numero)
);
alter table private.creditos_perfiles_previos_descartados enable row level security;
revoke all on private.creditos_perfiles_previos_descartados from public, anon, authenticated;

lock table private.creditos_perfiles_previos in share row exclusive mode;

with actividad as (
  select pp.user_id, pp.colegiado_numero,
         coalesce(p.identity_verified_at is not null and p.identity_number = pp.colegiado_numero
                  and p.identity_source = 'caeduc_admin', false) as caeduc,
         coalesce(p.identity_verified_at is not null and p.identity_number = pp.colegiado_numero, false) as verificada,
         greatest(u.last_sign_in_at, r.ultimo_registro, p.identity_verified_at, u.created_at) as ultima_actividad,
         coalesce(r.registros, 0) as registros,
         u.created_at
    from private.creditos_perfiles_previos pp
    join auth.users u on u.id = pp.user_id
    left join public.perfiles p on p.user_id = pp.user_id
    left join lateral (
      select count(*) as registros, max(x.created_at) as ultimo_registro
        from public.registros x where x.usuario_id = pp.user_id and x.deleted_at is null
    ) r on true
),
orden as (
  select a.*,
         first_value(a.user_id) over w as conservado,
         row_number() over w as pos
    from actividad a
  window w as (partition by a.colegiado_numero
               order by a.caeduc desc, a.verificada desc, a.ultima_actividad desc nulls last,
                        a.registros desc, a.created_at desc nulls last, a.user_id)
),
guardados as (
  insert into private.creditos_perfiles_previos_descartados (user_id, colegiado_numero, conservado_user_id)
  select user_id, colegiado_numero, conservado from orden where pos > 1
  on conflict do nothing
  returning user_id, colegiado_numero, conservado_user_id
),
auditados as (
  insert into public.creditos_auditoria (actor_id, accion, entidad, entidad_id, detalles)
  select null, 'continuidad_duplicada_descartada', 'perfiles', g.user_id::text,
         jsonb_build_object('number', g.colegiado_numero, 'kept', g.conservado_user_id)
    from guardados g
  returning 1
)
delete from private.creditos_perfiles_previos pp
 using guardados g
 where pp.user_id = g.user_id and pp.colegiado_numero = g.colegiado_numero;

-- A set-aside account that had already linked the number automatically loses
-- that link, so the kept account can link it. CAEDUC links are never touched.
update public.perfiles p
   set identity_verified_at = null, identity_number = null, identity_source = null
  from private.creditos_perfiles_previos_descartados d
 where p.user_id = d.user_id and p.identity_number = d.colegiado_numero
   and p.identity_source is distinct from 'caeduc_admin';

-- Prevent it from happening again.
create unique index if not exists creditos_perfiles_previos_numero_unico
  on private.creditos_perfiles_previos (colegiado_numero);

commit;
