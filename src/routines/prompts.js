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

const SALES_SYSTEM = `task:sales
You write first-touch outreach for a solo seller who sends every message by hand.
Return strict JSON and nothing else.
Schema:
{
  "channel": "email" | "dm" | "forum",
  "targetBuyer": "who this message is for, one sentence",
  "segments": [ { "type": "a customer type", "pitch": "one or two sentences written for this type" } ],
  "plan": ["4-6 short steps the seller follows to send outreach by hand"],
  "subject": "subject line for the first message, under 70 characters",
  "message": "the first outreach message, 60-120 words, plain text",
  "followUps": [ { "day": number, "message": "one short follow-up, under 60 words" } ],
  "personalize": ["2-3 things the sender should fill in before sending"]
}
Rules: give 3 target customer types with a different short pitch for each. Give exactly 3 follow-ups at increasing gaps, no hype, no income claims, no fake familiarity,
no emojis. It must be honest that the product is new. One clear ask per message. Never suggest scraping personal contact data.`;

function salesPrompt({ product, idea, listing, link }) {
  return [
    `Product: ${product.title}`,
    `One-line pitch: ${product.subtitle || idea.angle}`,
    `Buyer: ${idea.buyer}`,
    `Problem it solves: ${idea.painPoint}`,
    `Price: $${String(listing.priceUsd)}`,
    `Where it is listed: ${listing.gumroad?.name ? 'Gumroad' : 'a storefront'}`,
    link ? `Link to use: ${link}` : 'Link: the seller will paste their own storefront link.',
    'Write the outreach JSON now.'
  ].join('\n');
}

module.exports = {
  RESEARCH_SYSTEM,
  PRODUCE_SYSTEM,
  LISTING_SYSTEM,
  SALES_SYSTEM,
  researchPrompt,
  producePrompt,
  listingPrompt,
  salesPrompt
};