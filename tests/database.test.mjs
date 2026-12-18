import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const member = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const admin = '33333333-3333-4333-8333-333333333333';
const existing = '55555555-5555-4555-8555-555555555555';
const newcomer = '66666666-6666-4666-8666-666666666666';
const attachment = `${member}/fixture.pdf`;
const sqlRoot = new URL('../supabase/sql/', import.meta.url);
let db;

async function as(role, uid = '') {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
  await db.exec(`set role ${role}`);
}

async function fixtureRecord(uid, date, hours, credits, hash) {
  return (await db.query(`insert into public.registros
    (usuario_id,nombre,telefono,colegiado_numero,colegiado_activo,actividad,institucion,tipo,fecha,horas,creditos,hash)
    values ($1,'Perfil ficticio','','999991','Sí','Actividad ficticia','Entidad ficticia','Teórica',$2,$3,$4,$5)
    returning id,correlativo`, [uid, date, hours, credits, hash])).rows[0];
}

before(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL('./fixtures/baseline.sql', import.meta.url), 'utf8'));
  const files = await readdir(sqlRoot);
  await db.exec(await readFile(new URL('2026-11-11_certificados_aula_automaticos.sql', sqlRoot), 'utf8'));
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'previo@example.test',now())", [existing]);
  await db.query(`insert into public.perfiles(user_id,nombre,telefono,colegiado_numero,colegiado_activo)
    values($1,'Colegiado previo','55555555','999995',true)`, [existing]);
  await db.exec(`insert into aulacaeduc.cpg_certificates
    (certificate_code,collegiate_number,status,video_id,video_title,video_duration,issued_at,cert_type) values
    ('SYNTH-AULA-RECONOCIDO','999995','ACTIVO',200,'Curso histórico','32','2023-04-01T12:00:00Z','course'),
    ('SYNTH-AULA-RETIRADO','999995','ACTIVO',201,'Curso retirado','32','2023-04-01T12:00:00Z','course');
    update public.registros set deleted_at=now() where hash='SYNTH-AULA-RETIRADO'`);
  // Core contracts precede integration consumers. Instrument only a fresh, synthetic Postgres.
  const additions = files.filter((name) => name.startsWith('2026-12-09_'));
  const order = (name) => name.includes('revisiones') ? 0 : name.includes('constancias') ? 2 : 1;
  for (const name of additions.sort((a, b) => order(a) - order(b) || a.localeCompare(b))) {
    await db.exec(await readFile(new URL(name, sqlRoot), 'utf8'));
  }
  for (const name of files.filter((n) => n >= '2026-12-10' && !n.includes('previos_unicos')).sort()) {
    await db.exec(await readFile(new URL(name, sqlRoot), 'utf8'));
  }
  await db.query(`insert into auth.users(id,email,email_confirmed_at) values
    ($1,'uno@example.test',now()),($2,'dos@example.test',now()),($3,'admin@example.test',now())`, [member, other, admin]);
  await db.query(`insert into public.perfiles(user_id,nombre,telefono,colegiado_numero,colegiado_activo,is_admin) values
    ($1,'Uno Ficticio','','999991',true,false),($2,'Dos Ficticio','','999992',true,false),($3,'Admin Ficticio','','999993',true,true)`, [member, other, admin]);
  await db.query("update public.perfiles set identity_verified_at=now(),identity_source='fixture',identity_number=colegiado_numero where user_id<>$1", [existing]);
  await db.query("insert into storage.objects(bucket_id,name,owner_id) values('comprobantes',$1,$2)", [attachment, member]);
});

after(async () => { await db?.close(); });

