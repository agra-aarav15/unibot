'use strict';

/**
 * Sales outreach for a product UniBot just built.
 *
 * UniBot has no sending channel: it will never email or DM anyone for the
 * user. What it does is read the seller's own lead list from data/leads.csv,
 * draft one ready-to-send first message per lead (using only the facts in the
 * lead row), and write the drafts plus a follow-up tracker into the outbox.
 *
 * `renderOutreachMarkdown` is what the user copies from, and every draft
 * carries a reminder to fill in the personal lines. A missing leads file is
 * created as a header-only template so the next run is useful.
 */

const fs = require('node:fs');
const path = require('node:path');
const { parseCsv, csvLine } = require('../data/csv');

const DEFAULT_FOLLOWUP_DAYS = [3, 9, 21];
const MAX_MESSAGE = 4_000;
const MAX_LEADS = 100;
const DEFAULT_PLAN = [
  'Pick the customer types that fit this product best.',
  'Paste leads you found yourself into data/leads.csv. Do not scrape personal contact data.',
  'Fill in the personal lines for each lead before you send.',
  'Send the first message by hand, then follow up on day 3, 9 and 21 unless they reply or opt out.',
  'Track replies in outreach.csv and stop for anyone who says no or asks you to stop.'
];

const LEAD_COLUMNS = ['id', 'name', 'email', 'handle', 'company', 'source', 'notes', 'status'];
const SKIP_LEAD_STATUSES = new Set([
  'do_not_contact',
  'do-not-contact',
  'dnc',
  'unsubscribed',
  'bounced',
  'opted_out',
  'opt_out'
]);
const OUTREACH_COLUMNS = [
  'lead_id',
  'name',
  'contact',
  'company',
  'channel',
  'subject',
  'first_touch_on',
  'day_3',
  'day_9',
  'day_21',
  'status',
  'reply',
  'notes'
];

function clean(value, max) {
  return String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .slice(0, max);
}

function renderLeadsTemplate() {
  return LEAD_COLUMNS.join(',') + '\n';
}

/**
 * Read data/leads.csv (creating a header-only template on first use).
 * Returns normalized leads plus any skipped rows so the run can report why.
 */
function loadLeads({ dataDir, file = null } = {}) {
  const leadsPath = file || path.join(dataDir, 'leads.csv');
  let created = false;
  if (!fs.existsSync(leadsPath)) {
    fs.mkdirSync(path.dirname(leadsPath), { recursive: true });
    fs.writeFileSync(leadsPath, renderLeadsTemplate(), 'utf8');
    created = true;
  }
  const text = fs.readFileSync(leadsPath, 'utf8');
  const parsed = parseCsv(text);
  const { leads, skipped } = normalizeLeads(parsed.rows);
  return { file: path.basename(leadsPath), path: leadsPath, created, leads, skipped };
}

function pick(row, keys) {
  for (const key of keys) {
    if (row[key] != null && String(row[key]).trim() !== '') return String(row[key]).trim();
  }
  return '';
}

function slugId(text, fallback) {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || fallback;
}

