/* =======================================================
   Supabase init (lazy)
======================================================= */
let __CACHED_SESSION = null;

function getSupabaseClient() {
  try {
    const hasSDK = !!window.supabase && typeof window.supabase.createClient === 'function';
    const url = window.SB_URL || window.NEXT_PUBLIC_SUPABASE_URL || window.__env?.SUPABASE_URL;
    const key = window.SB_KEY || window.NEXT_PUBLIC_SUPABASE_ANON_KEY || window.__env?.SUPABASE_ANON_KEY;
    if (!hasSDK || !url || !key) return null;
    if (!getSupabaseClient._client) {
      getSupabaseClient._client = window.supabase.createClient(url, key);
    }
    return getSupabaseClient._client;
  } catch (e) {
    console.error('Error creando Supabase client:', e);
    return null;
  }
}

/* SSO entre apps: la otra app (Aula Virtual) manda un código de un solo uso en el
   hash (#sso_th=...). Se canjea aquí por una sesión PROPIA de créditos; ya no se
   comparte el refresh token entre dominios (compartirlo hacía que Supabase cerrara
   la sesión en ambas apps al detectar su reutilización). */
const SSO_PARAM = 'sso_th';
const __SSO_LISTO = (async () => {
  try {
    const tokenHash = new URLSearchParams(window.location.hash.slice(1)).get(SSO_PARAM);
    if (!tokenHash) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    const sb = getSupabaseClient();
    if (!sb) return;
    const { data, error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' });
    if (error) console.warn('[SSO] Código no válido o vencido:', error.message);
    else __CACHED_SESSION = data?.session || __CACHED_SESSION;
  } catch (e) { console.warn('[SSO]', e?.message || e); }
})();

async function pedirCodigoSSO() {
  try {
    const sb = getSupabaseClient();
    if (!sb) return null;
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return null;
    const { data, error } = await sb.functions.invoke('sso-enlace', { method: 'POST', body: {} });
    if (error) throw error;
    return data?.token_hash || null;
  } catch (e) {
    console.warn('[SSO] No se pudo obtener el código:', e?.message || e);
    return null;
  }
}

async function getCurrentUser() {
  try { await __SSO_LISTO; } catch {}
  if (__CACHED_SESSION?.user) return __CACHED_SESSION.user;
  try {
    const sb = getSupabaseClient();
    if (!sb) return null;
    const { data: s } = await Promise.race([
      sb.auth.getSession(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('session timeout')), 6000))
    ]);
    return s?.session?.user || null;
  } catch { return null; }
}

/* =======================================================
   Config / Utils
======================================================= */
const MAX_FILE_MB = 10;
const ALLOWED_MIME = ["application/pdf","image/png","image/jpeg","image/jpg"];

const PDF_LOGO_URL = './assets/Logo-cpg.png';
// Nombre fijo de la comisión emisora. No se toma de cpg_cert_config porque esa tabla
// es compartida con otras comisiones y su _commissionName puede ser de otra (p. ej. CICAPS).
const CPG_COMMISSION_NAME = 'Comisión de Acreditación y Educación Continua (CAEDUC)';
// Firmante fijo de los documentos oficiales (igual que la constancia anual en
// supabase/functions/constancia-anual-pdf). Tampoco se toma de cpg_cert_config.
const CPG_SIGNER_NAME = 'M.A. Juan J. Reyes';
const CPG_SIGNER_TITLE = 'Coordinador';
// Fechas en documentos oficiales: día/mes/año.
function fechaDMA(v) { const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : (String(v ?? '') || '—'); }
const PDF_LOGO_W = 96;
const PDF_LOGO_H = 96;
const QR_X = 450;
const QR_Y = 64;
const QR_SIZE = 96;
const LOGO_BELOW_GAP = 12;

let __PDF_LOGO_DATAURL = null;
let __HAS_DELETED_AT = true;
let __USER_ROWS_CACHE = [];
let __USER_REQUEST_ROWS_CACHE = [];
let __CONSOLIDADO_PATH = null;
let __ENTRY_ACCEPTED = false;
let __APP_CONFIG = { video_guia_url: 'https://youtu.be/zitwRCdNgQc', reglamento_path: null };
let __HOURS_PER_CREDIT = 16;
let __USER_PROFILE = null; // { nombre, telefono, colegiado_numero, colegiado_activo, is_admin }
let __SETUP_VERIFIED_DATA = null; // temporal durante el setup
let __AUTH_MODAL_COLEGIADO_DATA = null; // temporal durante el flujo de login
const GUEST_COLEGIADO = '100000'; // número de prueba que salta verificación CPG

/* PDF.js worker */
window.addEventListener('load', () => {
  if (window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
  }
});

function sanitize(str) {
  return String(str || "").replace(/[&<>"']/g, m => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[m]));
}
function showToast(msg, type="info") {
  const el = document.getElementById('toast');
  if (!el) { alert(msg); return; }
  el.textContent = msg;
  el.style.borderColor = type==="error"?"var(--err)": type==="warn"?"var(--warn)":"var(--border)";
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 3200);
}
function phoneValidGT(v) { return /^(?:\+?502)?\s?\d{8}$/.test(v.trim()); }
function withinFiveYears(dateStr) {
  const d = new Date(dateStr), now = new Date();
  if (isNaN(d) || d > now) return false;
  const past = new Date(); past.setFullYear(now.getFullYear()-5);
  return d >= past;
}
function calcCreditos(h) { const n = Number(h); if (!isFinite(n)||n<=0) return 0; return Math.round((n/__HOURS_PER_CREDIT)*100)/100; }
function hashSimple(text) { let h = 0; for (let i = 0; i < text.length; i++) { h = (h<<5)-h + text.charCodeAt(i); h|=0; } return Math.abs(h).toString(36); }
function sbErrMsg(err) { return err?.message || err?.hint || err?.code || 'Error desconocido'; }

/* =======================================================
   Configuración de la app (cargada desde Supabase)
======================================================= */
async function loadConfig() {
  const sb = getSupabaseClient();
  if (!sb) return;
  try {
    const { data, error } = await sb.from('configuracion').select('clave,valor');
    if (error) { console.warn('No se pudo cargar configuracion:', error.message); return; }
    for (const row of (data || [])) {
      __APP_CONFIG[row.clave] = row.valor;
    }
    // Actualizar campo de configuración si el panel está visible
    const cfgVideo = document.getElementById('cfgVideoUrl');
    if (cfgVideo && __APP_CONFIG.video_guia_url) cfgVideo.value = __APP_CONFIG.video_guia_url;
    updateReglamentoStatus();
  } catch (e) {
    console.warn('loadConfig error:', e.message);
  }
}

function updateReglamentoStatus() {
  const box = document.getElementById('cfgReglamentoActual');
  if (!box) return;
  if (__APP_CONFIG.reglamento_path) {
    box.innerHTML = `<span style="color:var(--ok)">✅ Documento cargado:</span> <code style="font-size:12px">${sanitize(__APP_CONFIG.reglamento_path)}</code>`;
    box.className = 'colegiado-info status-activo';
  } else {
    box.innerHTML = '<span style="color:var(--err)">⚠️ No hay documento cargado aún.</span>';
    box.className = 'colegiado-info status-inactivo';
  }
}

/* =======================================================
   Video modal
======================================================= */
function youtubeEmbedUrl(url) {
  if (!url) return null;
  url = url.trim();
  // youtu.be/ID
  let m = url.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (m) return `https://www.youtube.com/embed/${m[1]}?autoplay=1`;
  // youtube.com/watch?v=ID
  m = url.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  if (m) return `https://www.youtube.com/embed/${m[1]}?autoplay=1`;
  // youtube.com/embed/ID
  m = url.match(/youtube\.com\/embed\/([A-Za-z0-9_-]{11})/);
  if (m) return `https://www.youtube.com/embed/${m[1]}?autoplay=1`;
  // Si no es YouTube, usar directamente como src del iframe
  return url;
}

function openVideoModal() {
  const embedUrl = youtubeEmbedUrl(__APP_CONFIG.video_guia_url || 'https://youtu.be/zitwRCdNgQc');
  const iframe = document.getElementById('videoIframe');
  if (iframe && embedUrl) iframe.src = embedUrl;
  openModal(document.getElementById('videoModal'));
}

function closeVideoModalFn() {
  const iframe = document.getElementById('videoIframe');
  if (iframe) iframe.src = ''; // stop video
  closeModal(document.getElementById('videoModal'));
}

document.getElementById('guiaBtn')?.addEventListener('click', openVideoModal);
document.getElementById('closeVideoModal')?.addEventListener('click', closeVideoModalFn);

/* =======================================================
   Reglamento download
======================================================= */
document.getElementById('reglamentoBtn')?.addEventListener('click', async () => {
  const path = __APP_CONFIG.reglamento_path;
  if (!path) {
    showToast('El reglamento aún no ha sido cargado por el administrador.', 'warn');
    return;
  }
  const sb = getSupabaseClient();
  if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  try {
    // Bucket público → URL directa
    const { data } = sb.storage.from('configuracion').getPublicUrl(path);
    const a = document.createElement('a');
    a.href = data.publicUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.download = 'Reglamento-CAEDUC.pdf';
    a.click();
  } catch (e) {
    showToast('No se pudo obtener el reglamento: ' + (e?.message || e), 'error');
  }
});

/* =======================================================
   Prefill datos personales
======================================================= */
function lsKey(userId, field) { return `creditos2025:${userId}:${field}`; }

function precargarDesdeLocalStorage(userId) {
  if (!userId) return;
  const elNombre = document.querySelector("#nombre");
  const elTelefono = document.querySelector("#telefono");
  const elColegiado = document.querySelector("#colegiadoNumero");
  if (elNombre && !elNombre.value) { const v = localStorage.getItem(lsKey(userId, "nombre")); if (v) elNombre.value = v; }
  if (elTelefono && !elTelefono.value) { const v = localStorage.getItem(lsKey(userId, "telefono")); if (v) elTelefono.value = v; }
  if (elColegiado && !elColegiado.value) { const v = localStorage.getItem(lsKey(userId, "colegiadoNumero")); if (v) elColegiado.value = v; }
}

function guardarDatosRapidos(userId, nombre, telefono, colegiadoNumero) {
  if (!userId) return;
  if (nombre) localStorage.setItem(lsKey(userId, "nombre"), nombre);
  if (telefono) localStorage.setItem(lsKey(userId, "telefono"), telefono);
  if (colegiadoNumero) localStorage.setItem(lsKey(userId, "colegiadoNumero"), colegiadoNumero);
}

function limpiarDatosRapidos(userId) {
  if (!userId) return;
  try {
    localStorage.removeItem(lsKey(userId, "nombre"));
    localStorage.removeItem(lsKey(userId, "telefono"));
    localStorage.removeItem(lsKey(userId, "colegiadoNumero"));
    localStorage.removeItem('cpg_colegiado_verificado');
  } catch {}
}

/* =======================================================
   Perfil de usuario (perfiles table)
======================================================= */
async function loadUserProfile(userId) {
  const sb = getSupabaseClient();
  if (!sb || !userId) return null;
  try {
    const { data } = await sb.from('perfiles')
      .select('nombre, telefono, colegiado_numero, colegiado_activo, is_admin, identity_verified_at, identity_number, identity_source')
      .eq('user_id', userId)
      .maybeSingle();
    __USER_PROFILE = data || null;
    return __USER_PROFILE;
  } catch { return null; }
}

async function saveUserProfile(userId, profileData) {
  const sb = getSupabaseClient();
  if (!sb || !userId) return new Error('Sin cliente');
  try {
    const mutable = Object.fromEntries(Object.entries(profileData || {}).filter(([key]) => ['nombre','telefono'].includes(key)));
    const { error } = await sb.rpc('creditos_update_profile', { p_payload: mutable });
    if (!error) __USER_PROFILE = { ...(__USER_PROFILE || {}), ...profileData };
    return error;
  } catch (e) { return e; }
}

function applyProfileToUI(profile) {
  if (!profile) return;
  const inicial = (profile.nombre || '?').charAt(0).toUpperCase();
  const colegNum = profile.colegiado_numero || '—';
  const isActivo = profile.colegiado_activo === true || profile.colegiado_activo === 'Sí';

  // Badge en la nav
  const badge = document.getElementById('profileNavBadge');
  const navAvatar = document.getElementById('profileNavAvatar');
  const navName = document.getElementById('profileNavName');
  const navCol = document.getElementById('profileNavColegiado');
  if (badge) badge.style.display = '';
  if (navAvatar) navAvatar.textContent = inicial;
  if (navName) navName.textContent = profile.nombre || '—';
  if (navCol) navCol.textContent = 'Colegiado ' + colegNum;

  // Banner en el formulario
  const bannerAvatar = document.getElementById('profileBannerAvatar');
  const bannerName = document.getElementById('profileBannerName');
  const bannerCol = document.getElementById('profileBannerColegiado');
  const bannerStatus = document.getElementById('profileBannerStatus');
  if (bannerAvatar) bannerAvatar.textContent = inicial;
  if (bannerName) bannerName.textContent = profile.nombre || '—';
  if (bannerCol) bannerCol.textContent = 'Colegiado ' + colegNum;
  if (bannerStatus) {
    bannerStatus.style.display = '';
    bannerStatus.textContent = isActivo ? 'ACTIVO' : 'INACTIVO';
    bannerStatus.className = 'status-badge ' + (isActivo ? 'activo' : 'inactivo');
  }

  // Pre-rellenar campos del formulario
  const nombreEl = document.getElementById('nombre');
  const telefonoEl = document.getElementById('telefono');
  if (nombreEl && !nombreEl.value && profile.nombre) nombreEl.value = profile.nombre;
  if (telefonoEl && !telefonoEl.value && profile.telefono) telefonoEl.value = profile.telefono;
}

function showProfileSetupUI() {
  if (formSection) formSection.style.display = 'none';
  if (histSection) histSection.style.display = 'none';
  if (aulavirtualSection) aulavirtualSection.style.display = 'none';
  if (loginRequiredSection) loginRequiredSection.style.display = 'none';
  if (adminSection) adminSection.style.display = 'none';
  const setup = document.getElementById('profileSetupSection');
  if (setup) setup.style.display = '';
  const bar = document.getElementById('statsBar');
  if (bar) bar.style.display = 'none';
}

function showMainDashboardUI() {
  document.body.classList.add('member-dashboard');
  if (formSection) formSection.style.display = 'none';
  if (histSection) histSection.style.display = 'none';
  if (aulavirtualSection) aulavirtualSection.style.display = 'none';
  ['memberHome','requestsSection','certificatesSection'].forEach(id => { const el=document.getElementById(id); if(el) el.style.display = id==='memberHome' ? '' : 'none'; });
  if (loginRequiredSection) loginRequiredSection.style.display = 'none';
  if (adminSection) adminSection.style.display = 'none';
  const setup = document.getElementById('profileSetupSection');
  if (setup) setup.style.display = 'none';
  const bar = document.getElementById('statsBar');
  if (bar) bar.style.display = '';
}

function showMemberSection(id) {
  const targets=['memberHome','formSection','histSection','requestsSection','certificatesSection','aulavirtualSection'];
  targets.forEach(key=>{const el=document.getElementById(key);if(el)el.style.display=key===id?'':'none';});
  document.querySelectorAll('.member-nav-btn').forEach(b=>b.classList.toggle('active',b.dataset.target===id));
  if(id==='requestsSection') renderMemberRequests();
  if(id==='certificatesSection') window.AnnualCertificates?.refresh?.();
  if(id==='aulavirtualSection') loadAulaVirtualCerts();
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-target]'); if(!b)return; const id=b.dataset.target; if(!document.getElementById(id))return; showMemberSection(id);});

let __activityWizardStep=1;
function paintActivityWizard() {
  const formEl=document.getElementById('registroForm'); if(!formEl)return;
  formEl.querySelectorAll('[data-wizard-stage]').forEach(el=>{el.hidden=Number(el.dataset.wizardStage)!==__activityWizardStep;});
  const fs=document.getElementById('actividadFieldset'); if(fs)fs.hidden=__activityWizardStep===3||__activityWizardStep===4;
  const summary=document.getElementById('activityReviewSummary');
  if(summary){summary.hidden=__activityWizardStep!==4;if(__activityWizardStep===4){const fields=[['Actividad','actividad'],['Tipo','tipo'],['Institución','institucion'],['Fecha académica','fecha'],['Horas','horas'],['Créditos estimados','creditos']];summary.innerHTML='<h3>Revisa los datos de tu solicitud</h3><dl>'+fields.map(([label,id])=>`<div><dt>${label}</dt><dd>${sanitize(document.getElementById(id)?.value||'—')}</dd></div>`).join('')+'</dl><p class="muted">Al enviar, CAEDUC revisará la actividad y su comprobante antes de acreditarla.</p>';}}
  document.querySelectorAll('[data-step-indicator]').forEach(el=>{const n=Number(el.dataset.stepIndicator);el.classList.toggle('active',n===__activityWizardStep);el.classList.toggle('done',n<__activityWizardStep);});
  const prev=formEl.querySelector('.wizard-prev'),next=formEl.querySelector('.wizard-next'),submit=formEl.querySelector('[type="submit"]'); if(prev){prev.hidden=__activityWizardStep===1;}if(next)next.hidden=__activityWizardStep===4;if(submit)submit.hidden=__activityWizardStep!==4;
}
document.querySelector('#registroForm .wizard-next')?.addEventListener('click',()=>{
  const step=__activityWizardStep, formEl=document.getElementById('registroForm');
  const required=[...formEl.querySelectorAll(`[data-wizard-stage="${step}"] [required],label[data-wizard-stage="${step}"] input[required],label[data-wizard-stage="${step}"] select[required]`)];
  for(const el of required){if(!el.checkValidity()){el.reportValidity();return;}}
  if(step===3&&!fileRef){showToast('Adjunta el comprobante para continuar.','warn');return;}
  __activityWizardStep=Math.min(4,step+1);paintActivityWizard();
});
document.querySelector('#registroForm .wizard-prev')?.addEventListener('click',()=>{__activityWizardStep=Math.max(1,__activityWizardStep-1);paintActivityWizard();});
paintActivityWizard();

async function precargarDatosDesdeUltimoRegistro(userId) {
  const sb = getSupabaseClient();
  if (!sb || !userId) return;
  const { data, error } = await sb.from("registros").select("nombre, telefono, colegiado_numero").eq("usuario_id", userId).order("created_at", { ascending: false }).limit(1);
  if (error) { console.warn("No se pudo precargar:", error.message); return; }
  const last = data?.[0];
  if (!last) return;
  const nombre = last.nombre || "";
  const telefono = last.telefono || "";
  const colegiadoNumero = last.colegiado_numero || "";
  const elNombre = document.querySelector("#nombre");
  const elTelefono = document.querySelector("#telefono");
  const elColegiado = document.querySelector("#colegiadoNumero");
  if (elNombre && !elNombre.value && nombre) elNombre.value = nombre;
  if (elTelefono && !elTelefono.value && telefono) elTelefono.value = telefono;
  if (elColegiado && !elColegiado.value && colegiadoNumero) elColegiado.value = colegiadoNumero;
  guardarDatosRapidos(userId, nombre, telefono, colegiadoNumero);
}

/* =======================================================
   DOM refs
======================================================= */
const form = document.getElementById('registroForm');
const horasEl = document.getElementById('horas');
const creditosEl = document.getElementById('creditos');
const tablaBody = document.querySelector('#tablaRegistros tbody');
const totalCreditosLabel = document.getElementById('totalCreditosLabel');
const downloadConsolidadoBtn = document.getElementById('downloadConsolidadoBtn');
const downloadByYearBtn = document.getElementById('downloadByYearBtn');
const yearSelect = document.getElementById('yearSelect');
const downloadYearBtn = document.getElementById('downloadYearBtn');
const consolidadoState = document.getElementById('consolidadoState');
const obsEl = document.getElementById('observaciones');
const fechaEl = document.getElementById('fecha');
const colegiadoEl = document.getElementById('colegiadoNumero');

const upZone = document.getElementById('uploader');
const fileInput = document.getElementById('archivo');
const browseBtn = document.getElementById('browseBtn');
const preview = document.getElementById('preview');
let fileRef = null;

const verificarColegiadoBtn = document.getElementById('verificarColegiadoBtn');
const colegiadoInfoDiv = document.getElementById('colegiadoInfo');
const colegiadoInfoContent = document.getElementById('colegiadoInfoContent');
const colegiadoActivoHidden = document.getElementById('colegiadoActivoHidden');
let __COLEGIADO_VERIFIED = false;

// Admin
const adminModal = document.getElementById('adminModal');
const openAdminBtn = document.getElementById('openAdminBtn');
const closeAdmin = document.getElementById('closeAdmin');
const adminAuth = document.getElementById('adminAuth');
const adminTbody = document.querySelector('#adminTable tbody');
const exportCSVBtn = document.getElementById('exportCSV');
const exportXLSXBtn = document.getElementById('exportXLSX');
const adminSearch = document.getElementById('adminSearch');
const adminSearchBtn = document.getElementById('adminSearchBtn');
const adminClearSearch = document.getElementById('adminClearSearch');
const exportStatus = document.getElementById('exportStatus');
const showDeleted = document.getElementById('showDeleted');
const adminModeBadge = document.getElementById('adminModeBadge');
const superEmail = document.getElementById('superEmail');
const superPass = document.getElementById('superPass');
const superLogin = document.getElementById('superLogin');
const adminState = document.getElementById('adminState');
const diagBox = document.getElementById('diagBox');

const userAdminEmail = document.getElementById('userAdminEmail');
const userCheckBtn = document.getElementById('userCheckBtn');
const userActivateBtn = document.getElementById('userActivateBtn');
const userAdminState = document.getElementById('userAdminState');
const adminRoleEmail = document.getElementById('adminRoleEmail');
const makeAdminBtn = document.getElementById('makeAdminBtn');
const removeAdminBtn = document.getElementById('removeAdminBtn');
const adminRoleState = document.getElementById('adminRoleState');

// Auth modal
const authBtn = document.getElementById('authBtn');
const authModal = document.getElementById('authModal');
const closeAuth = document.getElementById('closeAuth');
const authEmail = document.getElementById('authEmail');
const authPass2 = document.getElementById('authPass');
const doLogin = document.getElementById('doLogin');
const doSignup = document.getElementById('doSignup');
const doResetPassword = document.getElementById('doResetPassword');
const authState = document.getElementById('authState');
// Auth modal — paso 1 (colegiado)
const authStep1 = document.getElementById('authStep1');
const authStep2 = document.getElementById('authStep2');
const authColegiadoNum = document.getElementById('authColegiadoNum');
const authVerificarBtn = document.getElementById('authVerificarBtn');
const authColegiadoInfo = document.getElementById('authColegiadoInfo');
const authProceedBtn = document.getElementById('authProceedBtn');
const authBackBtn = document.getElementById('authBackBtn');
const authVerifiedName = document.getElementById('authVerifiedName');
const authVerifiedStatus = document.getElementById('authVerifiedStatus');
// Auth modal — estado correo enviado
const authLoginForm = document.getElementById('authLoginForm');
const authSignupSent = document.getElementById('authSignupSent');
const authVerifiedBanner = document.getElementById('authVerifiedBanner');

// Entry modal
const entryModal = document.getElementById('entryModal');
const entryAccept = document.getElementById('entryAccept');

// Sections
const mainNav = document.getElementById('mainNav');
const formSection = document.getElementById('formSection');
const histSection = document.getElementById('histSection');
const loginRequiredSection = document.getElementById('loginRequiredSection');
const loginRequiredBtn = document.getElementById('loginRequiredBtn');
const signupRequiredBtn = document.getElementById('signupRequiredBtn');
const adminSection = document.getElementById('adminSection');
const aulavirtualSection = document.getElementById('aulavirtualSection');

/* =======================================================
   UI State Management
======================================================= */
function showNav() { if (mainNav) mainNav.style.display = 'flex'; }
function hideNav() { if (mainNav) mainNav.style.display = 'none'; }

function showAuthenticatedUI() { showMainDashboardUI(); }

function showUnauthenticatedUI() {
  document.body.classList.remove('member-dashboard');
  ['memberHome','requestsSection','certificatesSection'].forEach(id=>{const el=document.getElementById(id);if(el)el.style.display='none';});
  if (formSection) formSection.style.display = 'none';
  if (histSection) histSection.style.display = 'none';
  if (aulavirtualSection) aulavirtualSection.style.display = 'none';
  if (loginRequiredSection) loginRequiredSection.style.display = '';
  if (adminSection) adminSection.style.display = 'none';
  const setup = document.getElementById('profileSetupSection');
  if (setup) setup.style.display = 'none';
  const bar = document.getElementById('statsBar');
  if (bar) bar.style.display = 'none';
  const badge = document.getElementById('profileNavBadge');
  if (badge) badge.style.display = 'none';
}

function hideAllContent() {
  if (formSection) formSection.style.display = 'none';
  if (histSection) histSection.style.display = 'none';
  if (aulavirtualSection) aulavirtualSection.style.display = 'none';
  if (loginRequiredSection) loginRequiredSection.style.display = 'none';
  if (adminSection) adminSection.style.display = 'none';
  const setup = document.getElementById('profileSetupSection');
  if (setup) setup.style.display = 'none';
  const bar = document.getElementById('statsBar');
  if (bar) bar.style.display = 'none';
}

const aulaVirtualNavBtn = document.getElementById('aulaVirtualNavBtn');

function updateAuthButton(isLoggedIn) {
  if (!authBtn) return;
  if (isLoggedIn) {
    authBtn.textContent = 'Mi sesión';
    authBtn.classList.add('session-active-btn');
    authBtn.classList.remove('primary-nav');
  } else {
    authBtn.textContent = 'Iniciar sesión';
    authBtn.classList.remove('session-active-btn');
    authBtn.classList.add('primary-nav');
  }
  if (aulaVirtualNavBtn) aulaVirtualNavBtn.style.display = isLoggedIn ? '' : 'none';
}

aulaVirtualNavBtn?.addEventListener('click', async () => {
  const base = 'https://aulavirtualcpg.org/';
  const colegiado = __USER_PROFILE?.colegiado_numero || '';
  const nombre = __USER_PROFILE?.nombre || '';
  const query = colegiado ? `?sso_colegiado=${encodeURIComponent(colegiado)}&sso_nombre=${encodeURIComponent(nombre)}` : '';
  // El aula recibe un código de un solo uso y abre su PROPIA sesión (no se le pasa
  // la de créditos). Si no se consigue el código, navegamos igual.
  const codigo = await pedirCodigoSSO();
  if (codigo) { window.location.href = `${base}${query}#${SSO_PARAM}=${encodeURIComponent(codigo)}`; return; }
  window.location.href = `${base}${query}`;
});

async function applyUIState() {
  if (!__ENTRY_ACCEPTED) { hideNav(); hideAllContent(); return; }
  showNav();
  const sb = getSupabaseClient();
  if (!sb) { showUnauthenticatedUI(); updateAuthButton(false); return; }
  const currentUser = await getCurrentUser();
  const isLoggedIn = !!currentUser;
  updateAuthButton(isLoggedIn);
  if (!isLoggedIn) { showUnauthenticatedUI(); return; }

  const profile = await loadUserProfile(currentUser.id);

  // El número que venga en el query string de otra app no es prueba de identidad.
  if (!profile?.colegiado_numero) {
    try { await handlePostAuthColData(currentUser.id); await loadUserProfile(currentUser.id); } catch {}
  }

  if (__USER_PROFILE?.colegiado_numero) {
    applyProfileToUI(__USER_PROFILE);
    showMainDashboardUI();
    await loadAndRender();
    loadAulaVirtualCerts(); // carga en segundo plano
  } else {
    showProfileSetupUI();
  }
  // Detección de admin compartido con aula virtual (no bloquea)
  detectAdminFromAula();
}

/* =======================================================
   Admin section (sub-menú)
======================================================= */
let isSuperAdmin = false;
let __ADMIN_ACTIVE = false;
// Email del usuario en cpg_admin_users del aula (rol: 'admin' | 'super_admin' | null si no es admin)
let __ADMIN_ROLE_FROM_AULA = null;

// Detecta si el usuario actualmente autenticado es admin según cpg_admin_users del aula.
// Cualquier admin del aula es admin de créditos también.
async function detectAdminFromAula() {
  __ADMIN_ROLE_FROM_AULA = null;
  try {
    const sb = getSupabaseClient(); if (!sb) return;
    const { data: { session } } = await sb.auth.getSession();
    const email = session?.user?.email?.toLowerCase().trim();
    if (!email) return;
    const avSb = getAulaVirtualClient(); if (!avSb) return;
    const { data: rec } = await avSb
      .from('cpg_admin_users')
      .select('role')
      .ilike('email', email)
      .maybeSingle();
    if (rec?.role) __ADMIN_ROLE_FROM_AULA = rec.role; // 'admin' | 'super_admin'
  } catch (e) { console.warn('[detectAdminFromAula]', e); }
  updateEnterAdminBtn();
}

function updateEnterAdminBtn() {
  const btn = document.getElementById('enterAdminBtn');
  if (!btn) return;
  const adminVisible = adminSection && adminSection.style.display !== 'none';
  // Solo mostrar si: es admin verificado del aula, NO está ya activo en admin, y NO está viendo el panel
  btn.style.display = ((__ADMIN_ROLE_FROM_AULA || __USER_PROFILE?.is_admin) && !__ADMIN_ACTIVE && !adminVisible) ? '' : 'none';
}

function updateResumeAdminBtn() {
  const btn = document.getElementById('resumeAdminBtn');
  if (!btn) return;
  // Solo mostrar mientras la sesión admin esté activa Y el panel admin no esté visible
  const adminVisible = adminSection && adminSection.style.display !== 'none';
  btn.style.display = (__ADMIN_ACTIVE && !adminVisible) ? '' : 'none';
  updateEnterAdminBtn();
}

function openAdminSection() {
  if (formSection) formSection.style.display = 'none';
  if (histSection) histSection.style.display = 'none';
  if (aulavirtualSection) aulavirtualSection.style.display = 'none';
  if (loginRequiredSection) loginRequiredSection.style.display = 'none';
  if (adminSection) adminSection.style.display = '';
  const setup = document.getElementById('profileSetupSection');
  if (setup) setup.style.display = 'none';
  const bar = document.getElementById('statsBar');
  if (bar) bar.style.display = 'none';
  // Modo pantalla completa: el panel admin ocupa toda la ventana, scroll interno aislado
  document.body.classList.add('admin-mode');
  // Inicializar filtros de año (default: año actual) y mes actual en gestión
  ensureYearFilters();
  // Load config fields
  const cfgVideo = document.getElementById('cfgVideoUrl');
  if (cfgVideo && __APP_CONFIG.video_guia_url) cfgVideo.value = __APP_CONFIG.video_guia_url;
  updateReglamentoStatus();
}

function closeAdminSection() {
  if (adminSection) adminSection.style.display = 'none';
  document.body.classList.remove('admin-mode');
  // Restaurar UI principal de inmediato si ya tenemos perfil cargado
  // (evita pantalla en blanco mientras applyUIState reabre la sesión).
  if (__USER_PROFILE?.colegiado_numero) {
    showMainDashboardUI();
    applyProfileToUI(__USER_PROFILE);
    loadAndRender().catch(() => {});
  } else if (__ENTRY_ACCEPTED) {
    applyUIState();
  }
  updateResumeAdminBtn();
}

// Termina la sesión administrativa SIN cerrar la sesión de usuario
function exitAdminMode() {
  __ADMIN_ACTIVE = false;
  isSuperAdmin = false;
  updateAdminBadge();
  if (adminSection) adminSection.style.display = 'none';
  document.body.classList.remove('admin-mode');
  if (__USER_PROFILE?.colegiado_numero) {
    showMainDashboardUI();
    applyProfileToUI(__USER_PROFILE);
    loadAndRender().catch(() => {});
  } else if (__ENTRY_ACCEPTED) {
    applyUIState();
  }
  updateResumeAdminBtn();
  showToast('Sesión administrativa cerrada.', 'info');
}

function updateAdminBadge() {
  if (!adminModeBadge) return;
  if (isSuperAdmin) {
    adminModeBadge.textContent = 'Superadmin';
    adminModeBadge.className = 'admin-mode-badge';
  } else {
    adminModeBadge.textContent = 'Admin del aula';
    adminModeBadge.className = 'admin-mode-badge local';
  }
}

// Tab switching
document.getElementById('adminTabs')?.addEventListener('click', e => {
  const btn = e.target.closest('.admin-tab-btn');
  if (!btn) return;
  const tab = btn.getAttribute('data-tab');
  showAdminTab(tab);
});

function showAdminTab(tabId) {
  document.querySelectorAll('.admin-tab-btn').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-tab') === tabId);
  });
  document.querySelectorAll('.admin-tab-panel').forEach(p => {
    p.style.display = p.id === `adminTab-${tabId}` ? '' : 'none';
  });
  // Cargar datos solo cuando la pestaña se muestra
  if (tabId === 'registros') { renderAdmin(); renderExclusionRequests(); }
  if (tabId === 'reporte') renderReport();
  if (tabId === 'configuracion') loadAccreditationSettings();
}