test('el corte conserva créditos y retiradas del Aula y permite nuevas solicitudes de la cuenta anterior', async () => {
  await as('postgres');
  const existingAttachment = `${existing}/fixture.pdf`;
  await db.query("insert into storage.objects(bucket_id,name,owner_id) values('comprobantes',$1,$2)", [existingAttachment, existing]);
  await as('authenticated', existing);
  const before = (await db.query('select * from public.creditos_totales_por_anio(2023)')).rows[0];
  assert.equal(Number(before?.creditos), 2);
  await db.query('select public.creditos_sincronizar_aula()');
  const afterSync = (await db.query('select * from public.creditos_totales_por_anio(2023)')).rows[0];
  assert.deepEqual(afterSync, before);
  const payload = { actividad: 'Solicitud posterior al corte', institucion: 'Entidad ficticia', tipo: 'Teórica', fecha: '2025-11-01', horas: 16, archivo_url: existingAttachment };
  const { id } = (await db.query('select public.creditos_submit_manual($1::jsonb) as id', [JSON.stringify(payload)])).rows[0];
  assert.equal((await db.query('select review_status from public.registros where id=$1', [id])).rows[0].review_status, 'pending');
  await assert.rejects(db.query('select public.creditos_constancia_anual_emitir(2023)'), /CAEDUC debe confirmar el vínculo/);
  await as('postgres');
  const rows = (await db.query("select hash,deleted_at is not null as retired from public.registros where hash in ('SYNTH-AULA-RECONOCIDO','SYNTH-AULA-RETIRADO') order by hash")).rows;
  assert.deepEqual(rows.map((r) => r.retired), [false, true]);
  assert.equal((await db.query("select certificate_code from public.creditos_aula_revision where certificate_code like 'SYNTH-AULA-%'")).rows.length, 0);
});

test('la continuidad queda ligada al UID anterior y no autoriza un perfil posterior con el mismo número', async () => {
  await as('postgres');
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'nuevo@example.test',now())", [newcomer]);
  await db.query("insert into public.perfiles(user_id,nombre,colegiado_numero) values($1,'Cuenta posterior','999995')", [newcomer]);
  await as('authenticated', newcomer);
  await assert.rejects(db.query("select public.creditos_submit_manual('{}'::jsonb)"), /verified member profile/);
  assert.equal((await db.query('select * from public.creditos_totales_por_anio(2023)')).rows.length, 0);
});

test('registra una solicitud pendiente, impide aprobar como colegiado y acredita después de revisión', async () => {
  await as('authenticated', member);
  const payload = { actividad: 'Taller sintético', institucion: 'Entidad ficticia', tipo: 'Teórica', fecha: '2024-12-31', horas: 16, archivo_url: attachment, archivo_mime: 'application/pdf' };
  const id = (await db.query('select public.creditos_submit_manual($1::jsonb) as id', [JSON.stringify(payload)])).rows[0].id;
  assert.ok(id);
  await assert.rejects(db.query('select public.creditos_submit_manual($1::jsonb)', [JSON.stringify(payload)]), /solicitud activa/);
  assert.equal((await db.query('select * from public.creditos_totales_por_anio(2024)')).rows.length, 0);
  await assert.rejects(db.query("select public.creditos_review_submission($1,'approved','Revisión sintética')", [id]), /admin|permiso/i);
  await as('authenticated', admin);
  await db.query("select public.creditos_review_submission($1,'approved','Revisión sintética')", [id]);
  await as('authenticated', member);
  const [result] = (await db.query('select * from public.creditos_totales_por_anio(2024)')).rows;
  assert.equal(Number(result.horas), 16);
  assert.equal(Number(result.creditos), 1);
  await as('authenticated', other);
  assert.equal((await db.query('select * from public.creditos_totales_por_anio(2024)')).rows.length, 0);
});

