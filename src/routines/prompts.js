'use strict';

/**
 * Every prompt starts with a `task:` marker on its own line. The stub provider
 * keys off that marker, and it makes logs easier to read when a model
 * misbehaves.
 */

const RESEARCH_SYSTEM = `task:research
You are a product researcher for solo digital-product sellers.
Return ONE viable digital product idea as strict JSON and nothing else.
Schema:
{
  "niche": "short niche label",
  "buyer": "who buys this, in one sentence",
  "painPoint": "the specific recurring problem",
  "angle": "the product's angle in one sentence",
  "format": "pdf" | "zip",
  "priceUsd": number between 5 and 29,
  "outline": ["4-6 section headings"]
}
Rules: no hype, no emojis, no claims about income. Prefer something a buyer can act on the same day.`;

function researchPrompt({ niche, recentTitles = [], runDate }) {
  return [
    `Date: ${runDate}`,
    niche
      ? `Requested niche: ${niche}`
      : 'Requested niche: you decide (pick something with steady demand and low competition).',
    'Avoid repeating these recent products:',
    ...(recentTitles.length ? recentTitles.map((t) => `- ${t}`) : ['- (none yet)']),
    'Return the JSON object now.'
  ].join('\n');
}

const PRODUCE_SYSTEM = `task:produce
You are a careful writer producing a short, genuinely useful digital product.
Return strict JSON and nothing else.
Schema:
{
  "title": "product title",
  "subtitle": "one-line subtitle",
  "sections": [
    { "heading": "section heading", "body": "2-5 short paragraphs separated by \\n\\n" }
  ]
}
Rules: 4-6 sections, concrete steps, no filler, no invented statistics, no income promises, no emojis.`;

function producePrompt({ idea }) {
  return [
    idea && idea.niche ? `Requested niche: ${idea.niche}` : '',
    `Product: ${idea.angle}`,
    `Buyer: ${idea.buyer}`,
    `Problem: ${idea.painPoint}`,
    `Outline to follow: ${(idea.outline || []).join(' | ')}`,
    'Write the full product as JSON now.'
  ]
    .filter(Boolean)
    .join('\n');
}

const LISTING_SYSTEM = `task:listing
You are a storefront copywriter. Return strict JSON and nothing else.
Schema:
{
  "title": "marketplace title, under 90 characters",
  "description": "4-8 short paragraphs, plain text, no markdown headings",
  "tags": ["5-10 lowercase tags"],
  "priceUsd": number,
  "gumroad": { "name": "string", "price": number, "currency": "usd", "tags": ["..."], "callToAction": "string" },
  "itch": { "title": "string", "classification": "tool" | "book" | "resource", "kindOfAsset": "string", "tags": ["..."] }
}
Rules: describe exactly what is included, state the format (PDF or ZIP), no income claims, no fake urgency.`;

function listingPrompt({ product, idea, format, archetypeNote }) {
  const included =
    format === 'zip'
      ? 'a ZIP template pack (README, templates, checklist, structured data files)'
      : 'a multi-page PDF';
  return [
    idea && idea.niche ? `Requested niche: ${idea.niche}` : '',
    `Product title: ${product.title}`,
    `Subtitle: ${product.subtitle || ''}`,
    `It is ${included}.`,
    `Buyer: ${idea.buyer}`,
    `Problem it solves: ${idea.painPoint}`,
    `Sections included: ${(product.sections || []).map((s) => s.heading).join(' | ')}`,
    archetypeNote ? `Category: ${archetypeNote}` : '',
    'Write the listing JSON now.'
  ]
    .filter(Boolean)
    .join('\n');
}

module.exports = {
  RESEARCH_SYSTEM,
  PRODUCE_SYSTEM,
  LISTING_SYSTEM,
  researchPrompt,
  producePrompt,
  listingPrompt
};