async function loadAccreditationSettings(){const sb=getSupabaseClient();if(!sb)return;const {data,error}=await sb.rpc('creditos_obtener_parametros');if(error)return;const value=Number(data?.horas_por_credito||16);if(value>0)__HOURS_PER_CREDIT=value;const el=document.getElementById('cfgHoursPerCredit');if(el)el.value=value;const cr=document.getElementById('creditos');if(cr&&document.getElementById('horas')?.value)cr.value=calcCreditos(document.getElementById('horas').value);}
document.getElementById('cfgSaveAccreditationBtn')?.addEventListener('click',async()=>{const sb=getSupabaseClient(),field=document.getElementById('cfgHoursPerCredit'),state=document.getElementById('cfgAccreditationState'),value=Number(field?.value);if(!Number.isFinite(value)||value<=0){if(state)state.textContent='Ingresa un valor mayor a cero.';return;}if(state)state.textContent='Guardando…';const {error}=await sb.rpc('creditos_actualizar_parametros',{p_patch:{horas_por_credito:value}});if(error){if(state)state.textContent='Error: '+sbErrMsg(error);return;}__HOURS_PER_CREDIT=value;if(state)state.textContent='Parámetro actualizado.';const cr=document.getElementById('creditos');if(cr&&document.getElementById('horas')?.value)cr.value=calcCreditos(document.getElementById('horas').value);});

async function renderExclusionRequests() {
  const sb=getSupabaseClient(),body=document.getElementById('exclusionsBody'),empty=document.getElementById('exclusionsEmpty'); if(!sb||!body)return;
  body.innerHTML='<tr><td colspan="8">Cargando solicitudes…</td></tr>';
  const {data:requests,error}=await sb.from('creditos_exclusion_solicitudes').select('*').order('solicitado_en',{ascending:false});
  if(error){body.innerHTML=`<tr><td colspan="8">No se pudieron cargar: ${sanitize(sbErrMsg(error))}</td></tr>`;return;}
  const ids=(requests||[]).map(x=>x.registro_id).filter(Boolean);let records=[];
  if(ids.length){const {data}=await sb.from('registros').select('id,nombre,colegiado_numero,actividad,fecha').in('id',ids);records=data||[];}
  const byId=new Map(records.map(r=>[r.id,r]));body.innerHTML='';
  for(const req of requests||[]){const r=byId.get(req.registro_id)||{};const tr=document.createElement('tr');tr.innerHTML=`<td>${sanitize(r.colegiado_numero||r.nombre||'—')}</td><td>${sanitize(r.actividad||'—')}</td><td>${sanitize(r.fecha||'—')}</td><td>${sanitize(req.motivo||'—')}</td><td>${sanitize(String(req.solicitado_en||'').slice(0,10))}</td><td>${sanitize(req.estado||'pending')}</td><td>${sanitize(req.resolucion||'—')}</td><td>${req.estado==='pending'?`<button class="btn primary" data-exclusion-id="${sanitize(req.id)}" data-exclusion-action="approved">Aprobar</button><button class="btn warn" data-exclusion-id="${sanitize(req.id)}" data-exclusion-action="rejected">Rechazar</button>`:''}${req.estado==='approved'?`<button class="btn" data-exclusion-id="${sanitize(req.id)}" data-exclusion-action="restored">Restituir crédito</button>`:''}</td>`;body.appendChild(tr);}
  if(empty)empty.hidden=(requests||[]).length>0;
}
document.getElementById('refreshExclusionsBtn')?.addEventListener('click',renderExclusionRequests);
document.getElementById('exclusionsBody')?.addEventListener('click',async e=>{const btn=e.target.closest('[data-exclusion-action]');if(!btn)return;const resolution=btn.dataset.exclusionAction,reason=prompt(resolution==='approved'?'Resolución administrativa (opcional):':'Motivo de resolución:','');if(reason===null)return;const sb=getSupabaseClient();if(!sb)return;btn.disabled=true;const {error}=await sb.rpc('creditos_resolve_exclusion',{p_request_id:btn.dataset.exclusionId,p_decision:resolution,p_reason:reason||null});if(error){btn.disabled=false;showToast('No se pudo resolver: '+sbErrMsg(error),'error');return;}showToast('Solicitud de exclusión actualizada.');await renderExclusionRequests();await renderAdmin();});

// "Volver al inicio" — solo navega, no termina la sesión admin
document.getElementById('backToMainBtn')?.addEventListener('click', () => {
  closeAdminSection();
});

// "Cerrar sesión administrativa" — termina la sesión admin (no la de usuario)
document.getElementById('exitAdminBtn')?.addEventListener('click', () => {
  exitAdminMode();
});

// Botón persistente "Panel admin" para regresar sin re-autenticar
document.getElementById('resumeAdminBtn')?.addEventListener('click', () => {
  if (!__ADMIN_ACTIVE) { openAdmin(); return; }
  openAdminSection();
  showAdminTab('reporte');
  updateResumeAdminBtn();
});

// Botón "Admin" — entrada directa para usuarios verificados en cpg_admin_users (sin PIN)
document.getElementById('enterAdminBtn')?.addEventListener('click', () => {
  if (!__ADMIN_ROLE_FROM_AULA) { openAdmin(); return; }
  // super_admin del aula = superadmin en créditos. admin del aula = admin (sin funciones de superadmin).
  isSuperAdmin = (__ADMIN_ROLE_FROM_AULA === 'super_admin');
  __ADMIN_ACTIVE = true;
  updateAdminBadge();
  openAdminSection();
  showAdminTab('reporte');
  updateResumeAdminBtn();
  showToast(`Sesión administrativa iniciada (${isSuperAdmin ? 'superadmin' : 'admin'}).`, 'info');
});

// Open admin → show auth modal
function openAdmin() {
  openModal(adminModal);
  if (adminState) adminState.textContent = '—';
}

closeAdmin?.addEventListener('click', () => closeModal(adminModal));
openAdminBtn?.addEventListener('click', openAdmin);

window.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeModal(adminModal);
  if (e.key.toLowerCase() === 'a' && e.shiftKey && e.ctrlKey) openAdmin();
});

let currentAdminFilter = null;

// El acceso con PIN local se retiró: su contraseña quedaba visible en el código de la página.
// Al panel se entra como superadmin (cuenta con perfiles.is_admin) o como admin del aula.

superLogin?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  if (adminState) adminState.textContent = 'Verificando...';
  const email = (superEmail?.value || '').trim();
  const pass = (superPass?.value || '').trim();
  if (!email || !pass) { if (adminState) adminState.textContent = 'Escribe correo y contraseña'; return; }
  try {
    const { error: loginErr } = await sb.auth.signInWithPassword({ email, password: pass });
    if (loginErr) { if (adminState) adminState.textContent = 'Contraseña o correo incorrectos.'; return; }
    const { data: me, error: uErr } = await sb.auth.getUser();
    if (uErr || !me?.user) { if (adminState) adminState.textContent = 'Error obteniendo usuario: ' + (uErr ? sbErrMsg(uErr) : 'sin sesión'); return; }
    const { data: perfil, error: pErr } = await sb.from('perfiles').select('is_admin').eq('user_id', me.user.id).maybeSingle();
    if (pErr) { if (adminState) adminState.textContent = 'Error leyendo perfil: ' + sbErrMsg(pErr); return; }
    if (!perfil?.is_admin) { if (adminState) adminState.textContent = 'No tienes permisos de superadmin'; return; }
    isSuperAdmin = true;
    __ADMIN_ACTIVE = true;
    updateAdminBadge();
    currentAdminFilter = null;
    closeModal(adminModal);
    openAdminSection();
    showAdminTab('reporte');
    updateResumeAdminBtn();
    if (adminState) adminState.textContent = 'OK (superadmin)';
    showToast('Sesión superadmin iniciada');
    updateAuthButton(true);
  } catch (e) {
    if (adminState) adminState.textContent = 'Error: ' + (e?.message || 'desconocido');
  }
});

/* =======================================================
   Configuración: guardar video URL
======================================================= */
document.getElementById('cfgSaveVideoBtn')?.addEventListener('click', async () => {
  if (!isSuperAdmin) { showToast('Solo superadmin puede cambiar la configuración.', 'warn'); return; }
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const url = (document.getElementById('cfgVideoUrl')?.value || '').trim();
  if (!url) { showToast('Ingresa una URL válida.', 'warn'); return; }
  const stateEl = document.getElementById('cfgVideoState');
  if (stateEl) stateEl.textContent = 'Guardando…';
  const { error } = await sb.from('configuracion').upsert({ clave: 'video_guia_url', valor: url, updated_at: new Date().toISOString() });
  if (error) { if (stateEl) stateEl.textContent = 'Error: ' + sbErrMsg(error); return; }
  __APP_CONFIG.video_guia_url = url;
  if (stateEl) stateEl.textContent = '✅ Guardado correctamente';
  showToast('URL del video actualizada.');
});

document.getElementById('cfgPreviewVideoBtn')?.addEventListener('click', () => {
  const url = (document.getElementById('cfgVideoUrl')?.value || '').trim() || __APP_CONFIG.video_guia_url;
  if (!url) { showToast('No hay URL para previsualizar.', 'warn'); return; }
  const tmp = __APP_CONFIG.video_guia_url;
  __APP_CONFIG.video_guia_url = url; // temporal
  openVideoModal();
  __APP_CONFIG.video_guia_url = tmp;
});

/* =======================================================
   Configuración: subir reglamento PDF
======================================================= */
document.getElementById('cfgUploadReglamentoBtn')?.addEventListener('click', async () => {
  if (!isSuperAdmin) { showToast('Solo superadmin puede subir documentos.', 'warn'); return; }
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const fileInput = document.getElementById('cfgReglamentoFile');
  const file = fileInput?.files?.[0];
  if (!file) { showToast('Selecciona un archivo PDF primero.', 'warn'); return; }
  if (file.type !== 'application/pdf') { showToast('Solo se permiten archivos PDF.', 'error'); return; }
  const mb = file.size / 1024 / 1024;
  if (mb > 20) { showToast('El archivo supera 20 MB.', 'error'); return; }
  const stateEl = document.getElementById('cfgReglamentoState');
  const uploadBtn = document.getElementById('cfgUploadReglamentoBtn');
  if (uploadBtn) { uploadBtn.disabled = true; uploadBtn.innerHTML = '<span class="verifying-spinner"></span> Subiendo…'; }
  if (stateEl) stateEl.textContent = 'Subiendo…';
  try {
    // Get fresh token
    const { data: s } = await sb.auth.getSession();
    const accessToken = s?.session?.access_token;
    if (!accessToken) { showToast('Sesión expirada. Inicia sesión de nuevo.', 'error'); return; }
    const path = 'reglamento/Reglamento-CAEDUC.pdf';
    const storageUrl = `${window.SB_URL}/storage/v1/object/configuracion/${path}`;
    const uploadResult = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', storageUrl, true);
      xhr.setRequestHeader('Authorization', 'Bearer ' + accessToken);
      xhr.setRequestHeader('x-upsert', 'true');
      xhr.upload.onprogress = e => {
        if (e.lengthComputable && stateEl) {
          stateEl.textContent = `Subiendo ${Math.round(e.loaded/e.total*100)}%…`;
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve({ error: null });
        else {
          let msg = 'Error ' + xhr.status;
          try { const j = JSON.parse(xhr.responseText); msg = j.message || j.error || msg; } catch {}
          resolve({ error: msg });
        }
      };
      xhr.onerror = () => reject(new Error('Error de red'));
      xhr.timeout = 120000;
      xhr.ontimeout = () => reject(new Error('Timeout'));
      xhr.send(file);
    });
    if (uploadResult.error) { if (stateEl) stateEl.textContent = 'Error: ' + uploadResult.error; return; }
    // Save path in configuracion table
    const { error: dbErr } = await sb.from('configuracion').upsert({ clave: 'reglamento_path', valor: path, updated_at: new Date().toISOString() });
    if (dbErr) { if (stateEl) stateEl.textContent = 'Subido, pero error al guardar ruta: ' + sbErrMsg(dbErr); return; }
    __APP_CONFIG.reglamento_path = path;
    if (stateEl) stateEl.textContent = '✅ Reglamento actualizado correctamente';
    updateReglamentoStatus();
    showToast('Reglamento CAEDUC subido y actualizado.');
    if (fileInput) fileInput.value = '';
  } catch (e) {
    if (stateEl) stateEl.textContent = 'Error: ' + (e?.message || e);
  } finally {
    if (uploadBtn) { uploadBtn.disabled = false; uploadBtn.textContent = 'Subir y reemplazar'; }
  }
});

/* =======================================================
   Inicialización UI
======================================================= */
(function () {
  const now = new Date();
  if (fechaEl) fechaEl.max = now.toISOString().slice(0, 10);
  try { adminModal?.setAttribute('aria-hidden', 'true'); authModal?.setAttribute('aria-hidden', 'true'); } catch {}
  hideNav();
  hideAllContent();
  openModal(entryModal);
})();

entryAccept?.addEventListener('click', async () => {
  __ENTRY_ACCEPTED = true;
  closeModal(entryModal);
  await applyUIState();
});

loginRequiredBtn?.addEventListener('click', () => { openAuthModal(); });
signupRequiredBtn?.addEventListener('click', () => { openAuthModal(); });

if (horasEl && creditosEl) {
  horasEl.addEventListener('input', () => creditosEl.value = calcCreditos(horasEl.value));
}

if (colegiadoEl) {
  colegiadoEl.addEventListener('input', () => { colegiadoEl.value = colegiadoEl.value.replace(/[^0-9]/g, ''); });
  colegiadoEl.addEventListener('keydown', e => {
    if ([8,9,13,27,46].includes(e.keyCode)) return;
    if ((e.ctrlKey || e.metaKey) && [65,67,86,88].includes(e.keyCode)) return;
    if (e.keyCode >= 35 && e.keyCode <= 40) return;
    if ((e.shiftKey || (e.keyCode < 48 || e.keyCode > 57)) && (e.keyCode < 96 || e.keyCode > 105)) e.preventDefault();
  });
  colegiadoEl.addEventListener('paste', () => { setTimeout(() => { colegiadoEl.value = colegiadoEl.value.replace(/[^0-9]/g, ''); }, 0); });
  colegiadoEl.addEventListener('input', () => {
    __COLEGIADO_VERIFIED = false;
    habilitarFormulario(false);
    const activoEl = document.getElementById('colegiadoActivo');
    if (activoEl) { activoEl.value = ''; activoEl.style.color = 'var(--muted)'; }
    if (colegiadoActivoHidden) colegiadoActivoHidden.value = '';
    if (colegiadoInfoDiv) { colegiadoInfoDiv.style.display = 'none'; colegiadoInfoDiv.className = 'colegiado-info'; }
  });
}

/* =======================================================
   Verificación de colegiado
======================================================= */
const datosPersonalesFs = document.getElementById('datosPersonalesFieldset');
const actividadFs = document.getElementById('actividadFieldset');

