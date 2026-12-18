'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const { buildPdf, wrap, textWidth, sanitize } = require('../src/artifacts/pdf');
const { buildZip, crc32 } = require('../src/artifacts/zip');
const { parseJsonLoose } = require('../src/providers/json');

test('pdf: produces a structurally valid file with a correct xref', () => {
  const buf = buildPdf({
    title: 'A Test Playbook',
    subtitle: 'Subtitle here',
    author: 'UniBot',
    generatedAt: '2026-12-18',
    footerNote: 'Made with UniBot.',
    sections: [
      {
        heading: 'First section',
        blocks: [
          { type: 'p', text: 'A paragraph of ordinary prose that should wrap across lines ' + 'word '.repeat(40) },
          { type: 'bullets', items: ['First item', 'Second item', 'Third item'] }
        ]
      }
    ]
  });

  assert.ok(buf.length > 600);
  assert.equal(buf.subarray(0, 8).toString('latin1'), '%PDF-1.4');

  const text = buf.toString('latin1');
  assert.ok(text.includes('startxref'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));

  // Every xref offset must land on an "N 0 obj" marker.
  const xrefStart = Number(text.slice(text.lastIndexOf('startxref') + 9).trim().split('\n')[0]);
  assert.ok(xrefStart > 0);
  const xref = text.slice(xrefStart);
  const entries = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.ok(entries.length >= 3, 'has page, content and font objects');
  entries.forEach((offset, i) => {
    assert.match(text.slice(offset, offset + 24), new RegExp(`^${i + 1} 0 obj`));
  });
});

test('pdf: escapes parentheses and backslashes so streams stay parseable', () => {
  const buf = buildPdf({
    title: 'Paren (test) and \\ backslash',
    sections: [{ heading: 'H', blocks: [{ type: 'p', text: 'body (with) parens' }] }]
  });
  const text = buf.toString('latin1');
  assert.ok(text.includes('Paren \\(test\\)'));
  assert.ok(!/\) Tj ET\n[^(]*\)/.test(text)); // no unbalanced literal
});

test('pdf: maps smart punctuation into WinAnsi-safe characters', () => {
  assert.equal(sanitize('“quoted” — dash…'), '"quoted" - dash...');
  assert.equal(sanitize('café'), 'café');
  assert.equal(sanitize('日本語'), '???');
});

test('pdf: long single words are broken rather than overflowing', () => {
  const lines = wrap('x'.repeat(400), 11, false, 200);
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(textWidth(line, 11, false) <= 200.5);
});

test('zip: writes a readable archive with central directory', () => {
  const buf = buildZip(
    [
      { name: 'README.md', data: '# Hello\n' },
      { name: 'templates/checklist.md', data: '- [ ] step\n'.repeat(50) }
    ],
    { date: new Date('2026-12-18T12:00:00Z') }
  );

  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'local header signature');
  assert.ok(buf.includes(Buffer.from('templates/checklist.md')));

  // End-of-central-directory is the last 22 bytes when there is no comment.
  const eocd = buf.length - 22;
  assert.equal(buf.readUInt32LE(eocd), 0x06054b50);
  const count = buf.readUInt16LE(eocd + 10);
  assert.equal(count, 2);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  assert.equal(buf.readUInt32LE(cdOffset), 0x02014b50);

  // First entry must inflate back to its original bytes.
  const localNameLen = buf.readUInt16LE(26);
  const localExtraLen = buf.readUInt16LE(28);
  const compSize = buf.readUInt32LE(18);
  const method = buf.readUInt16LE(8);
  const dataStart = 30 + localNameLen + localExtraLen;
  const stored = buf.subarray(dataStart, dataStart + compSize);
  const raw = method === 8 ? zlib.inflateRawSync(stored) : stored;
  assert.equal(raw.toString('utf8'), '# Hello\n');
});

test('zip: crc32 matches the known value for "123456789"', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('json: parses fenced and chatty model replies', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Sure! Here you go: {"a": 2} Hope that helps.'), { a: 2 });
  assert.deepEqual(parseJsonLoose('{"a":3,}'), { a: 3 });
  assert.deepEqual(parseJsonLoose('[1,2,3]'), [1, 2, 3]);
  assert.equal(parseJsonLoose('not json at all'), null);
});