function normalizeLeads(rows) {
  const leads = [];
  const skipped = [];
  const seenContacts = new Set();
  const seenIds = new Set();

  (Array.isArray(rows) ? rows : []).forEach((raw, i) => {
    const rowNumber = i + 2;
    const name = clean(pick(raw, ['name', 'full_name', 'contact_name']), 120);
    const email = clean(pick(raw, ['email', 'e-mail', 'email_address']), 200).toLowerCase();
    const handle = clean(pick(raw, ['handle', 'username', 'social']), 120);
    const company = clean(pick(raw, ['company', 'organization', 'org']), 160);
    const source = clean(pick(raw, ['source', 'where', 'channel']), 120);
    const notes = clean(pick(raw, ['notes', 'note', 'context']), 400);
    const status = (clean(pick(raw, ['status']), 40) || 'new').toLowerCase().replace(/[\s-]+/g, '_');

    if (!name && !email && !handle) {
      skipped.push({ row: rowNumber, reason: 'no name, email or handle' });
      return;
    }
    if (SKIP_LEAD_STATUSES.has(status)) {
      skipped.push({ row: rowNumber, reason: `status is ${status}` });
      return;
    }

    const contactKey = email ? `email:${email}` : handle ? `handle:${handle.toLowerCase()}` : '';
    if (contactKey && seenContacts.has(contactKey)) {
      skipped.push({ row: rowNumber, reason: 'duplicate contact' });
      return;
    }

    let id = clean(pick(raw, ['id', 'lead_id', 'ref']), 80);
    if (!id) id = slugId(email || handle || name, `lead-${rowNumber}`);
    let uniqueId = id;
    let suffix = 2;
    while (seenIds.has(uniqueId.toLowerCase())) uniqueId = `${id}-${suffix++}`;
    if (leads.length >= MAX_LEADS) {
      skipped.push({ row: rowNumber, reason: `over the ${MAX_LEADS}-lead limit` });
      return;
    }
    seenIds.add(uniqueId.toLowerCase());
    if (contactKey) seenContacts.add(contactKey);

    leads.push({
      id: uniqueId,
      name,
      email,
      handle,
      company,
      source,
      notes,
      status,
      contact: email || handle || ''
    });
  });

  return { leads, skipped };
}

/**
 * Take whatever a model returned and force the shape the dashboard and the
 * markdown expect. A weak model returning half the fields still yields a usable
 * draft: the missing follow-ups fall back to fixed gaps.
 */
function normalizeSegments(raw, { product, idea } = {}) {
  const productTitle = (product && product.title) || (idea && idea.niche) || 'this product';
  const pain = (idea && idea.painPoint) || 'one recurring problem';
  const buyer = (idea && idea.buyer) || 'the core buyer';
  const niche = (idea && idea.niche) || 'this topic';
  const list = Array.isArray(raw) ? raw : [];
  const segments = list
    .map((item) => {
      if (typeof item === 'string') {
        const type = clean(item, 120);
        return type ? { type, pitch: `A short pitch for ${productTitle}: it fixes ${pain}.` } : null;
      }
      if (!item || typeof item !== 'object') return null;
      const type = clean(item.type || item.segment || item.customerType || item.name, 120);
      if (!type) return null;
      const pitch = clean(item.pitch || item.message || item.shortPitch, 400) || `A short pitch for ${productTitle}: it fixes ${pain}.`;
      return { type, pitch };
    })
    .filter(Boolean)
    .slice(0, 5);
  if (segments.length) return segments;
  return [
    { type: buyer, pitch: `${productTitle} is a new, short guide that fixes ${pain}. The listing shows everything inside.` },
    {
      type: `People already looking for a ${niche} fix`,
      pitch: `A one-sitting workflow for ${pain}, made for people who want a checklist they can reuse.`
    },
    {
      type: `Solo operators who handle ${niche} themselves`,
      pitch: `No subscriptions or setup. Buy ${productTitle} once and run the workflow the same day.`
    }
  ];
}

function normalizePlan(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const plan = list.map((step) => clean(step, 300)).filter(Boolean).slice(0, 8);
  return plan.length ? plan : DEFAULT_PLAN.slice();
}

