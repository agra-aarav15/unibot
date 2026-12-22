'use strict';

/**
 * Deterministic offline provider.
 *
 * Used by tests and by `--provider stub` dry runs so the whole pipeline can be
 * exercised without Ollama or a key. It returns well-formed JSON for the three
 * prompts the routine sends, keyed by the `task` marker embedded in the system
 * prompt. Never presented as a real run in the dashboard.
 */

const SAMPLE_TOPICS = [
  {
    niche: 'freelance bookkeeping',
    painPoint: 'Invoices go out late because the monthly close ritual is ad hoc',
    angle: 'A one-page close checklist plus invoice schedule that small bookkeepers can reuse every month',
    audience: 'Solo bookkeepers and fractional CFOs serving 3-10 small clients'
  },
  {
    niche: 'notion for students',
    painPoint: 'Semester notes scatter across apps and nothing is reviewable in week 12',
    angle: 'A weekly review template set that turns lecture notes into exam-ready summaries',
    audience: 'University students managing four or more courses'
  },
  {
    niche: 'etsy digital sellers',
    painPoint: 'Listings get traffic but no sales because the first image and title do too little',
    angle: 'A listing audit worksheet with a scoring rubric and rewrite prompts',
    audience: 'New Etsy sellers publishing printable and template products'
  },
  {
    niche: 'solo consultants',
    painPoint: 'Proposal writing restarts from a blank page every time',
    angle: 'A proposal skeleton with scope, pricing tiers and a follow-up cadence',
    audience: 'Independent consultants selling project work'
  }
];

function hashSeed(seed) {
  const s = String(seed || '');
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  return hash;
}

function pickTopic(seed) {
  return SAMPLE_TOPICS[hashSeed(seed) % SAMPLE_TOPICS.length];
}

function detectTask(system, prompt) {
  const haystack = `${system}\n${prompt}`.toLowerCase();
  if (haystack.includes('task:research')) return 'research';
  if (haystack.includes('task:produce')) return 'produce';
  if (haystack.includes('task:listing')) return 'listing';
  if (haystack.includes('task:sales')) return 'sales';
  return 'unknown';
}

/**
 * One stub "session" per niche: research, produce and listing all come back
 * describing the same product, the way a real model would. The niche in the
 * prompt wins; otherwise the topic is derived from `niche` then the prompt.
 *
 * When the user names a niche we never swap in an unrelated sample topic, so a
 * dry run against "etsy digital sellers" produces an Etsy product, not
 * whatever topic happened to hash out.
 */
function topicFor({ niche, prompt }) {
  const requested = extractRequestedNiche(prompt) || niche;
  if (requested) {
    const stated = requested.toLowerCase().trim();
    const known = SAMPLE_TOPICS.find(
      (t) => t.niche === stated || stated.includes(t.niche) || t.niche.includes(stated)
    );
    return {
      requested,
      topic: known || {
        niche: requested,
        painPoint: `The same ${requested} task restarts from a blank page every cycle`,
        angle: `A reusable ${requested} workflow with a checklist that survives a busy week`,
        audience: `People working in ${requested} who handle this themselves`
      }
    };
  }
  return {
    requested: null,
    topic: pickTopic(String(prompt).slice(0, 120))
  };
}

function extractRequestedNiche(prompt) {
  const m = String(prompt).match(/Requested niche:\s*(.+)/i);
  if (!m) return null;
  const value = m[1].trim();
  if (/^you decide/i.test(value)) return null;
  return value.split(/[.;\n]/)[0].trim();
}

