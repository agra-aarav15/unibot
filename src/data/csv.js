'use strict';

/**
 * Tiny dependency-free CSV reader/writer for the user-editable data files
 * (data/leads.csv, data/invoices.csv). Handles quoted fields, escaped quotes,
 * commas and newlines inside quotes, UTF-8 BOM and CRLF/LF/CR line endings.
 */

function parseCsvRows(text) {
  const input = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let touched = false;
  let i = 0;

  const endRow = () => {
    row.push(field);
    if (row.some((cell) => String(cell).trim() !== '')) rows.push(row);
    row = [];
    field = '';
    touched = false;
  };

  while (i < input.length) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field.trim() === '') {
      field = '';
      inQuotes = true;
      touched = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      touched = true;
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      i += 1;
      if (touched || field !== '' || row.length) endRow();
      continue;
    }
    field += ch;
    touched = true;
    i += 1;
  }
  if (touched || field !== '' || row.length) endRow();
  return rows;
}

function parseCsv(text) {
  const rows = parseCsvRows(text);
  if (!rows.length) return { header: [], rows: [] };
  const header = rows[0].map((h) => String(h || '').trim().toLowerCase());
  const objects = rows.slice(1).map((cells) => {
    const obj = {};
    header.forEach((key, idx) => {
      if (key) obj[key] = String(cells[idx] == null ? '' : cells[idx]).trim();
    });
    return obj;
  });
  return { header, rows: objects };
}

function csvCell(value) {
  const s = String(value == null ? '' : value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvLine(values) {
  return (values || []).map(csvCell).join(',');
}

module.exports = { parseCsvRows, parseCsv, csvCell, csvLine };
