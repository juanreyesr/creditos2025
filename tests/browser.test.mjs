import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

let server, browser, origin;
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', png: 'image/png' };

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!/^\/(?:[\w.-]+|assets\/[\w.-]+)$/.test(url.pathname)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const file = await readFile(new URL(`..${url.pathname}`, import.meta.url));
      res.writeHead(200, { 'content-type': types[url.pathname.split('.').at(-1)] || 'application/octet-stream' }).end(file);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function pageForAuth(viewport = { width: 390, height: 844 }, signedIn = false) {
  const page = await browser.newPage({ viewport });
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(origin + '/')) return route.continue();
    if (url.includes('supabase.min.js')) {
      return route.fulfill({ contentType: 'text/javascript', body: `
        const fixtureSession = ${signedIn} ? {access_token:'synthetic',user:{id:'11111111-1111-4111-8111-111111111111',email:'uno@example.test'}} : null;
        const fixtureProfile = {nombre:'Uno Ficticio',telefono:'55551111',colegiado_numero:'999991',colegiado_activo:true,identity_verified_at:'2025-01-01',identity_number:'999991'};
        function dummyQuery(table) {
          const query = {then: resolve => Promise.resolve({data:[]}).then(resolve), maybeSingle: async () => ({data:table==='perfiles' ? fixtureProfile : null})};
          for (const fn of ['select','eq','ilike','is','in','order','range','limit','gte','lte']) query[fn] = () => query;
          return query;
        }
        window.supabase = { createClient: () => ({
        from: dummyQuery,
        rpc: async (name, args) => ({data: name === 'verificar_constancia_anual' && args.p_token === '11111111-1111-4111-8111-111111111111' ? [{numero:'CPG-CA-2025-000001',anio_academico:2025,periodo_inicio:'2025-01-01',periodo_fin:'2025-12-31',emitida:'2026-01-05',vence:'2026-04-05',horas:16,creditos:1,estado:'Vencida'}] : []}),
        auth: {
        setSession: async ({access_token}) => access_token === 'synthetic' ? {data: {session: {user: {id:'synthetic'}}}} : {error: {message: 'expired'}},
        exchangeCodeForSession: async (code) => code === 'oauth-ok' ? {data: {session:{user:{id:'synthetic'}}}} : {error:{message:'expired'}},
        updateUser: async () => ({data:{}}),
        getSession: async () => ({data:{session:fixtureSession}}),
        onAuthStateChange: () => ({data:{subscription:{unsubscribe(){}}}}),
      }}) };` });
    }
    return route.abort();
  });
  return page;
}

test('un enlace vencido no muestra el formulario ni conserva el token en la URL', async () => {
  const page = await pageForAuth();
  try {
    await page.goto(`${origin}/auth-callback.html#error=access_denied&error_code=otp_expired&type=recovery`);
    assert.match(await page.locator('#callback-state').innerText(), /venció/);
    assert.equal(await page.locator('#view-reset').isVisible(), false);
    assert.equal(new URL(page.url()).hash, '');
  } finally { await page.close(); }
});

test('recuperación válida y autenticación OAuth procesan la sesión y regresan al inicio', async () => {
  const page = await pageForAuth();
  try {
    await page.goto(`${origin}/auth-callback.html#type=recovery&access_token=synthetic&refresh_token=synthetic`);
    await page.locator('#newPass').fill('synthetic-password');
    await page.locator('#doUpdate').click();
    await page.waitForURL('**/index.html');
    await page.goto(`${origin}/auth-callback.html?code=oauth-ok`);
    await page.waitForURL('**/index.html');
  } finally { await page.close(); }
});