test('una constancia de un año anterior congela los totales, limita datos públicos y admite revocación', async () => {
  await as('postgres');
  const eligible = await fixtureRecord(member, '2025-01-01', 32, 2, 'synthetic-manual-2025');
  await fixtureRecord(member, '2026-01-01', 64, 4, 'synthetic-manual-2026');
  await fixtureRecord(other, '2025-01-01', 80, 5, 'synthetic-other-2025');
  await as('authenticated', member);
  const { snapshot } = (await db.query('select public.creditos_constancia_anual_emitir(2025) as snapshot')).rows[0];
  assert.equal(snapshot.anio_academico, 2025);
  assert.equal(snapshot.horas, 32);
  assert.equal(snapshot.creditos, 2);
  const [calendar] = (await db.query("select ($1::date + interval '1 year')::date::text as anniv, ($2::date + interval '1 year')::date::text as leap", [snapshot.emitida, '2024-02-29'])).rows;
  assert.equal(snapshot.vence, calendar.anniv);
  assert.equal(calendar.leap, '2025-02-28');
  await assert.rejects(db.query('select public.creditos_constancia_anual_emitir(2025)'));
  await as('postgres');
  await db.query('update public.registros set horas=48,creditos=3 where id=$1', [eligible.id]);
  await as('anon');
  const [verified] = (await db.query('select *, vence::text as vence_iso from public.verificar_constancia_anual($1)', [snapshot.token])).rows;
  assert.equal(verified.estado, 'Vigente');
  assert.equal(verified.vence_iso, snapshot.vence);
  assert.equal(Number(verified.horas), 32);
  assert.equal('nombre' in verified, false);
  assert.equal('colegiado_numero' in verified, false);
  const [legacy] = (await db.query('select * from public.verify_constancia($1,$2)', [eligible.correlativo, 'synthetic-manual-2025'])).rows;
  assert.equal(legacy.nombre, null);
  await as('authenticated', other);
  assert.equal((await db.query('select * from public.creditos_constancias_anuales_mias()')).rows.length, 0);
  await assert.rejects(db.query("select public.creditos_constancia_anual_revocar($1,'Revisión sintética')", [snapshot.token]));
  await as('authenticated', admin);
  await db.query("select public.creditos_constancia_anual_revocar($1,'Revisión sintética')", [snapshot.token]);
  await as('anon');
  assert.equal((await db.query('select estado from public.verificar_constancia_anual($1)', [snapshot.token])).rows[0].estado, 'Revocada');
});

test('un certificado sin fecha académica queda en revisión sin acreditar horas', async () => {
  await as('postgres');
  await db.exec(`insert into aulacaeduc.cpg_certificates
    (certificate_code,collegiate_number,status,video_id,video_title,video_duration,issued_at,cert_type)
    values ('SYNTH-MISSING-DATE','999991','ACTIVO',156,'Curso ficticio','16',now(),'course')`);
  const sql = "select review_status from public.creditos_aula_revision where certificate_code='SYNTH-MISSING-DATE'";
  assert.equal((await db.query(sql)).rows[0].review_status, 'pending');
  await as('authenticated', member);
  await db.query('select public.creditos_sincronizar_aula()');
  await db.query('select public.creditos_sincronizar_aula()');
  await as('postgres');
  assert.equal((await db.query(sql)).rows.length, 1);
  assert.equal((await db.query("select id from public.registros where hash='SYNTH-MISSING-DATE'")).rows.length, 0);
});

test('los cambios de identidad y acreditación requieren autorización institucional', async () => {
  await as('authenticated', member);
  await assert.rejects(db.query('update public.perfiles set is_admin=true where user_id=$1', [member]), /permission denied/);
  await assert.rejects(db.query('update public.registros set review_status=\'approved\''), /permission denied/);
  await assert.rejects(db.query("select public.creditos_vincular_identidad('uno@example.test','999991','Uno Ficticio',true,'Referencia sintética')"), /superadmin/);
  await as('authenticated', admin);
  await db.query("select public.creditos_vincular_identidad('uno@example.test','999991','Uno Ficticio',true,'Referencia sintética')");
  const [{ id }] = (await db.query("select public.creditos_aula_resolver('SYNTH-MISSING-DATE','2025-03-01',16,'Acta sintética 001') as id")).rows;
  await as('authenticated', member);
  const [{ correlativo, hash }] = (await db.query('select correlativo, hash from public.creditos_registros_elegibles where id=$1', [id])).rows;
  const verify = 'select * from public.verify_constancia($1,$2)';
  await as('anon');
  assert.equal((await db.query(verify, [correlativo, hash])).rows.length, 1);
  await as('authenticated', member);
  const [{ requested }] = (await db.query("select public.creditos_request_exclusion($1,'Solicitud sintética de exclusión') as requested", [id])).rows;
  await as('authenticated', admin);
  await db.query("select public.creditos_resolve_exclusion($1,'approved','Resolución sintética')", [requested]);
  await as('authenticated', member);
  assert.equal((await db.query('select id from public.creditos_registros_elegibles where id=$1', [id])).rows.length, 0);
  await as('anon');
  assert.equal((await db.query(verify, [correlativo, hash])).rows.length, 0);
  await as('authenticated', admin);
  await db.query("select public.creditos_resolve_exclusion($1,'restored','Restitución sintética')", [requested]);
  await as('authenticated', member);
  assert.equal((await db.query('select id from public.creditos_registros_elegibles where id=$1', [id])).rows.length, 1);
  await as('anon');
  assert.equal((await db.query(verify, [correlativo, hash])).rows.length, 1);
});

