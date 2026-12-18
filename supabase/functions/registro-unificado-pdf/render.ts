// Renders the "Registro unificado de Créditos Académicos" PDF.
// The pdf-lib module is passed in so the same code runs in the Edge Function
// (npm: import) and in the Node test suite (node_modules).

export type Asset = { bytes: Uint8Array; format: 'png' | 'jpg' } | null;
export type Row = { fecha?: string | null; actividad?: string | null; institucion?: string | null; horas?: number | string | null; creditos?: number | string | null };
export type Input = {
  rows: Row[];
  year?: number | null;
  nombre: string;
  colegiado: string;
  activo: string;
  emision: string; // YYYY-MM-DD
  logo: Asset;
  seal: Asset;
  signature: Asset;
};

export const COMMISSION_NAME = 'Comisión de Acreditación y Educación Continua (CAEDUC)';
export const SIGNER_NAME = 'M.A. Juan J. Reyes';
export const SIGNER_TITLE = 'Coordinador';

/** YYYY-MM-DD (or ISO timestamp) → DD/MM/YYYY. */
export function fechaDMA(value: unknown): string {
  const m = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (String(value ?? '') || '—');
}

const num = (v: unknown) => Number(v) || 0;
const fmt2 = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
const fmtH = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));

// deno-lint-ignore no-explicit-any
export async function renderRegistroUnificado(lib: any, input: Input): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = lib;
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const W = 595.28, H = 841.89, pad = 40, usableW = W - pad * 2;
  const INST = rgb(38 / 255, 35 / 255, 98 / 255);
  const GREEN = rgb(5 / 255, 104 / 255, 57 / 255);
  const SOFT = rgb(238 / 255, 237 / 255, 248 / 255);
  const ALT = rgb(249 / 255, 249 / 255, 252 / 255);
  const LINE = rgb(221 / 255, 221 / 255, 232 / 255);
  const MUTED = rgb(90 / 255, 94 / 255, 110 / 255);
  const TEXT = rgb(36 / 255, 36 / 255, 58 / 255);
  const WHITE = rgb(1, 1, 1);
  const footerH = 34;

  // Helvetica (WinAnsi) cannot encode every Unicode character: replace those it can't.
  const safeCache = new Map<string, boolean>();
  // deno-lint-ignore no-explicit-any
  const safe = (value: unknown, f: any = font) => Array.from(String(value ?? '').normalize('NFC')).map(ch => {
    if (ch === '\n' || ch === '\t') return ' ';
    let ok = safeCache.get(ch);
    if (ok === undefined) { try { f.encodeText(ch); ok = true; } catch { ok = false; } safeCache.set(ch, ok); }
    return ok ? ch : '?';
  }).join('');
  // deno-lint-ignore no-explicit-any
  const width = (s: string, f: any, size: number) => f.widthOfTextAtSize(s, size);
  // deno-lint-ignore no-explicit-any
  const wrap = (value: string, f: any, size: number, maxW: number): string[] => {
    const lines: string[] = [];
    let line = '';
    for (let word of safe(value, f).trim().split(/\s+/).filter(Boolean)) {
      while (width(word, f, size) > maxW) { // break very long words
        let cut = word.length - 1;
        while (cut > 1 && width(word.slice(0, cut), f, size) > maxW) cut--;
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, cut)); word = word.slice(cut);
      }
      const next = line ? `${line} ${word}` : word;
      if (line && width(next, f, size) > maxW) { lines.push(line); line = word; } else line = next;
    }
    if (line) lines.push(line);
    return lines.length ? lines : ['—'];
  };
  // y is measured from the top of the page (like jsPDF) and converted here.
  // deno-lint-ignore no-explicit-any
  const text = (page: any, s: string, x: number, yTop: number, size: number, f: any = font, color = TEXT, align: 'left' | 'right' | 'center' = 'left') => {
    const t = safe(s, f);
    const w = width(t, f, size);
    const dx = align === 'right' ? -w : align === 'center' ? -w / 2 : 0;
    page.drawText(t, { x: x + dx, y: H - yTop, size, font: f, color });
  };
  // deno-lint-ignore no-explicit-any
  const rect = (page: any, x: number, yTop: number, w: number, h: number, color: any, border?: any) =>
    page.drawRectangle({ x, y: H - yTop - h, width: w, height: h, color, borderColor: border, borderWidth: border ? 0.5 : 0 });
  // deno-lint-ignore no-explicit-any
  const hline = (page: any, x1: number, x2: number, yTop: number, color: any, thickness = 0.5) =>
    page.drawLine({ start: { x: x1, y: H - yTop }, end: { x: x2, y: H - yTop }, thickness, color });
  const embed = async (a: Asset) => (a ? (a.format === 'png' ? pdf.embedPng(a.bytes) : pdf.embedJpg(a.bytes)) : null);
  const [logo, seal, signature] = await Promise.all([embed(input.logo), embed(input.seal), embed(input.signature)]);

  const rows = [...(input.rows || [])].sort((a, b) => String(a.fecha || '').localeCompare(String(b.fecha || '')));
  const totalCred = rows.reduce((acc, r) => acc + num(r.creditos), 0);
  const totalHoras = rows.reduce((acc, r) => acc + num(r.horas), 0);
  const suffix = input.year ? ` — Año ${input.year}` : '';
  const emision = fechaDMA(input.emision);

  // ── First page header ──
  let page = pdf.addPage([W, H]);
  rect(page, 0, 0, W, 6, INST); rect(page, 0, 6, W, 2, GREEN);
  const logoSize = 62;
  if (logo) {
    const d = logo.scaleToFit(logoSize, logoSize);
    page.drawImage(logo, { x: W - pad - logoSize + (logoSize - d.width) / 2, y: H - 22 - logoSize + (logoSize - d.height) / 2, ...d });
  }
  const titleLines = wrap('Registro unificado de Créditos Académicos' + suffix, bold, 15, usableW - (logo ? logoSize + 16 : 0));
  titleLines.forEach((l, i) => text(page, l, pad, 46 + i * 18, 15, bold, INST));
  let y = 46 + (titleLines.length - 1) * 18 + 18;
  for (const l of ['Colegio de Psicólogos de Guatemala', COMMISSION_NAME, 'Artículo 16: 1 crédito = 16 horas']) { text(page, l, pad, y, 10, font, MUTED); y += 13; }
  y = Math.max(y - 13, 22 + logoSize) + 18;

  // ── Member box ──
  const boxH = 74, colL = pad + 14, colR = pad + usableW * 0.62;
  rect(page, pad, y, usableW, boxH, SOFT, LINE);
  text(page, 'DATOS DEL AGREMIADO', colL, y + 17, 8, bold, MUTED);
  text(page, 'TOTAL ACUMULADO', colR, y + 17, 8, bold, MUTED);
  text(page, wrap(input.nombre || '—', bold, 12, colR - colL - 16)[0], colL, y + 35, 12, bold, rgb(0.08, 0.08, 0.12));
  text(page, `Colegiado No. ${input.colegiado || '—'}  ·  Activo: ${input.activo || '—'}`, colL, y + 51, 10);
  text(page, `Fecha de emisión: ${emision}`, colL, y + 65, 10);
  text(page, fmt2(totalCred), colR, y + 42, 22, bold, GREEN);
  text(page, 'créditos', colR + width(fmt2(totalCred), bold, 22) + 6, y + 42, 10, bold, GREEN);
  text(page, `${fmtH(totalHoras)} horas · ${rows.length} actividad${rows.length === 1 ? '' : 'es'}`, colR, y + 60, 10, font, MUTED);
  y += boxH + 18;

  // ── Table ──
  const cols = [
    { key: 'n', title: '#', w: 24, align: 'center' as const },
    { key: 'fecha', title: 'Fecha', w: 62, align: 'center' as const },
    { key: 'actividad', title: 'Actividad', w: 0, align: 'left' as const },
    { key: 'institucion', title: 'Institución', w: 136, align: 'left' as const },
    { key: 'horas', title: 'Horas', w: 42, align: 'right' as const },
    { key: 'creditos', title: 'Créditos', w: 52, align: 'right' as const },
  ];
  cols[2].w = usableW - cols.reduce((a, c) => a + c.w, 0);
  const xs: number[] = []; cols.reduce((x, c) => { xs.push(x); return x + c.w; }, pad);
  const cellPadX = 6, size = 9, lineH = 11, padY = 5;
  const bottomLimit = H - footerH - 14;
  const cellX = (i: number) => {
    const c = cols[i];
    return c.align === 'right' ? xs[i] + c.w - cellPadX : c.align === 'center' ? xs[i] + c.w / 2 : xs[i] + cellPadX;
  };
  const drawHead = () => {
    const h = lineH + padY * 2;
    rect(page, pad, y, usableW, h, INST);
    cols.forEach((c, i) => text(page, c.title, cellX(i), y + padY + 8, size, bold, WHITE, c.align));
    y += h;
  };
  drawHead();
  rows.forEach((r, idx) => {
    const cells = [
      [String(idx + 1)], [fechaDMA(r.fecha)],
      wrap(String(r.actividad || '—'), font, size, cols[2].w - cellPadX * 2),
      wrap(String(r.institucion || '—'), font, size, cols[3].w - cellPadX * 2),
      [fmtH(num(r.horas))], [fmt2(num(r.creditos))],
    ];
    const n = Math.max(...cells.map(c => c.length));
    const h = n * lineH + padY * 2;
    if (y + h > bottomLimit) { page = pdf.addPage([W, H]); y = 48; drawHead(); }
    if (idx % 2 === 1) rect(page, pad, y, usableW, h, ALT);
    cells.forEach((lines, i) => {
      const offset = (n - lines.length) * lineH / 2; // vertical centering
      lines.forEach((l, j) => text(page, l, cellX(i), y + padY + offset + 8 + j * lineH, size, font, i === 0 ? MUTED : TEXT, cols[i].align));
    });
    hline(page, pad, pad + usableW, y + h, LINE);
    y += h;
  });
  // Total row
  const totalH = lineH + padY * 2 + 2;
  if (y + totalH > bottomLimit) { page = pdf.addPage([W, H]); y = 48; drawHead(); }
  rect(page, pad, y, usableW, totalH, SOFT);
  text(page, `Total${suffix}`, xs[4] - cellPadX, y + padY + 9, 10, bold, INST, 'right');
  text(page, fmtH(totalHoras), cellX(4), y + padY + 9, 10, bold, INST, 'right');
  text(page, fmt2(totalCred), cellX(5), y + padY + 9, 10, bold, INST, 'right');
  y += totalH + 16;

  // ── Signature block: signature resting on the line, seal to the right ──
  const blockH = 150;
  if (y + blockH > H - footerH - 10) { page = pdf.addPage([W, H]); y = 60; }
  const top = Math.max(y, H - footerH - blockH - 10);
  hline(page, pad, W - pad, top, rgb(0.75, 0.75, 0.78), 0.3);
  const sealSize = 84, gap = 36, lineW = 170;
  const groupW = lineW + gap + sealSize;
  const sigCenterX = (W - groupW) / 2 + lineW / 2;
  const lineY = top + 80;
  if (signature) {
    const d = signature.scaleToFit(lineW - 10, 62);
    // bottom of the signature sits slightly below the line, as a hand signature would
    page.drawImage(signature, { x: sigCenterX - d.width / 2, y: H - lineY - 6, ...d });
  }
  hline(page, sigCenterX - lineW / 2, sigCenterX + lineW / 2, lineY, rgb(0.24, 0.24, 0.24), 0.8);
  text(page, SIGNER_NAME, sigCenterX, lineY + 14, 11, bold, rgb(0.08, 0.08, 0.08), 'center');
  text(page, SIGNER_TITLE, sigCenterX, lineY + 27, 10, font, rgb(0.08, 0.08, 0.08), 'center');
  text(page, COMMISSION_NAME, sigCenterX, lineY + 40, 8.5, italic, rgb(0.31, 0.31, 0.31), 'center');
  if (seal) {
    const d = seal.scaleToFit(sealSize, sealSize);
    const sx = (W - groupW) / 2 + lineW + gap;
    page.drawImage(seal, { x: sx + (sealSize - d.width) / 2, y: H - (lineY + sealSize / 2) + (sealSize - d.height) / 2, ...d });
  }

  // ── Footer on every page ──
  const pages = pdf.getPages();
  pages.forEach((p: unknown, i: number) => {
    hline(p, pad, W - pad, H - footerH, LINE);
    text(p, 'Este documento se actualiza cada vez que se registra una nueva actividad.', pad, H - footerH + 14, 8, font, MUTED);
    text(p, `Colegiado ${input.colegiado || '—'} · Emitido ${emision} · Página ${i + 1} de ${pages.length}`, W - pad, H - footerH + 14, 8, font, MUTED, 'right');
  });
  return await pdf.save();
}