test('la página de entrada muestra acceso en pantallas de móvil, tableta y escritorio', async () => {
  for (const width of [390, 768, 1440]) {
    const page = await pageForAuth({ width, height: 900 });
    try {
      await page.goto(`${origin}/index.html`);
      await page.locator('#entryAccept').click({ timeout: 5000 });
      await page.locator('#authBtn').waitFor({ state: 'visible', timeout: 5000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      assert.equal(overflow, false, `desbordamiento horizontal a ${width}px`);
    } finally { await page.close(); }
  }
});

async function assertTextContrast(page, selectors) {
  const checks = await page.evaluate((targets) => {
    const rgba = (color) => color.match(/[\d.]+/g).map(Number);
    const luminance = (components) => components.slice(0, 3).reduce((sum, value, index) => {
      const srgb = value / 255;
      const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
      return sum + linear * [0.2126, 0.7152, 0.0722][index];
    }, 0);
    return targets.flatMap((selector) => Array.from(document.querySelectorAll(selector), (element) => {
      let current = element;
      let effectiveBackground;
      while (current && !effectiveBackground) {
        const style = getComputedStyle(current);
        if (style.backgroundImage !== 'none') throw new Error(`Fondo no uniforme para ${selector}`);
        const channels = rgba(style.backgroundColor);
        if ((channels[3] ?? 1) === 1) effectiveBackground = channels;
        current = current.parentElement;
      }
      const text = getComputedStyle(element).color;
      if ((rgba(text)[3] ?? 1) !== 1) throw new Error(`Texto con transparencia para ${selector}`);
      const values = [luminance(rgba(text)), luminance(effectiveBackground)].sort((a, b) => b - a);
      return { selector, ratio: (values[0] + 0.05) / (values[1] + 0.05), text };
    }));
  }, selectors);
  assert.equal(checks.length >= selectors.length, true, 'cada selector debe tener un elemento');
  for (const { selector, ratio } of checks) assert.ok(ratio >= 4.5, `${selector}: ${ratio.toFixed(2)}:1, se esperaba ≥ 4.5:1`);
}

test('lectura AA en bienvenida, navegación y formulario de acceso', async () => {
  for (const width of [390, 1440]) {
    const page = await pageForAuth({ width, height: 900 });
    try {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.goto(`${origin}/index.html`);
      await page.locator('#entryAccept').waitFor();
      await assertTextContrast(page, ['#entryTitle', '.entry-subtitle', '.entry-info p', '#entryAccept']);
      if (process.env.CREDITOS_SCREENSHOT_DIR) {
        await page.screenshot({ path: `${process.env.CREDITOS_SCREENSHOT_DIR}/bienvenida-${width}.png`, animations: 'disabled' });
      }
      await page.locator('#entryAccept').click();
      await page.locator('#loginRequiredBtn').waitFor();
      await assertTextContrast(page, ['.brand h1', '#guiaBtn', '#reglamentoBtn', 'a[href="./verificar.html"]', '#authBtn', '#accessTitle', '.login-required-content p', '#loginRequiredBtn', '#signupRequiredBtn']);
      if (process.env.CREDITOS_SCREENSHOT_DIR) {
        await page.screenshot({ path: `${process.env.CREDITOS_SCREENSHOT_DIR}/acceso-${width}.png`, animations: 'disabled' });
      }
      await page.locator('#guiaBtn').hover();
      await assertTextContrast(page, ['#guiaBtn']);
      await page.locator('#loginRequiredBtn').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('#signupRequiredBtn').evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
      await page.locator('#loginRequiredBtn').click();
      await page.locator('#authColegiadoNum').waitFor();
      await assertTextContrast(page, ['#authModalTitle', '#authStep1 > p', '#authColegiadoNum', '#authVerificarBtn']);
    } finally { await page.close(); }
  }
});

test('el enlace QR anual presenta el año certificado y distingue una constancia desconocida', async () => {
  const page = await pageForAuth();
  try {
    await page.goto(`${origin}/verificar.html?id=11111111-1111-4111-8111-111111111111`);
    await page.getByText('CPG-CA-2025-000001', { exact: true }).waitFor();
    assert.match(await page.locator('#result').innerText(), /Año académico certificado\s+2025/);
    assert.match(await page.locator('#result').innerText(), /Vencida/);
    await page.goto(`${origin}/verificar.html?id=22222222-2222-4222-8222-222222222222`);
    await page.getByText(/No se encontró/).waitFor();
  } finally { await page.close(); }
});

test('el asistente valida cada etapa y muestra la fecha académica en la revisión', async () => {
  const page = await pageForAuth({ width: 390, height: 844 }, true);
  try {
    await page.goto(`${origin}/index.html`);
    await page.locator('#entryAccept').click();
    await page.locator('#memberHome [data-target="formSection"]').click();
    const next = page.locator('.wizard-next');
    await next.click();
    assert.equal(await page.locator('#tipo').isVisible(), true);
    await page.locator('#actividad').fill('Actividad sintética');
    await page.locator('#tipo').selectOption('Teórica');
    await next.click();
    await page.locator('#institucion').fill('Entidad ficticia');
    await page.locator('#fecha').fill('2025-12-31');
    await page.locator('#horas').fill('16');
    await next.click();
    await next.click();
    assert.equal(await page.locator('#activityReviewSummary').isVisible(), false);
    await page.locator('#archivo').setInputFiles(new URL('../assets/cpg-identidad-oficial.png', import.meta.url).pathname);
    await next.click();
    const review = await page.locator('#activityReviewSummary').innerText();
    assert.match(review, /Actividad sintética/);
    assert.match(review, /2025-12-31/);
  } finally { await page.close(); }
});

test('la navegación del colegiado cabe en móvil y conserva las herramientas secundarias', async () => {
  const page = await pageForAuth({ width: 320, height: 750 }, true);
  try {
    await page.goto(`${origin}/index.html`);
    await page.locator('#entryAccept').click();
    const menu = page.locator('#memberNav');
    await menu.waitFor({ state: 'visible' });
    for (const width of [320, 390, 549, 768]) {
      await page.setViewportSize({ width, height: 750 });
      for (const id of ['aulaVirtualNavBtn', 'reglamentoBtn']) {
        const bounds = await page.locator('#' + id).boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.height >= 44);
      }
      const buttons = menu.locator('button');
      assert.deepEqual(await buttons.allTextContents(), ['Inicio', 'Mis créditos', 'Mis constancias', 'Nueva solicitud', 'Mis solicitudes']);
      for (const button of await buttons.all()) {
        const bounds = await button.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.height >= 44);
      }
    }
    await page.locator('#toolsToggle').click();
    assert.ok(await page.locator('#guiaBtn').isVisible());
    await page.locator('#toolsToggle').click();
    assert.equal(await page.locator('#guiaBtn').isVisible(), false);
    await menu.getByText('Mis constancias').click();
    assert.ok(await page.locator('#certificatesSection').isVisible());
  } finally { await page.close(); }
});