function createStubProvider({ niche = '', model = 'stub-deterministic' } = {}) {
  let sessionRequested = null;
  let sessionTopic = null;

  return {
    name: 'stub',
    model,
    isConfigured() {
      return true;
    },
    async probe() {
      return { ok: true, detail: 'Stub provider (offline). Output is deterministic sample content.' };
    },
    async complete({ system = '', prompt = '' }) {
      const task = detectTask(system, prompt);
      const explicit = extractRequestedNiche(prompt);
      let requested;
      let topic;
      if (explicit || niche) {
        ({ requested, topic } = topicFor({ niche, prompt }));
        sessionRequested = requested;
        sessionTopic = topic;
      } else if (task !== 'research' && sessionTopic) {
        requested = sessionRequested;
        topic = sessionTopic;
      } else {
        ({ requested, topic } = topicFor({ niche, prompt }));
        sessionRequested = requested;
        sessionTopic = topic;
      }
      const productTitle = `${titleCase(requested || topic.niche)} Playbook`;

      if (task === 'research') {
        return JSON.stringify(
          {
            niche: requested || topic.niche,
            buyer: topic.audience,
            painPoint: topic.painPoint,
            angle: topic.angle,
            format: 'pdf',
            priceUsd: 9,
            outline: [
              'Why this problem keeps recurring',
              'The five-step workflow',
              'A worked example with real numbers',
              'Checklist you can reuse monthly',
              'Common mistakes and how to avoid them'
            ]
          },
          null,
          2
        );
      }

      if (task === 'produce') {
        return JSON.stringify(
          {
            title: productTitle,
            subtitle: 'A short, reusable workflow you can run every month',
            sections: [
              {
                heading: 'Why this problem keeps recurring',
                body:
                  'Most small operators treat this as a one-off task, so it restarts from scratch every cycle. ' +
                  'The fix is a written workflow with a fixed order of steps and a checklist that survives a busy week.'
              },
              {
                heading: 'The five-step workflow',
                body:
                  '1. Capture everything in one inbox.\n2. Close the loop on anything older than seven days.\n' +
                  '3. Run the numbers in a single sheet.\n4. Send the one message that unblocks the client.\n5. File the result where next month can find it.'
              },
              {
                heading: 'Worked example',
                body:
                  'A solo operator with four retainer clients spent 90 minutes a month rebuilding this from memory. ' +
                  'Working from the checklist cut it to 25 minutes and ended two late invoices a quarter.'
              },
              {
                heading: 'Reusable checklist',
                body:
                  '- [ ] Everything from last cycle is filed\n- [ ] Numbers reconcile to the bank feed\n' +
                  '- [ ] One message sent per open item\n- [ ] Next cycle date booked'
              },
              {
                heading: 'Common mistakes',
                body:
                  'Waiting for perfect data, skipping the written handoff, and letting the checklist grow past one page.'
              },
              {
                heading: 'What to change for your own business',
                body:
                  'Swap the example client names, replace the numbers with your own, and keep the order of steps. ' +
                  'The order is what makes it reusable.'
              }
            ]
          },
          null,
          2
        );
      }

      if (task === 'listing') {
        return JSON.stringify(
          {
            title: `${productTitle} — Reusable Monthly Workflow (PDF)`,
            description:
              `${productTitle} turns a task you currently improvise every month into a repeatable routine.\n\n` +
              'What you get:\n- 6-section PDF playbook\n- One-page checklist\n- Worked example you can copy\n\n' +
              'Who it is for: ' +
              topic.audience +
              '.\n\n' +
              'Written to be read in one sitting and used the same day.',
            tags: ['digital product', 'template', nicheTag(requested || topic.niche), 'workflow', 'checklist', 'pdf', 'productivity'],
            priceUsd: 9,
            gumroad: {
              name: `${productTitle} (PDF)`,
              price: 9,
              currency: 'usd',
              tags: ['template', 'pdf', nicheTag(requested || topic.niche)],
              callToAction: 'I want this'
            },
            itch: {
              title: `${productTitle} — PDF workflow`,
              classification: 'tool',
              kindOfAsset: 'templates',
              tags: ['template', 'pdf', 'productivity']
            }
          },
          null,
          2
        );
      }

      if (task === 'sales') {
        return JSON.stringify(
          {
            channel: 'email',
            targetBuyer: topic.audience,
            segments: [
              {
                type: topic.audience,
                pitch: `${productTitle} is a new guide that fixes ${topic.painPoint.toLowerCase()} and is ready to use the same day.`
              },
              {
                type: `New ${topic.niche} sellers`,
                pitch: `A reusable workflow with a checklist, so your first sale goes out on time instead of from a blank page.`
              },
              {
                type: `Repeat operators in ${topic.niche}`,
                pitch: `One short file you open every cycle. No subscription, no setup, just the same checklist that already works.`
              }
            ],
            plan: [
              'Pick the customer types that fit this product best.',
              'Paste leads you found yourself into data/leads.csv. Never scrape personal contact data.',
              'Fill in the personal lines for each lead before you send.',
              'Send the first message by hand, then follow up on day 3, 9 and 21 unless they reply or opt out.',
              'Track replies in outreach.csv and stop for anyone who says no.'
            ],
            subject: `A small thing that fixes ${topic.niche} every month`,
            message:
              `Hi — I put together ${productTitle}, a $9 guide for ${topic.audience.toLowerCase()}. ` +
              `It covers the exact problem you already know: ${topic.painPoint.toLowerCase()}. ` +
              'It is brand new, so there are no reviews yet — the listing page shows everything inside, ' +
              'including the full checklist and a worked example.\n\n' +
              'If that sounds useful, the link is below. If not, no follow-up needed and I will not chase you.',
            followUps: [
              { day: 3, message: 'Quick follow-up on the checklist guide I sent. Happy to answer one question before you decide.' },
              { day: 9, message: 'The guide is still up. If the timing is wrong, tell me and I will stop here.' },
              { day: 21, message: 'Last note from me. If it would help, reply with the one step in your monthly routine that breaks most often and I will point you at the section that covers it.' }
            ],
            personalize: [
              'Replace the greeting with the person’s first name.',
              'Mention the specific moment you saw their work or question.',
              'Paste your real storefront link where the draft says “link below”.'
            ]
          },
          null,
          2
        );
      }

      return 'Stub provider has no canned answer for this prompt.';
    }
  };
}

function titleCase(s) {
  return String(s)
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function nicheTag(niche) {
  return String(niche).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

module.exports = { createStubProvider, SAMPLE_TOPICS };