function habilitarFormulario(habilitar) {
  if (datosPersonalesFs) datosPersonalesFs.disabled = !habilitar;
  if (actividadFs) actividadFs.disabled = !habilitar;
}

function guardarVerificacionLocal(numero, data) {
  try {
    const payload = { numero, nombre: data.nombre||'', estatus: data.estatus||'', fecha_colegiacion: data.fecha_colegiacion||'', ultimo_pago: data.ultimo_pago||'', activo_hasta: data.activo_hasta||'', carrera: data.carrera||'', estado_cpg: data.estado_cpg||'', ts: Date.now() };
    localStorage.setItem('cpg_colegiado_verificado', JSON.stringify(payload));
  } catch {}
}

function obtenerVerificacionLocal() {
  try {
    const raw = localStorage.getItem('cpg_colegiado_verificado');
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (Date.now() - d.ts > 24*60*60*1000) { localStorage.removeItem('cpg_colegiado_verificado'); return null; }
    return d;
  } catch { return null; }
}

function aplicarResultadoVerificacion(numero, data, fromCache) {
  const activoEl = document.getElementById('colegiadoActivo');
  const nombreEl = document.getElementById('nombre');
  const estatus = (data.estatus || '').toUpperCase();
  const isActivo = estatus === 'ACTIVO';
  if (activoEl) { activoEl.value = isActivo ? 'Sí' : 'No'; activoEl.style.color = isActivo ? 'var(--ok)' : 'var(--err)'; }
  if (colegiadoActivoHidden) colegiadoActivoHidden.value = isActivo ? 'Sí' : 'No';
  __COLEGIADO_VERIFIED = true;
  if (data.nombre && nombreEl) nombreEl.value = data.nombre;
  habilitarFormulario(true);
  if (colegiadoInfoDiv) { colegiadoInfoDiv.style.display = 'block'; colegiadoInfoDiv.className = `colegiado-info ${isActivo ? 'status-activo' : 'status-inactivo'}`; }
  let html = `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">`;
  html += `<strong>Colegiado No. ${sanitize(data.numero || numero)}</strong>`;
  html += `<span class="status-badge ${isActivo ? 'activo' : 'inactivo'}">${sanitize(estatus)}</span>`;
  if (fromCache) html += `<span style="font-size:11px;color:var(--muted)">(verificación en caché)</span>`;
  html += `</div>`;
  if (data.nombre) html += `<div class="info-row"><span class="info-label">Nombre:</span><span class="info-value">${sanitize(data.nombre)}</span></div>`;
  if (data.carrera) html += `<div class="info-row"><span class="info-label">Profesión:</span><span class="info-value">${sanitize(data.carrera)}</span></div>`;
  if (data.activo_hasta) html += `<div class="info-row"><span class="info-label">Activo hasta:</span><span class="info-value">${sanitize(data.activo_hasta)}</span></div>`;
  if ((data.estado_cpg || '').toUpperCase() === 'EXENTO') html += `<div class="info-row"><span class="info-label">Estado en el CPG:</span><span class="info-value">Exento</span></div>`;
  if (data.fecha_colegiacion) html += `<div class="info-row"><span class="info-label">Fecha colegiación:</span><span class="info-value">${sanitize(data.fecha_colegiacion)}</span></div>`;
  if (data.ultimo_pago) html += `<div class="info-row"><span class="info-label">Último pago:</span><span class="info-value">${sanitize(data.ultimo_pago)}</span></div>`;
  if (!isActivo) html += `<p style="margin:10px 0 0;color:var(--err);font-size:13px">⚠️ Tu estatus aparece como <strong>INACTIVO</strong> en la base del Colegio. Si crees que es un error, contacta al CPG.</p>`;
  if (colegiadoInfoContent) colegiadoInfoContent.innerHTML = html;
}

async function verificarColegiado(numero) {
  if (!numero || !/^\d+$/.test(numero)) { showToast('Ingresa un número de colegiado válido.', 'warn'); return; }
  const activoEl = document.getElementById('colegiadoActivo');
  const btn = verificarColegiadoBtn;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="verifying-spinner"></span>Verificando…'; }
  if (colegiadoInfoDiv) { colegiadoInfoDiv.style.display = 'block'; colegiadoInfoDiv.className = 'colegiado-info'; }
  if (colegiadoInfoContent) colegiadoInfoContent.innerHTML = '<span class="verifying-spinner"></span> Consultando estado en la base del Colegio de Psicólogos…';
  try {
    const url = window.SB_URL + '/functions/v1/consultar-colegiado';
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: numero }) });
    const data = await res.json();
    if (!res.ok || data.error) {
      __COLEGIADO_VERIFIED = false; habilitarFormulario(false);
      if (activoEl) activoEl.value = '';
      if (colegiadoActivoHidden) colegiadoActivoHidden.value = '';
      if (colegiadoInfoDiv) colegiadoInfoDiv.className = 'colegiado-info status-error';
      if (colegiadoInfoContent) colegiadoInfoContent.innerHTML = `<strong>⚠️ ${data.error || 'No se pudo verificar'}</strong><br><span class="muted">Verifica que el número sea correcto e intenta de nuevo.</span>`;
      return;
    }
    aplicarResultadoVerificacion(numero, data, false);
    guardarVerificacionLocal(numero, data);
  } catch (e) {
    console.error('Error verificando colegiado:', e);
    __COLEGIADO_VERIFIED = false; habilitarFormulario(false);
    if (activoEl) activoEl.value = '';
    if (colegiadoActivoHidden) colegiadoActivoHidden.value = '';
    if (colegiadoInfoDiv) colegiadoInfoDiv.className = 'colegiado-info status-error';
    if (colegiadoInfoContent) colegiadoInfoContent.innerHTML = `<strong>⚠️ Error de conexión</strong><br><span class="muted">No se pudo conectar con el servicio. Intenta de nuevo.</span>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Verificar'; }
  }
}

function restaurarVerificacionCacheada() {
  const cached = obtenerVerificacionLocal();
  if (!cached) return;
  const currentVal = (colegiadoEl?.value || '').trim();
  if (currentVal && currentVal !== cached.numero) return;
  if (colegiadoEl && !currentVal) colegiadoEl.value = cached.numero;
  aplicarResultadoVerificacion(cached.numero, cached, true);
}

verificarColegiadoBtn?.addEventListener('click', () => { verificarColegiado((colegiadoEl?.value || '').trim()); });
colegiadoEl?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); verificarColegiadoBtn?.click(); } });

(async function detectDeletedAt() {
  const sb = getSupabaseClient(); if (!sb) return;
  try {
    const { error } = await sb.from('registros').select('deleted_at').limit(1);
    if (error && /(column|columna).*(deleted_at).*(does not exist|no existe)/i.test(sbErrMsg(error))) {
      __HAS_DELETED_AT = false;
      if (showDeleted) showDeleted.disabled = true;
      if (diagBox) diagBox.textContent = 'Diagnóstico: la tabla public.registros no tiene columna deleted_at.';
    }
  } catch {}
})();

/* =======================================================
   Uploader
======================================================= */
function markUploaderError(on = true) {
  if (!upZone) return;
  upZone.style.transition = 'border-color .2s';
  upZone.style.borderColor = on ? '#f43f5e' : '#334155';
}
browseBtn?.addEventListener('click', () => fileInput?.click());
upZone?.addEventListener('click', e => { if (e.target && e.target.id === 'browseBtn') return; fileInput?.click(); });
['dragenter','dragover'].forEach(ev => upZone?.addEventListener(ev, e => { e.preventDefault(); if (upZone) upZone.style.borderColor = '#60a5fa'; }));
['dragleave','drop'].forEach(ev => upZone?.addEventListener(ev, e => { e.preventDefault(); if (upZone) upZone.style.borderColor = '#334155'; if (ev === 'drop') handleFile(e.dataTransfer.files?.[0] || null); }));
fileInput?.addEventListener('change', e => handleFile(e.target.files?.[0] || null));
upZone?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput?.click(); } });

function compressImage(file, maxWidthPx = 1600, quality = 0.75, maxSizeKB = 800) {
  return new Promise(resolve => {
    if (!file.type.startsWith('image/')) { resolve(file); return; }
    if (file.size / 1024 <= maxSizeKB) { resolve(file); return; }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        let w = img.naturalWidth, h = img.naturalHeight;
        if (w > maxWidthPx) { h = Math.round(h * (maxWidthPx / w)); w = maxWidthPx; }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        canvas.toBlob(blob => {
          if (!blob) { resolve(file); return; }
          const compressed = new File([blob], file.name, { type: 'image/jpeg', lastModified: Date.now() });
          resolve(compressed);
        }, 'image/jpeg', quality);
      } catch { resolve(file); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}

function handleFile(file) {
  if (!preview) return;
  preview.innerHTML = ''; fileRef = null;
  if (!file) { markUploaderError(true); return; }
  if (!ALLOWED_MIME.includes(file.type)) { showToast('Tipo no permitido. Solo PDF/JPG/PNG.', 'error'); markUploaderError(true); return; }
  if (file.size/1024/1024 > MAX_FILE_MB) { showToast('Archivo supera 10 MB.', 'error'); markUploaderError(true); return; }
  compressImage(file).then(compressed => {
    fileRef = compressed; markUploaderError(false);
    if (compressed.type === 'application/pdf') {
      const emb = document.createElement('embed');
      emb.src = URL.createObjectURL(compressed); emb.type = 'application/pdf'; emb.className = 'pdf';
      preview.appendChild(emb);
    } else {
      const img = document.createElement('img');
      img.className = 'thumb'; img.alt = 'Vista previa'; img.src = URL.createObjectURL(compressed);
      preview.appendChild(img);
      if (compressed.size < file.size) showToast(`Imagen optimizada (${Math.round((file.size-compressed.size)/1024)}KB reducidos) para subida rápida.`);
    }
  });
}

/* =======================================================
   Auth UI
======================================================= */
function openModal(m) { m?.setAttribute('aria-hidden', 'false'); }
function closeModal(m) { m?.setAttribute('aria-hidden', 'true'); if (authState) authState.textContent = '—'; }

function showAuthSignupSentUI(email) {
  const emailEl = document.getElementById('authSignupEmail');
  const stateEl = document.getElementById('authResendState');
  if (emailEl) emailEl.textContent = email || '';
  if (stateEl) stateEl.textContent = '';
  if (authLoginForm) authLoginForm.style.display = 'none';
  if (authSignupSent) authSignupSent.style.display = '';
}
function hideAuthSignupSentUI() {
  if (authLoginForm) authLoginForm.style.display = '';
  if (authSignupSent) authSignupSent.style.display = 'none';
}

function resetAuthModal() {
  if (authStep1) authStep1.style.display = '';
  if (authStep2) authStep2.style.display = 'none';
  if (authColegiadoNum) authColegiadoNum.value = '';
  if (authColegiadoInfo) { authColegiadoInfo.style.display = 'none'; authColegiadoInfo.innerHTML = ''; }
  if (authProceedBtn) authProceedBtn.style.display = 'none';
  const guestDiv = document.getElementById('authGuestNameDiv');
  const guestInput = document.getElementById('authGuestName');
  if (guestDiv) guestDiv.style.display = 'none';
  if (guestInput) guestInput.value = '';
  hideAuthSignupSentUI();
  __AUTH_MODAL_COLEGIADO_DATA = null;
}
function openAuthModal() { resetAuthModal(); openModal(authModal); }

authBtn?.addEventListener('click', async () => {
  const sb = getSupabaseClient();
  if (!sb) { showToast('No se pudo inicializar autenticación.', 'error'); return; }
  const currentUser = await getCurrentUser();
  if (currentUser) {
    const ok = confirm('¿Deseas cerrar sesión en este dispositivo?');
    if (!ok) return;
    const userId = currentUser.id;
    const { error } = await sb.auth.signOut();
    if (error) { showToast('No se pudo cerrar sesión: ' + sbErrMsg(error), 'error'); return; }
    __USER_PROFILE = null;
    __ADMIN_ACTIVE = false;
    isSuperAdmin = false;
    __ADMIN_ROLE_FROM_AULA = null;
    updateResumeAdminBtn();
    updateEnterAdminBtn();
    limpiarDatosRapidos(userId);
    try { form?.reset(); } catch {}
    if (preview) preview.innerHTML = '';
    if (creditosEl) creditosEl.value = '';
    if (tablaBody) tablaBody.innerHTML = '';
    if (totalCreditosLabel) totalCreditosLabel.textContent = 'Total créditos acumulados: 0';
    if (downloadConsolidadoBtn) downloadConsolidadoBtn.disabled = true;
    if (downloadByYearBtn) downloadByYearBtn.disabled = true;
    hideYearSelector();
    if (consolidadoState) consolidadoState.textContent = '—';
    showToast('Sesión cerrada.');
    updateAuthButton(false);
    showUnauthenticatedUI();
    return;
  }
  openAuthModal();
});

closeAuth?.addEventListener('click', () => closeModal(authModal));
authPass2?.addEventListener('keydown', e => { if (e.key === 'Enter') doLogin?.click(); });

// ── Paso 1: verificar colegiado ───────────────────────────────────────────────
authColegiadoNum?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); authVerificarBtn?.click(); } });

authVerificarBtn?.addEventListener('click', async () => {
  const numero = (authColegiadoNum?.value || '').trim();
  if (!numero || !/^\d+$/.test(numero)) { showToast('Ingresa un número de colegiado válido (solo números).', 'warn'); return; }

  // Colegiado de prueba: salta CPG y pide nombre
  if (numero === GUEST_COLEGIADO) {
    if (authColegiadoInfo) {
      authColegiadoInfo.style.display = 'block';
      authColegiadoInfo.className = 'colegiado-info status-activo';
      authColegiadoInfo.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px">
          <strong>No. ${GUEST_COLEGIADO} — Acceso de prueba</strong>
          <span class="status-badge activo">ACTIVO</span>
        </div>
        <p style="margin:6px 0 0;font-size:12px;color:var(--muted)">Este número no requiere verificación con el CPG.</p>`;
    }
    const guestDiv = document.getElementById('authGuestNameDiv');
    if (guestDiv) guestDiv.style.display = '';
    if (authProceedBtn) authProceedBtn.style.display = 'none';
    return;
  }

  if (authVerificarBtn) { authVerificarBtn.disabled = true; authVerificarBtn.innerHTML = '<span class="verifying-spinner"></span>'; }
  if (authColegiadoInfo) { authColegiadoInfo.style.display = 'block'; authColegiadoInfo.className = 'colegiado-info'; authColegiadoInfo.innerHTML = '<span class="verifying-spinner"></span> Consultando en el Colegio de Psicólogos…'; }
  if (authProceedBtn) authProceedBtn.style.display = 'none';
  __AUTH_MODAL_COLEGIADO_DATA = null;
  try {
    const res = await fetch(window.SB_URL + '/functions/v1/consultar-colegiado', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: numero })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      if (authColegiadoInfo) { authColegiadoInfo.className = 'colegiado-info status-error'; authColegiadoInfo.innerHTML = `<strong>⚠️ ${sanitize(data.error || 'No se pudo verificar')}</strong><br><span class="muted">Verifica que el número sea correcto.</span>`; }
      return;
    }
    const estatus = (data.estatus || '').toUpperCase();
    const isActivo = estatus === 'ACTIVO';
    __AUTH_MODAL_COLEGIADO_DATA = { numero, nombre: data.nombre || '', activo: isActivo, estatus, link_proof: data.link_proof || null };
    if (authColegiadoInfo) {
      authColegiadoInfo.className = `colegiado-info ${isActivo ? 'status-activo' : 'status-inactivo'}`;
      authColegiadoInfo.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px">
          <strong>No. ${sanitize(numero)}</strong>
          <span class="status-badge ${isActivo ? 'activo' : 'inactivo'}">${estatus}</span>
        </div>
        ${data.nombre ? `<div class="info-row"><span class="info-label">Nombre:</span><span class="info-value">${sanitize(data.nombre)}</span></div>` : ''}
        ${!isActivo ? '<p style="margin:8px 0 0;color:var(--err);font-size:12px">⚠️ Estatus INACTIVO. Puedes continuar, pero verifica tu situación con el CPG.</p>' : ''}`;
    }
    if (authProceedBtn) authProceedBtn.style.display = '';
  } catch {
    if (authColegiadoInfo) { authColegiadoInfo.className = 'colegiado-info status-error'; authColegiadoInfo.innerHTML = '<strong>⚠️ Error de conexión.</strong> Intenta de nuevo.'; }
  } finally {
    if (authVerificarBtn) { authVerificarBtn.disabled = false; authVerificarBtn.textContent = 'Verificar'; }
  }
});

authProceedBtn?.addEventListener('click', () => {
  if (!__AUTH_MODAL_COLEGIADO_DATA) return;
  sessionStorage.setItem('pendingColData', JSON.stringify(__AUTH_MODAL_COLEGIADO_DATA));
  if (authVerifiedName) authVerifiedName.textContent = __AUTH_MODAL_COLEGIADO_DATA.nombre || `Colegiado No. ${__AUTH_MODAL_COLEGIADO_DATA.numero}`;
  if (authVerifiedStatus) authVerifiedStatus.textContent = `No. ${__AUTH_MODAL_COLEGIADO_DATA.numero} · ${__AUTH_MODAL_COLEGIADO_DATA.estatus}`;
  if (authStep1) authStep1.style.display = 'none';
  if (authStep2) authStep2.style.display = '';
});

authBackBtn?.addEventListener('click', () => {
  if (authStep2) authStep2.style.display = 'none';
  if (authStep1) authStep1.style.display = '';
  hideAuthSignupSentUI();
  __AUTH_MODAL_COLEGIADO_DATA = null;
  sessionStorage.removeItem('pendingColData');
});

document.getElementById('authGuestNameBtn')?.addEventListener('click', () => {
  const name = (document.getElementById('authGuestName')?.value || '').trim();
  if (!name) { showToast('Ingresa tu nombre completo.', 'warn'); return; }
  __AUTH_MODAL_COLEGIADO_DATA = { numero: GUEST_COLEGIADO, nombre: name, activo: true, estatus: 'ACTIVO' };
  sessionStorage.setItem('pendingColData', JSON.stringify(__AUTH_MODAL_COLEGIADO_DATA));
  if (authVerifiedName) authVerifiedName.textContent = name;
  if (authVerifiedStatus) authVerifiedStatus.textContent = `No. ${GUEST_COLEGIADO} · Acceso de prueba`;
  const guestDiv = document.getElementById('authGuestNameDiv');
  if (guestDiv) guestDiv.style.display = 'none';
  if (authStep1) authStep1.style.display = 'none';
  if (authStep2) authStep2.style.display = '';
});

document.getElementById('authGuestName')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); document.getElementById('authGuestNameBtn')?.click(); }
});

document.getElementById('authResendBtn')?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) return;
  const email = (authEmail?.value || '').trim() || document.getElementById('authSignupEmail')?.textContent?.trim();
  if (!email) return;
  const btn = document.getElementById('authResendBtn');
  const stateEl = document.getElementById('authResendState');
  if (btn) { btn.disabled = true; btn.textContent = 'Enviando...'; }
  const { error } = await sb.auth.resend({ type: 'signup', email });
  if (btn) { btn.disabled = false; btn.textContent = 'Reenviar correo de confirmación'; }
  if (error) { if (stateEl) stateEl.textContent = 'Error: ' + sbErrMsg(error); return; }
  if (stateEl) stateEl.textContent = '✓ Correo reenviado. Revisa tu bandeja de entrada.';
});

document.getElementById('authResendBack')?.addEventListener('click', () => {
  hideAuthSignupSentUI();
  if (authState) authState.textContent = '—';
});

// ── Paso 2: autenticación ─────────────────────────────────────────────────────
document.getElementById('doGoogleLogin')?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${location.origin}/auth-callback.html` },
  });
  if (error) showToast('Error al iniciar con Google: ' + sbErrMsg(error), 'error');
});

doSignup?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  if (authState) authState.textContent = 'Creando cuenta...';
  const email = (authEmail?.value || '').trim();
  const password = authPass2?.value || '';
  if (!email || !password) { if (authState) authState.textContent = 'Ingresa correo y contraseña.'; return; }
  const redirectTo = `${location.origin}/auth-callback.html`;
  const { data: signUpData, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
  if (error) { if (authState) authState.textContent = 'Error: ' + sbErrMsg(error); return; }
  if (!signUpData?.session) {
    showAuthSignupSentUI(email);
    return;
  }
  if (authState) authState.textContent = 'OK';
  closeModal(authModal);
  updateAuthButton(true);
});

doLogin?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  if (authState) authState.textContent = 'Ingresando...';
  const email = (authEmail?.value || '').trim();
  const { data: loginData, error } = await sb.auth.signInWithPassword({ email, password: authPass2?.value || '' });
  if (error) {
    if (error.message?.toLowerCase().includes('not confirmed') || error.message?.toLowerCase().includes('email not confirmed')) {
      showAuthSignupSentUI(email);
      return;
    }
    if (authState) authState.textContent = 'Error: ' + sbErrMsg(error);
    return;
  }
  if (authState) authState.textContent = 'OK';
  closeModal(authModal);
  updateAuthButton(true);
  // La carga del perfil y routing la maneja onAuthStateChange automáticamente
});

doResetPassword?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const email = (authEmail?.value || '').trim();
  if (!email) { showToast('Escriba su correo en el campo Email y vuelva a pulsar.', 'warn'); return; }
  if (authState) authState.textContent = 'Enviando enlace...';
  const redirectTo = `${location.origin}/auth-callback.html`;
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) { if (authState) authState.textContent = 'Error: ' + sbErrMsg(error); return; }
  if (authState) authState.textContent = 'Te enviamos un enlace para restablecer tu contraseña.';
});

