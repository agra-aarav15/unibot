'use strict';

/**
 * Sales outreach for a product UniBot just built.
 *
 * UniBot has no sending channel and no contact list: it will never email or DM
 * anyone for the user. What it can do is write the first message and a short
 * follow-up cadence, plus a sheet to track who was actually contacted — the
 * part a person would otherwise start from a blank page.
 *
 * Everything here is text. `renderOutreachMarkdown` is what the user copies
 * from, and every draft carries a reminder to fill in the personal lines.
 */

const DEFAULT_FOLLOWUP_DAYS = [3, 9, 21];
const MAX_MESSAGE = 4_000;

function clean(value, max) {
  return String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max);
}

/**
 * Take whatever a model returned and force the shape the dashboard and the
 * markdown expect. A weak model returning half the fields still yields a usable
 * draft: the missing follow-ups fall back to fixed gaps.
 */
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

function renderOutreachMarkdown({ outreach, product, listing, storefrontLink }) {
  const link = String(storefrontLink || '').trim();
  const linkLine = link || '(paste your listing link here before sending)';
  const lines = [
    `# ${product.title} — first outreach`,
    '',
    `Channel: ${outreach.channel}`,
    `Target: ${outreach.targetBuyer}`,
    `Price to mention: $${Number(listing.priceUsd).toFixed(2)} USD`,
    `Link: ${linkLine}`,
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
    lines.push(`**Day ${f.day}**`, '', f.message, '');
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

function renderOutreachCsv({ outreach }) {
  const rows = [['who', 'channel', 'first_sent_on', 'day_3', 'day_9', 'day_21', 'reply', 'notes'].join(',')];
  rows.push(['', outreach.channel, '', 'todo', 'todo', 'todo', '', '']);
  return rows.join('\n') + '\n';
}

module.exports = {
  DEFAULT_FOLLOWUP_DAYS,
  normalizeOutreach,
  renderOutreachMarkdown,
  renderOutreachCsv
};