/**
 * A small, dependency-free PDF writer for tabular reports (Tax reports → Download PDF). A4 landscape, the PDF
 * standard Helvetica fonts (no font files), a repeated table header on every page, numbers right-aligned, long
 * text cut with "…" to fit its column, and "Page n of N" in the footer. Text is WinAnsi: ₹ prints as "Rs." and any
 * character outside Latin-1 becomes "?".
 */

// Helvetica advance widths (1/1000 em) for ASCII 32–126, from the standard AFM metrics.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const BOLD_FACTOR = 1.08;

// Characters outside ASCII that WinAnsi can print, mapped to their byte.
const WINANSI = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };

/** Text → WinAnsi string (one char per byte) the PDF fonts can print. */
export const toWinAnsi = (text) => {
  let out = '';
  for (const ch of String(text ?? '').replace(/₹\s?/g, 'Rs. ').replace(/[\r\n\t]+/g, ' ')) {
    const code = ch.codePointAt(0);
    if (code >= 32 && code <= 126) out += ch;
    else if (WINANSI[ch]) out += String.fromCharCode(WINANSI[ch]);
    else if (code >= 160 && code <= 255) out += ch;
    else out += '?';
  }
  return out;
};

const charWidth = (c) => { const code = c.charCodeAt(0); return code >= 32 && code <= 126 ? HELV[code - 32] : 556; };
export const textWidth = (s, size, bold = false) => { let w = 0; for (const c of s) w += charWidth(c); return (w * size * (bold ? BOLD_FACTOR : 1)) / 1000; };

const fit = (s, width, size, bold) => {
  if (textWidth(s, size, bold) <= width) return s;
  const ell = String.fromCharCode(0x85);
  let lo = 0, hi = s.length;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (textWidth(s.slice(0, mid) + ell, size, bold) <= width) lo = mid; else hi = mid - 1; }
  return s.slice(0, lo) + ell;
};

/** Splits text into lines no wider than `width` (words longer than a line are cut). */
const wrap = (s, width, size, bold, maxLines = Infinity) => {
  const words = s.split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (textWidth(next, size, bold) <= width) line = next;
    else { if (line) lines.push(line); line = textWidth(w, size, bold) > width ? fit(w, width, size, bold) : w; }
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) lines[maxLines - 1] = fit(`${lines[maxLines - 1]} ${String.fromCharCode(0x85)}`, width, size, bold);
  return lines.length ? lines : [''];
};

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

const formatCell = (value, type) => {
  if (value === null || value === undefined || value === '') return '';
  if (type === 'rupees') return Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (type === 'number') return Number(value).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return String(value);
};

/**
 * Builds the PDF. columns: [{ label, type }], rows: arrays of cell values (rupees as numbers), meta: [[label, text]],
 * banner: optional warning line printed in red under the title (e.g. a draft notice).
 */