async function handlePostAuthColData(userId) {
  const sb = getSupabaseClient();
  if (!sb || !userId) return;
  if (__USER_PROFILE?.colegiado_numero) return;
  const pending = sessionStorage.getItem('pendingColData');
  if (!pending) return;
  let colData;
  try { colData = JSON.parse(pending); } catch { sessionStorage.removeItem('pendingColData'); return; }
  if (colData.numero === GUEST_COLEGIADO) { showToast('La cuenta de prueba no puede vincular un número de colegiado.','warn'); return; }
  if (!colData.link_proof) { showToast('La verificación venció. Vuelve a verificar tu número de colegiado para vincular la cuenta.','warn'); return; }
  const {data:{session}}=await sb.auth.getSession();
  const response=await fetch(window.SB_URL+'/functions/v1/consultar-colegiado',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${session?.access_token||''}`},body:JSON.stringify({action:'link',proof:colData.link_proof})});
  let result={};try{result=await response.json();}catch{}
  if(!response.ok){showToast(result.error||'No se pudo vincular el número verificado.',response.status===409?'warn':'error');return;}
  sessionStorage.removeItem('pendingColData');
}

getSupabaseClient()?.auth.onAuthStateChange((_evt, session) => {
  __CACHED_SESSION = session || null;
  const isLoggedIn = !!session?.user;
  updateAuthButton(isLoggedIn);
  if (!__ENTRY_ACCEPTED) return;
  if (!isLoggedIn) {
    __USER_PROFILE = null;
    showUnauthenticatedUI();
    return;
  }
  setTimeout(async()=>{
    if(__CACHED_SESSION?.user?.id!==session.user.id)return;
    try {
      await handlePostAuthColData(session.user.id);
      const profile = await loadUserProfile(session.user.id);
      if (profile?.colegiado_numero) {
        applyProfileToUI(profile); showMainDashboardUI();
        await loadAndRender(); loadAulaVirtualCerts(); loadAccreditationSettings();
        window.AnnualCertificates?.refresh?.().catch?.(()=>{});
      } else showProfileSetupUI();
    } catch(error) { console.error('Error cargando perfil:',error); showToast('No se pudo cargar tu perfil. Actualiza la página e intenta de nuevo.','error'); }
  },0);
});

/* =======================================================
   Datos (vista usuario)
======================================================= */
async function loadAndRender() {
  const sb = getSupabaseClient(); if (!sb) return;
  let userId = __CACHED_SESSION?.user?.id;
  if (!userId) {
    const { data: session } = await sb.auth.getSession();
    if (!session?.session) {
      if (tablaBody) tablaBody.innerHTML = '';
      if (totalCreditosLabel) totalCreditosLabel.textContent = 'Total créditos acumulados: 0';
      if (downloadConsolidadoBtn) downloadConsolidadoBtn.disabled = true;
      if (downloadByYearBtn) downloadByYearBtn.disabled = true;
      hideYearSelector();
      if (consolidadoState) consolidadoState.textContent = '—';
      return;
    }
    userId = session.session.user.id;
  }
  if (__USER_PROFILE) { try { applyProfileToUI(__USER_PROFILE); } catch {} }
  else { try { precargarDesdeLocalStorage(userId); } catch {}; try { await precargarDatosDesdeUltimoRegistro(userId); } catch {} }
  let q = sb.from('creditos_registros_elegibles').select('*').eq('usuario_id', userId);
  q = q.order('fecha', { ascending: false }).order('id',{ascending:false});
  const { data, error } = await q;
  if (error) { console.error('loadAndRender error:', error); showToast('No se pudieron cargar registros: ' + sbErrMsg(error), 'error'); return; }
  const rows = data || [];
  __USER_ROWS_CACHE = rows;
  let rq=sb.from('registros').select('*').eq('usuario_id',userId).order('created_at',{ascending:false});
  if(__HAS_DELETED_AT)rq=rq.is('deleted_at',null);
  const {data:requestRows}=await rq; __USER_REQUEST_ROWS_CACHE=requestRows||[];
  updateUserTotalsUI(rows);
  populateYearSelect(rows);
  populateHistoryYear(rows);
  renderTabla(getRowsForSelectedHistoryYear(rows));
  renderMemberRequests();
}

function updateUserTotalsUI(rows) {
  const totalCred = (rows || []).reduce((acc, r) => acc + (Number(r.creditos) || 0), 0);
  const totalCredRounded = Math.round(totalCred * 100) / 100;
  if (totalCreditosLabel) totalCreditosLabel.textContent = `Total créditos acumulados: ${totalCredRounded}`;
  const enabled = (rows && rows.length > 0);
  if (downloadConsolidadoBtn) downloadConsolidadoBtn.disabled = !enabled;
  if (downloadByYearBtn) downloadByYearBtn.disabled = !enabled;
  if (!enabled) { hideYearSelector(); if (consolidadoState) consolidadoState.textContent = '—'; }

  // Stats bar: solo registros del año en curso
  const currentYear = currentAcademicYear();
  const yearRows = (rows || []).filter(r => activityYear(r) === currentYear);
  const yearCred = yearRows.reduce((acc, r) => acc + (Number(r.creditos) || 0), 0);
  const yearCredRounded = Math.round(yearCred * 100) / 100;

  const statCred = document.getElementById('statCreditos');
  const statAct = document.getElementById('statActividades');
  const statAnios = document.getElementById('statAnios');
  if (statCred) statCred.textContent = yearCredRounded;
  if (statAct) statAct.textContent = yearRows.length;
  if (statAnios) statAnios.textContent = currentYear;
  const nameEl=document.getElementById('dashboardName'); if(nameEl) nameEl.textContent=(__USER_PROFILE?.nombre || rows?.[0]?.nombre || 'colegiado').split(' ')[0];
  const pending=(__USER_REQUEST_ROWS_CACHE||[]).filter(r=>String(r.review_status||'approved').toLowerCase()==='pending' && !r.deleted_at);
  const pendingEl=document.getElementById('dashboardPending'); if(pendingEl) pendingEl.textContent=pending.length;
  const countEl=document.getElementById('dashboardCertificates'); if(countEl) countEl.textContent=document.getElementById('certificatesBody')?.children.length||0;
  renderDashboardYear(rows);
}

function activityYear(r) { const y=String(r?.fecha||'').slice(0,4); return /^\d{4}$/.test(y)?Number(y):null; }
function currentAcademicYear(){const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Guatemala',year:'numeric'}).formatToParts(new Date());return Number(parts.find(p=>p.type==='year')?.value)||new Date().getFullYear();}
function isApprovedCredit(r) { return !r?.deleted_at && !['pending','rejected','excluded'].includes(String(r?.review_status||'approved').toLowerCase()); }
function populateHistoryYear(rows) {
  const years=[...new Set([...getYearsFromRows(rows),currentAcademicYear()])].sort((a,b)=>b-a), selects=['historyYear','dashboardYear'];
  for(const id of selects){const sel=document.getElementById(id);if(!sel)continue;const prior=sel.value;sel.innerHTML=(id==='historyYear'?'<option value="all">Todos los años</option>':'')+years.map(y=>`<option value="${y}">${y}</option>`).join(''); if([...sel.options].some(o=>o.value===prior))sel.value=prior;else sel.value=String(new Date().getFullYear());}
}
function getRowsForSelectedHistoryYear(rows) { const v=document.getElementById('historyYear')?.value||'all'; return v==='all'?rows:(rows||[]).filter(r=>activityYear(r)===Number(v)); }
function renderDashboardYear(rows) {
  const y=Number(document.getElementById('dashboardYear')?.value||currentAcademicYear());
  const approved=(rows||[]).filter(r=>activityYear(r)===y);
  const credits=approved.reduce((n,r)=>n+(Number(r.creditos)||0),0), hours=approved.reduce((n,r)=>n+(Number(r.horas)||0),0);
  const c=document.getElementById('dashboardCredits'),h=document.getElementById('dashboardHours'),a=document.getElementById('dashboardActivities');
  if(c)c.textContent=(Math.round(credits*100)/100).toFixed(2); if(h)h.textContent=`${hours} horas acreditadas`; if(a)a.textContent=approved.length;
}
function renderMemberRequests() {
  const body=document.getElementById('requestsBody'),empty=document.getElementById('requestsEmpty'); if(!body)return;
  const rows=(__USER_REQUEST_ROWS_CACHE||[]).filter(r=>!r.deleted_at);
  body.innerHTML=rows.map(r=>{const status=String(r.review_status||'approved').toLowerCase(),label={approved:'Aprobada',pending:'En revisión',rejected:'Rechazada'}[status]||status;return `<tr><td>${sanitize(r.actividad||'')}</td><td>${sanitize(r.fecha||'—')}</td><td>${sanitize(r.correlativo||'Solicitud')}</td><td><span class="status-pill ${status==='approved'?'approved':status==='rejected'?'rejected':'pending'}">${sanitize(label)}</span></td><td>${sanitize(r.review_reason||r.review_note||'—')}</td></tr>`;}).join('');
  if(empty)empty.hidden=rows.length>0;
}
document.getElementById('historyYear')?.addEventListener('change',()=>renderTabla(getRowsForSelectedHistoryYear(__USER_ROWS_CACHE||[])));
document.getElementById('dashboardYear')?.addEventListener('change',()=>renderDashboardYear(__USER_ROWS_CACHE||[]));

function getYearsFromRows(rows) {
  const years = new Set();
  for (const r of (rows || [])) { const y = activityYear(r); if (y) years.add(y); }
  return [...years].sort((a, b) => b - a);
}

function populateYearSelect(rows) {
  if (!yearSelect) return;
  const years = getYearsFromRows(rows);
  yearSelect.innerHTML = '<option value="">— Año —</option>';
  for (const y of years) { const opt = document.createElement('option'); opt.value = y; opt.textContent = y; yearSelect.appendChild(opt); }
  yearSelect.disabled = years.length === 0;
}

function hideYearSelector() {
  if (yearSelect) { yearSelect.style.display = 'none'; yearSelect.value = ''; }
  if (downloadYearBtn) downloadYearBtn.style.display = 'none';
}
function showYearSelector() {
  if (yearSelect) yearSelect.style.display = '';
  if (downloadYearBtn) downloadYearBtn.style.display = '';
}

downloadByYearBtn?.addEventListener('click', () => {
  if (yearSelect?.style.display === 'none' || yearSelect?.style.display === '') {
    if (yearSelect?.style.display === 'none') showYearSelector(); else hideYearSelector();
  } else { hideYearSelector(); }
});

downloadYearBtn?.addEventListener('click', async () => {
  const selectedYear = yearSelect?.value;
  if (!selectedYear) { showToast('Selecciona un año.', 'warn'); return; }
  const yearRows = (__USER_ROWS_CACHE || []).filter(r => activityYear(r) === Number(selectedYear));
  if (!yearRows.length) { showToast('No hay registros para el año ' + selectedYear, 'warn'); return; }
  try {
    if (consolidadoState) consolidadoState.textContent = 'Generando reporte ' + selectedYear + '...';
    const { doc, filename } = await generarConsolidadoPDF(yearRows, selectedYear);
    savePdfMobile(doc, filename);
    if (consolidadoState) consolidadoState.textContent = 'Reporte ' + selectedYear + ' descargado.';
  } catch (e) {
    console.error(e);
    if (consolidadoState) consolidadoState.textContent = 'Error.';
    showToast('No se pudo generar el reporte: ' + (e?.message || e), 'error');
  }
});

function renderTabla(rows) {
  if (!tablaBody) return;
  tablaBody.innerHTML = '';
  for (const r of rows) {
    const compBtn = r.archivo_url ? `<button class="btn" data-action="dl" data-path="${sanitize(r.archivo_url)}" type="button">Comp.</button>` : '';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${sanitize(r.correlativo)}</td>
      <td>${sanitize(r.fecha)}</td>
      <td title="${sanitize(r.actividad)}">${sanitize(r.actividad.slice(0,30))}${r.actividad.length>30?'…':''}</td>
      <td>${r.horas}</td>
      <td>${r.creditos}</td>
      <td>
        <button class="btn" data-id="${r.id}" data-action="pdf" type="button">PDF</button>
        ${compBtn}
      </td>`;
    tablaBody.appendChild(tr);
  }
}

tablaBody?.addEventListener('click', async e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const act = btn.getAttribute('data-action');
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  if (act === 'pdf') {
    const id = btn.getAttribute('data-id');
    const { data: rows, error } = await sb.from('registros').select('*').eq('id', id).limit(1);
    if (error || !rows?.length) return showToast('Registro no disponible: ' + (error ? sbErrMsg(error) : 'no encontrado'), 'error');
    await generarConstanciaPDF(rows[0]).catch(() => showToast('Error al generar PDF', 'error'));
  }
  if (act === 'dl') await downloadComprobante(btn.getAttribute('data-path'));
});

downloadConsolidadoBtn?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const user = await getCurrentUser();
  if (!user) { showToast('Inicia sesión para descargar el consolidado.', 'error'); return; }
  const rows = __USER_ROWS_CACHE || [];
  if (!rows.length) { showToast('No tienes registros para consolidar.', 'warn'); return; }
  try {
    if (consolidadoState) consolidadoState.textContent = 'Generando consolidado...';
    const { doc, blob, filename } = await generarConsolidadoPDF(rows);
    const path = `consolidados/${user.id}/registro_unificado_creditos.pdf`;
    const { error: upErr } = await sb.storage.from('comprobantes').upload(path, blob, { contentType: 'application/pdf', upsert: true });
    if (upErr) { console.warn('No se pudo subir consolidado:', upErr); if (consolidadoState) consolidadoState.textContent = 'Consolidado generado (sin subir).'; }
    else { __CONSOLIDADO_PATH = path; if (consolidadoState) consolidadoState.textContent = 'Consolidado actualizado.'; }
    savePdfMobile(doc, filename);
  } catch (e) {
    console.error(e);
    if (consolidadoState) consolidadoState.textContent = 'Error.';
    showToast('No se pudo generar el consolidado: ' + (e?.message || e), 'error');
  }
});

/* =======================================================
   Submit
======================================================= */
let __SUBMITTING = false;
const submitBtn = form?.querySelector('button[type="submit"]');

function resetSubmitBtn(originalText) {
  __SUBMITTING = false;
  if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = originalText || 'Registrar y generar constancia'; }
}

