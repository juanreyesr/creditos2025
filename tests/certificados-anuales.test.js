const test = require('node:test');
const assert = require('node:assert/strict');
const Certs = require('../certificados-anuales.js');

test('vigencia suma un año calendario y ajusta el 29 de febrero', () => {
  assert.equal(Certs.isoDate(Certs.addCalendarMonths('2025-01-31')), '2026-01-31');
  assert.equal(Certs.isoDate(Certs.addCalendarMonths('2024-02-29')), '2025-02-28');
  assert.equal(Certs.isoDate(Certs.addCalendarMonths('2027-02-28')), '2028-02-28');
  assert.equal(Certs.isoDate(Certs.addCalendarMonths('2025-12-31')), '2026-12-31');
});

test('estado prioriza revocación y vence después de la fecha de cierre', () => {
  assert.equal(Certs.stateFor({ vence: '2026-04-05' }, '2026-04-05'), 'Vigente');
  assert.equal(Certs.stateFor({ vence: '2026-04-05' }, '2026-04-06'), 'Vencida');
  assert.equal(Certs.stateFor({ vence: '2028-04-05', revocada_en: '2026-01-01' }, '2026-01-02'), 'Revocada');
});

test('servicio llama RPCs esperadas y valida revocación', async () => {
  const calls = [];
  const sb = { async rpc(name, args) { calls.push([name, args]); return { data: [], error: null }; } };
  const svc = Certs.createService(sb);
  await svc.issue(2025);
  await svc.years();
  await svc.listMine();
  await svc.listAdmin({ year: 2024, search: ' Ana ' });
  await assert.rejects(() => svc.revoke('id', 'no'), /motivo/);
  await svc.revoke('id', 'Motivo administrativo');
  await svc.verify('not-a-uuid');
  assert.deepEqual(calls, [
    ['creditos_constancia_anual_emitir', { p_year: 2025 }],
    ['creditos_totales_por_anio', { p_anio: null }],
    ['creditos_constancias_anuales_mias', {}],
    ['creditos_constancias_anuales_admin', { p_year: 2024, p_search: 'Ana' }],
    ['creditos_constancia_anual_revocar', { p_id: 'id', p_reason: 'Motivo administrativo' }]
  ]);
});

function fakeSupabase(profile) {
  return {
    auth: { async getSession() { return { data: { session: { access_token: 'tok', user: { id: 'u1' } } } }; } },
    from() { return { select() { return { eq() { return { async maybeSingle() { return { data: profile, error: null }; } }; } }; } }; }
  };
}

test('el vínculo automático no consulta al CPG si el perfil ya está verificado', async () => {
  let calls = 0;
  const linked = await Certs.ensureMemberLink(
    fakeSupabase({ colegiado_numero: '1234', identity_verified_at: '2026-01-01', identity_number: '1234' }),
    async () => { calls++; });
  assert.equal(linked, false);
  assert.equal(calls, 0);
});

test('el vínculo automático consulta el directorio y vincula con la prueba firmada', async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ body, auth: init.headers.Authorization });
    const data = body.action === 'link' ? { ok: true } : { numero: '1234', link_proof: 'proof' };
    return { ok: true, async json() { return data; } };
  };
  const linked = await Certs.ensureMemberLink(fakeSupabase({ colegiado_numero: '1234', identity_verified_at: null }), fetchImpl);
  assert.equal(linked, true);
  assert.deepEqual(calls, [
    { body: { id: '1234' }, auth: undefined },
    { body: { action: 'link', proof: 'proof' }, auth: 'Bearer tok' }
  ]);
});

test('el vínculo automático informa si el número ya pertenece a otra cuenta', async () => {
  const fetchImpl = async (_url, init) => JSON.parse(init.body).action === 'link'
    ? { ok: false, async json() { return { error: 'Este número de colegiado ya está vinculado a otra cuenta. Contacta a CAEDUC.' }; } }
    : { ok: true, async json() { return { link_proof: 'proof' }; } };
  await assert.rejects(Certs.ensureMemberLink(fakeSupabase({ colegiado_numero: '1234' }), fetchImpl), /otra cuenta/);
});
