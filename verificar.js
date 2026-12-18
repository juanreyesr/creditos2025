function getParams() {
  const u = new URLSearchParams(location.search);
  return { id: u.get('id') || '', c: u.get('c') || '', h: u.get('h') || '' };
}
function showMessage(message, type = 'info') {
  const box = document.getElementById('result');
  box.replaceChildren();
  const p = document.createElement('p');
  p.className = type === 'error' ? 'error' : 'muted';
  p.textContent = message;
  box.appendChild(p);
}
function getSupabase() {
  try {
    if (!window.supabase || !window.SB_URL || !window.SB_KEY) return null;
    if (!getSupabase._c) getSupabase._c = window.supabase.createClient(window.SB_URL, window.SB_KEY);
    return getSupabase._c;
  } catch { return null; }
}
function fechaDMA(v) { const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : v; }
function appendRow(tbody, label, value) {
  const tr = document.createElement('tr');
  const th = document.createElement('th'); th.textContent = label;
  const td = document.createElement('td'); td.textContent = value ?? '—';
  tr.append(th, td); tbody.appendChild(tr);
}
function renderAnnual(row) {
  const box = document.getElementById('result'); box.replaceChildren();
  if (!row) { showMessage('No se encontró esta constancia.', 'error'); return; }
  const table = document.createElement('table'); table.className = 'table';
  const tbody = document.createElement('tbody'); table.appendChild(tbody);
  appendRow(tbody, 'Estado', row.estado);
  appendRow(tbody, 'Número de constancia', row.numero);
  appendRow(tbody, 'Año académico certificado', row.anio_academico);
  appendRow(tbody, 'Período académico', `${fechaDMA(row.periodo_inicio)} al ${fechaDMA(row.periodo_fin)}`);
  appendRow(tbody, 'Fecha de emisión', fechaDMA(row.emitida));
  appendRow(tbody, 'Fecha de vencimiento', fechaDMA(row.vence));
  appendRow(tbody, 'Horas académicas', row.horas);
  appendRow(tbody, 'Créditos reconocidos', row.creditos);
  appendRow(tbody, 'Institución emisora', row.emisor);
  appendRow(tbody, 'Unidad emisora', row.unidad_emisora);
  box.appendChild(table);
}
function renderLegacy(row) {
  const box = document.getElementById('result'); box.replaceChildren();
  if (!row) { showMessage('No se encontró un registro activo para esos datos. Los registros retirados no certifican vigencia.', 'error'); return; }
  const table = document.createElement('table'); table.className = 'table';
  const tbody = document.createElement('tbody'); table.appendChild(tbody);
  appendRow(tbody, 'Número de constancia', row.correlativo);
  appendRow(tbody, 'Fecha', fechaDMA(row.fecha));
  appendRow(tbody, 'Horas', row.horas);
  appendRow(tbody, 'Créditos', row.creditos);
  const note = document.createElement('p'); note.className = 'muted';
  note.textContent = 'Registro anterior localizado. Esta consulta no incluye datos personales y no acredita la vigencia de una constancia anual.';
  box.append(table, note);
}
async function verify(id, c, h) {
  const sb = getSupabase();
  if (!sb) { showMessage('No se pudo conectar con el servicio de verificación.', 'error'); return; }
  showMessage('Verificando…');
  try {
    if (id) {
      const { data, error } = await sb.rpc('verificar_constancia_anual', { p_token: id });
      if (error) throw error;
      renderAnnual(Array.isArray(data) ? data[0] : data);
      return;
    }
    if (!c || !h) { showMessage('Ingresa un identificador anual o el correlativo y hash anterior.', 'error'); return; }
    const { data, error } = await sb.rpc('verify_constancia', { c, h });
    if (error) throw error;
    renderLegacy(Array.isArray(data) ? data[0] : data);
  } catch (e) {
    console.error('Constancia verification error', e);
    showMessage('Ocurrió un error al verificar la constancia.', 'error');
  }
}
document.getElementById('verifyForm')?.addEventListener('submit', e => {
  e.preventDefault();
  verify(document.getElementById('vid').value.trim(), document.getElementById('vc').value.trim(), document.getElementById('vh').value.trim());
});
document.getElementById('useQuery')?.addEventListener('click', () => {
  const { id, c, h } = getParams();
  document.getElementById('vid').value = id;
  document.getElementById('vc').value = c;
  document.getElementById('vh').value = h;
  verify(id, c, h);
});
window.addEventListener('DOMContentLoaded', () => {
  const { id, c, h } = getParams();
  document.getElementById('vid').value = id;
  document.getElementById('vc').value = c;
  document.getElementById('vh').value = h;
  if (id || (c && h)) verify(id, c, h);
});