function normalizeOutreach(parsed, { product, idea, listing } = {}) {
  const base = parsed && typeof parsed === 'object' ? parsed : {};
  const channel = ['email', 'dm', 'forum'].includes(base.channel) ? base.channel : 'email';

  let followUps = Array.isArray(base.followUps) ? base.followUps : [];
  followUps = followUps
    .filter((f) => f && (f.message || typeof f === 'string'))
    .map((f, i) => {
      const message = clean(typeof f === 'string' ? f : f.message, 600);
      const day = Number.isFinite(Number(f.day))
        ? Math.max(1, Math.round(Number(f.day)))
        : DEFAULT_FOLLOWUP_DAYS[i] || (i + 1) * 7;
      return { day, message };
    })
    .filter((f) => f.message)
    .slice(0, 5);

  const personalize = Array.isArray(base.personalize)
    ? base.personalize.map((p) => clean(p, 200)).filter(Boolean).slice(0, 5)
    : [];

  const productTitle = (product && product.title) || (idea && idea.niche) || 'this product';
  return {
    channel,
    targetBuyer: clean(base.targetBuyer || (idea && idea.buyer) || 'the buyer this product is for', 300),
    segments: normalizeSegments(base.segments, { product, idea }),
    plan: normalizePlan(base.plan),
    subject: clean(base.subject || `A new resource: ${productTitle}`, 120),
    message: clean(
      base.message ||
        `Hi — I made ${productTitle}, a short guide that covers ${(idea && idea.painPoint) || 'one recurring problem'}. ` +
          'It is new, so there are no reviews yet; everything inside is visible on the listing page. ' +
          'If it is useful, the link is below. If not, no need to reply.',
      MAX_MESSAGE
    ),
    followUps:
      followUps.length
        ? followUps
        : DEFAULT_FOLLOWUP_DAYS.map((day) => ({
            day,
            message: `Follow-up ${day}: a short reminder about ${productTitle}. Reply STOP and I will not write again.`
          })),
    personalize: personalize.length
      ? personalize
      : ['Use the person’s real first name.', 'Name the exact place you saw their work.', 'Paste your storefront link.']
  };
}

function addDays(isoDate, days) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(days || 0), 12));
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function stripGreeting(message) {
  return String(message || '')
    .replace(/^\s*(hi|hello|hey)(?:\s+[^,\n—–-]{0,40})?\s*(?:[—–-]|,)\s*/i, '')
    .trim();
}

/** Fill one lead row into the base draft using only facts the seller supplied. */
function personalizeDraft(outreach, lead) {
  const firstName = lead.name ? lead.name.split(/\s+/)[0] : '';
  const greeting = firstName ? `Hi ${firstName},` : 'Hi,';
  const body = stripGreeting(outreach.message) || outreach.message;
  const context = [];
  if (lead.company) {
    context.push(`I came across ${lead.company}${lead.source ? ` via ${lead.source}` : ''}.`);
  } else if (lead.source) {
    context.push(`I found you via ${lead.source}.`);
  }
  if (lead.notes) context.push(/[.!?]$/.test(lead.notes) ? lead.notes : `${lead.notes}.`);

  const message = [greeting, '', ...(context.length ? [context.join(' '), ''] : []), body]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_MESSAGE);

  return { ...lead, channel: outreach.channel, subject: outreach.subject, message };
}

function buildLeadDrafts({ outreach, leads = [], runDate = '' }) {
  return (leads || []).map((lead) => {
    const draft = personalizeDraft(outreach, lead);
    return {
      leadId: draft.id,
      name: draft.name,
      email: draft.email,
      handle: draft.handle,
      contact: draft.contact,
      company: draft.company,
      source: draft.source,
      notes: draft.notes,
      status: draft.status,
      channel: draft.channel,
      subject: draft.subject,
      message: draft.message,
      firstTouchOn: runDate || '',
      followUps: (outreach.followUps || []).map((f) => ({
        day: f.day,
        on: runDate ? addDays(runDate, f.day) : '',
        message: f.message
      }))
    };
  });
}