export const buildPdfReport = ({ title, subtitle = '', meta = [], banner = '', columns, rows, generatedBy = '', now = new Date() }) => {
  const W = 842, H = 595, M = 28;
  const usable = W - 2 * M;
  const FS = columns.length > 14 ? 6 : columns.length > 9 ? 6.8 : 7.6;
  const HS = FS - 0.2;
  const ROW_H = FS + 4.2;
  // Column widths: each column's natural width (header word or longest cell, capped), scaled to fill the page.
  const labels = columns.map((c) => toWinAnsi(c.label));
  const cellsText = rows.map((r) => r.map((v, i) => toWinAnsi(formatCell(v, columns[i].type))));
  const natural = columns.map((c, i) => {
    const longestWord = Math.max(...labels[i].split(' ').map((w) => textWidth(w, HS, true)));
    let longest = 0;
    for (let r = 0; r < Math.min(cellsText.length, 400); r += 1) longest = Math.max(longest, textWidth(cellsText[r][i], FS));
    return Math.min(Math.max(longestWord, longest, 18) + 6, c.type === 'rupees' || c.type === 'number' ? 80 : 160);
  });
  const total = natural.reduce((a, b) => a + b, 0);
  const widths = natural.map((w) => (w * usable) / total);
  const headerLines = labels.map((l, i) => wrap(l, widths[i] - 4, HS, true, 3));
  const headerH = Math.max(...headerLines.map((l) => l.length)) * (HS + 1.5) + 5;

  const pages = [];
  let ops = [];
  let y = H - M;
  const text = (x, yy, s, size, { bold = false, color = null } = {}) => {
    ops.push(`BT ${color ? `${color} rg ` : ''}/${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${yy.toFixed(2)} Td (${esc(s)}) Tj ET${color ? ' 0 0 0 rg' : ''}`);
  };
  const rect = (x, yy, w, h, gray) => ops.push(`${gray} g ${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f 0 g`);
  const line = (x1, y1, x2, y2) => ops.push(`0.8 G 0.4 w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S 0 G`);

  const tableHeader = () => {
    rect(M, y - headerH, usable, headerH, 0.9);
    let x = M;
    columns.forEach((c, i) => {
      headerLines[i].forEach((l, j) => {
        const right = c.type === 'rupees' || c.type === 'number';
        const tx = right ? x + widths[i] - 2 - textWidth(l, HS, true) : x + 2;
        text(tx, y - (j + 1) * (HS + 1.5) - 1, l, HS, { bold: true });
      });
      x += widths[i];
    });
    y -= headerH;
  };
  const newPage = () => { if (ops.length) pages.push(ops); ops = []; y = H - M; };

  // First-page heading.
  text(M, y - 14, toWinAnsi(title), 13, { bold: true }); y -= 20;
  if (subtitle) { text(M, y - 9, fit(toWinAnsi(subtitle), usable, 8), 8); y -= 12; }
  if (banner) { for (const l of wrap(toWinAnsi(banner), usable, 8.5, true, 2)) { text(M, y - 9, l, 8.5, { bold: true, color: '0.75 0.1 0.1' }); y -= 11; } }
  for (const [k, v] of meta) {
    const lines = wrap(toWinAnsi(`${k}: ${v}`), usable, 7.2, false, 3);
    for (const l of lines) { text(M, y - 8, l, 7.2); y -= 9.5; }
    if (y < M + 120) { newPage(); }
  }
  y -= 6;
  tableHeader();
  if (!rows.length) { text(M + 2, y - FS - 2, 'Nothing for these filters.', FS); y -= ROW_H; }
  cellsText.forEach((cells, r) => {
    if (y - ROW_H < M + 16) { newPage(); tableHeader(); }
    if (r % 2 === 1) rect(M, y - ROW_H, usable, ROW_H, 0.97);
    let x = M;
    cells.forEach((s, i) => {
      const c = columns[i];
      const right = c.type === 'rupees' || c.type === 'number';
      const t = fit(s, widths[i] - 4, FS, false);
      text(right ? x + widths[i] - 2 - textWidth(t, FS) : x + 2, y - FS - 1.6, t, FS);
      x += widths[i];
    });
    line(M, y - ROW_H, M + usable, y - ROW_H);
    y -= ROW_H;
  });
  pages.push(ops);

  // Footer on every page, now that the page count is known.
  const stamp = toWinAnsi(`Generated ${new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 16).replace('T', ' ')} IST${generatedBy ? ` by ${generatedBy}` : ''}`);
  pages.forEach((p, i) => {
    p.push(`BT /F1 6.5 Tf ${M} ${M - 14} Td (${esc(fit(stamp, usable - 80, 6.5, false))}) Tj ET`);
    const pg = `Page ${i + 1} of ${pages.length}`;
    p.push(`BT /F1 6.5 Tf ${(W - M - textWidth(pg, 6.5)).toFixed(2)} ${M - 14} Td (${pg}) Tj ET`);
  });

  // Assemble the file: catalog, pages tree, two fonts, then one page + content stream per page.
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalog = add(null);
  const pagesObj = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const p of pages) {
    const content = p.join('\n');
    const stream = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${esc(toWinAnsi(title))}) /Producer (Bulkimart) >>`);
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objects.forEach((body, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
};
