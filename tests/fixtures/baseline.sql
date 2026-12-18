-- Minimal synthetic PostgreSQL replica of the relevant Supabase catalog.
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create schema storage;
create schema aulacaeduc;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb default '{}', last_sign_in_at timestamptz, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;
grant usage on schema auth, storage, aulacaeduc to anon, authenticated, service_role;
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner_id text, metadata jsonb);
create table storage.buckets (id text primary key, name text not null, public boolean not null default false);
alter table storage.objects enable row level security;

create table public.perfiles (
  user_id uuid primary key references auth.users(id) on delete cascade, nombre text, telefono text,
  colegiado_numero text, colegiado_activo boolean default false, is_admin boolean default false,
  created_at timestamptz default now()
);
create table public.configuracion (clave text primary key, valor text, descripcion text, updated_at timestamptz default now());
create table public.registros (
  id uuid primary key default gen_random_uuid(), usuario_id uuid not null references auth.users(id) on delete cascade,
  correlativo text not null unique default '', nombre text not null, telefono text not null, colegiado_numero text not null,
  colegiado_activo text not null check (colegiado_activo in ('Sí','No')), actividad text not null, institucion text not null,
  tipo text not null check (tipo in ('Teórica','Práctica','Voluntariado profesional')), fecha date not null,
  horas numeric not null check (horas between 0.5 and 500), creditos numeric not null, observaciones text,
  archivo_url text, archivo_mime text, hash text not null, exportado boolean default false,
  created_at timestamptz default now(), deleted_at timestamptz
);
create sequence public.fixture_folio;
create function public.next_correlativo() returns text language sql security definer set search_path = '' as $$
  select 'TEST-' || nextval('public.fixture_folio')
$$;
create function public.auto_set_correlativo() returns trigger language plpgsql as $$
begin
  if new.correlativo = '' then new.correlativo := public.next_correlativo(); end if;
  return new;
end
$$;
create trigger auto_set_correlativo before insert on public.registros for each row execute function public.auto_set_correlativo();

create table aulacaeduc.cpg_admin_users (id bigint generated always as identity primary key, email text, name text, role text, active boolean, created_at timestamptz, updated_at timestamptz);
create table aulacaeduc.cpg_user_profiles (id bigint generated always as identity primary key, collegiate_number text, email text, name text, created_at timestamptz);
create table aulacaeduc.cpg_certificates (
  id bigint generated always as identity primary key, certificate_code text unique, collegiate_number text, recipient_name text,
  status text, video_id bigint, video_title text, video_duration text, verify_url text, issued_at timestamptz,
  created_at timestamptz, commissions_snapshot jsonb, cert_type text, cert_data jsonb
);
create function aulacaeduc.is_active_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from aulacaeduc.cpg_admin_users where active and lower(email) = lower(auth.jwt()->>'email'))
$$;
create function public.verify_constancia(c text, h text)
returns table(correlativo text, nombre text, actividad text, institucion text, tipo text, fecha date, horas numeric, creditos numeric)
language sql security definer set search_path = public as $$
  select r.correlativo, r.nombre, r.actividad, r.institucion, r.tipo, r.fecha, r.horas, r.creditos
  from public.registros r where r.correlativo = c and r.hash = h limit 1
$$;

grant select, insert, update, delete on public.registros, public.perfiles, public.configuracion to authenticated;
grant select on public.configuracion to anon;
alter table public.perfiles enable row level security;
alter table public.registros enable row level security;
alter table public.configuracion enable row level security;
create policy "perfiles insert own" on public.perfiles for insert with check (auth.uid() = user_id);
create policy "perfiles update own" on public.perfiles for update using (auth.uid() = user_id);
create policy "perfiles select own" on public.perfiles for select using (auth.uid() = user_id);
create policy "registros select own or colegiado or admin" on public.registros for select using (auth.uid() = usuario_id);
create policy "registros insert own or admin" on public.registros for insert with check (auth.uid() = usuario_id);
create policy "registros update own or colegiado or admin" on public.registros for update using (auth.uid() = usuario_id);
create policy "registros delete own or colegiado or admin" on public.registros for delete using (auth.uid() = usuario_id);
