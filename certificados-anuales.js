/* Annual credit certificates for the static Supabase client. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.AnnualCertificates = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const RPC = Object.freeze({
    years: 'creditos_totales_por_anio',
    issue: 'creditos_constancia_anual_emitir',
    mine: 'creditos_constancias_anuales_mias',
    admin: 'creditos_constancias_anuales_admin',
    revoke: 'creditos_constancia_anual_revocar',
    verify: 'verificar_constancia_anual'
  });

  function addCalendarMonths(dateValue, months = 12) {
    const d = dateValue instanceof Date ? new Date(dateValue) : new Date(`${dateValue}T12:00:00`);
    if (!Number.isFinite(d.getTime()) || !Number.isInteger(months)) throw new TypeError('Fecha o meses inválidos');
    const day = d.getDate();
    const target = new Date(d.getFullYear(), d.getMonth() + months, 1, 12);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0, 12).getDate();
    target.setDate(Math.min(day, lastDay));
    return target;
  }

  function isoDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function stateFor(cert, today = new Date()) {
    if (cert.revocada_en || cert.estado === 'Revocada') return 'Revocada';
    let day;
    if (typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today)) day = today;
    else {
      const d = today instanceof Date ? today : new Date(today);
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Guatemala', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
      const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
      day = `${values.year}-${values.month}-${values.day}`;
    }
    return day > String(cert.vence) ? 'Vencida' : 'Vigente';
  }

  function createService(sb) {
    if (!sb || typeof sb.rpc !== 'function') throw new TypeError('Cliente Supabase requerido');
    async function rpc(name, params = {}) {
      const { data, error } = await sb.rpc(name, params);
      if (error) throw error;
      return data;
    }
    return Object.freeze({
      async issue(year) {
        const y = Number(year);
        if (!Number.isInteger(y) || y < 1900 || y > 9999) throw new RangeError('Año académico inválido');
        const result = await rpc(RPC.issue, { p_year: y });
        return Array.isArray(result) ? result[0] : result;
      },
      async years() {
        return await rpc(RPC.years, { p_anio: null }) || [];
      },
      async listMine() { return await rpc(RPC.mine) || []; },
      async listAdmin({ year = null, search = '' } = {}) {
        return await rpc(RPC.admin, { p_year: year ? Number(year) : null, p_search: String(search || '').trim() }) || [];
      },
      async revoke(id, reason) {
        const message = String(reason || '').trim();
        if (message.length < 5) throw new Error('Escribe el motivo de revocación (mínimo 5 caracteres).');
        return rpc(RPC.revoke, { p_id: id, p_reason: message });
      },
      async verify(token) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(token || ''))) return null;
        const data = await rpc(RPC.verify, { p_token: token });
        return Array.isArray(data) ? data[0] || null : data;
      }
    });
  }

  // Links the account to its member number on the fly, using a fresh lookup in
  // the CPG directory. No-op when the profile is already verified.
  async function ensureMemberLink(sb, fetchImpl = (typeof fetch === 'function' ? fetch.bind(globalThis) : null)) {
    const { data: sessionData } = await sb.auth.getSession();
    const session = sessionData?.session;
    if (!session?.user) throw new Error('Inicia sesión para emitir la constancia.');
    const { data: profile, error } = await sb.from('perfiles')
      .select('colegiado_numero, identity_verified_at, identity_number')
      .eq('user_id', session.user.id).maybeSingle();
    if (error) throw error;
    const numero = String(profile?.colegiado_numero || '').trim();
    if (profile?.identity_verified_at && profile.identity_number === numero) return false;
    if (!/^\d+$/.test(numero)) throw new Error('Completa tu número de colegiado en tu perfil antes de emitir una constancia.');
    if (!fetchImpl) throw new Error('No se pudo conectar con el servicio de verificación.');
    const base = String((typeof window !== 'undefined' && (window.SB_URL || window.NEXT_PUBLIC_SUPABASE_URL)) || '').replace(/\/$/, '');
    const endpoint = `${base}/functions/v1/consultar-colegiado`;
    const lookup = await fetchImpl(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: numero })
    });
    const found = await lookup.json().catch(() => ({}));
    if (!lookup.ok || found.error) throw new Error(found.error || 'No se pudo verificar tu número en el directorio del CPG.');
    if (!found.link_proof) throw new Error('El directorio del CPG no respondió en este momento. Intenta de nuevo en unos minutos.');
    const link = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ action: 'link', proof: found.link_proof })
    });
    const linked = await link.json().catch(() => ({}));
    if (!link.ok) throw new Error(linked.error || 'No se pudo vincular tu número de colegiado.');
    if (typeof loadUserProfile === 'function') await loadUserProfile(session.user.id);
    return true;
  }

  function addText(doc, text, x, y, options) {
    doc.text(String(text ?? ''), x, y, options || {});
  }

  function loadImage(src) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  async function qrDataUrl(text) {
    if (typeof QRCode === 'undefined') return null;
    const mount = document.createElement('div');
    mount.style.cssText = 'position:fixed;left:-10000px;top:-10000px';
    document.body.appendChild(mount);
    try {
      new QRCode(mount, { text, width: 220, height: 220, correctLevel: QRCode.CorrectLevel.M });
      await new Promise(resolve => setTimeout(resolve, 50));
      const canvas = mount.querySelector('canvas');
      if (canvas) return canvas.toDataURL('image/png');
      const image = mount.querySelector('img');
      return image?.src || null;
    } finally { mount.remove(); }
  }

  async function generatePdf(cert, options = {}) {
    if (!cert || !cert.numero || !(cert.token || cert.id)) throw new TypeError('Constancia inválida');
    const sb = options.supabase || (typeof getSupabaseClient === 'function' ? getSupabaseClient() : null);
    if (!sb) throw new Error('No se pudo conectar con el servicio de constancias.');
    const { data: sessionData } = await sb.auth.getSession();
    const token = sessionData?.session?.access_token;
    if (!token) throw new Error('Inicia sesión para descargar la constancia.');
    const base = String(window.SB_URL || window.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
    const response = await fetch(`${base}/functions/v1/constancia-anual-pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, apikey: window.SB_KEY || window.NEXT_PUBLIC_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cert.token || cert.id })
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new Error(problem.error || 'No se pudo generar el PDF oficial.');
    }
    const blob = await response.blob();
    if (options.download !== false) {
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl; a.download = `Constancia_${String(cert.numero).replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
    return blob;
  }

  async function refresh() {
    const sb = typeof getSupabaseClient === 'function' ? getSupabaseClient() : null;
    const yearSelect = document.getElementById('certificateYear');
    const issueButton = document.getElementById('issueCertificateBtn');
    const body = document.getElementById('certificatesBody');
    const status = document.getElementById('certificateStatus');
    if (!sb || !yearSelect || !body) return;
    const service = createService(sb);
    if (status) status.textContent = 'Cargando constancias…';
    try {
      const [years, certificates] = await Promise.all([service.years(), service.listMine()]);
      const yearVals = [...new Set((years || []).map(row => Number(row.anio ?? row.year)).filter(Number.isInteger))].sort((a, b) => b - a);
      const currentYear = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Guatemala', year: 'numeric' }).format(new Date()));
      const previous = Number(yearSelect.value);
      yearSelect.replaceChildren();
      for (const year of yearVals) {
        const opt = document.createElement('option'); opt.value = String(year); opt.textContent = String(year); yearSelect.appendChild(opt);
      }
      if (yearVals.length && yearVals.includes(previous)) yearSelect.value = String(previous);
      else if (yearVals.includes(currentYear)) yearSelect.value = String(currentYear);
      body.replaceChildren();
      for (const cert of certificates) {
        const tr = document.createElement('tr');
        const dma = v => { const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : v; };
        for (const value of [cert.numero, cert.anio_academico, dma(cert.emitida), dma(cert.vence), cert.estado]) {
          const td = document.createElement('td'); td.textContent = value ?? '—'; tr.appendChild(td);
        }
        const action = document.createElement('td');
        const button = document.createElement('button'); button.type = 'button'; button.className = 'btn'; button.textContent = 'Descargar PDF';
        button.disabled = cert.estado === 'Revocada';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try { await generatePdf(cert); if (status) status.textContent = 'PDF descargado.'; }
          catch (error) { if (status) status.textContent = error?.message || 'Error al generar PDF.'; }
          finally { button.disabled = cert.estado === 'Revocada'; }
        });
        action.appendChild(button); tr.appendChild(action); body.appendChild(tr);
      }
      if (status) status.textContent = certificates.length ? '' : 'Aún no tienes constancias emitidas.';
      if (issueButton) issueButton.disabled = yearVals.length === 0;
    } catch (error) {
      if (status) status.textContent = error?.message || 'No se pudieron cargar las constancias.';
    }
  }

  function bindUI() {
    const issueButton = document.getElementById('issueCertificateBtn');
    if (!issueButton || issueButton.dataset.annualCertificateBound) return;
    issueButton.dataset.annualCertificateBound = 'true';
    issueButton.addEventListener('click', async () => {
      const year = document.getElementById('certificateYear')?.value;
      const status = document.getElementById('certificateStatus');
      issueButton.disabled = true;
      if (status) status.textContent = 'Verificando tu número de colegiado…';
      try {
        await ensureMemberLink(getSupabaseClient());
        if (status) status.textContent = 'Emitiendo constancia…';
        const cert = await createService(getSupabaseClient()).issue(year);
        await generatePdf(cert);
        await refresh();
        if (status) status.textContent = 'Constancia emitida y PDF descargado.';
      } catch (error) {
        if (status) status.textContent = error?.message || 'No se pudo emitir la constancia.';
      } finally { issueButton.disabled = false; }
    });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', bindUI);
    document.addEventListener('DOMContentLoaded', () => {
      const section = document.getElementById('certificatesSection');
      if (section && section.dataset.annualRefreshBound !== 'true') {
        section.dataset.annualRefreshBound = 'true';
        document.querySelectorAll('[data-target="certificatesSection"]').forEach(el => el.addEventListener('click', refresh));
      }
    });
  }

  return Object.freeze({ RPC, addCalendarMonths, isoDate, stateFor, createService, ensureMemberLink, generatePdf, refresh, bindUI });
});