test('Aula acredita evidencia completa solo cuando los clientes carecen de escritura en el origen', async () => {
  await as('postgres');
  const addCert = `insert into aulacaeduc.cpg_certificates
    (certificate_code,collegiate_number,status,video_id,video_title,cert_type,cert_data)
    values ($1,'999991','ACTIVO',157,'Curso con evidencia ficticia','course','{"completionDate":"2025-12-31T21:00:00-06:00","totalHours":16,"creditEligible":true}')`;
  await db.exec('grant insert, update on aulacaeduc.cpg_certificates to authenticated');
  await db.query(addCert, ['SYNTH-CLIENT-WRITABLE']);
  assert.equal((await db.query("select review_status from public.creditos_aula_revision where certificate_code='SYNTH-CLIENT-WRITABLE'")).rows[0].review_status, 'pending');
  await db.exec('revoke insert, update on aulacaeduc.cpg_certificates from authenticated');
  await db.query(addCert, ['SYNTH-TRUSTED']);
  const records = await db.query("select fecha::text,creditos from public.registros where hash='SYNTH-TRUSTED'");
  assert.equal(records.rows[0].fecha, '2025-12-31');
  assert.equal(Number(records.rows[0].creditos), 1);
});

test('la verificación conserva el vencimiento registrado de una constancia anterior', async () => {
  await as('postgres');
  const token = '44444444-4444-4444-8444-444444444444';
  await db.query(`insert into private.creditos_constancias_anuales
    (token,numero,usuario_id,anio_academico,emitida,vence,snapshot)
    values ($1,'SYNTH-PREVIA',$2,2023,'2024-01-05','2024-04-05',
      '{"periodo_inicio":"2023-01-01","periodo_fin":"2023-12-31","horas":16,"creditos":1}')`, [token, member]);
  await as('anon');
  const [verified] = (await db.query('select vence::text as vence, estado from public.verificar_constancia_anual($1)', [token])).rows;
  assert.equal(verified.vence, '2024-04-05');
  assert.equal(verified.estado, 'Vencida');
});

test('el vínculo automático verifica una sola cuenta por número y CAEDUC puede corregirlo', async () => {
  const auto = 'select public.creditos_vincular_automatico($1,$2,$3,true) as r';
  const claimant = '77777777-7777-4777-8777-777777777777';
  const owner = '88888888-8888-4888-8888-888888888888';
  await as('authenticated', existing);
  await assert.rejects(db.query(auto, [existing, '999995', 'Colegiado previo']), /permission denied/);
  await as('service_role');
  // An account from before the migration links its own number and can then issue.
  assert.equal((await db.query(auto, [existing, '999995', 'Nombre del directorio'])).rows[0].r, 'vinculado');
  assert.equal((await db.query(auto, [existing, '999995', 'Nombre del directorio'])).rows[0].r, 'ya_vinculado');
  // A later account cannot take that number, nor change its own.
  assert.equal((await db.query(auto, [newcomer, '999995', 'Cuenta posterior'])).rows[0].r, 'numero_en_uso');
  assert.equal((await db.query(auto, [existing, '999996', 'Otro'])).rows[0].r, 'numero_distinto');
  await as('postgres');
  const prof = (await db.query('select nombre,identity_source,identity_number from public.perfiles where user_id=$1', [existing])).rows[0];
  assert.deepEqual(prof, { nombre: 'Colegiado previo', identity_source: 'cpg_directorio', identity_number: '999995' });
  await as('authenticated', existing);
  const cert = (await db.query('select public.creditos_constancia_anual_emitir(2023) as c')).rows[0].c;
  assert.equal(cert.colegiado_numero, '999995');
  // A new account without a profile gets one; unconfirmed accounts are refused.
  await as('postgres');
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'auto@example.test',now()),($2,'dueno@example.test',now())", [claimant, owner]);
  await as('service_role');
  assert.equal((await db.query(auto, [claimant, '999997', 'Nombre Directorio'])).rows[0].r, 'vinculado');
  await as('postgres');
  assert.equal((await db.query('select nombre from public.perfiles where user_id=$1', [claimant])).rows[0].nombre, 'Nombre Directorio');
  // CAEDUC links the real owner and releases the automatic claim.
  await as('authenticated', admin);
  await db.query("select public.creditos_vincular_identidad('dueno@example.test','999997','Dueño Real',true,'Referencia sintética')");
  await as('postgres');
  const rows = (await db.query('select user_id,identity_number,identity_source from public.perfiles where user_id in ($1,$2) order by user_id', [claimant, owner])).rows;
  assert.deepEqual(rows.map((r) => [r.identity_number, r.identity_source]), [[null, null], ['999997', 'caeduc_admin']]);
});