form?.addEventListener('submit', async e => {
  e.preventDefault();
  if (__SUBMITTING) return;
  __SUBMITTING = true;
  const originalBtnText = submitBtn?.innerHTML || 'Registrar y generar constancia';
  if (submitBtn) { submitBtn.disabled = true; submitBtn.innerHTML = '<span class="verifying-spinner"></span> Registrando…'; }
  const safetyTimer = setTimeout(() => {
    console.error('SUBMIT SAFETY TIMEOUT');
    showToast('La operación tardó demasiado. Revisa tu conexión e intenta de nuevo.', 'error');
    resetSubmitBtn(originalBtnText);
  }, 90000);
  try {
    const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no está disponible.', 'error'); return; }
    let user = __CACHED_SESSION?.user;
    if (!user) {
      try {
        const { data: s } = await Promise.race([sb.auth.getSession(), new Promise((_, r) => setTimeout(() => r(new Error('Timeout')), 8000))]);
        user = s?.session?.user;
      } catch (sessErr) { console.warn('getSession fallback failed:', sessErr); }
    }
    if (!user) { showToast('Inicia sesión para registrar.', 'error'); return; }
    const nombre = (document.getElementById('nombre')?.value || '').trim();
    const telefono = (document.getElementById('telefono')?.value || '').trim();
    const colegiadoNumero = __USER_PROFILE?.colegiado_numero || '';
    const colegiadoActivo = (__USER_PROFILE?.colegiado_activo === true || __USER_PROFILE?.colegiado_activo === 'Sí') ? 'Sí' : 'No';
    const actividad = (document.getElementById('actividad')?.value || '').trim();
    const institucion = (document.getElementById('institucion')?.value || '').trim();
    const tipo = document.getElementById('tipo')?.value;
    const fecha = document.getElementById('fecha')?.value;
    const horas = Number(document.getElementById('horas')?.value);
    const observaciones = (obsEl?.value || '').trim();
    if (!colegiadoNumero) { showToast('No se encontró tu número de colegiado. Recarga la página.', 'error'); return; }
    if (!nombre || !telefono || !actividad || !institucion || !tipo || !fecha || !horas) {
      showToast('Complete todos los campos obligatorios (*).', 'error'); return;
    }
    if (!phoneValidGT(telefono)) { showToast('Teléfono inválido (+502 ########)', 'error'); return; }
    if (!withinFiveYears(fecha)) { showToast('Fecha inválida (no futura, ≤ 5 años)', 'error'); return; }
    if (!(horas >= 0.5 && horas <= 500)) { showToast('Horas fuera de rango (0.5 a 500).', 'error'); return; }
    if (observaciones.length > 250) { showToast('Observaciones exceden 250 caracteres.', 'error'); return; }
    if (!fileRef) { showToast('Adjunte el comprobante (PDF/JPG/PNG) antes de registrar.', 'error'); markUploaderError(true); try { upZone?.scrollIntoView({ behavior:'smooth', block:'center' }); } catch {} upZone?.focus?.(); return; }
    if (!ALLOWED_MIME.includes(fileRef.type)) { showToast('Archivo no permitido.', 'error'); markUploaderError(true); return; }
    if (fileRef.size/1024/1024 > MAX_FILE_MB) { showToast('Archivo supera 10 MB.', 'error'); markUploaderError(true); return; }
    if (submitBtn) submitBtn.innerHTML = '<span class="verifying-spinner"></span> Preparando…';
    let accessToken = __CACHED_SESSION?.access_token;
    try {
      const { data: freshSession } = await Promise.race([sb.auth.getSession(), new Promise((_, r) => setTimeout(() => r('timeout'), 5000))]);
      if (freshSession?.session?.access_token) accessToken = freshSession.session.access_token;
    } catch (e) { console.warn('Token refresh skipped:', e); }
    if (!accessToken) { showToast('Sesión expirada. Cierra sesión e inicia de nuevo.', 'error'); return; }
    const creditos = calcCreditos(horas);
    const tempId = `${user.id}-${Date.now()}`;
    const hash = hashSimple(`${tempId}|${nombre}|${telefono}|${fecha}|${horas}|${creditos}`);
    if (submitBtn) submitBtn.innerHTML = '<span class="verifying-spinner"></span> Subiendo 0%…';
    let archivo_url = null, archivo_mime = null;
    {
      const safeName = fileRef.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${user.id}/${Date.now()}-${safeName}`;
      const storageUrl = `${window.SB_URL}/storage/v1/object/comprobantes/${path}`;
      const uploadResult = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', storageUrl, true);
        xhr.setRequestHeader('Authorization', 'Bearer ' + accessToken);
        xhr.setRequestHeader('x-upsert', 'false');
        xhr.upload.onprogress = ev => { if (ev.lengthComputable && submitBtn) submitBtn.innerHTML = `<span class="verifying-spinner"></span> Subiendo ${Math.round(ev.loaded/ev.total*100)}%…`; };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) resolve({ error: null });
          else { let msg = 'Error ' + xhr.status; try { const j = JSON.parse(xhr.responseText); msg = j.message || j.error || msg; } catch {} resolve({ error: msg }); }
        };
        xhr.onerror = () => reject(new Error('Error de red al subir archivo.'));
        xhr.ontimeout = () => reject(new Error('Timeout subiendo archivo.'));
        xhr.timeout = 120000;
        xhr.send(fileRef);
      });
      if (uploadResult.error) { showToast('No se pudo subir el archivo: ' + uploadResult.error, 'error'); return; }
      archivo_url = path; archivo_mime = fileRef.type;
    }
    if (submitBtn) submitBtn.innerHTML = '<span class="verifying-spinner"></span> Guardando registro…';
    const payload = { usuario_id: user.id, nombre, telefono, colegiado_numero: colegiadoNumero, colegiado_activo: colegiadoActivo, actividad, institucion, tipo, fecha, horas, creditos, observaciones, archivo_url, archivo_mime, hash };
    const { data: insertedId, error: submitError } = await sb.rpc('creditos_submit_manual', { p_payload: payload });
    if (submitError) throw submitError;
    if (!insertedId) { showToast('No se recibió confirmación del envío.', 'error'); return; }
    guardarDatosRapidos(user.id, nombre, telefono, colegiadoNumero);
    // Actualizar perfil si cambió nombre o teléfono
    const profileUpdates = {};
    if (nombre && nombre !== __USER_PROFILE?.nombre) profileUpdates.nombre = nombre;
    if (telefono && telefono !== __USER_PROFILE?.telefono) profileUpdates.telefono = telefono;
    if (Object.keys(profileUpdates).length) {
      saveUserProfile(user.id, profileUpdates).catch(() => {});
      applyProfileToUI(__USER_PROFILE);
    }
    showToast('✅ Solicitud enviada. La actividad aparecerá en tus créditos cuando sea aprobada.');
    form.reset(); if (preview) preview.innerHTML = ''; if (creditosEl) creditosEl.value = '';
    if (__USER_PROFILE) { try { applyProfileToUI(__USER_PROFILE); } catch {} }
    fileRef = null; markUploaderError(false); __activityWizardStep=1; paintActivityWizard();
    await loadAndRender().catch(e => console.warn('Error recargando historial:', e));
    try { await actualizarConsolidadoEnStorage(user.id, __USER_ROWS_CACHE); } catch (e) { console.warn('No se pudo actualizar consolidado:', e); }
  } catch (fatalErr) {
    console.error('Error fatal en submit:', fatalErr);
    showToast('Error: ' + (fatalErr?.message || 'Intenta de nuevo.'), 'error');
  } finally {
    clearTimeout(safetyTimer);
    resetSubmitBtn(originalBtnText);
  }
});

/* =======================================================
   Panel Admin: render registros
======================================================= */
// Supabase/PostgREST devuelve como máximo 1000 filas por consulta (max-rows).
// Pide páginas consecutivas con .range() hasta traer todas las filas.
// buildQuery debe devolver una consulta nueva y con orden estable en cada llamada.
async function fetchAllRows(buildQuery, pageSize = 1000) {
  const all = [];
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await buildQuery().range(start, start + pageSize - 1);
    if (error) return { data: null, error };
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: all, error: null };
}

function pad2(n) { return String(n).padStart(2, '0'); }
function localDateStr(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function currentMonthBounds() {
  const now = new Date();
  return {
    from: localDateStr(new Date(now.getFullYear(), now.getMonth(), 1)),
    to: localDateStr(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
  };
}

// Consulta de registros con los filtros activos de la pestaña "Gestión de registros"
function buildAdminRegistrosQuery() {
  const sb = getSupabaseClient();
  let q = sb.from('registros').select('*')
    .order('created_at', { ascending: false })
    .order('id', { ascending: true });
  if (currentAdminFilter) q = q.eq('correlativo', currentAdminFilter);
  const { from, to } = getAdminDateBounds();
  if (from) q = q.gte('fecha', from);
  if (to) q = q.lte('fecha', to);
  if (__HAS_DELETED_AT && !showDeleted?.checked) q = q.is('deleted_at', null);
  return q;
}

let __YEARS_PROMISE = null;
function ensureYearFilters() {
  if (!__YEARS_PROMISE) __YEARS_PROMISE = populateAdminYearFilter();
  return __YEARS_PROMISE;
}

// Construye la lista de años disponibles en el selector del panel admin.
// Default: año actual.
async function populateAdminYearFilter() {
  const sel = document.getElementById('adminYearFilter');
  if (!sel || sel.dataset.populated === '1') return;
  sel.dataset.populated = '1';
  // Por defecto la gestión muestra solo el mes en curso para que la tabla no sea enorme
  const { from, to } = currentMonthBounds();
  const fromEl = document.getElementById('adminDateFrom');
  const toEl = document.getElementById('adminDateTo');
  if (fromEl && !fromEl.value) fromEl.value = from;
  if (toEl && !toEl.value) toEl.value = to;
  const sb = getSupabaseClient(); if (!sb) return;
  const currentYear = new Date().getFullYear();
  const years = new Set([currentYear]);
  try {
    const { data } = await fetchAllRows(() => sb.from('registros').select('id,fecha,created_at').order('id', { ascending: true }));
    (data || []).forEach(r => {
      [r.fecha, r.created_at].forEach(v => {
        const y = String(v || '').slice(0, 4);
        if (/^\d{4}$/.test(y)) years.add(Number(y));
      });
    });
  } catch {}
  const sorted = Array.from(years).sort((a, b) => b - a);
  const opts = '<option value="all">Todos los años</option>' +
    sorted.map(y => `<option value="${y}"${y === currentYear ? ' selected' : ''}>${y}</option>`).join('');
  sel.innerHTML = opts;
  const repSel = document.getElementById('repYear');
  if (repSel && repSel.dataset.populated !== '1') {
    const prev = repSel.value;
    repSel.innerHTML = opts;
    if (prev) repSel.value = prev;
    repSel.dataset.populated = '1';
  }
}

function getAdminDateBounds() {
  const yearSel = document.getElementById('adminYearFilter');
  const fromEl = document.getElementById('adminDateFrom');
  const toEl = document.getElementById('adminDateTo');
  const from = (fromEl?.value || '').trim();
  const to = (toEl?.value || '').trim();
  // Si hay rango explícito, ignora el año
  if (from || to) return { from: from || null, to: to || null };
  const y = yearSel?.value || 'all';
  if (y === 'all' || !/^\d{4}$/.test(y)) return { from: null, to: null };
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

async function renderAdmin() {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  await ensureYearFilters();
  if (!__HAS_DELETED_AT && showDeleted) showDeleted.disabled = true;
  const countInfo = document.getElementById('adminCountInfo');
  if (countInfo) countInfo.textContent = 'Cargando registros…';
  const { data: rows, error } = await fetchAllRows(buildAdminRegistrosQuery);
  if (error) { exportStatus && (exportStatus.textContent = 'Error al cargar: ' + sbErrMsg(error)); showToast('No se pudieron cargar registros: ' + sbErrMsg(error), 'error'); if (diagBox) diagBox.textContent = 'Diagnóstico: ' + sbErrMsg(error); return; }
  if (!adminTbody) return;
  __ADMIN_ROWS=rows||[];
  const pageSize=50, maxPage=Math.max(1,Math.ceil(__ADMIN_ROWS.length/pageSize));
  __ADMIN_PAGE=Math.min(__ADMIN_PAGE,maxPage);
  const pageRows=__ADMIN_ROWS.slice((__ADMIN_PAGE-1)*pageSize,__ADMIN_PAGE*pageSize);
  const pageLabel=document.getElementById('adminPageLabel'); if(pageLabel)pageLabel.textContent=`Página ${__ADMIN_PAGE} de ${maxPage}`;
  const prev=document.getElementById('adminPrevPage'),next=document.getElementById('adminNextPage'); if(prev)prev.disabled=__ADMIN_PAGE<=1;if(next)next.disabled=__ADMIN_PAGE>=maxPage;
  adminTbody.innerHTML = '';
  for (const r of pageRows) {
    const estado = r.deleted_at ? 'Eliminado' : ({pending:'En revisión',rejected:'Rechazada',excluded:'Excluida',approved:'Aprobada'}[String(r.review_status||'approved').toLowerCase()]||'Aprobada');
    const dlBtn = r.archivo_url ? `<button class="btn" data-action="dl" data-path="${sanitize(r.archivo_url)}" type="button">Descargar</button>` : '';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${sanitize(r.correlativo)}</td><td>${sanitize(r.nombre)}</td><td>${sanitize(r.telefono)}</td>
      <td>${sanitize(r.colegiado_numero||'')}</td><td>${sanitize(r.colegiado_activo)}</td>
      <td title="${sanitize(r.actividad)}">${sanitize(String(r.actividad||'').slice(0,40))}${String(r.actividad||'').length>40?'…':''}</td>
      <td>${sanitize(r.institucion)}</td><td>${sanitize(r.tipo)}</td><td>${sanitize(r.fecha)}</td>
      <td>${r.horas}</td><td>${r.creditos}</td>
      <td>${r.archivo_url||''}</td><td class="mono">${sanitize(r.hash)}</td><td>${estado}</td>
      <td>
        <button class="btn" data-id="${r.id}" data-action="pdf" type="button">PDF</button>
        ${dlBtn}
        ${!r.deleted_at && String(r.review_status||'approved').toLowerCase()==='pending' ? `<button class="btn primary" data-id="${r.id}" data-action="approve" type="button">Aprobar</button><button class="btn warn" data-id="${r.id}" data-action="reject" type="button">Rechazar</button>` : ''}
        ${r.deleted_at ? '' : `<button class="btn warn" data-id="${r.id}" data-corr="${sanitize(r.correlativo)}" data-action="del" type="button">Eliminar</button>`}
      </td>`;
    adminTbody.appendChild(tr);
  }
  if (diagBox) diagBox.textContent = `Diagnóstico: deleted_at=${__HAS_DELETED_AT ? 'sí' : 'no'}. Registros cargados: ${rows?.length || 0}.`;
  if (countInfo) {
    const { from, to } = getAdminDateBounds();
    const periodo = from || to ? ` · ${from || '…'} a ${to || '…'}` : '';
    countInfo.textContent = `Mostrando ${rows?.length || 0} registro(s)${periodo}`;
  }
}

let __ADMIN_ROWS=[], __ADMIN_PAGE=1;
document.getElementById('adminPrevPage')?.addEventListener('click',()=>{if(__ADMIN_PAGE>1){__ADMIN_PAGE--;renderAdmin();}});
document.getElementById('adminNextPage')?.addEventListener('click',()=>{if(__ADMIN_PAGE<Math.ceil(__ADMIN_ROWS.length/50)){__ADMIN_PAGE++;renderAdmin();}});

adminSearchBtn?.addEventListener('click', async () => { currentAdminFilter = (adminSearch?.value || '').trim() || null; __ADMIN_PAGE=1; await renderAdmin(); });
adminClearSearch?.addEventListener('click', async () => { currentAdminFilter = null; if (adminSearch) adminSearch.value = ''; __ADMIN_PAGE=1; await renderAdmin(); });
adminSearch?.addEventListener('keydown', async e => { if (e.key === 'Enter') { e.preventDefault(); adminSearchBtn?.click(); } });
showDeleted?.addEventListener('change', () => renderAdmin());

// Filtros de año y rango de fechas en el panel admin
document.getElementById('adminYearFilter')?.addEventListener('change', () => {
  __ADMIN_PAGE=1;
  // Año excluye rango personalizado
  const fromEl = document.getElementById('adminDateFrom');
  const toEl = document.getElementById('adminDateTo');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  renderAdmin();
});
document.getElementById('adminDateFrom')?.addEventListener('change', () => renderAdmin());
document.getElementById('adminDateTo')?.addEventListener('change', () => renderAdmin());
document.getElementById('adminCurrentMonth')?.addEventListener('click', () => {
  const { from, to } = currentMonthBounds();
  const fromEl = document.getElementById('adminDateFrom');
  const toEl = document.getElementById('adminDateTo');
  if (fromEl) fromEl.value = from;
  if (toEl) toEl.value = to;
  renderAdmin();
});
document.getElementById('adminClearDates')?.addEventListener('click', () => {
  const fromEl = document.getElementById('adminDateFrom');
  const toEl = document.getElementById('adminDateTo');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  renderAdmin();
});

document.getElementById('adminTable')?.addEventListener('click', async e => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.getAttribute('data-action');
  const id = btn.getAttribute('data-id');
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  if (action === 'approve' || action === 'reject') {
    const reason=action==='reject'?prompt('Motivo del rechazo (se mostrará al colegiado):',''):null;
    if(action==='reject' && reason===null)return;
    const {error}=await sb.rpc('creditos_review_submission',{p_id:id,p_decision:action==='approve'?'approved':'rejected',p_reason:reason||null});
    if(error){showToast('No se pudo resolver la solicitud: '+sbErrMsg(error),'error');return;}
    showToast(action==='approve'?'Actividad aprobada.':'Solicitud rechazada.'); await renderAdmin(); await loadAndRender(); return;
  }
  if (action === 'pdf') {
    const { data: rows, error } = await sb.from('creditos_registros_elegibles').select('*').eq('id', id).limit(1);
    if (error || !rows?.length) return showToast('Registro no disponible: ' + (error ? sbErrMsg(error) : 'no encontrado'), 'error');
    await generarConstanciaPDF(rows[0]).catch(() => showToast('Error al generar PDF', 'error'));
  }
  if (action === 'dl') await downloadComprobante(btn.getAttribute('data-path'));
  if (action === 'del') {
    const corr = btn.getAttribute('data-corr') || '—';
    const ok = confirm(`¿Eliminar (soft delete) el registro con correlativo ${corr}?`);
    if (!ok) return;
    const { error: upErr } = await sb.rpc('creditos_archivar_registro', { p_id: id });
    if (upErr) { console.error(upErr); showToast('No se pudo eliminar (RLS): ' + sbErrMsg(upErr), 'error'); return; }
    showToast('Registro marcado como eliminado.');
    await renderAdmin();
  }
});

exportCSVBtn?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  exportStatus && (exportStatus.textContent = 'Preparando exportación…');
  const { data: rows, error } = await fetchAllRows(buildAdminRegistrosQuery);
  if (error) { showToast('Error al exportar (RLS): ' + sbErrMsg(error), 'error'); return; }
  if (!rows?.length) return showToast('Sin registros', 'warn');
  const headers = Object.keys(rows[0]);
  const csv = [headers.join(',')].concat(rows.map(o => `"${headers.map(h => String(o[h]??'').replace(/"/g,'""')).join('","')}"`)).join('\n');
  const blob = new Blob(["\ufeff"+csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = `registros_cpg_${new Date().toISOString().slice(0,10)}.csv`; a.click();
  URL.revokeObjectURL(url);
  exportStatus && (exportStatus.textContent = 'CSV descargado');
});

exportXLSXBtn?.addEventListener('click', async () => {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  exportStatus && (exportStatus.textContent = 'Preparando exportación…');
  const { data: rows, error } = await fetchAllRows(buildAdminRegistrosQuery);
  if (error) { showToast('Error al exportar (RLS): ' + sbErrMsg(error), 'error'); return; }
  if (!rows?.length) return showToast('Sin registros', 'warn');
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Registros');
  XLSX.writeFile(wb, `registros_cpg_${new Date().toISOString().slice(0,10)}.xlsx`);
  exportStatus && (exportStatus.textContent = 'Excel descargado');
});

/* =======================================================
   Panel Admin: Reporte de uso (gráficas, estadísticas e informe imprimible)
======================================================= */
const REP_COLORS = ['#3b82f6', '#14b8a6', '#f59e0b', '#8b5cf6', '#f43f5e', '#22c55e', '#0ea5e9', '#eab308', '#ec4899', '#64748b'];
const REP_WEEKDAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
let __REP_CHARTS = [];
let __REP_DATA = null;
let __REP_SEQ = 0;

function fmtNum(n, dec = 0) {
  return Number(n || 0).toLocaleString('es-GT', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
function fmtLongDate(ymd) {
  if (!ymd) return '—';
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('es-GT', { day: 'numeric', month: 'long', year: 'numeric' });
}
function monthLabel(key, long = false) {
  const [y, m] = key.split('-').map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString('es-GT', { month: long ? 'long' : 'short', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function nextDayStr(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return localDateStr(new Date(y, m - 1, d + 1));
}
function repUserKey(r) {
  return String(r.colegiado_numero || '').trim() || r.usuario_id || String(r.nombre || '').trim().toLowerCase() || `id:${r.id}`;
}
function repIsAulaVirtual(r) {
  return /aula virtual/i.test(`${r.observaciones || ''} ${r.institucion || ''}`);
}

function getReportBounds() {
  const from = (document.getElementById('repFrom')?.value || '').trim();
  const to = (document.getElementById('repTo')?.value || '').trim();
  if (from || to) return { from: from || null, to: to || null };
  const y = document.getElementById('repYear')?.value || String(new Date().getFullYear());
  if (y === 'all' || !/^\d{4}$/.test(y)) return { from: null, to: null };
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

// Aplica el rango del reporte a una consulta según la fecha elegida como base
function applyRepRange(q, basis, from, to) {
  if (basis === 'created_at') {
    if (from) q = q.gte('created_at', new Date(`${from}T00:00:00`).toISOString());
    if (to) q = q.lt('created_at', new Date(`${nextDayStr(to)}T00:00:00`).toISOString());
  } else {
    if (from) q = q.gte('fecha', from);
    if (to) q = q.lte('fecha', to);
  }
  return q;
}

function computeReportStats(rows, allRows, basis, bounds) {
  const dateOf = r => basis === 'created_at'
    ? (r.created_at ? localDateStr(new Date(r.created_at)) : '')
    : String(r.fecha || '').slice(0, 10);

  // Primera aparición histórica de cada usuario (para distinguir nuevos vs. recurrentes)
  const firstSeen = new Map();
  for (const r of allRows) {
    const k = repUserKey(r); const d = dateOf(r);
    if (!d) continue;
    if (!firstSeen.has(k) || d < firstSeen.get(k)) firstSeen.set(k, d);
  }

  const dates = rows.map(dateOf).filter(Boolean).sort();
  const from = bounds.from || dates[0] || localDateStr(new Date());
  const to = bounds.to || dates[dates.length - 1] || localDateStr(new Date());

  // Meses continuos del período
  const months = [];
  {
    let [y, m] = from.slice(0, 7).split('-').map(Number);
    const [ty, tm] = to.slice(0, 7).split('-').map(Number);
    while (y < ty || (y === ty && m <= tm)) {
      months.push(`${y}-${pad2(m)}`);
      m++; if (m > 12) { m = 1; y++; }
      if (months.length > 600) break;
    }
  }
  const byMonth = new Map(months.map(k => [k, { count: 0, users: new Set(), newUsers: new Set(), horas: 0, creditos: 0 }]));

  const perUser = new Map();
  const byTipo = new Map(), byInst = new Map(), byAct = new Map();
  const weekday = Array(7).fill(0);
  let horas = 0, creditos = 0, aula = 0, activoSi = 0, activoNo = 0;

  for (const r of rows) {
    const k = repUserKey(r); const d = dateOf(r);
    const h = Number(r.horas) || 0; const c = Number(r.creditos) || 0;
    horas += h; creditos += c;
    perUser.set(k, (perUser.get(k) || 0) + 1);
    const tipo = String(r.tipo || 'Sin especificar').trim() || 'Sin especificar';
    byTipo.set(tipo, (byTipo.get(tipo) || 0) + 1);
    const inst = String(r.institucion || 'Sin especificar').trim() || 'Sin especificar';
    byInst.set(inst, (byInst.get(inst) || 0) + 1);
    const actName = String(r.actividad || 'Sin especificar').trim() || 'Sin especificar';
    const act = byAct.get(actName) || { count: 0, users: new Set(), horas: 0 };
    act.count++; act.users.add(k); act.horas += h; byAct.set(actName, act);
    if (repIsAulaVirtual(r)) aula++;
    const activo = String(r.colegiado_activo || '').toLowerCase();
    if (activo === 'sí' || activo === 'si' || activo === 'true') activoSi++; else activoNo++;
    if (d) {
      const [y, m, dd] = d.split('-').map(Number);
      weekday[new Date(y, m - 1, dd).getDay()]++;
      const mb = byMonth.get(d.slice(0, 7));
      if (mb) {
        mb.count++; mb.users.add(k); mb.horas += h; mb.creditos += c;
        if ((firstSeen.get(k) || d).slice(0, 7) === d.slice(0, 7)) mb.newUsers.add(k);
      }
    }
  }

  const uniqueUsers = perUser.size;
  const counts = Array.from(perUser.values());
  const recurrent = counts.filter(n => n >= 2).length;
  const newUsers = Array.from(perUser.keys()).filter(k => (firstSeen.get(k) || from) >= from).length;
  const freqBuckets = [['1 registro', n => n === 1], ['2 registros', n => n === 2], ['3 a 5', n => n >= 3 && n <= 5], ['6 a 10', n => n >= 6 && n <= 10], ['Más de 10', n => n > 10]]
    .map(([label, fn]) => [label, counts.filter(fn).length]);

  const monthly = months.map(k => {
    const mb = byMonth.get(k);
    return { key: k, label: monthLabel(k), count: mb.count, users: mb.users.size, newUsers: mb.newUsers.size, returning: mb.users.size - mb.newUsers.size, horas: mb.horas, creditos: mb.creditos };
  });
  let cumul = 0; monthly.forEach(m => { cumul += m.count; m.cumul = cumul; });
  const activeMonths = monthly.filter(m => m.count > 0);
  const peak = monthly.reduce((a, b) => (b.count > (a?.count || 0) ? b : a), null);
  const sortDesc = map => Array.from(map.entries()).sort((a, b) => b[1] - a[1]);

  return {
    basis, from, to, rows,
    total: rows.length, uniqueUsers, recurrent,
    recurrentPct: uniqueUsers ? (recurrent / uniqueUsers) * 100 : 0,
    newUsers, returningUsers: uniqueUsers - newUsers,
    horas, creditos, aula, manual: rows.length - aula, activoSi, activoNo,
    avgPerUser: uniqueUsers ? rows.length / uniqueUsers : 0,
    avgPerMonth: activeMonths.length ? rows.length / activeMonths.length : 0,
    activeMonths: activeMonths.length, peak,
    instituciones: byInst.size, actividades: byAct.size,
    monthly, freqBuckets, weekday,
    tipos: sortDesc(byTipo),
    instTop: sortDesc(byInst).slice(0, 10),
    actTop: Array.from(byAct.entries()).map(([name, a]) => ({ name, count: a.count, users: a.users.size, horas: a.horas }))
      .sort((a, b) => b.count - a.count).slice(0, 15),
  };
}

function reportKpis(st) {
  return [
    ['Ingresos registrados', fmtNum(st.total), 'Constancias cargadas en el período'],
    ['Usuarios únicos', fmtNum(st.uniqueUsers), 'Colegiados distintos que usaron el sistema'],
    ['Usuarios recurrentes', fmtNum(st.recurrent), `${fmtNum(st.recurrentPct, 1)}% volvió a registrar (2 o más)`],
    ['Usuarios nuevos', fmtNum(st.newUsers), 'Primer uso del sistema dentro del período'],
    ['Promedio por usuario', fmtNum(st.avgPerUser, 2), 'Registros por colegiado'],
    ['Promedio mensual', fmtNum(st.avgPerMonth, 1), `Ingresos por mes activo (${st.activeMonths} meses)`],
    ['Horas acreditadas', fmtNum(st.horas, 1), 'Suma de horas registradas'],
    ['Créditos acreditados', fmtNum(st.creditos, 2), '1 crédito = 16 horas (Art. 16)'],
    ['Mes de mayor uso', st.peak?.count ? monthLabel(st.peak.key, true) : '—', st.peak?.count ? `${fmtNum(st.peak.count)} ingresos` : ''],
    ['Instituciones', fmtNum(st.instituciones), 'Entidades formadoras distintas'],
    ['Actividades distintas', fmtNum(st.actividades), 'Cursos, talleres y eventos'],
    ['Desde Aula Virtual', fmtNum(st.aula), `${st.total ? fmtNum((st.aula / st.total) * 100, 1) : 0}% de los ingresos`],
  ];
}

function buildReportChartConfigs(st, theme) {
  const text = theme === 'print' ? '#1f2937' : '#cbd5e1';
  const grid = theme === 'print' ? '#e5e7eb' : '#243055';
  const labels = st.monthly.map(m => m.label);
  const scales = (extra = {}) => ({
    x: { ticks: { color: text }, grid: { color: grid }, ...extra.x },
    y: { beginAtZero: true, ticks: { color: text, precision: 0 }, grid: { color: grid }, ...extra.y },
    ...extra.more,
  });
  const base = { responsive: true, maintainAspectRatio: false, animation: theme === 'print' ? false : undefined,
    plugins: { legend: { labels: { color: text } } } };
  const pie = (lbls, data) => ({ type: 'doughnut', data: { labels: lbls, datasets: [{ data, backgroundColor: REP_COLORS, borderColor: theme === 'print' ? '#fff' : '#121936', borderWidth: 2 }] },
    options: { ...base, plugins: { legend: { position: 'right', labels: { color: text } } } } });
  return {
    chMonthly: { type: 'bar', data: { labels, datasets: [
      { type: 'bar', label: 'Ingresos', data: st.monthly.map(m => m.count), backgroundColor: REP_COLORS[0], borderRadius: 4, order: 2 },
      { type: 'line', label: 'Usuarios únicos', data: st.monthly.map(m => m.users), borderColor: REP_COLORS[2], backgroundColor: REP_COLORS[2], tension: .3, order: 1 },
    ] }, options: { ...base, scales: scales() } },
    chTipo: pie(st.tipos.map(t => t[0]), st.tipos.map(t => t[1])),
    chNewRet: { type: 'bar', data: { labels, datasets: [
      { label: 'Nuevos', data: st.monthly.map(m => m.newUsers), backgroundColor: REP_COLORS[1], borderRadius: 4 },
      { label: 'Recurrentes', data: st.monthly.map(m => m.returning), backgroundColor: REP_COLORS[3], borderRadius: 4 },
    ] }, options: { ...base, scales: scales({ x: { stacked: true }, y: { stacked: true } }) } },
    chCredits: { type: 'bar', data: { labels, datasets: [
      { label: 'Créditos', data: st.monthly.map(m => +m.creditos.toFixed(2)), backgroundColor: REP_COLORS[5], borderRadius: 4, yAxisID: 'y' },
      { type: 'line', label: 'Horas', data: st.monthly.map(m => +m.horas.toFixed(1)), borderColor: REP_COLORS[6], backgroundColor: REP_COLORS[6], tension: .3, yAxisID: 'y1' },
    ] }, options: { ...base, scales: scales({ y: { title: { display: true, text: 'Créditos', color: text } },
      more: { y1: { position: 'right', beginAtZero: true, ticks: { color: text }, grid: { drawOnChartArea: false }, title: { display: true, text: 'Horas', color: text } } } }) } },
    chCumul: { type: 'line', data: { labels, datasets: [
      { label: 'Ingresos acumulados', data: st.monthly.map(m => m.cumul), borderColor: REP_COLORS[0], backgroundColor: 'rgba(59,130,246,.18)', fill: true, tension: .3 },
    ] }, options: { ...base, scales: scales() } },
    chFreq: { type: 'bar', data: { labels: st.freqBuckets.map(b => b[0]), datasets: [
      { label: 'Usuarios', data: st.freqBuckets.map(b => b[1]), backgroundColor: REP_COLORS[3], borderRadius: 4 },
    ] }, options: { ...base, plugins: { legend: { display: false } }, scales: scales() } },
    chOrigen: pie(['Aula Virtual CPG', 'Carga manual de constancia'], [st.aula, st.manual]),
    chWeekday: { type: 'bar', data: { labels: REP_WEEKDAYS, datasets: [
      { label: 'Ingresos', data: st.weekday, backgroundColor: REP_COLORS[6], borderRadius: 4 },
    ] }, options: { ...base, plugins: { legend: { display: false } }, scales: scales() } },
    chActivo: pie(['Activo', 'No activo / sin dato'], [st.activoSi, st.activoNo]),
    chInst: { type: 'bar', data: { labels: st.instTop.map(i => i[0].length > 45 ? i[0].slice(0, 45) + '…' : i[0]), datasets: [
      { label: 'Ingresos', data: st.instTop.map(i => i[1]), backgroundColor: REP_COLORS[0], borderRadius: 4 },
    ] }, options: { ...base, indexAxis: 'y', plugins: { legend: { display: false } },
      scales: { x: { beginAtZero: true, ticks: { color: text, precision: 0 }, grid: { color: grid } }, y: { ticks: { color: text }, grid: { color: grid } } } } },
  };
}

function repMonthTableHtml(st) {
  const head = '<thead><tr><th>Mes</th><th>Ingresos</th><th>Usuarios únicos</th><th>Nuevos</th><th>Recurrentes</th><th>Horas</th><th>Créditos</th></tr></thead>';
  const body = st.monthly.map(m => `<tr><td>${sanitize(monthLabel(m.key, true))}</td><td>${fmtNum(m.count)}</td><td>${fmtNum(m.users)}</td><td>${fmtNum(m.newUsers)}</td><td>${fmtNum(m.returning)}</td><td>${fmtNum(m.horas, 1)}</td><td>${fmtNum(m.creditos, 2)}</td></tr>`).join('');
  const foot = `<tfoot><tr><th>Total</th><th>${fmtNum(st.total)}</th><th>${fmtNum(st.uniqueUsers)}</th><th>${fmtNum(st.newUsers)}</th><th>${fmtNum(st.returningUsers)}</th><th>${fmtNum(st.horas, 1)}</th><th>${fmtNum(st.creditos, 2)}</th></tr></tfoot>`;
  return head + `<tbody>${body}</tbody>` + foot;
}
function repActTableHtml(st) {
  const head = '<thead><tr><th>#</th><th>Actividad</th><th>Ingresos</th><th>Usuarios</th><th>Horas</th></tr></thead>';
  const body = st.actTop.map((a, i) => `<tr><td>${i + 1}</td><td style="white-space:normal">${sanitize(a.name)}</td><td>${fmtNum(a.count)}</td><td>${fmtNum(a.users)}</td><td>${fmtNum(a.horas, 1)}</td></tr>`).join('');
  return head + `<tbody>${body || '<tr><td colspan="5">Sin datos</td></tr>'}</tbody>`;
}
async function renderReport() {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const status = document.getElementById('repStatus');
  const seq = ++__REP_SEQ;
  await ensureYearFilters();
  if (status) status.textContent = 'Cargando datos del período…';
  const basis = document.getElementById('repBasis')?.value || 'created_at';
  const bounds = getReportBounds();
  const notDeleted = q => (__HAS_DELETED_AT ? q.is('deleted_at', null) : q);
  const [cur, hist] = await Promise.all([
    fetchAllRows(() => applyRepRange(notDeleted(sb.from('creditos_registros_elegibles').select('*')), basis, bounds.from, bounds.to)
      .order(basis, { ascending: true }).order('id', { ascending: true })),
    fetchAllRows(() => notDeleted(sb.from('creditos_registros_elegibles').select('id,usuario_id,colegiado_numero,nombre,fecha,created_at'))
      .order('id', { ascending: true })),
  ]);
  if (seq !== __REP_SEQ) return; // llegó una consulta más reciente
  const error = cur.error || hist.error;
  if (error) { if (status) status.textContent = 'Error al cargar: ' + sbErrMsg(error); showToast('No se pudo cargar el reporte: ' + sbErrMsg(error), 'error'); return; }

  ensurePdfLogoDataUrl().catch(() => {}); // precarga el logo para el informe impreso
  const st = computeReportStats(cur.data, hist.data, basis, bounds);
  __REP_DATA = st;
  if (status) {
    const basisTxt = basis === 'created_at' ? 'fecha de ingreso al sistema' : 'fecha de la actividad';
    status.textContent = `Período ${fmtLongDate(st.from)} al ${fmtLongDate(st.to)} · ${fmtNum(st.total)} registro(s) activos · por ${basisTxt}. Se excluyen registros eliminados.`;
  }
  const kpis = document.getElementById('repKpis');
  if (kpis) kpis.innerHTML = reportKpis(st).map(([l, v, s]) => `<div class="rep-kpi"><div class="v">${sanitize(v)}</div><div class="l">${sanitize(l)}</div><div class="s">${sanitize(s)}</div></div>`).join('');
  const mt = document.getElementById('repMonthTable'); if (mt) mt.innerHTML = repMonthTableHtml(st);
  const at = document.getElementById('repActTable'); if (at) at.innerHTML = repActTableHtml(st);

  __REP_CHARTS.forEach(c => c.destroy()); __REP_CHARTS = [];
  if (!window.Chart) { if (status) status.textContent += ' (No se pudo cargar la librería de gráficas.)'; return; }
  const cfgs = buildReportChartConfigs(st, 'screen');
  for (const [id, cfg] of Object.entries(cfgs)) {
    const cv = document.getElementById(id);
    if (cv) __REP_CHARTS.push(new Chart(cv, cfg));
  }
}

// Dibuja fuera de pantalla, con colores para papel, las gráficas indicadas y las devuelve como imágenes
function renderReportChartImages(st, ids) {
  const out = {};
  if (!window.Chart) return out;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:480px';
  document.body.appendChild(host);
  try {
    const cfgs = buildReportChartConfigs(st, 'print');
    for (const id of ids) {
      const cfg = cfgs[id]; if (!cfg) continue;
      const cv = document.createElement('canvas');
      const wide = REP_WIDE_CHARTS.includes(id);
      const w = wide ? 900 : 560, h = id === 'chInst' ? 480 : wide ? 400 : 360;
      cv.width = w; cv.height = h;
      host.innerHTML = ''; host.appendChild(cv);
      cfg.options = { ...cfg.options, responsive: false, devicePixelRatio: 2 };
      const ch = new Chart(cv, cfg);
      // JPEG sobre fondo blanco: el PDF pesa mucho menos que con PNG
      const flat = document.createElement('canvas');
      flat.width = cv.width; flat.height = cv.height;
      const ctx = flat.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, flat.width, flat.height);
      ctx.drawImage(cv, 0, 0);
      out[id] = { src: flat.toDataURL('image/jpeg', 0.9), w, h };
      ch.destroy();
    }
  } finally { host.remove(); }
  return out;
}

const REP_WIDE_CHARTS = ['chMonthly', 'chInst'];
const REP_CHART_TITLES = {
  chMonthly: 'Ingresos y usuarios únicos por mes', chTipo: 'Tipo de actividad',
  chNewRet: 'Usuarios nuevos y recurrentes por mes', chCredits: 'Créditos y horas acreditadas por mes',
  chCumul: 'Crecimiento acumulado de ingresos', chFreq: 'Frecuencia de uso por usuario',
  chOrigen: 'Origen del registro', chWeekday: 'Ingresos por día de la semana',
  chActivo: 'Estado de colegiatura declarado', chInst: 'Instituciones con más registros (Top 10)',
};

// Secciones que se pueden elegir para el informe (orden = orden en el documento)
const REP_SECTIONS = [
  { key: 'carta', group: 'Texto', label: 'Carta de presentación', hint: 'Fecha, destinatarios (CAEDUC y Junta Directiva), asunto e introducción' },
  { key: 'kpis', group: 'Texto', label: 'Indicadores generales', hint: 'Tabla con los 12 indicadores del período' },
  { key: 'analisis', group: 'Texto', label: 'Análisis de uso', hint: 'Párrafos con la interpretación de los datos' },
  ...Object.entries(REP_CHART_TITLES).map(([key, label]) => ({ key, group: 'Gráficas', label })),
  { key: 'mensual', group: 'Tablas', label: 'Resumen mensual' },
  { key: 'tipos', group: 'Tablas', label: 'Distribución por tipo de actividad' },
  { key: 'inst', group: 'Tablas', label: 'Instituciones con más registros (Top 10)' },
  { key: 'act', group: 'Tablas', label: 'Actividades más registradas (Top 15)' },
  { key: 'conclusion', group: 'Cierre', label: 'Conclusión y firma' },
  { key: 'anexo', group: 'Cierre', label: 'Anexo con todos los registros del período', hint: 'Puede ocupar muchas páginas' },
];
const REP_SEL_KEY = 'creditos2025:reportSections';
let __REP_PREVIEW = null; // { st, sel, imgs }

function loadReportSelection() {
  const all = Object.fromEntries(REP_SECTIONS.map(s => [s.key, true]));
  try {
    const saved = JSON.parse(localStorage.getItem(REP_SEL_KEY) || 'null');
    if (saved && typeof saved === 'object') for (const k of Object.keys(all)) if (k in saved) all[k] = !!saved[k];
  } catch {}
  return all;
}
function saveReportSelection(sel) { try { localStorage.setItem(REP_SEL_KEY, JSON.stringify(sel)); } catch {} }

function showOverlay(id, show) { document.getElementById(id)?.setAttribute('aria-hidden', show ? 'false' : 'true'); }

function openReportConfig() {
  if (!__REP_DATA) { showToast('Primero carga el reporte.', 'warn'); return; }
  const sel = loadReportSelection();
  const list = document.getElementById('repConfigList');
  if (list) {
    let html = '', group = '';
    for (const s of REP_SECTIONS) {
      if (s.group !== group) { group = s.group; html += `<div class="rep-config-group">${sanitize(group)}</div>`; }
      html += `<label class="rep-check"><input type="checkbox" data-sec="${s.key}"${sel[s.key] ? ' checked' : ''}><span>${sanitize(s.label)}${s.hint ? `<small>${sanitize(s.hint)}</small>` : ''}</span></label>`;
    }
    list.innerHTML = html;
  }
  showOverlay('repConfigOverlay', true);
}

function readReportSelection() {
  const sel = {};
  document.querySelectorAll('#repConfigList input[data-sec]').forEach(cb => { sel[cb.getAttribute('data-sec')] = cb.checked; });
  return sel;
}

// Textos editables del informe, con el valor inicial que propone el sistema
function reportTexts(st) {
  const periodo = `del ${fmtLongDate(st.from)} al ${fmtLongDate(st.to)}`;
  const basisTxt = st.basis === 'created_at' ? 'la fecha de ingreso de cada registro al sistema' : 'la fecha en que se realizó cada actividad';
  const tipoTxt = st.tipos.map(([k, v]) => `${k.toLowerCase()} (${fmtNum(v)}; ${fmtNum(st.total ? (v / st.total) * 100 : 0, 1)}%)`).join(', ');
  return {
    fecha: `Guatemala, ${fmtLongDate(localDateStr(new Date()))}`,
    dest: 'Señores\nComisión de Acreditación y Educación Continua (CAEDUC)\nHonorable Junta Directiva\nColegio de Psicólogos de Guatemala\nPresente',
    asunto: `Asunto: Informe estadístico de uso del Sistema de Registro de Créditos Académicos, período ${periodo}.`,
    saludo: 'Estimados señores:',
    intro: `Por medio de la presente se somete a su consideración el informe estadístico de uso del Sistema de Registro de Créditos Académicos del Colegio de Psicólogos de Guatemala, correspondiente al período ${periodo}. Los datos fueron obtenidos directamente de la base de datos del sistema, considerando ${basisTxt}, e incluyen únicamente registros vigentes (se excluyen los registros eliminados).`,
    an1: `Durante el período se registraron ${fmtNum(st.total)} ingresos realizados por ${fmtNum(st.uniqueUsers)} colegiados distintos, con un promedio de ${fmtNum(st.avgPerUser, 2)} registros por colegiado. De ellos, ${fmtNum(st.recurrent)} (${fmtNum(st.recurrentPct, 1)}%) utilizaron el sistema en dos o más ocasiones, y ${fmtNum(st.newUsers)} lo utilizaron por primera vez dentro del período.`,
    an2: `El sistema tuvo actividad en ${fmtNum(st.activeMonths)} mes(es), con un promedio de ${fmtNum(st.avgPerMonth, 1)} ingresos por mes activo${st.peak?.count ? `; el mes de mayor uso fue ${monthLabel(st.peak.key, true)} con ${fmtNum(st.peak.count)} ingresos` : ''}. Se acreditaron en total ${fmtNum(st.horas, 1)} horas, equivalentes a ${fmtNum(st.creditos, 2)} créditos académicos (Art. 16: 1 crédito = 16 horas).`,
    an3: `Por tipo de actividad, la distribución fue: ${tipoTxt || 'sin datos'}. Los registros provienen de ${fmtNum(st.instituciones)} instituciones formadoras y ${fmtNum(st.actividades)} actividades distintas; ${fmtNum(st.aula)} ingresos se importaron desde el Aula Virtual CPG y ${fmtNum(st.manual)} se realizaron mediante carga manual de constancia.`,
    conc: 'Los indicadores presentados evidencian el uso sostenido del sistema por parte de los colegiados como herramienta para registrar y acreditar su formación continua, así como su aporte a la trazabilidad y verificación de los créditos académicos. Con base en esta información, se somete a su consideración la continuidad y ampliación del proyecto.',
    despedida: 'Sin otro particular, me suscribo atentamente.',
    firma: 'Nombre y firma\nCargo',
  };
}

// Tablas del informe como { head, body } (se usan tanto en la vista previa como en el PDF)
function reportTables(st) {
  const pct = v => `${st.total ? fmtNum((v / st.total) * 100, 1) : 0}%`;
  return {
    kpis: { head: ['Indicador', 'Valor', 'Descripción'], body: reportKpis(st) },
    mensual: {
      head: ['Mes', 'Ingresos', 'Usuarios únicos', 'Nuevos', 'Recurrentes', 'Horas', 'Créditos'],
      body: st.monthly.map(m => [monthLabel(m.key, true), fmtNum(m.count), fmtNum(m.users), fmtNum(m.newUsers), fmtNum(m.returning), fmtNum(m.horas, 1), fmtNum(m.creditos, 2)]),
      foot: ['Total', fmtNum(st.total), fmtNum(st.uniqueUsers), fmtNum(st.newUsers), fmtNum(st.returningUsers), fmtNum(st.horas, 1), fmtNum(st.creditos, 2)],
    },
    tipos: { head: ['Tipo de actividad', 'Ingresos', '%'], body: st.tipos.map(([k, v]) => [k, fmtNum(v), pct(v)]) },
    inst: { head: ['Institución', 'Ingresos', '%'], body: st.instTop.map(([k, v]) => [k, fmtNum(v), pct(v)]) },
    act: { head: ['#', 'Actividad', 'Ingresos', 'Usuarios', 'Horas'], body: st.actTop.map((a, i) => [String(i + 1), a.name, fmtNum(a.count), fmtNum(a.users), fmtNum(a.horas, 1)]) },
  };
}
const REP_DETAIL_HEAD = ['#', 'Correlativo', 'Ingreso', 'Fecha act.', 'Nombre', 'Colegiado', 'Actividad', 'Institución', 'Tipo', 'Horas', 'Créditos'];
function detailRow(r, i) {
  return [String(i + 1), r.correlativo || '', r.created_at ? localDateStr(new Date(r.created_at)) : '', r.fecha || '', r.nombre || '', r.colegiado_numero || '', r.actividad || '', r.institucion || '', r.tipo || '', fmtNum(r.horas, 1), fmtNum(r.creditos, 2)];
}
function tableHtml(t) {
  const row = (cells, tag) => `<tr>${cells.map(c => `<${tag}>${sanitize(c)}</${tag}>`).join('')}</tr>`;
  return `<table><thead>${row(t.head, 'th')}</thead><tbody>${t.body.map(r => row(r, 'td')).join('') || `<tr><td colspan="${t.head.length}">Sin datos</td></tr>`}</tbody>${t.foot ? `<tfoot>${row(t.foot, 'th')}</tfoot>` : ''}</table>`;
}

// Títulos numerados según las secciones elegidas
function reportHeadings(sel) {
  const chartsOn = Object.keys(REP_CHART_TITLES).some(k => sel[k]);
  const order = [['kpis', 'Indicadores generales'], ['analisis', 'Análisis de uso'], ['charts', 'Gráficas'], ['mensual', 'Resumen mensual'],
    ['tipos', 'Distribución por tipo de actividad'], ['inst', 'Instituciones con más registros (Top 10)'], ['act', 'Actividades más registradas (Top 15)'], ['conclusion', 'Conclusión']];
  const out = {}; let n = 0;
  for (const [k, t] of order) if (k === 'charts' ? chartsOn : sel[k]) out[k] = `${++n}. ${t}`;
  return out;
}

function buildReportPreview() {
  const st = __REP_DATA; if (!st) return;
  const sel = readReportSelection();
  if (!Object.values(sel).some(Boolean)) { showToast('Marca al menos una sección.', 'warn'); return; }
  saveReportSelection(sel);
  const chartIds = Object.keys(REP_CHART_TITLES).filter(k => sel[k]);
  const imgs = renderReportChartImages(st, chartIds);
  const tx = reportTexts(st), tb = reportTables(st), hd = reportHeadings(sel);
  const ed = (k, cls = '') => {
    const html = k === 'dest'
      ? tx.dest.split('\n').map(l => /Comisi|Junta/.test(l) ? `<strong>${sanitize(l)}</strong>` : sanitize(l)).join('\n')
      : sanitize(tx[k]);
    return `<p data-k="${k}" class="${cls}" contenteditable="true">${html}</p>`;
  };
  const logo = __PDF_LOGO_DATAURL || new URL('./assets/Logo-cpg.png', location.href).href;
  let h = `<div class="rp-head"><img src="${logo}" alt="CPG"><div><h1>Colegio de Psicólogos de Guatemala</h1><div>Sistema de Registro de Créditos Académicos</div></div></div>`;
  if (sel.carta) h += ed('fecha', 'rp-right') + ed('dest') + ed('asunto') + ed('saludo') + ed('intro');
  else h += `<p><strong>Informe de uso: ${sanitize(fmtLongDate(st.from))} al ${sanitize(fmtLongDate(st.to))}</strong></p>`;
  if (hd.kpis) h += `<h2>${hd.kpis}</h2>${tableHtml(tb.kpis)}`;
  if (hd.analisis) h += `<h2>${hd.analisis}</h2>` + ed('an1') + ed('an2') + ed('an3');
  if (hd.charts) h += `<h2>${hd.charts}</h2><div class="rp-charts">${chartIds.map(id => imgs[id] ? `<figure class="${REP_WIDE_CHARTS.includes(id) ? 'wide' : ''}"><img src="${imgs[id].src}" alt="${sanitize(REP_CHART_TITLES[id])}"><figcaption>${sanitize(REP_CHART_TITLES[id])}</figcaption></figure>` : '').join('')}</div>`;
  for (const k of ['mensual', 'tipos', 'inst', 'act']) if (hd[k]) h += `<h2>${hd[k]}</h2>${tableHtml(tb[k])}`;
  if (hd.conclusion) h += `<h2>${hd.conclusion}</h2>` + ed('conc') + ed('despedida') + `<div class="rp-sign"><div class="line"></div><p data-k="firma" contenteditable="true">${sanitize(tx.firma)}</p></div>`;
  if (sel.anexo) h += `<h2>Anexo: detalle de registros del período (${fmtNum(st.rows.length)})</h2>${tableHtml({ head: REP_DETAIL_HEAD, body: st.rows.map(detailRow) })}`;
  const paper = document.getElementById('repPaper');
  if (paper) paper.innerHTML = h;
  __REP_PREVIEW = { st, sel, imgs, chartIds, tables: tb, headings: hd, defaults: tx };
  showOverlay('repConfigOverlay', false);
  showOverlay('repPreviewOverlay', true);
  document.querySelector('#repPreviewOverlay .rep-preview-scroll')?.scrollTo(0, 0);
}

// Texto actual (posiblemente editado) de un bloque de la vista previa
function previewText(k) {
  const el = document.querySelector(`#repPaper [data-k="${k}"]`);
  const v = el ? el.innerText : __REP_PREVIEW?.defaults?.[k];
  return String(v || '').replace(/ /g, ' ').trim();
}

function getJsPDF() {
  const J = window.jspdf?.jsPDF;
  if (!J) { showToast('No se pudo cargar el generador de PDF. Recarga la página.', 'error'); return null; }
  if (!J.API?.autoTable) { showToast('No se pudo cargar el módulo de tablas del PDF. Recarga la página.', 'error'); return null; }
  return J;
}

// Agrega "Página X de N" a todas las páginas
function pdfFooter(doc, label) {
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    const w = doc.internal.pageSize.getWidth(), h = doc.internal.pageSize.getHeight();
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(107, 114, 128);
    doc.text(label, 40, h - 22);
    doc.text(`Página ${i} de ${n}`, w - 40, h - 22, { align: 'right' });
  }
}

async function downloadReportPdf() {
  const pv = __REP_PREVIEW; if (!pv) return;
  const JsPDF = getJsPDF(); if (!JsPDF) return;
  const btn = document.getElementById('repDownloadPdf');
  const btnTxt = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Generando PDF…'; }
  await new Promise(r => setTimeout(r, 30)); // deja que el botón se actualice
  try {
    const { st, sel, imgs, chartIds, tables: tb, headings: hd } = pv;
    const doc = new JsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait', compress: true });
    const M = 50, W = doc.internal.pageSize.getWidth(), CW = W - 2 * M;
    const pageH = () => doc.internal.pageSize.getHeight();
    let y = M;
    const ensure = h => { if (y + h > pageH() - M) { doc.addPage(); y = M; } };
    const text = (str, { size = 11, bold = false, align = 'left', gap = 8, boldIf = null } = {}) => {
      doc.setFontSize(size); doc.setTextColor(17, 24, 39);
      const lh = size * 1.4;
      for (const para of String(str).split('\n')) {
        doc.setFont('times', bold || (boldIf && boldIf.test(para)) ? 'bold' : 'normal');
        const lines = para ? doc.splitTextToSize(para, CW) : [''];
        for (const ln of lines) { ensure(lh); doc.text(ln, align === 'right' ? W - M : M, y + size, { align }); y += lh; }
      }
      y += gap;
    };
    const h2 = str => {
      ensure(60);
      y += 6; text(str, { size: 13, bold: true, gap: 0 });
      doc.setDrawColor(209, 213, 219); doc.setLineWidth(0.8); doc.line(M, y, W - M, y); y += 10;
    };
    const table = (t, opts = {}) => {
      doc.autoTable({
        head: [t.head], body: t.body, foot: t.foot ? [t.foot] : undefined, startY: y,
        margin: { left: M, right: M, top: M, bottom: M }, theme: 'grid',
        styles: { font: 'helvetica', fontSize: 9, cellPadding: 4, overflow: 'linebreak', textColor: [17, 24, 39], lineColor: [209, 213, 219] },
        headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: 'bold' },
        footStyles: { fillColor: [243, 244, 246], textColor: [17, 24, 39], fontStyle: 'bold' },
        showFoot: 'lastPage', ...opts,
      });
      y = doc.lastAutoTable.finalY + 14;
    };

    // Encabezado con logo
    const logo = __PDF_LOGO_DATAURL || await ensurePdfLogoDataUrl().catch(() => null);
    if (logo) {
      try { const p = doc.getImageProperties(logo); const lh = 58; doc.addImage(logo, 'PNG', M, y, lh * p.width / p.height, lh, undefined, 'FAST'); } catch {}
    }
    doc.setFont('times', 'bold'); doc.setFontSize(16); doc.setTextColor(17, 24, 39);
    doc.text('Colegio de Psicólogos de Guatemala', M + 90, y + 26);
    doc.setFont('times', 'normal'); doc.setFontSize(11);
    doc.text('Sistema de Registro de Créditos Académicos', M + 90, y + 44);
    y += 66; doc.setDrawColor(30, 58, 138); doc.setLineWidth(2); doc.line(M, y, W - M, y); y += 16;

    if (sel.carta) {
      text(previewText('fecha'), { align: 'right' });
      text(previewText('dest'), { boldIf: /Comisi|Junta/ });
      text(previewText('asunto'));
      text(previewText('saludo'));
      text(previewText('intro'));
    } else {
      text(`Informe de uso: ${fmtLongDate(st.from)} al ${fmtLongDate(st.to)}`, { bold: true, size: 12 });
    }
    if (hd.kpis) { h2(hd.kpis); table(tb.kpis, { columnStyles: { 1: { fontStyle: 'bold' } } }); }
    if (hd.analisis) { h2(hd.analisis); ['an1', 'an2', 'an3'].forEach(k => text(previewText(k))); }
    if (hd.charts) {
      h2(hd.charts);
      const gap = 12, halfW = (CW - gap) / 2;
      let pending = null; // gráfica en la columna izquierda esperando pareja
      const place = (img, x, w, title) => {
        const ih = w * img.h / img.w;
        doc.addImage(img.src, 'JPEG', x, y, w, ih);
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(55, 65, 81);
        doc.text(title, x + w / 2, y + ih + 12, { align: 'center', maxWidth: w });
        return ih + 22;
      };
      for (const id of chartIds) {
        const img = imgs[id]; if (!img) continue;
        if (REP_WIDE_CHARTS.includes(id)) {
          if (pending) { y += pending; pending = null; }
          const ih = CW * img.h / img.w + 22; ensure(ih);
          y += place(img, M, CW, REP_CHART_TITLES[id]);
        } else if (pending === null) {
          const ih = halfW * img.h / img.w + 22; ensure(ih);
          pending = place(img, M, halfW, REP_CHART_TITLES[id]);
        } else {
          pending = Math.max(pending, place(img, M + halfW + gap, halfW, REP_CHART_TITLES[id]));
          y += pending; pending = null;
        }
      }
      if (pending) y += pending;
      y += 6;
    }
    for (const k of ['mensual', 'tipos', 'inst', 'act']) if (hd[k]) { h2(hd[k]); table(tb[k]); }
    if (hd.conclusion) {
      h2(hd.conclusion); text(previewText('conc')); text(previewText('despedida'));
      ensure(90); y += 50;
      doc.setDrawColor(17, 24, 39); doc.setLineWidth(0.8); doc.line(M, y, M + 200, y); y += 4;
      const firma = previewText('firma').split('\n');
      doc.setFont('times', 'normal'); doc.setFontSize(11);
      firma.forEach(l => { y += 15; doc.text(l, M + 100, y, { align: 'center' }); });
      y += 14;
    }
    if (sel.anexo) {
      doc.addPage(); y = M;
      h2(`Anexo: detalle de registros del período (${fmtNum(st.rows.length)})`);
      table({ head: REP_DETAIL_HEAD, body: st.rows.map(detailRow) }, {
        styles: { font: 'helvetica', fontSize: 6.5, cellPadding: 2, overflow: 'linebreak', textColor: [17, 24, 39], lineColor: [209, 213, 219] },
        headStyles: { fillColor: [30, 58, 138], textColor: 255, fontSize: 7 },
      });
    }
    pdfFooter(doc, `Informe de uso del Sistema de Registro de Créditos Académicos · ${fmtLongDate(st.from)} al ${fmtLongDate(st.to)}`);
    savePdfMobile(doc, `informe-uso-creditos_${st.from}_a_${st.to}.pdf`);
    showToast('PDF generado.', 'info');
  } catch (e) {
    console.error(e);
    showToast('No se pudo generar el PDF: ' + (e?.message || e), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = btnTxt; }
  }
}

async function downloadRegistrosPdf() {
  const JsPDF = getJsPDF(); if (!JsPDF) return;
  const btn = document.getElementById('printRegistros');
  const btnTxt = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Generando PDF…'; }
  try {
    const { data: rows, error } = await fetchAllRows(buildAdminRegistrosQuery);
    if (error) { showToast('No se pudieron cargar registros: ' + sbErrMsg(error), 'error'); return; }
    if (!rows.length) { showToast('Sin registros en el período.', 'warn'); return; }
    const { from, to } = getAdminDateBounds();
    const periodo = from || to ? `${fmtLongDate(from)} al ${fmtLongDate(to)}` : 'todos los registros';
    const doc = new JsPDF({ unit: 'pt', format: 'letter', orientation: 'landscape', compress: true });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(17, 24, 39);
    doc.text('Registros de créditos académicos', 40, 46);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    doc.text(`Período (fecha de actividad): ${periodo} · Total: ${fmtNum(rows.length)} registro(s)`, 40, 64);
    doc.autoTable({
      head: [[...REP_DETAIL_HEAD, 'Estado']],
      body: rows.map((r, i) => [...detailRow(r, i), r.deleted_at ? 'Eliminado' : 'Activo']),
      startY: 76, margin: { left: 40, right: 40, top: 40, bottom: 40 }, theme: 'grid',
      styles: { fontSize: 7, cellPadding: 2.5, overflow: 'linebreak', textColor: [17, 24, 39], lineColor: [209, 213, 219] },
      headStyles: { fillColor: [30, 58, 138], textColor: 255 },
    });
    pdfFooter(doc, `Registros de créditos académicos · ${periodo}`);
    savePdfMobile(doc, `registros_cpg_${from || 'inicio'}_a_${to || 'hoy'}.pdf`);
    if (exportStatus) exportStatus.textContent = `PDF descargado (${fmtNum(rows.length)} registros)`;
  } catch (e) {
    console.error(e);
    showToast('No se pudo generar el PDF: ' + (e?.message || e), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = btnTxt; }
  }
}

['repYear'].forEach(id => document.getElementById(id)?.addEventListener('change', () => {
  const f = document.getElementById('repFrom'); const t = document.getElementById('repTo');
  if (f) f.value = ''; if (t) t.value = '';
  renderReport();
}));
['repFrom', 'repTo', 'repBasis'].forEach(id => document.getElementById(id)?.addEventListener('change', () => renderReport()));
document.getElementById('repRefresh')?.addEventListener('click', () => renderReport());
document.getElementById('repPrint')?.addEventListener('click', () => openReportConfig());
document.getElementById('repSelAll')?.addEventListener('click', () => document.querySelectorAll('#repConfigList input[data-sec]').forEach(cb => { cb.checked = true; }));
document.getElementById('repSelNone')?.addEventListener('click', () => document.querySelectorAll('#repConfigList input[data-sec]').forEach(cb => { cb.checked = false; }));
document.getElementById('repConfigGo')?.addEventListener('click', () => buildReportPreview());
['repConfigClose', 'repConfigCancel'].forEach(id => document.getElementById(id)?.addEventListener('click', () => showOverlay('repConfigOverlay', false)));
document.getElementById('repPreviewBack')?.addEventListener('click', () => { showOverlay('repPreviewOverlay', false); openReportConfig(); });
document.getElementById('repPreviewClose')?.addEventListener('click', () => showOverlay('repPreviewOverlay', false));
document.getElementById('repDownloadPdf')?.addEventListener('click', () => downloadReportPdf());
document.getElementById('printRegistros')?.addEventListener('click', () => downloadRegistrosPdf());

/* Gestión de usuarios (superadmin) */
userCheckBtn?.addEventListener('click', async () => {
  if (userAdminState) userAdminState.textContent = 'Consulta de estado suspendida; usa los controles protegidos de autenticación institucional.';
});

userActivateBtn?.addEventListener('click', async () => {
  if (userAdminState) userAdminState.textContent = 'La activación manual por correo está deshabilitada para preservar la verificación de cuenta.';
});

makeAdminBtn?.addEventListener('click', async () => {
  if (!isSuperAdmin) { showToast('Solo superadmin puede usar esta opción.', 'warn'); return; }
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const email = (adminRoleEmail?.value || '').trim();
  if (!email) { showToast('Ingresa el correo del usuario.', 'warn'); return; }
  const ok = confirm('¿Asignar permisos de superadmin a ' + email + '?');
  if (!ok) return;
  try {
    if (adminRoleState) adminRoleState.textContent = 'Procesando...';
    const { data, error } = await sb.rpc('creditos_superadmin_set', { p_email: email, p_enabled: true });
    if (error) { if (adminRoleState) adminRoleState.textContent = 'Error: ' + sbErrMsg(error); return; }
    if (adminRoleState) adminRoleState.textContent = data?.message || 'Permiso actualizado.';
    showToast(data?.message || 'Superadmin asignado.');
  } catch (e) { if (adminRoleState) adminRoleState.textContent = 'Error: ' + (e?.message || e); }
});

removeAdminBtn?.addEventListener('click', async () => {
  if (!isSuperAdmin) { showToast('Solo superadmin puede usar esta opción.', 'warn'); return; }
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  const email = (adminRoleEmail?.value || '').trim();
  if (!email) { showToast('Ingresa el correo del usuario.', 'warn'); return; }
  const ok = confirm('¿Quitar permisos de superadmin a ' + email + '?');
  if (!ok) return;
  try {
    if (adminRoleState) adminRoleState.textContent = 'Procesando...';
    const { data, error } = await sb.rpc('creditos_superadmin_set', { p_email: email, p_enabled: false });
    if (error) { if (adminRoleState) adminRoleState.textContent = 'Error: ' + sbErrMsg(error); return; }
    if (adminRoleState) adminRoleState.textContent = data?.message || 'Permiso actualizado.';
    showToast(data?.message || 'Permisos removidos.');
  } catch (e) { if (adminRoleState) adminRoleState.textContent = 'Error: ' + (e?.message || e); }
});

/* =======================================================
   Descargar comprobante
======================================================= */
async function downloadComprobante(path) {
  const sb = getSupabaseClient(); if (!sb) { showToast('Supabase no disponible.', 'error'); return; }
  if (!path) { showToast('No hay archivo asociado.', 'warn'); return; }
  try {
    const { data, error } = await sb.storage.from('comprobantes').createSignedUrl(path, 60*60);
    if (error || !data?.signedUrl) { showToast('No se pudo generar enlace de descarga: ' + sbErrMsg(error), 'error'); return; }
    const a = document.createElement('a'); a.href = data.signedUrl; a.target = '_blank'; a.rel = 'noopener'; a.click();
  } catch (e) { showToast('Error al descargar: ' + (e?.message || e), 'error'); }
}

/* =======================================================
   Helpers PDF
======================================================= */
function savePdfMobile(doc, filename) {
  try {
    const pdfBlob = doc.output('blob');
    const blobUrl = URL.createObjectURL(pdfBlob);
    const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 768;
    if (isMobile) {
      const newTab = window.open(blobUrl, '_blank');
      if (!newTab) { const a = document.createElement('a'); a.href = blobUrl; a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(blobUrl); }, 2000); }
      else { setTimeout(() => URL.revokeObjectURL(blobUrl), 60000); }
    } else {
      const a = document.createElement('a'); a.href = blobUrl; a.download = filename; document.body.appendChild(a); a.click();
      setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(blobUrl); }, 2000);
    }
  } catch (e) { console.warn('Blob save failed:', e); doc.save(filename); }
}

