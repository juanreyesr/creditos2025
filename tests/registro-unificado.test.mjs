import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as lib from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { renderRegistroUnificado, fechaDMA, COMMISSION_NAME } from '../supabase/functions/registro-unificado-pdf/render.ts';

test('las fechas oficiales se muestran como día/mes/año', () => {
  assert.equal(fechaDMA('2026-12-18'), '18/12/2026');
  assert.equal(fechaDMA('2026-01-05T10:00:00Z'), '05/01/2026');
  assert.equal(fechaDMA(null), '—');
});

test('el registro unificado pagina, incluye firma y sello, y nombra a CAEDUC', async () => {
  assert.match(COMMISSION_NAME, /Acreditación y Educación Continua/);
  const png = { bytes: new Uint8Array(await readFile(new URL('../assets/logo-cpg.png', import.meta.url))), format: 'png' };
  const rows = Array.from({ length: 30 }, (_, i) => ({
    fecha: `2026-${String(1 + (i % 12)).padStart(2, '0')}-10`,
    actividad: `Actividad ${i + 1} con un título bastante largo para forzar varias líneas 😀`,
    institucion: 'CAEDUC - Aula Virtual CPG', horas: 2, creditos: 0.13,
  }));
  const bytes = await renderRegistroUnificado(lib, { rows, year: 2026, nombre: 'Persona de Prueba', colegiado: '1', activo: 'Sí', emision: '2026-12-18', logo: png, seal: png, signature: png });
  const pdf = await lib.PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() >= 2);
});
