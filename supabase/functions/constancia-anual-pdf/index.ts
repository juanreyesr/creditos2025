// Produces the annual certificate server-side so official seal/signature files
// never need public URLs or become direct browser downloads.
// Supabase provides the project URL and keys. Certificate settings default to
// the verified CAEDUC bucket and origin only in the production project.
import { createClient } from 'npm:@supabase/supabase-js@2.49.1';
import { PDFDocument, StandardFonts, rgb, type PDFImage } from 'npm:pdf-lib@1.17.1';
import QRCode from 'npm:qrcode@1.5.4';

// Fechas oficiales en formato día/mes/año.
const fechaDMA = (value: unknown) => {
  const m = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(value ?? '');
};

const productionProject = 'ilyospunwucdojrnfgti.supabase.co';
const productionSettings = {
  CERTIFICATE_ASSETS_BUCKET: 'official-certificate-assets',
  CERTIFICATE_LOGO_PATH: 'logo-cpg.png',
  CERTIFICATE_SEAL_PATH: 'sello-caeduc.png',
  CERTIFICATE_SIGNATURE_PATH: 'firma-coordinador.png',
  CERTIFICATE_PUBLIC_BASE_URL: 'https://caeducgt.org',
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

async function getRequiredAsset(admin: any, bucket: string, path: string) {
  if (!path) throw new Error('Official certificate asset path is not configured');
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error || !data) throw new Error(`Unable to load configured official asset: ${path}`);
  const bytes = new Uint8Array(await data.arrayBuffer());
  const ext = path.split('.').pop()?.toLowerCase();
  if (ext === 'png') return { bytes, format: 'png' as const };
  if (ext === 'jpg' || ext === 'jpeg') return { bytes, format: 'jpg' as const };
  throw new Error(`Unsupported official asset format: ${path}`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const bearer = req.headers.get('Authorization') || '';
    if (!bearer.startsWith('Bearer ')) return json(401, { error: 'Authentication required' });
    const token = bearer.slice('Bearer '.length);
    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: bearer } }, auth: { persistSession: false } });
    const { data: authData, error: authError } = await userClient.auth.getUser(token);
    if (authError || !authData.user) return json(401, { error: 'Authentication required' });

    const body = await req.json().catch(() => ({}));
    const certificateId = String(body?.id || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(certificateId)) {
      return json(400, { error: 'Invalid certificate identifier' });
    }
    const { data: certificates, error: listError } = await userClient.rpc('creditos_constancias_anuales_mias');
    if (listError) return json(403, { error: 'Unable to authorize this certificate' });
    const cert = (certificates || []).find((row: Record<string, unknown>) => row.id === certificateId);
    if (!cert) return json(404, { error: 'Certificate not found' });
    if (cert.estado === 'Revocada') return json(410, { error: 'Revoked certificate cannot be downloaded' });

    const usesProductionDefaults = new URL(url).host === productionProject;
    const setting = (name: keyof typeof productionSettings) =>
      Deno.env.get(name)?.trim() || (usesProductionDefaults ? productionSettings[name] : '');
    const bucket = setting('CERTIFICATE_ASSETS_BUCKET');
    const logoPath = setting('CERTIFICATE_LOGO_PATH');
    const sealPath = setting('CERTIFICATE_SEAL_PATH');
    const signaturePath = setting('CERTIFICATE_SIGNATURE_PATH');
    const publicBase = setting('CERTIFICATE_PUBLIC_BASE_URL').replace(/\/$/, '');
    if (!bucket || !logoPath || !sealPath || !signaturePath || !publicBase) {
      return json(503, { error: 'La emisión del PDF oficial requiere cargar el logotipo, sello y firma autorizados en el almacenamiento privado.' });
    }
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const [logoAsset, sealAsset, signatureAsset] = await Promise.all([
      getRequiredAsset(admin, bucket, logoPath),
      getRequiredAsset(admin, bucket, sealPath),
      getRequiredAsset(admin, bucket, signaturePath),
    ]);

    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595.28, 841.89]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const navy = rgb(41 / 255, 41 / 255, 95 / 255);
    const blue = rgb(20 / 255, 120 / 255, 190 / 255);
    const pink = rgb(222 / 255, 40 / 255, 133 / 255);
    const gold = rgb(180 / 255, 150 / 255, 75 / 255);
    const text = (value: unknown) => String(value ?? '');
    const put = (value: string, x: number, y: number, size = 11, f = font, color = rgb(0.15, 0.15, 0.15)) => page.drawText(value, { x, y, size, font: f, color });
    const wrap = (value: string, f: typeof font, size: number, width: number) => {
      const lines: string[] = [];
      let line = '';
      for (const word of value.trim().split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (line && f.widthOfTextAtSize(next, size) > width) { lines.push(line); line = word; }
        else line = next;
      }
      if (line) lines.push(line);
      return lines;
    };
    const drawFit = (asset: PDFImage, x: number, y: number, maxWidth: number, maxHeight: number) => {
      const dimensions = asset.scaleToFit(maxWidth, maxHeight);
      page.drawImage(asset, { x: x + (maxWidth - dimensions.width) / 2, y: y + (maxHeight - dimensions.height) / 2, ...dimensions });
    };
    page.drawRectangle({ x: 28, y: 28, width: 539, height: 786, borderColor: navy, borderWidth: 1.2 });
    const image = (asset: { bytes: Uint8Array; format: 'png' | 'jpg' }) => asset.format === 'png' ? pdf.embedPng(asset.bytes) : pdf.embedJpg(asset.bytes);
    const [logo, seal, signature] = await Promise.all([image(logoAsset), image(sealAsset), image(signatureAsset)]);
    drawFit(logo, 54, 745, 108, 40);
    put('COLEGIO DE PSICÓLOGOS DE GUATEMALA', 173, 772, 12, bold, navy);
    put('COMISIÓN DE ACREDITACIÓN Y EDUCACIÓN CONTINUA', 165, 750, 9.5, bold, navy);
    page.drawLine({ start: { x: 54, y: 720 }, end: { x: 541, y: 720 }, thickness: 1, color: gold });
    put('CONSTANCIA DE CRÉDITOS ACADÉMICOS', 125, 675, 17, bold, navy);
    put(`Constancia No. ${text(cert.numero)}`, 339, 648, 10, bold, pink);
    put('La Comisión de Acreditación y Educación Continua hace constar que:', 54, 602, 11);
    const nameLines = wrap(text(cert.nombre), bold, 15, 475).slice(0, 3);
    nameLines.forEach((line, index) => put(line, 54, 566 - index * 20, 15, bold, navy));
    const rowOffset = Math.max(0, nameLines.length - 1) * 20;
    put(`Colegiado(a) No. ${text(cert.colegiado_numero)}`, 54, 544 - rowOffset, 11);
    put(`Cuenta con actividad académica elegible correspondiente al año ${text(cert.anio_academico)}.`, 54, 505 - rowOffset, 11);
    put(`Período certificado: 1 de enero al 31 de diciembre de ${text(cert.anio_academico)}.`, 54, 481 - rowOffset, 11);
    put(`Horas académicas: ${text(cert.horas)}`, 54, 438 - rowOffset, 12, bold, blue);
    put(`Créditos reconocidos: ${text(cert.creditos)}`, 54, 414 - rowOffset, 12, bold, blue);
    put(`Emitida: ${fechaDMA(cert.emitida)}`, 54, 371, 10);
    put(`Vence: ${fechaDMA(cert.vence)}`, 54, 350, 10);
    const verificationUrl = `${publicBase}/verificar.html?id=${encodeURIComponent(certificateId)}`;
    const qrPng = await QRCode.toBuffer(verificationUrl, { type: 'png', width: 240, margin: 1 });
    const qr = await pdf.embedPng(qrPng);
    page.drawImage(qr, { x: 421, y: 320, width: 106, height: 106 });
    put('Verificacion publica:', 54, 318, 9, bold);
    put(verificationUrl, 54, 302, 8);
    page.drawLine({ start: { x: 54, y: 255 }, end: { x: 541, y: 255 }, thickness: 1, color: gold });
    drawFit(seal, 62, 130, 92, 92);
    drawFit(signature, 359, 194, 150, 52);
    put('M. A. Juan J. Reyes', 358, 174, 11, bold);
    put('Coordinador', 358, 157, 9);
    put('Comisión de Acreditación y Educación Continua', 358, 143, 8);
    put('Colegio de Psicólogos de Guatemala', 358, 130, 8);
    page.drawLine({ start: { x: 54, y: 95 }, end: { x: 541, y: 95 }, thickness: 1, color: gold });
    put('info@colegiodepsicologos.org.gt', 54, 72, 9, font, navy);
    const bytes = await pdf.save();
    return new Response(new Blob([bytes as unknown as BlobPart]), {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="Constancia_${String(cert.numero).replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[constancia-anual-pdf]', error);
    return json(500, { error: 'No se pudo generar el PDF oficial.' });
  }
});
