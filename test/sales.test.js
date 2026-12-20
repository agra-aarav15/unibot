'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeOutreach, renderOutreachMarkdown, renderOutreachCsv, DEFAULT_FOLLOWUP_DAYS } = require('../src/sales');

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