function blobToDataURL(blob) {
  return new Promise(resolve => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = () => resolve(null); fr.readAsDataURL(blob); });
}

async function pdfFirstPageToDataURL(blob, scale = 1.4) {
  if (!window.pdfjsLib) return null;
  const url = URL.createObjectURL(blob);
  try {
    const pdf = await pdfjsLib.getDocument({ url, isEvalSupported: false }).promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL('image/png');
  } catch (e) { console.warn('pdf render fail', e); return null; }
  finally { URL.revokeObjectURL(url); }
}

async function getPreviewDataUrlFromLocal(file) {
  if (!file) return null;
  if (file.type.startsWith('image/')) return await blobToDataURL(file);
  if (file.type === 'application/pdf') return await pdfFirstPageToDataURL(file);
  return null;
}

async function getPreviewDataUrlFromStorage(path) {
  if (!path) return null;
  const sb = getSupabaseClient(); if (!sb) return null;
  const { data, error } = await sb.storage.from('comprobantes').createSignedUrl(path, 60*5);
  if (error || !data?.signedUrl) return null;
  try {
    const res = await fetch(data.signedUrl);
    const blob = await res.blob();
    if (blob.type.startsWith('image/')) return await blobToDataURL(blob);
    if (blob.type === 'application/pdf') return await pdfFirstPageToDataURL(blob);
  } catch { return null; }
  return null;
}

