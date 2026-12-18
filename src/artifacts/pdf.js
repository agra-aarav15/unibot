'use strict';

/**
 * Tiny PDF writer.
 *
 * UniBot ships zero runtime dependencies, so PDFs are written by hand: one
 * font family (Helvetica plus Helvetica-Bold, both base-14 so nothing is
 * embedded), letter pages, wrapped text, bullet lists and a footer note.
 * Every string is escaped and mapped to WinAnsi so odd characters cannot
 * corrupt the file.
 */

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 64;
const CONTENT_W = PAGE_W - MARGIN * 2;

// Helvetica advance widths (units/1000) for printable ASCII, starting at ' '.
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
];
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584
];

// Map the characters models commonly emit into WinAnsi-safe forms.
const CHAR_MAP = {
  '‘': "'",
  '’': "'",
  '‚': ',',
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '…': '...',
  ' ': ' ',
  '•': '-',
  '⁄': '/',
  '−': '-',
  '·': '-',
  '→': '->'
};

function sanitize(text) {
  let out = '';
  for (const ch of String(text ?? '')) {
    if (CHAR_MAP[ch] !== undefined) {
      out += CHAR_MAP[ch];
    } else {
      const code = ch.codePointAt(0);
      if (code === 9) out += '    ';
      else if (code === 10 || code === 13) out += ch;
      else if (code < 32) out += ' ';
      else if (code <= 255) out += ch;
      else out += '?';
    }
  }
  return out;
}

function escapePdf(s) {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function textWidth(text, size, bold) {
  const table = bold ? HELV_BOLD : HELV;
  let units = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code <= 126) units += table[code - 32];
    else units += 556;
  }
  return (units / 1000) * size;
}

function wrap(text, size, bold, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, size, bold) <= maxWidth || !line) line = candidate;
    else {
      lines.push(line);
      line = word;
    }
    // Break a pathological single word that cannot fit on its own line.
    while (textWidth(line, size, bold) > maxWidth && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && textWidth(line.slice(0, cut), size, bold) > maxWidth) cut -= 1;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

class Page {
  constructor() {
    this.ops = [];
    this.y = PAGE_H - MARGIN;
  }

  drawsText(size) {
    return this.y >= MARGIN + size + 14;
  }

  space(n) {
    this.y -= n;
  }

  text(str, { size = 11, bold = false, leading = 1.45, indent = 0 } = {}) {
    const font = bold ? 'F2' : 'F1';
    const width = CONTENT_W - indent;
    for (const part of wrap(str, size, bold, width)) {
      if (!this.drawsText(size)) return false;
      this.ops.push(
        `BT /${font} ${size} Tf ${(MARGIN + indent).toFixed(2)} ${this.y.toFixed(2)} Td (${escapePdf(part)}) Tj ET`
      );
      this.y -= size * leading;
    }
    return true;
  }

  rule() {
    this.ops.push(
      `0.82 0.82 0.82 RG 0.8 w ${MARGIN} ${this.y.toFixed(2)} m ${PAGE_W - MARGIN} ${this.y.toFixed(2)} l S`
    );
    this.y -= 12;
  }

  /**
   * Accent bar. Leaves `gap` points below it before the next baseline, which
   * has to clear the cap height of the following heading (≈0.72 × size).
   */
  band(height = 8, rgb = [0.42, 0.36, 0.9], gap = 14) {
    const top = this.y;
    const bottom = top - height;
    this.ops.push(
      `${rgb[0]} ${rgb[1]} ${rgb[2]} rg ` +
        `${MARGIN} ${top.toFixed(2)} m ${PAGE_W - MARGIN} ${top.toFixed(2)} l ` +
        `${PAGE_W - MARGIN} ${bottom.toFixed(2)} l ${MARGIN} ${bottom.toFixed(2)} l h f ` +
        '0 0 0 rg'
    );
    this.y = bottom - gap;
  }
}

function buildPdf({ title, subtitle, author, sections = [], footerNote, generatedAt }) {
  const pages = [];
  let page = new Page();
  pages.push(page);

  const newPage = () => {
    page = new Page();
    pages.push(page);
    return page;
  };

  // Cover block: the bar sits above the title, with room for the cap height.
  page.space(56);
  page.band(10, [0.42, 0.36, 0.9], 30);
  page.text(title || 'Untitled', { size: 28, bold: true, leading: 1.2 });
  page.space(4);
  if (subtitle) page.text(subtitle, { size: 15, leading: 1.4 });
  page.space(16);
  page.rule();
  page.space(8);
  if (author) page.text(`By ${author}`, { size: 11 });
  if (generatedAt) page.text(`Prepared ${generatedAt}`, { size: 10 });
  page.space(22);
  if (footerNote) page.text(footerNote, { size: 9.5, leading: 1.5 });

  for (const section of sections) {
    if (page.y < MARGIN + 150) newPage();
    else page.space(16);

    if (section.heading) {
      if (!page.text(section.heading, { size: 16, bold: true, leading: 1.3 })) {
        newPage().text(section.heading, { size: 16, bold: true, leading: 1.3 });
      }
      page.space(2);
      page.rule();
      page.space(4);
    }

    for (const block of section.blocks || []) {
      if (block.type === 'bullets') {
        for (const item of block.items || []) {
          if (!page.drawsText(11)) newPage();
          const startY = page.y;
          page.text('-', { size: 11, indent: 4, leading: 1.45 });
          // Restore the baseline so the item text sits beside the marker.
          page.y = startY;
          page.text(item, { size: 11, indent: 18, leading: 1.45 });
          page.space(3);
        }
      } else {
        for (const lineText of String(block.text || '').split(/\n/)) {
          if (!lineText.trim()) {
            page.space(6);
            continue;
          }
          if (!page.text(lineText, { size: 11, leading: 1.5 })) {
            newPage().text(lineText, { size: 11, leading: 1.5 });
          }
          page.space(3);
        }
      }
    }
  }

  return serializePages({ pages, title, author, generatedAt });
}

function serializePages({ pages, title, author, generatedAt }) {
  const objs = [];
  const push = (body) => {
    objs.push(body);
    return objs.length;
  };

  push('<< /Type /Catalog /Pages 2 0 R >>'); // object 1
  push(null); // object 2, /Pages, filled once page objects exist
  const fontR = push(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
  );
  const fontB = push(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
  );

  const kids = [];
  for (const page of pages) {
    const content = page.ops.join('\n');
    const contentNum = push(
      `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`
    );
    kids.push(
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
          `/Resources << /Font << /F1 ${fontR} 0 R /F2 ${fontB} 0 R >> >> ` +
          `/Contents ${contentNum} 0 R >>`
      )
    );
  }

  objs[1] =
    `<< /Type /Pages /Kids [${kids.map((n) => `${n} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  const infoNum = push(
    `<< /Title (${escapePdf(sanitize(title || 'Untitled'))}) ` +
      `/Author (${escapePdf(sanitize(author || ''))}) ` +
      `/Creator (UniBot) /Producer (UniBot v0.1) ` +
      `/CreationDate (D:${pdfDate(generatedAt)}) >>`
  );

  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  for (let i = 0; i < objs.length; i += 1) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out +=
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${infoNum} 0 R >>\n` +
    `startxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(out, 'latin1');
}

function pdfDate(iso) {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

module.exports = { buildPdf, wrap, textWidth, sanitize, PAGE_W, PAGE_H, MARGIN };