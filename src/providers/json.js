'use strict';

/**
 * Models wrap JSON in prose, fences, or trailing commas. Try hard, but never
 * throw from here — callers decide whether a fallback is acceptable.
 */
function parseJsonLoose(text) {
  if (text == null) return null;
  if (typeof text === 'object') return text;
  let s = String(text).trim();

  // Strip ```json ... ``` fences.
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();

  const candidates = [s];

  // Slice from the first { or [ to the matching last } or ].
  const firstBrace = s.indexOf('{');
  const firstBracket = s.indexOf('[');
  let start = -1;
  if (firstBrace === -1) start = firstBracket;
  else if (firstBracket === -1) start = firstBrace;
  else start = Math.min(firstBrace, firstBracket);

  if (start > 0) {
    const lastBrace = s.lastIndexOf('}');
    const lastBracket = s.lastIndexOf(']');
    const end = Math.max(lastBrace, lastBracket);
    if (end > start) candidates.push(s.slice(start, end + 1));
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      try {
        return JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1'));
      } catch {
        /* keep trying */
      }
    }
  }
  return null;
}

module.exports = { parseJsonLoose };