/* =======================================================
   Datos de firma/sello del coordinador CAEDUC (cacheado)
======================================================= */
let __CERT_SIGN_DATA = null;

async function ensureCertSignData() {
  if (__CERT_SIGN_DATA) return __CERT_SIGN_DATA;
  try {
    const sbUrl = window.SB_URL;
    const sbKey = window.SB_KEY;

    // Obtener token de sesión activa (mejor que anon key para RLS)
    let authToken = sbKey;
    try {
      const sb = getSupabaseClient();
      const { data: s } = await sb.auth.getSession();
      if (s?.session?.access_token) authToken = s.session.access_token;
    } catch {}

    // Helper: fetch REST directo con schema configurable (devuelve array o objeto)
    const restFetch = async (table, params, schema = 'public', single = false) => {
      const url = `${sbUrl}/rest/v1/${table}?${params}`;
      const res = await fetch(url, {
        headers: {
          'apikey': sbKey,
          'Authorization': `Bearer ${authToken}`,
          'Accept-Profile': schema,
          'Accept': 'application/json',
        }
      });
      if (!res.ok) { console.warn(`[certSign] REST ${schema}.${table} → ${res.status}`); return null; }
      const json = await res.json();
      return single ? (Array.isArray(json) ? json[0] : json) : json;
    };

    // Probar cpg_cert_config en public y aulacaeduc
    let cfgRow = await restFetch('cpg_cert_config', 'select=config&id=eq.1&limit=1', 'public', true) ||
                 await restFetch('cpg_cert_config', 'select=config&id=eq.1&limit=1', 'aulacaeduc', true);
    const cfg = cfgRow?.config || {};
    console.log('[certSign] cfg sealUrl:', cfg.sealUrl || 'vacío');


    __CERT_SIGN_DATA = {
      sealUrl: cfg.sealUrl || '',
      signatureUrl: cfg.signatureUrl || '',
      signerName: CPG_SIGNER_NAME,
      signerTitle: CPG_SIGNER_TITLE,
      commissionName: CPG_COMMISSION_NAME,
    };
    return __CERT_SIGN_DATA;
  } catch (e) {
    console.warn('ensureCertSignData error:', e);
    return { sealUrl: '', signatureUrl: '', signerName: CPG_SIGNER_NAME, signerTitle: CPG_SIGNER_TITLE, commissionName: CPG_COMMISSION_NAME };
  }
}

async function urlToDataUrl(url) {
  if (!url) return null;
  try {
    return await new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth || img.width; c.height = img.naturalHeight || img.height;
          c.getContext('2d').drawImage(img, 0, 0);
          resolve(c.toDataURL('image/png'));
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = url + (url.includes('?') ? '&' : '?') + '_t=' + Date.now();
      setTimeout(() => resolve(null), 8000);
    });
  } catch { return null; }
}

// Dibuja el bloque de firma en la parte inferior de la última página del PDF
async function drawSignatureBlock(doc, signData, topY) {
  if (!signData) return;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const pad = 40;

  // ── Cargar imágenes en paralelo ──
  const [sigDataUrl, sealDataUrl] = await Promise.all([
    urlToDataUrl(signData.signatureUrl),
    urlToDataUrl(signData.sealUrl),
  ]);

  // ── Bloque centrado horizontalmente con firma + sello juntos ──
  // Firma centrada en la mitad izquierda; sello justo a la derecha
  const sigMaxW = 130, sigMaxH = 60;
  const sealSize = 68;
  const lineW = 145;
  const gap = 40; // espacio entre firma y sello

  // Calcular ancho total del grupo para centrarlo
  const groupW = sigMaxW + gap + sealSize;
  const groupX = (pageW - groupW) / 2;   // X izquierda del grupo
  const sigCenterX = groupX + sigMaxW / 2;
  const sealX = groupX + sigMaxW + gap;

  // Separador superior
  const blockTopY = Number.isFinite(topY) ? topY : pageH - 140;
  doc.setLineWidth(0.3); doc.setDrawColor(180, 180, 180);
  doc.line(pad, blockTopY, pageW - pad, blockTopY);

  const imgTopY = blockTopY + 12;

  // ── Firma (imagen) ──
  if (sigDataUrl) {
    const tmpImg = new Image();
    await new Promise(r => { tmpImg.onload = r; tmpImg.onerror = r; tmpImg.src = sigDataUrl; setTimeout(r, 3000); });
    const iw = tmpImg.naturalWidth || sigMaxW, ih = tmpImg.naturalHeight || sigMaxH;
    let dw = sigMaxW, dh = dw * (ih / iw);
    if (dh > sigMaxH) { dh = sigMaxH; dw = dh * (iw / ih); }
    doc.addImage(sigDataUrl, 'PNG', sigCenterX - dw / 2, imgTopY, dw, dh);
  }

  // ── Línea bajo la firma ──
  const lineY = imgTopY + sigMaxH + 4;
  doc.setLineWidth(0.8); doc.setDrawColor(60, 60, 60);
  doc.line(sigCenterX - lineW / 2, lineY, sigCenterX + lineW / 2, lineY);

  // ── Texto del coordinador ──
  doc.setTextColor(20, 20, 20);
  let ty = lineY + 14;
  const name = signData.signerName || '—';
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text(name, sigCenterX, ty, { align: 'center' });
  ty += 14;
  if (signData.signerTitle) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    doc.text(signData.signerTitle, sigCenterX, ty, { align: 'center' });
    ty += 13;
  }
  if (signData.commissionName) {
    doc.setFont('helvetica', 'italic'); doc.setFontSize(9); doc.setTextColor(80, 80, 80);
    doc.text(signData.commissionName, sigCenterX, ty, { align: 'center' });
  }

  // ── Sello alineado verticalmente al centro del bloque de firma ──
  if (sealDataUrl) {
    const sealY = imgTopY + (sigMaxH - sealSize) / 2;
    doc.addImage(sealDataUrl, 'PNG', sealX, sealY > imgTopY ? sealY : imgTopY, sealSize, sealSize);
  }

  doc.setTextColor(0, 0, 0); doc.setFont('helvetica', 'normal');
}

/* =======================================================
   PDF constancia
======================================================= */
async function ensurePdfLogoDataUrl() {
  if (__PDF_LOGO_DATAURL !== null) return __PDF_LOGO_DATAURL;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const dataUrl = await new Promise(resolve => {
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width; canvas.height = img.naturalHeight || img.height;
          canvas.getContext('2d').drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = PDF_LOGO_URL + (PDF_LOGO_URL.includes('?') ? '&' : '?') + 'cachebust=' + Date.now();
    });
    __PDF_LOGO_DATAURL = dataUrl;
    return __PDF_LOGO_DATAURL;
  } catch { __PDF_LOGO_DATAURL = null; return null; }
}

async function generarConstanciaPDF(rec, localFileBlob) {
  if (!window.jspdf || !window.jspdf.jsPDF) { console.error('jsPDF no disponible.'); showToast('jsPDF no cargó.', 'error'); throw new Error('jsPDF missing'); }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pad = 48;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
  doc.text('Constancia de Registro de Créditos Académicos', pad, 64);
  doc.setFontSize(11); doc.setFont('helvetica', 'normal');
  doc.text('Colegio de Psicólogos de Guatemala — Artículo 16: 1 crédito = 16 horas', pad, 84);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
  doc.text(`No. ${rec.correlativo}`, pad, 112);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(12);
  const lines = [`Nombre: ${rec.nombre}`, `Teléfono: ${rec.telefono}`, `Colegiado No.: ${(rec.colegiado_numero ?? rec.colegiadoNumero) || '—'} (Activo: ${(rec.colegiado_activo ?? rec.colegiadoActivo) || '—'})`, `Actividad: ${rec.actividad}`, `Institución: ${rec.institucion}`, `Tipo: ${rec.tipo}`, `Fecha: ${fechaDMA(rec.fecha)}`, `Horas: ${rec.horas}`, `Créditos (16h = 1): ${rec.creditos}`];
  let y = 140; const lineH = 18;
  for (const ln of lines) { doc.text(String(ln), pad, y); y += lineH; }
  if (rec.observaciones) { doc.text(`Observaciones: ${rec.observaciones}`, pad, y); y += lineH; }
  try {
    const verifyUrl = `${location.origin}/verificar.html?c=${encodeURIComponent(rec.correlativo)}&h=${encodeURIComponent(rec.hash)}`;
    const qrDataUrl = await getQrDataUrl(verifyUrl, QR_SIZE);
    if (qrDataUrl) {
      doc.addImage(qrDataUrl, 'PNG', QR_X, QR_Y, QR_SIZE, QR_SIZE);
      doc.setFontSize(10); doc.setTextColor(120);
      doc.text('Verifique la autenticidad escaneando el código QR o visitando:', pad, 790);
      doc.text(verifyUrl, pad, 805, { maxWidth: 500 });
    }
  } catch (err) { console.warn('QR no pudo generarse:', err); }
  try {
    const logo = await ensurePdfLogoDataUrl();
    if (logo) doc.addImage(logo, 'PNG', QR_X, QR_Y + QR_SIZE + LOGO_BELOW_GAP, PDF_LOGO_W, PDF_LOGO_H);
  } catch (e) { console.warn('No se pudo insertar logo:', e); }
  try {
    const evidPromise = (async () => {
      if (localFileBlob) return await getPreviewDataUrlFromLocal(localFileBlob);
      if (rec.archivo_url) return await getPreviewDataUrlFromStorage(rec.archivo_url);
      return null;
    })();
    const evidDataUrl = await Promise.race([evidPromise, new Promise(r => setTimeout(() => r(null), 8000))]);
    if (evidDataUrl) {
      doc.addPage();
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
      doc.text('Comprobante adjunto', pad, pad);
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const usableW = pageW - pad*2;
      const topY = pad + 12;
      const tmpImg = new Image();
      const loaded = new Promise(res => { tmpImg.onload = res; tmpImg.onerror = res; setTimeout(res, 5000); });
      tmpImg.src = evidDataUrl; await loaded;
      const imgW = tmpImg.naturalWidth || 1000, imgH = tmpImg.naturalHeight || 1000;
      let drawW = usableW, drawH = drawW / (imgW / imgH);
      const maxH = pageH - pad - topY;
      if (drawH > maxH) { const s = maxH / drawH; drawW *= s; drawH *= s; }
      doc.addImage(evidDataUrl, 'PNG', pad, topY, drawW, drawH);
    }
  } catch (e) { console.warn('No se pudo incrustar comprobante:', e); }
  // ── Firma / sello del coordinador ──
  try {
    const signData = await ensureCertSignData();
    await drawSignatureBlock(doc, signData);
  } catch (e) { console.warn('No se pudo agregar bloque de firma:', e); }

  doc.setFontSize(9); doc.setTextColor(150);
  const pageH2 = doc.internal.pageSize.getHeight();
  if (rec.hash) doc.text(`Hash: ${rec.hash}`, pad, pageH2 - 8);
  savePdfMobile(doc, `Constancia_${rec.correlativo}.pdf`);
}

/* =======================================================
   PDF consolidado
======================================================= */
function baseName(path) { const p = String(path || '').split('?')[0]; const parts = p.split('/'); return parts[parts.length-1] || '—'; }

// Genera el registro en el servidor (Edge Function registro-unificado-pdf), que
// incrusta el sello y la firma oficiales desde el almacenamiento privado.
async function generarConsolidadoServidor(rows, yearFilter) {
  const sb = getSupabaseClient(); if (!sb) return null;
  const { data: sessionData } = await sb.auth.getSession();
  const token = sessionData?.session?.access_token; if (!token) return null;
  const base = String(window.SB_URL || '').replace(/\/$/, ''); if (!base) return null;
  const res = await fetch(`${base}/functions/v1/registro-unificado-pdf`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, apikey: window.SB_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ anio: yearFilter ? Number(yearFilter) : null }),
  });
  if (!res.ok || !String(res.headers.get('content-type') || '').includes('pdf')) { console.warn('[registro-unificado-pdf]', res.status); return null; }
  const blob = await res.blob();
  const last = [...(rows || [])].sort((a, b) => new Date(b.created_at || b.fecha || 0) - new Date(a.created_at || a.fecha || 0))[0] || {};
  const colegiado = (last.colegiado_numero ?? last.colegiadoNumero) || 'CPG';
  const filename = `Registro_Unificado_Creditos${yearFilter ? `_${yearFilter}` : ''}_${String(colegiado).replace(/[^0-9A-Za-z_-]/g,'') || 'CPG'}_${new Date().toISOString().slice(0,10)}.pdf`;
  const doc = { output: () => blob, save: (name) => { const u = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); } };
  return { doc, blob, filename };
}

