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