function renderOutreachMarkdown({ outreach, product, listing, storefrontLink, leads = [], drafts = null, runDate = '', sourceFile = 'leads.csv' }) {
  const link = String(storefrontLink || '').trim();
  const linkLine = link || '(paste your listing link here before sending)';
  const leadDrafts = drafts || (leads.length ? buildLeadDrafts({ outreach, leads, runDate }) : []);
  const segments = Array.isArray(outreach.segments) && outreach.segments.length
    ? outreach.segments
    : normalizeSegments([], { product, idea });
  const plan = normalizePlan(outreach.plan);
  const lines = [
    `# ${product.title} — first outreach`,
    '',
    `Channel: ${outreach.channel}`,
    `Target: ${outreach.targetBuyer}`,
    `Price to mention: $${Number(listing.priceUsd).toFixed(2)} USD`,
    `Link: ${linkLine}`,
    '',
    '## Outreach plan',
    '',
    ...plan.map((step, i) => `${i + 1}. ${step}`),
    '',
    '## Target customer types',
    '',
    ...segments.map((s) => `- **${s.type}** — ${s.pitch}`),
    '',
    '## Before you send (fill these in)',
    '',
    ...outreach.personalize.map((p) => `- [ ] ${p}`),
    '- [ ] Check the product is actually live at your storefront.',
    '',
    '## First message',
    '',
    `Subject: ${outreach.subject}`,
    '',
    outreach.message,
    '',
    '## Follow-ups',
    ''
  ];
  for (const f of outreach.followUps) {
    const when = runDate ? ` (${addDays(runDate, f.day)})` : '';
    lines.push(`**Day ${f.day}${when}**`, '', f.message, '');
  }

  if (leadDrafts.length) {
    lines.push(`## Leads from data/${sourceFile} (${leadDrafts.length})`, '');
    lines.push(
      'One draft per lead below. Contacts and context come straight from your file; nothing was invented.',
      ''
    );
    leadDrafts.forEach((draft, i) => {
      lines.push(`### ${i + 1}. ${draft.name || draft.contact || draft.leadId}`, '');
      lines.push(`- Lead: ${draft.leadId}`);
      lines.push(`- Contact: ${draft.contact || '(add an email or handle to data/' + sourceFile + ')'}`);
      if (draft.company) lines.push(`- Company: ${draft.company}`);
      if (draft.source) lines.push(`- Source: ${draft.source}`);
      if (draft.status) lines.push(`- Status: ${draft.status}`);
      lines.push(`- Price: $${Number(listing.priceUsd).toFixed(2)} USD`);
      lines.push(`- Link: ${linkLine}`);
      if (draft.firstTouchOn) lines.push(`- First touch: ${draft.firstTouchOn}`);
      if (draft.followUps.length) {
        lines.push(
          `- Follow-ups: ${draft.followUps
            .map((f) => `Day ${f.day}${f.on ? ` (${f.on})` : ''}`)
            .join(' · ')}`
        );
      }
      lines.push('', `**Subject:** ${draft.subject}`, '', draft.message, '');
      for (const f of draft.followUps) {
        lines.push(`**Follow-up — day ${f.day}${f.on ? ` (${f.on})` : ''}:** ${f.message}`, '');
      }
    });
  } else {
    lines.push('## Leads', '');
    lines.push(
      `No leads in data/${sourceFile} yet. Add rows with columns ${LEAD_COLUMNS.join(', ')} and run again to get one draft per lead.`,
      ''
    );
  }

  lines.push(
    '## Rules this draft follows',
    '',
    '- It says the product is new. No fake reviews, no invented results.',
    '- One ask per message.',
    '- Every follow-up can be stopped by the recipient.',
    '- UniBot never sends these for you; you copy, edit and send them yourself.',
    ''
  );
  return lines.join('\n');
}

