'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  normalizeOutreach,
  normalizeLeads,
  loadLeads,
  buildLeadDrafts,
  addDays,
  renderOutreachMarkdown,
  renderOutreachCsv,
  LEAD_COLUMNS,
  OUTREACH_COLUMNS,
  DEFAULT_FOLLOWUP_DAYS
} = require('../src/sales');

const product = { title: 'Freelance Bookkeeping Playbook' };
const idea = { niche: 'freelance bookkeeping', buyer: 'solo bookkeepers', painPoint: 'invoices go out late' };
const listing = { priceUsd: 9 };

test('sales: a well-formed model answer is kept as written', () => {
  const out = normalizeOutreach(
    {
      channel: 'dm',
      targetBuyer: 'bookkeepers with 3-10 clients',
      subject: 'A close checklist',
      message: 'Hi, here is a checklist.',
      followUps: [{ day: 4, message: 'One more note.' }],
      personalize: ['Use their name.']
    },
    { product, idea, listing }
  );
  assert.equal(out.channel, 'dm');
  assert.equal(out.subject, 'A close checklist');
  assert.equal(out.followUps.length, 1);
  assert.equal(out.followUps[0].day, 4);
});

test('sales: a broken model answer still yields a sendable draft', () => {
  const out = normalizeOutreach(null, { product, idea, listing });
  assert.equal(out.channel, 'email');
  assert.ok(out.message.includes(product.title));
  assert.equal(out.followUps.length, DEFAULT_FOLLOWUP_DAYS.length);
  assert.deepEqual(out.followUps.map((f) => f.day), DEFAULT_FOLLOWUP_DAYS);
  assert.ok(out.personalize.length >= 1);
  assert.equal(out.targetBuyer, idea.buyer);
});

test('sales: unknown channel and junk follow-ups are normalized, not thrown', () => {
  const out = normalizeOutreach(
    {
      channel: 'carrier-pigeon',
      followUps: ['plain string follow-up', { message: 'no day given' }, { day: 2 }, null],
      personalize: ['  trim me  ', '', 42]
    },
    { product, idea, listing }
  );
  assert.equal(out.channel, 'email');
  assert.equal(out.followUps.length, 2);
  assert.equal(out.followUps[0].message, 'plain string follow-up');
  assert.ok(out.followUps[1].day >= 1);
  assert.ok(out.personalize.includes('trim me'));
});

test('sales: the markdown carries the honest rules and a link slot', () => {
  const out = normalizeOutreach({}, { product, idea, listing });
  const md = renderOutreachMarkdown({ outreach: out, product, listing, storefrontLink: '' });
  assert.match(md, /first outreach/);
  assert.match(md, /paste your listing link here/);
  assert.match(md, /says the product is new/i);
  assert.match(md, /never sends these for you/);

  const withLink = renderOutreachMarkdown({ outreach: out, product, listing, storefrontLink: 'https://me.gumroad.com/l/x' });
  assert.match(withLink, /https:\/\/me\.gumroad\.com\/l\/x/);
});

test('sales: the csv has one tracking row with the channel', () => {
  const out = normalizeOutreach({ channel: 'forum' }, { product, idea, listing });
  const rows = renderOutreachCsv({ outreach: out }).trim().split(/\r?\n/);
  assert.equal(rows[0], 'who,channel,first_sent_on,day_3,day_9,day_21,reply,notes');
  assert.match(rows[1], /,forum,/);
});

test('sales: leads normalize aliases, skip duplicates and do-not-contact rows', () => {
  const { leads, skipped } = normalizeLeads([
    { name: 'Priya Shah', email: 'PRIYA@Example.com ', company: 'Shah Books', source: 'LinkedIn', notes: 'Asked about close checklists' },
    { contact_name: 'Priya duplicate', 'e-mail': 'priya@example.com' },
    { handle: '@marco_designs', org: 'Marco Studio', status: 'new' },
    { name: 'Blocked', email: 'blocked@example.com', status: 'Do Not Contact' },
    { name: '', email: '', handle: '' },
    { lead_id: 'custom-1', name: 'Sam', handle: '@marco_designs' }
  ]);
  assert.equal(leads.length, 2);
  assert.equal(leads[0].id, 'priya-example-com');
  assert.equal(leads[0].email, 'priya@example.com');
  assert.equal(leads[0].company, 'Shah Books');
  assert.equal(leads[0].contact, 'priya@example.com');
  assert.equal(leads[0].status, 'new');
  assert.equal(leads[1].id, 'marco-designs');
  assert.equal(leads[1].contact, '@marco_designs');
  assert.equal(leads[1].company, 'Marco Studio');
  assert.deepEqual(skipped.map((s) => s.row), [3, 5, 6, 7]);
  assert.match(skipped[0].reason, /duplicate/);
  assert.match(skipped[1].reason, /do_not_contact/);
});