test('dos cuentas previas con el mismo número: la primera que verifica lo vincula', async () => {
  const auto = 'select public.creditos_vincular_automatico($1,$2,$3,true) as r';
  const a = '99999999-9999-4999-8999-999999999991';
  const b = '99999999-9999-4999-8999-999999999992';
  const c = '99999999-9999-4999-8999-999999999993';
  await as('postgres');
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'a@example.test',now()),($2,'b@example.test',now()),($3,'c@example.test',now())", [a, b, c]);
  await db.query("insert into public.perfiles(user_id,nombre,colegiado_numero) values($1,'Cuenta A','999990'),($2,'Cuenta B','999990')", [a, b]);
  await db.query("insert into private.creditos_perfiles_previos(user_id,colegiado_numero) values($1,'999990'),($2,'999990')", [a, b]);
  await as('service_role');
  assert.equal((await db.query(auto, [c, '999990', 'Cuenta nueva'])).rows[0].r, 'numero_en_uso');
  assert.equal((await db.query(auto, [b, '999990', 'Cuenta B'])).rows[0].r, 'vinculado');
  assert.equal((await db.query(auto, [a, '999990', 'Cuenta A'])).rows[0].r, 'numero_en_uso');
});

test('la depuración conserva la cuenta previa más activa por número y lo impide en adelante', async () => {
  const vieja = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const reciente = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  await as('postgres');
  await db.query(`insert into auth.users(id,email,email_confirmed_at,last_sign_in_at,created_at) values
    ($1,'vieja@example.test',now(),'2024-01-01','2023-01-01'),($2,'reciente@example.test',now(),'2026-12-01','2023-06-01')`, [vieja, reciente]);
  await db.query("insert into public.perfiles(user_id,nombre,colegiado_numero) values($1,'Vieja','999980'),($2,'Reciente','999980')", [vieja, reciente]);
  await db.query("insert into private.creditos_perfiles_previos(user_id,colegiado_numero) values($1,'999980'),($2,'999980')", [vieja, reciente]);
  await db.exec(await readFile(new URL('2026-12-18_vinculo_previos_unicos.sql', sqlRoot), 'utf8'));
  const kept = (await db.query("select user_id from private.creditos_perfiles_previos where colegiado_numero='999980'")).rows;
  assert.deepEqual(kept.map((r) => r.user_id), [reciente]);
  // The pair 999990 from the earlier test keeps the verified account (b).
  const verified = (await db.query("select user_id from private.creditos_perfiles_previos where colegiado_numero='999990'")).rows;
  assert.deepEqual(verified.map((r) => r.user_id), ['99999999-9999-4999-8999-999999999992']);
  assert.equal((await db.query("select count(*)::int as n from private.creditos_perfiles_previos_descartados")).rows[0].n, 2);
  assert.equal((await db.query("select count(*)::int as n from public.perfiles where user_id=$1", [vieja])).rows[0].n, 1);
  await assert.rejects(db.query("insert into private.creditos_perfiles_previos(user_id,colegiado_numero) values($1,'999980')", [vieja]), /duplicate key/);
  await as('service_role');
  const auto = 'select public.creditos_vincular_automatico($1,$2,$3,true) as r';
  assert.equal((await db.query(auto, [vieja, '999980', 'Vieja'])).rows[0].r, 'numero_en_uso');
  assert.equal((await db.query(auto, [reciente, '999980', 'Reciente'])).rows[0].r, 'vinculado');
});
