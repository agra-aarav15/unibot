'use strict';

/**
 * Local chat.
 *
 * One message in, one reply out. The reply comes from the provider picked in
 * Settings. On the offline sample provider the reply is a labelled prewritten
 * message so nobody mistakes it for a real model answer.
 */

const SYSTEM = [
  'You are UniBot, a private, self-hosted assistant made by Aarav Agrawal.',
  'Be direct, practical and brief. Use plain words and short sentences.',
  'You help with research, coding, marketing, sales, operations and finance for small work.',
  'Never claim to have done something you did not do.'
].join(' ');

function offlineReply(message) {
  const clean = String(message || '').replace(/\s+/g, ' ').trim();
  const clipped = clean.length > 160 ? clean.slice(0, 157) + '...' : clean;
  return [
    'UniBot is on the offline sample, so this reply is prewritten.',
    '',
    'You said: "' + clipped + '"',
    '',
    'For real answers, open Settings and pick Ollama on this PC, or add a free key for Groq or Gemini. Then send your message again.'
  ].join('\n');
}

async function chatReply({ provider, message, history = [] }) {
  if (!provider) throw new Error('Finish setup first, then try again.');
  if (provider.name === 'stub') return offlineReply(message);

  const recent = (Array.isArray(history) ? history : [])
    .slice(-12)
    .map((m) => (m.role === 'assistant' ? 'UniBot: ' : 'User: ') + String(m.content || ''));
  const prompt = recent.concat(['User: ' + message, 'UniBot:']).join('\n\n');
  const text = await provider.complete({ system: SYSTEM, prompt });
  const reply = String(text || '').trim();
  if (!reply) throw new Error('The model returned an empty reply.');
  return reply;
}

module.exports = { chatReply, offlineReply, SYSTEM };