test('sales: loadLeads creates a header-only template, then reads quoted CSV', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unibot-leads-'));
  try {
    const first = loadLeads({ dataDir: root });
    assert.equal(first.created, true);
    assert.deepEqual(first.leads, []);
    assert.equal(fs.readFileSync(path.join(root, 'leads.csv'), 'utf8'), LEAD_COLUMNS.join(',') + '\n');

    fs.writeFileSync(
      path.join(root, 'leads.csv'),
      '\uFEFFid,name,email,handle,company,source,notes,status\r\n' +
        'L-1,Priya Shah,priya@example.com,,Shah Bookkeeping,LinkedIn,"Asked about ""monthly close""",new\r\n' +
        'L-2,,,marco_designs,Marco Studio,Instagram,,new\r\n',
      'utf8'
    );
    const second = loadLeads({ dataDir: root });
    assert.equal(second.created, false);
    assert.equal(second.leads.length, 2);
    assert.equal(second.leads[0].notes, 'Asked about "monthly close"');
    assert.equal(second.leads[1].contact, 'marco_designs');
    assert.match(addDays('2026-12-20', 21), /^2027-01-10$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sales: each lead gets a personalized draft and a dated tracker row', () => {
  const out = normalizeOutreach(
    {
      channel: 'email',
      subject: 'A close checklist for bookkeepers',
      message: 'Hi — I made a close checklist for bookkeepers. It is new, no reviews yet.',
      followUps: [
        { day: 3, message: 'Short nudge.' },
        { day: 9, message: 'Last note from me.' }
      ]
    },
    { product, idea, listing }
  );
  const leads = normalizeLeads([
    { id: 'L-1', name: 'Priya Shah', email: 'priya@example.com', company: 'Shah Bookkeeping', source: 'LinkedIn', notes: 'Asked about close checklists' },
    { id: 'L-2', handle: 'marco_designs', company: 'Marco Studio', source: 'Instagram' }
  ]).leads;
  const runDate = '2026-12-20';
  const drafts = buildLeadDrafts({ outreach: out, leads, runDate });

  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].leadId, 'L-1');
  assert.equal(drafts[0].contact, 'priya@example.com');
  assert.match(drafts[0].message, /^Hi Priya,/);
  assert.match(drafts[0].message, /Shah Bookkeeping via LinkedIn/);
  assert.match(drafts[0].message, /Asked about close checklists\./);
  assert.ok(drafts[0].message.indexOf('Shah Bookkeeping') < drafts[0].message.indexOf('I made a close checklist'));
  assert.deepEqual(
    drafts[0].followUps.map((f) => [f.day, f.on]),
    [
      [3, '2026-12-23'],
      [9, '2026-12-29']
    ]
  );
  assert.match(drafts[1].message, /^Hi,/);
  assert.match(drafts[1].message, /Marco Studio via Instagram/);

  const md = renderOutreachMarkdown({
    outreach: out,
    product,
    listing,
    storefrontLink: 'https://me.gumroad.com/l/close',
    leads,
    drafts,
    runDate
  });
  assert.match(md, /## Leads from data\/leads\.csv \(2\)/);
  assert.match(md, /### 1\. Priya Shah/);
  assert.match(md, /- Contact: priya@example\.com/);
  assert.match(md, /- Price: \$9\.00 USD/);
  assert.match(md, /- Link: https:\/\/me\.gumroad\.com\/l\/close/);
  assert.match(md, /\*\*Follow-up — day 3 \(2026-12-23\):\*\* Short nudge\./);
  assert.match(md, /### 2\. marco_designs/);

  const csv = renderOutreachCsv({ outreach: out, drafts, runDate });
  const rows = csv.trim().split(/\r?\n/);
  assert.equal(rows.length, 3);
  assert.equal(rows[0], OUTREACH_COLUMNS.join(','));
  assert.match(rows[1], /^L-1,Priya Shah,priya@example\.com,Shah Bookkeeping,email,A close checklist for bookkeepers,2026-12-20,2026-12-23,2026-12-29,,todo,,/);
  assert.match(rows[1], /source: LinkedIn \| Asked about close checklists$/);
  assert.match(rows[2], /^L-2,,marco_designs,Marco Studio,email,/);
});