function renderOutreachCsv({ outreach, drafts = null, leads = [], runDate = '' } = {}) {
  const leadDrafts = drafts || (leads && leads.length ? buildLeadDrafts({ outreach, leads, runDate }) : []);
  if (!leadDrafts.length) {
    // Legacy template row used when a seller has not supplied any leads yet.
    const rows = [['who', 'channel', 'first_sent_on', 'day_3', 'day_9', 'day_21', 'reply', 'notes'].join(',')];
    rows.push(['', outreach.channel, '', 'todo', 'todo', 'todo', '', '']);
    return rows.join('\n') + '\n';
  }
  const rows = [csvLine(OUTREACH_COLUMNS)];
  for (const draft of leadDrafts) {
    const followByDay = new Map((draft.followUps || []).map((f) => [f.day, f.on || '']));
    const followByIndex = draft.followUps || [];
    const dayDate = (day, idx) => followByDay.get(day) || (followByIndex[idx] && followByIndex[idx].on) || '';
    const noteBits = [];
    if (draft.source) noteBits.push(`source: ${draft.source}`);
    if (draft.notes) noteBits.push(draft.notes);
    if (draft.status && draft.status !== 'new') noteBits.push(`lead status: ${draft.status}`);
    rows.push(
      csvLine([
        draft.leadId,
        draft.name,
        draft.contact,
        draft.company,
        draft.channel,
        draft.subject,
        draft.firstTouchOn || '',
        dayDate(3, 0),
        dayDate(9, 1),
        dayDate(21, 2),
        'todo',
        '',
        noteBits.join(' | ')
      ])
    );
  }
  return rows.join('\n') + '\n';
}

/**
 * Turn pasted text into lead rows. Accepts a CSV header or plain lines in
 * the order name,email,handle,company,source,notes. UniBot only stores what
 * the user pastes; it never fetches or scrapes contact data.
 */
function parsePastedLeads(text) {
  const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n').trim();
  if (!raw) return [];
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  let header = null;
  if (lines.length) {
    const first = lines[0].toLowerCase();
    if (/(^|[,;\t])\s*(name|full_name|contact_name)\s*([,;\t]|$)/.test(first) || /(^|[,;\t])\s*email\s*([,;\t]|$)/.test(first)) {
      header = lines.shift();
    }
  }
  const sep = header && header.includes('\t') ? '\t' : header && header.includes(';') && !header.includes(',') ? ';' : ',';
  const norm = (line) => (sep === ',' ? line : line.split(sep).join(','));
  if (header) {
    return parseCsv([norm(header), ...lines.map(norm)].join('\n')).rows;
  }
  const keys = ['name', 'email', 'handle', 'company', 'source', 'notes'];
  return parseCsv([keys.join(','), ...lines.map(norm)].join('\n')).rows;
}

/** Merge pasted leads into data/leads.csv and return what changed. */
function savePastedLeads({ dataDir, text }) {
  const pasted = parsePastedLeads(text);
  if (!pasted.length) return { ok: false, error: 'paste at least one lead row first' };
  const existing = loadLeads({ dataDir });
  const existingRaw = existing.leads.map((l) => ({
    id: l.id,
    name: l.name,
    email: l.email,
    handle: l.handle,
    company: l.company,
    source: l.source,
    notes: l.notes,
    status: l.status
  }));
  const { leads, skipped } = normalizeLeads([...existingRaw, ...pasted]);
  const rows = [csvLine(LEAD_COLUMNS)];
  for (const l of leads) {
    rows.push(csvLine([l.id, l.name, l.email, l.handle, l.company, l.source, l.notes, l.status]));
  }
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'leads.csv'), rows.join('\n') + '\n', 'utf8');
  return {
    ok: true,
    added: Math.max(0, leads.length - existing.leads.length),
    total: leads.length,
    skipped,
    leadsFile: 'leads.csv'
  };
}

module.exports = {
  DEFAULT_FOLLOWUP_DAYS,
  DEFAULT_PLAN,
  LEAD_COLUMNS,
  OUTREACH_COLUMNS,
  normalizeOutreach,
  normalizeSegments,
  normalizePlan,
  normalizeLeads,
  loadLeads,
  parsePastedLeads,
  savePastedLeads,
  renderLeadsTemplate,
  buildLeadDrafts,
  addDays,
  renderOutreachMarkdown,
  renderOutreachCsv
};
