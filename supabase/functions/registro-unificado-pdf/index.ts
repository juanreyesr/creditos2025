// Builds the member's "Registro unificado de Créditos Académicos" server-side so
// the official CAEDUC seal and coordinator signature (private bucket) can be
// embedded without ever exposing those files to the browser. The rows come from
// public.creditos_registros_elegibles read with the caller's own token (RLS), so
// a member can only obtain a report of their own eligible activities.
import { createClient } from 'npm:@supabase/supabase-js@2.49.1';
import * as pdfLib from 'npm:pdf-lib@1.17.1';
import { renderRegistroUnificado } from './render.ts';

const productionProject = 'ilyospunwucdojrnfgti.supabase.co';
const productionSettings = {
  CERTIFICATE_ASSETS_BUCKET: 'official-certificate-assets',
  CERTIFICATE_LOGO_PATH: 'logo-cpg.png',
  CERTIFICATE_SEAL_PATH: 'sello-caeduc.png',
  CERTIFICATE_SIGNATURE_PATH: 'firma-coordinador.png',
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

// deno-lint-ignore no-explicit-any
async function getRequiredAsset(admin: any, bucket: string, path: string) {
  if (!path) throw new Error('Official asset path is not configured');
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
    const year = body?.anio == null || body?.anio === '' ? null : Number(body.anio);
    if (year !== null && !(Number.isInteger(year) && year >= 2000 && year <= 2100)) return json(400, { error: 'Invalid year' });

    let query = userClient.from('creditos_registros_elegibles')
      .select('nombre,colegiado_numero,colegiado_activo,actividad,institucion,horas,creditos,fecha,created_at')
      .eq('usuario_id', authData.user.id);
    if (year !== null) query = query.gte('fecha', `${year}-01-01`).lte('fecha', `${year}-12-31`);
    const { data: rows, error: rowsError } = await query.order('fecha', { ascending: true });
    if (rowsError) return json(403, { error: 'Unable to read your records' });
    if (!rows?.length) return json(404, { error: 'No eligible records' });

    const usesProductionDefaults = new URL(url).host === productionProject;
    const setting = (name: keyof typeof productionSettings) =>
      Deno.env.get(name)?.trim() || (usesProductionDefaults ? productionSettings[name] : '');
    const bucket = setting('CERTIFICATE_ASSETS_BUCKET');
    if (!bucket) return json(503, { error: 'Official assets are not configured' });
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const [logo, seal, signature] = await Promise.all([
      getRequiredAsset(admin, bucket, setting('CERTIFICATE_LOGO_PATH')),
      getRequiredAsset(admin, bucket, setting('CERTIFICATE_SEAL_PATH')),
      getRequiredAsset(admin, bucket, setting('CERTIFICATE_SIGNATURE_PATH')),
    ]);

    // deno-lint-ignore no-explicit-any
    const latest: any = [...rows].sort((a: any, b: any) => String(b.created_at || b.fecha).localeCompare(String(a.created_at || a.fecha)))[0];
    const emision = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala' }).format(new Date());
    const bytes = await renderRegistroUnificado(pdfLib, {
      rows, year,
      nombre: String(latest?.nombre || '—'),
      colegiado: String(latest?.colegiado_numero || '—'),
      activo: String(latest?.colegiado_activo || '—'),
      emision, logo, seal, signature,
    });
    return new Response(new Blob([bytes as unknown as BlobPart]), {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('[registro-unificado-pdf]', error);
    return json(500, { error: 'No se pudo generar el registro unificado.' });
  }
});