async function generarConsolidadoPDF(rows, yearFilter) {
  try { const srv = await generarConsolidadoServidor(rows, yearFilter); if (srv) return srv; }
  catch (e) { console.warn('Registro en servidor no disponible, se genera en el navegador:', e); }
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error('jsPDF missing');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  if (typeof doc.autoTable !== 'function') throw new Error('jsPDF-AutoTable no cargó');
  const pad = 40;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const usableW = pageW - pad * 2;
  const INST = [38, 35, 98], GREEN = [5, 104, 57], SOFT = [238, 237, 248], MUTED = [90, 94, 110];
  const footerH = 34;
  const fmt = n => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('es-GT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtH = n => { const v = Number(n) || 0; return Number.isInteger(v) ? String(v) : v.toLocaleString('es-GT', { maximumFractionDigits: 2 }); };
  const sorted = [...(rows || [])].sort((a, b) => String(a.fecha || '').localeCompare(String(b.fecha || '')) || new Date(a.created_at || 0) - new Date(b.created_at || 0));
  const latest = [...(rows || [])].sort((a, b) => new Date(b.created_at || b.fecha || 0) - new Date(a.created_at || a.fecha || 0))[0] || {};
  const totalCred = sorted.reduce((acc, r) => acc + (Number(r.creditos) || 0), 0);
  const totalHoras = sorted.reduce((acc, r) => acc + (Number(r.horas) || 0), 0);
  const titleSuffix = yearFilter ? ` — Año ${yearFilter}` : '';
  const nombre = latest.nombre || '—';
  const colegiado = (latest.colegiado_numero ?? latest.colegiadoNumero) || '—';
  const activo = (latest.colegiado_activo ?? latest.colegiadoActivo) || '—';
  const emision = new Date().toISOString().slice(0, 10);
  const logo = await ensurePdfLogoDataUrl().catch(() => null);

  // ── Encabezado ──
  doc.setFillColor(...INST); doc.rect(0, 0, pageW, 6, 'F');
  doc.setFillColor(...GREEN); doc.rect(0, 6, pageW, 2, 'F');
  const logoSize = 62;
  if (logo) { try { doc.addImage(logo, 'PNG', pageW - pad - logoSize, 22, logoSize, logoSize); } catch {} }
  const titleW = usableW - (logo ? logoSize + 16 : 0);
  doc.setTextColor(...INST); doc.setFont('helvetica', 'bold'); doc.setFontSize(15);
  const titleLines = doc.splitTextToSize('Registro unificado de Créditos Académicos' + titleSuffix, titleW);
  doc.text(titleLines, pad, 46);
  let y = 46 + (titleLines.length - 1) * 18 + 18;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(...MUTED);
  doc.text('Colegio de Psicólogos de Guatemala', pad, y); y += 13;
  doc.text(CPG_COMMISSION_NAME, pad, y); y += 13;
  doc.text('Artículo 16: 1 crédito = 16 horas', pad, y);
  y = Math.max(y, 22 + logoSize) + 18;

  // ── Datos del agremiado (recuadro) ──
  const boxH = 74;
  doc.setFillColor(...SOFT); doc.setDrawColor(213, 213, 227); doc.setLineWidth(0.6);
  doc.roundedRect(pad, y, usableW, boxH, 6, 6, 'FD');
  const colL = pad + 14, colR = pad + usableW * 0.62;
  doc.setTextColor(...MUTED); doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
  doc.text('DATOS DEL AGREMIADO', colL, y + 17);
  doc.text('TOTAL ACUMULADO', colR, y + 17);
  doc.setTextColor(20, 20, 30); doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
  doc.text(doc.splitTextToSize(String(nombre), colR - colL - 16)[0], colL, y + 35);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(`Colegiado No. ${colegiado}  ·  Activo: ${activo}`, colL, y + 51);
  doc.text(`Fecha de emisión: ${fechaDMA(emision)}`, colL, y + 65);
  doc.setTextColor(...GREEN); doc.setFont('helvetica', 'bold'); doc.setFontSize(22);
  doc.text(fmt(totalCred), colR, y + 42);
  const totW = doc.getTextWidth(fmt(totalCred));
  doc.setFontSize(10); doc.text('créditos', colR + totW + 6, y + 42);
  doc.setTextColor(...MUTED); doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(`${fmtH(totalHoras)} horas · ${sorted.length} actividad${sorted.length === 1 ? '' : 'es'}`, colR, y + 60);
  y += boxH + 18;

  // ── Tabla de actividades ──
  const body = sorted.map((r, i) => [
    String(i + 1),
    fechaDMA(r.fecha),
    String(r.actividad || '—').trim(),
    String(r.institucion || '—').trim(),
    fmtH(r.horas),
    fmt(r.creditos),
  ]);
  doc.autoTable({
    startY: y,
    margin: { left: pad, right: pad, top: 48, bottom: footerH + 14 },
    head: [['#', 'Fecha', 'Actividad', 'Institución', 'Horas', 'Créditos']],
    body,
    foot: [[{ content: `Total${titleSuffix}`, colSpan: 4, styles: { halign: 'right' } }, fmtH(totalHoras), fmt(totalCred)]],
    showFoot: 'lastPage',
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: { top: 5, bottom: 5, left: 6, right: 6 }, textColor: [36, 36, 58], lineColor: [221, 221, 232], lineWidth: 0.5, valign: 'middle', overflow: 'linebreak' },
    headStyles: { fillColor: INST, textColor: 255, fontStyle: 'bold', fontSize: 9 },
    footStyles: { fillColor: SOFT, textColor: INST, fontStyle: 'bold', fontSize: 10 },
    alternateRowStyles: { fillColor: [249, 249, 252] },
    columnStyles: {
      0: { cellWidth: 24, halign: 'center', textColor: MUTED },
      1: { cellWidth: 62, halign: 'center' },
      2: { cellWidth: 'auto' },
      3: { cellWidth: 136 },
      4: { cellWidth: 42, halign: 'right' },
      5: { cellWidth: 52, halign: 'right' },
    },
    didParseCell: data => { if ((data.section === 'head' || data.section === 'foot') && data.column.index >= 4) data.cell.styles.halign = 'right'; if (data.section === 'head' && data.column.index <= 1) data.cell.styles.halign = 'center'; },
  });
  y = doc.lastAutoTable.finalY + 16;

  // ── Firma / sello del coordinador: después de la tabla, sin encimarse ──
  const sigBlockH = 140;
  if (y + sigBlockH > pageH - footerH - 10) { doc.addPage(); y = 60; }
  try {
    const signData = await ensureCertSignData();
    await drawSignatureBlock(doc, signData, Math.max(y, pageH - footerH - sigBlockH - 10));
  } catch (e) { console.warn('No se pudo agregar bloque de firma:', e); }

  // ── Pie de página en todas las páginas ──
  const pages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(213, 213, 227); doc.setLineWidth(0.5);
    doc.line(pad, pageH - footerH, pageW - pad, pageH - footerH);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...MUTED);
    doc.text('Este documento se actualiza cada vez que se registra una nueva actividad.', pad, pageH - footerH + 14);
    doc.text(`Colegiado ${colegiado} · Emitido ${fechaDMA(emision)} · Página ${p} de ${pages}`, pageW - pad, pageH - footerH + 14, { align: 'right' });
  }
  doc.setTextColor(0);

  const yearTag = yearFilter ? `_${yearFilter}` : '';
  const filename = `Registro_Unificado_Creditos${yearTag}_${String(colegiado).replace(/[^0-9A-Za-z_-]/g,'') || 'CPG'}_${emision}.pdf`;
  const blob = doc.output('blob');
  return { doc, blob, filename };
}

async function actualizarConsolidadoEnStorage(userId, rows) {
  const sb = getSupabaseClient(); if (!sb) throw new Error('Supabase no disponible');
  if (!userId) throw new Error('userId requerido');
  if (!rows?.length) return;
  const { blob } = await generarConsolidadoPDF(rows);
  const path = `consolidados/${userId}/registro_unificado_creditos.pdf`;
  const { error: upErr } = await sb.storage.from('comprobantes').upload(path, blob, { contentType: 'application/pdf', upsert: true });
  if (upErr) throw upErr;
  __CONSOLIDADO_PATH = path;
}

/* QR helpers */
function getBase64FromCanvas(canvas) { try { return canvas.toDataURL('image/png'); } catch { return null; } }
function getBase64Image(img) {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width; canvas.height = img.naturalHeight || img.height;
  canvas.getContext('2d').drawImage(img, 0, 0);
  return canvas.toDataURL('image/png');
}
async function getQrDataUrl(text, size = 96) {
  if (typeof QRCode === 'undefined') { console.warn('QRCode.js no disponible.'); return null; }
  return new Promise(resolve => {
    const tmp = document.createElement('div');
    new QRCode(tmp, { text, width: size, height: size, correctLevel: QRCode.CorrectLevel.M });
    const img = tmp.querySelector('img');
    const canvas = tmp.querySelector('canvas');
    if (canvas) return resolve(getBase64FromCanvas(canvas));
    if (img) {
      if (img.complete) { try { return resolve(getBase64Image(img)); } catch { return resolve(null); } }
      img.onload = () => { try { resolve(getBase64Image(img)); } catch { resolve(null); } };
      img.onerror = () => resolve(null);
      return;
    }
    resolve(null);
  });
}

/* =======================================================
   Setup de perfil (primera vez)
======================================================= */
document.getElementById('setupVerificarBtn')?.addEventListener('click', async () => {
  const numero = (document.getElementById('setupColegiadoNum')?.value || '').trim();
  if (!numero || !/^\d+$/.test(numero)) { showToast('Ingresa un número de colegiado válido (solo números).', 'warn'); return; }
  const btn = document.getElementById('setupVerificarBtn');
  const infoDiv = document.getElementById('setupColegiadoInfo');
  const personalFields = document.getElementById('setupPersonalFields');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="verifying-spinner"></span>Verificando…'; }
  if (infoDiv) { infoDiv.style.display = 'block'; infoDiv.className = 'colegiado-info'; infoDiv.innerHTML = '<span class="verifying-spinner"></span> Consultando en la base del Colegio de Psicólogos…'; }
  __SETUP_VERIFIED_DATA = null;
  try {
    const res = await fetch(window.SB_URL + '/functions/v1/consultar-colegiado', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: numero })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      if (infoDiv) { infoDiv.className = 'colegiado-info status-error'; infoDiv.innerHTML = `<strong>⚠️ ${sanitize(data.error || 'No se pudo verificar')}</strong><br><span class="muted">Verifica que el número sea correcto.</span>`; }
      if (personalFields) personalFields.style.display = 'none';
      return;
    }
    const estatus = (data.estatus || '').toUpperCase();
    const isActivo = estatus === 'ACTIVO';
    __SETUP_VERIFIED_DATA = { numero, nombre: data.nombre || '', activo: isActivo, link_proof: data.link_proof || null };
    if (infoDiv) {
      infoDiv.className = `colegiado-info ${isActivo ? 'status-activo' : 'status-inactivo'}`;
      infoDiv.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
          <strong>Colegiado No. ${sanitize(numero)}</strong>
          <span class="status-badge ${isActivo ? 'activo' : 'inactivo'}">${estatus}</span>
        </div>
        ${data.nombre ? `<div class="info-row"><span class="info-label">Nombre:</span><span class="info-value">${sanitize(data.nombre)}</span></div>` : ''}
        ${!isActivo ? '<p style="margin:10px 0 0;color:var(--err);font-size:13px">⚠️ Tu estatus aparece como INACTIVO. Puedes continuar, pero verifica con el CPG.</p>' : ''}`;
    }
    const setupNombre = document.getElementById('setupNombre');
    if (setupNombre && data.nombre) setupNombre.value = data.nombre;
    if (personalFields) personalFields.style.display = '';
  } catch (e) {
    if (infoDiv) { infoDiv.className = 'colegiado-info status-error'; infoDiv.innerHTML = '<strong>⚠️ Error de conexión.</strong> Intenta de nuevo.'; }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Verificar'; }
  }
});

document.getElementById('setupGuardarBtn')?.addEventListener('click', async () => {
  if (!__SETUP_VERIFIED_DATA) { showToast('Primero verifica tu número de colegiado.', 'warn'); return; }
  const nombre = (document.getElementById('setupNombre')?.value || '').trim();
  const telefono = (document.getElementById('setupTelefono')?.value || '').trim();
  if (!nombre) { showToast('Ingresa tu nombre completo.', 'warn'); return; }
  if (!telefono || !phoneValidGT(telefono)) { showToast('Ingresa un teléfono válido (+502 ########).', 'warn'); return; }

  const stateEl = document.getElementById('setupState');
  const btn = document.getElementById('setupGuardarBtn');
  if (stateEl) stateEl.textContent = 'Guardando…';
  if (btn) btn.disabled = true;

  const user = __CACHED_SESSION?.user;
  if (!user) { showToast('Sesión expirada. Recarga la página.', 'error'); if (btn) btn.disabled = false; return; }

  if(!__SETUP_VERIFIED_DATA.link_proof){if(stateEl)stateEl.textContent='La verificación venció. Verifica nuevamente tu número.';if(btn)btn.disabled=false;return;}
  const sb=getSupabaseClient(),{data:{session}}=await sb.auth.getSession();
  const linkRes=await fetch(window.SB_URL+'/functions/v1/consultar-colegiado',{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${session?.access_token||''}`},body:JSON.stringify({action:'link',proof:__SETUP_VERIFIED_DATA.link_proof})});
  let linkData={};try{linkData=await linkRes.json();}catch{}
  if(!linkRes.ok){if(stateEl)stateEl.textContent=(linkData.error||'No se pudo confirmar tu identidad.');if(btn)btn.disabled=false;return;}
  const error = await saveUserProfile(user.id, { nombre, telefono });

  if (error) {
    if (stateEl) stateEl.textContent = 'Error: ' + sbErrMsg(error);
    if (btn) btn.disabled = false;
    return;
  }

  showToast('¡Perfil guardado! Bienvenido al sistema.', 'info');
  applyProfileToUI(__USER_PROFILE);
  showMainDashboardUI();
  await loadAndRender();
  loadAulaVirtualCerts();
});

// Permitir Enter en el input de colegiado de setup
document.getElementById('setupColegiadoNum')?.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); document.getElementById('setupVerificarBtn')?.click(); }
});

/* =======================================================
   Carga inicial
======================================================= */
(async function initAuthButton() {
  const sb = getSupabaseClient();
  if (!sb) { updateAuthButton(false); return; }
  const currentUser = await getCurrentUser();
  updateAuthButton(!!currentUser);
  // Cargar config en segundo plano (sin bloquear)
  loadConfig().catch(e => console.warn('Config load error:', e));
})();

/* =======================================================
   Aula Virtual CPG — importar certificados
======================================================= */
function getAulaVirtualClient() {
  if (!getAulaVirtualClient._client) {
    const sdk = window.supabase;
    if (!sdk?.createClient || !window.SB_URL || !window.SB_KEY) return null;
    getAulaVirtualClient._client = sdk.createClient(window.SB_URL, window.SB_KEY, {
      db: { schema: 'aulacaeduc' },
    });
  }
  return getAulaVirtualClient._client;
}

let __AV_CERTS = [];
let __AV_IMPORTED_HASHES = new Set();

// Collapsible toggle Aula Virtual
(function setupAvToggle() {
  const header = document.querySelector('#aulavirtualSection h2');
  const body = document.getElementById('avBody');
  const chevron = document.getElementById('avChevron');
  if (!header || !body) return;
  header.addEventListener('click', () => {
    const open = body.style.display !== 'none';
    body.style.display = open ? 'none' : '';
    if (chevron) chevron.style.transform = open ? '' : 'rotate(90deg)';
  });
})();

document.getElementById('avRefreshBtn')?.addEventListener('click', loadAulaVirtualCerts);

async function loadAulaVirtualCerts() {
  const sb = getSupabaseClient(); if (!sb) return;
  const user = __CACHED_SESSION?.user; if (!user) return;
  const avStatus = document.getElementById('avStatus');
  const avResults = document.getElementById('avResults');
  const colegiadoNum = __USER_PROFILE?.colegiado_numero || '';
  if (!colegiadoNum) { if (avStatus) avStatus.textContent = 'Sin número de colegiado vinculado.'; return; }
  if (avStatus) avStatus.textContent = 'Buscando…';
  const avSb = getAulaVirtualClient(); if (!avSb) { if (avStatus) avStatus.textContent = 'Error de conexión.'; return; }
  const { data: certs, error } = await avSb
    .from('cpg_certificates')
    .select('certificate_code, video_title, video_duration, issued_at, recipient_name, verify_url')
    .eq('collegiate_number', colegiadoNum)
    .order('issued_at', { ascending: false });
  if (error) { if (avStatus) avStatus.textContent = 'Error: ' + error.message; return; }
  // Los certificados se suman solos: la base de datos los registra al emitirse en el aula
  // y aquí se completan los que falten (p. ej. emitidos antes de crear el perfil).
  // Los que el usuario retiró no se vuelven a agregar.
  if ((certs || []).length) {
    const { data: agregados, error: syncErr } = await sb.rpc('creditos_sincronizar_aula');
    if (syncErr) console.warn('[aula] sincronización:', syncErr.message);
    else if (agregados > 0) {
      showToast(agregados === 1
        ? 'Se agregó 1 certificado del Aula Virtual a tu registro.'
        : `Se agregaron ${agregados} certificados del Aula Virtual a tu registro.`, 'info');
      await loadAndRender();
    }
  }
  await refreshAvEstado(certs || [], colegiadoNum, user.id);
  if (avResults) avResults.style.display = __AV_CERTS.length ? '' : 'none';
  if (avStatus) avStatus.textContent = __AV_CERTS.length
    ? `${__AV_CERTS.length} certificado(s) — Colegiado ${colegiadoNum}`
    : `Sin certificados en el Aula Virtual para el colegiado ${colegiadoNum}.`;
}

// Estado de cada certificado en el registro: hash → { id, retirado }
let __AV_ESTADO = new Map();
async function refreshAvEstado(certs, colegiadoNum, userId) {
  const sb = getSupabaseClient(); if (!sb) return;
  const codes = (certs || []).map(c => c.certificate_code).filter(Boolean);
  const estado = new Map();
  if (codes.length) {
    // Por colegiado_numero (cubre cuentas auth duplicadas); incluye los retirados.
    let q = sb.from('registros').select('id, hash, deleted_at, review_status').in('hash', codes);
    q = colegiadoNum ? q.eq('colegiado_numero', colegiadoNum) : q.eq('usuario_id', userId);
    const { data } = await q;
    (data || []).forEach(r => {
      if (!r.hash) return;
      const prev = estado.get(r.hash);
      // Si hubiera más de una fila, manda la activa.
      if (!prev || (prev.retirado && !r.deleted_at)) estado.set(r.hash, { id: r.id, retirado: !!r.deleted_at, solicitud:null });
    });
    const registroIds=[...estado.values()].map(v=>v.id).filter(Boolean);
    if(registroIds.length){const {data:sols}=await sb.from('creditos_exclusion_solicitudes').select('registro_id,estado').in('registro_id',registroIds).order('solicitado_en',{ascending:false});for(const s of sols||[]){const entry=[...estado.values()].find(v=>v.id===s.registro_id);if(entry&&!entry.solicitud)entry.solicitud=s.estado;}}
  }
  __AV_CERTS = certs || [];
  __AV_ESTADO = estado;
  __AV_IMPORTED_HASHES = new Set([...estado.entries()].filter(([, v]) => !v.retirado).map(([k]) => k));
  renderAvCerts();
  const retirados = [...estado.values()].filter(v => v.retirado).length;
  const countBadge = document.getElementById('avCountBadge');
  if (countBadge) countBadge.textContent = retirados > 0 ? ` (${retirados} retirado${retirados === 1 ? '' : 's'})` : '';
}

function renderAvCerts() {
  const tbody = document.getElementById('avCertsBody');
  if (!tbody) return;
  tbody.innerHTML = '';
  __AV_CERTS.forEach(cert => {
    const horas = Number(cert.video_duration) || '—';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td title="${sanitize(cert.video_title)}">${sanitize(cert.video_title.slice(0, 40))}${cert.video_title.length > 40 ? '…' : ''}</td>
      <td>${cert.issued_at ? cert.issued_at.slice(0, 10) : '—'}</td>
      <td>${horas !== '—' ? horas + ' h' : '—'}</td>
      <td>${(() => {
        const est = __AV_ESTADO.get(cert.certificate_code);
        const code = sanitize(cert.certificate_code);
        if (est && est.solicitud==='pending') return `<span class="status-pill pending">Exclusión en revisión</span>`;
        if (est && est.solicitud==='approved') return `<span class="status-pill rejected">Excluido</span>`;
        if (est && !est.retirado) return `<span class="muted" style="font-size:13px;display:block;margin-bottom:4px">✓ En tu registro</span>`
          + `<button class="btn warn" data-cert="${code}" data-av-accion="retirar" type="button" style="padding:4px 10px;font-size:13px">Solicitar exclusión</button>`;
        if (est && est.retirado) return `<span class="muted" style="font-size:13px;display:block;margin-bottom:4px">Retirado · requiere restitución autorizada</span>`;
        return `<button class="btn" data-cert="${code}" data-av-accion="restaurar" type="button" style="padding:4px 10px;font-size:13px">Agregar</button>`;
      })()}</td>`;
    tbody.appendChild(tr);
  });
}

document.getElementById('avCertsBody')?.addEventListener('click', async e => {
  const btn = e.target.closest('[data-av-accion]');
  if (!btn) return;
  const certCode = btn.dataset.cert;
  const accion = btn.dataset.avAccion;
  const est = __AV_ESTADO.get(certCode);
  const cert = __AV_CERTS.find(c => c.certificate_code === certCode);
  const sb = getSupabaseClient();
  if (!sb || !cert) return;
  if (accion === 'retirar') {
    if (!est || est.retirado) return;
    const reason=prompt(`¿Por qué solicitas excluir “${cert.video_title}” de tus créditos?`,'');
    if (reason===null)return;
    if (!reason.trim()) { showToast('Escribe un motivo para la solicitud.','warn'); return; }
    btn.disabled = true; btn.textContent = 'Enviando…';
    const { error } = await sb.rpc('creditos_request_exclusion',{p_registro_id:est.id,p_reason:reason.trim()});
    if (error) { showToast('No se pudo enviar: ' + sbErrMsg(error), 'error'); renderAvCerts(); return; }
    showToast('Solicitud de exclusión enviada para revisión administrativa.', 'info');
  } else if (accion === 'restaurar') {
    btn.disabled = true; btn.textContent = 'Agregando…';
    if (est?.id) {
      showToast('La restitución requiere resolución administrativa.','warn'); renderAvCerts(); return;
    } else {
      await importAvCert(certCode);
      return;
    }
    showToast('Certificado agregado de nuevo a tu registro.', 'info');
  } else return;
  await loadAndRender();
  await refreshAvEstado(__AV_CERTS, __USER_PROFILE?.colegiado_numero || '', __CACHED_SESSION?.user?.id);
});

// Modal mínimo para pedir SOLO los campos faltantes del perfil (primera importación)
function promptMissingProfileFields({ needNombre, needTelefono, currentNombre }) {
  return new Promise(resolve => {
    const modal = document.getElementById('quickProfileModal');
    if (!modal) { resolve(null); return; }
    const nombreWrap = document.getElementById('quickProfileNombreWrap');
    const telWrap = document.getElementById('quickProfileTelefonoWrap');
    const nombreEl = document.getElementById('quickProfileNombre');
    const telEl = document.getElementById('quickProfileTelefono');
    const saveBtn = document.getElementById('quickProfileSaveBtn');
    const closeBtn = document.getElementById('closeQuickProfile');
    const state = document.getElementById('quickProfileState');
    if (state) state.textContent = '';
    if (nombreWrap) nombreWrap.style.display = needNombre ? '' : 'none';
    if (telWrap) telWrap.style.display = needTelefono ? '' : 'none';
    if (nombreEl) nombreEl.value = currentNombre || '';
    if (telEl) telEl.value = '';
    openModal(modal);
    setTimeout(() => { (needNombre ? nombreEl : telEl)?.focus(); }, 50);

    let done = false;
    const finish = (result) => {
      if (done) return; done = true;
      saveBtn.removeEventListener('click', onSave);
      closeBtn.removeEventListener('click', onCancel);
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      closeModal(modal);
      resolve(result);
    };
    const onSave = () => {
      const nombre = (nombreEl?.value || '').trim();
      const telefono = (telEl?.value || '').trim();
      if (needNombre && !nombre) { if (state) state.textContent = 'Ingresa tu nombre completo.'; return; }
      if (needTelefono) {
        if (!telefono) { if (state) state.textContent = 'Ingresa tu número de celular.'; return; }
        if (typeof phoneValidGT === 'function' && !phoneValidGT(telefono)) {
          if (state) state.textContent = 'Número inválido. Ingresa 8 dígitos.'; return;
        }
      }
      finish({ nombre, telefono });
    };
    const onCancel = () => finish(null);
    const onBackdrop = (e) => { if (e.target === modal) finish(null); };
    const onKey = (e) => {
      if (e.key === 'Escape') finish(null);
      else if (e.key === 'Enter') onSave();
    };
    saveBtn.addEventListener('click', onSave);
    closeBtn.addEventListener('click', onCancel);
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
  });
}

async function importAvCert() {
  showToast('CAEDUC revisa los certificados que aún no cuentan con evidencia suficiente.', 'info');
  await loadAulaVirtualCerts();
}

function bindAttestation(formId, rpc, makePayload, success) {
  document.getElementById(formId)?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    const sb = getSupabaseClient();
    if (!sb) { status.textContent = 'No se pudo conectar al servicio.'; return; }
    button.disabled = true;
    status.textContent = 'Guardando…';
    try {
      const { error } = await sb.rpc(rpc, makePayload(new FormData(form)));
      status.textContent = error ? 'No se pudo guardar. Comprueba los datos y tu acceso.' : success;
      if (!error) form.reset();
    } catch {
      status.textContent = 'No se pudo conectar al servicio.';
    } finally {
      button.disabled = false;
    }
  });
}

bindAttestation('identityAttestation', 'creditos_vincular_identidad', (fields) => ({
  p_email: fields.get('email'), p_numero: fields.get('numero'), p_nombre: fields.get('nombre'),
  p_activo: fields.get('activo') === 'true', p_evidencia: fields.get('evidencia'),
}), 'Identidad vinculada y registrada en auditoría.');

bindAttestation('aulaAttestation', 'creditos_aula_resolver', (fields) => ({
  p_code: fields.get('code'), p_date: fields.get('date'), p_hours: Number(fields.get('hours')),
  p_evidence: fields.get('evidence'),
}), 'Actividad acreditada con respaldo institucional.');


document.getElementById('toolsToggle')?.addEventListener('click', event => {
  const button = event.currentTarget;
  button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
});
