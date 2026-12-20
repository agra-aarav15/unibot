'use strict';

/**
 * The six-agent team.
 *
 * An idea becomes a small org chart. Every agent owns one job, one dashboard
 * and one output. `engine` says what UniBot can honestly do about that job:
 *
 *   'wired'      -> the agent runs on the real engine; outputs are saved.
 *   'not-wired'  -> the agent has a task and a dashboard, but nothing runs it yet.
 *
 * All six are wired. Sales and finance still do not send or read anything from
 * a seller account: sales drafts one message per lead the user keeps in
 * data/leads.csv (the user sends them by hand), and finance computes fees,
 * margin and break-even from editable assumptions, then totals the invoice
 * ledger the user keeps in data/invoices.csv. Nothing is invented when those
 * files are empty.
 *
 * Nothing outside this file should hardcode the roster.
 */

const AGENTS = [
  {
    id: 'research',
    name: 'Market Research',
    role: 'Find the buyer, the pain and the angle',
    engine: 'wired',
    engineNote:
      'Runs the real research step on your configured model and saves the idea brief as this agent’s output.',
    icon: 'M4 5a2 2 0 0 1 2-2h8l4 4v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5Zm10 0v4h4M8 12h8M8 16h5'
  },
  {
    id: 'coding',
    name: 'Coding',
    role: 'Turn the brief into a working product',
    engine: 'wired',
    engineNote:
      'Runs the real build step and writes the artifact (PDF or ZIP pack) into the outbox.',
    icon: 'M8 6 3 12l5 6M16 6l5 6-5 6M13 4l-2 16'
  },
  {
    id: 'marketing',
    name: 'Marketing',
    role: 'Write the storefront listing',
    engine: 'wired',
    engineNote:
      'Runs the real listing step and writes the Gumroad ready copy plus the itch.io fallback.',
    icon: 'M3 11v3a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1Zm13-2a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12'
  },
  {
    id: 'sales',
    name: 'Sales',
    role: 'Turn the listing into the first conversations',
    engine: 'wired',
    engineNote:
      'Reads your lead list from data/leads.csv, drafts a first message plus follow-ups per lead and writes outreach.md and outreach.csv. It never sends anything: you copy, edit and send by hand.',
    icon: 'M4 19V9m5 10V5m5 14v-7m5 7V3'
  },
  {
    id: 'operations',
    name: 'Operations',
    role: 'Keep the daily run on schedule',
    engine: 'wired',
    engineNote:
      'Runs for real: the queue, the daily schedule, retries and crash recovery. Output is the job queue.',
    icon: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm9 4-2.1-1.2.3-2.4-2.2-1.1-.3-2.4-2.4-.5-1.2-2.1-2.4.3-1.6-1.8-1.9 1.5-2.4-.6-1.4 2'
  },
  {
    id: 'finance',
    name: 'Finance',
    role: 'Price the product and track what it earns',
    engine: 'wired',
    engineNote:
      'Works out fees, margin, break-even and a six-month forecast, then reads your invoice ledger in data/invoices.csv and writes real totals to totals.csv plus invoices.csv, pricing.csv, forecast.csv and finance.md. With no invoices logged, demand stays a labelled forecast.',
    icon: 'M3 17l6-6 4 4 7-8M14 7h6v6'
  }
];

const TEAM_TASK = {
  research: 'Research the buyer, the recurring pain and a product angle for this idea. Save a one-page brief.',
  coding: 'Build the product the brief calls for and write the ready-to-sell file.',
  marketing: 'Write the storefront title, description, tags and price for the finished product.',
  sales: 'Draft the first outreach message and a three-touch follow-up for early buyers.',
  operations: 'Queue the daily run, keep it on schedule, retry failures and recover after a crash.',
  finance: 'Set a starting price and keep a running count of units sold and money earned.'
};

const AGENT_IDS = AGENTS.map((a) => a.id);

function getAgent(id) {
  return AGENTS.find((a) => a.id === id) || null;
}

/** A fresh, unsaved roster with every agent at its honest starting point. */
function blankAgents() {
  return AGENTS.map((agent) => ({
    id: agent.id,
    status: 'idle',
    task: TEAM_TASK[agent.id],
    output: null,
    error: null,
    updatedAt: null
  }));
}

/** Fill saved rows over the roster so a stored team always has all six agents. */
function mergeAgents(saved) {
  const byId = new Map((Array.isArray(saved) ? saved : []).map((a) => [a && a.id, a]));
  return blankAgents().map((agent) => {
    const hit = byId.get(agent.id);
    if (!hit) return agent;
    return {
      id: agent.id,
      status: typeof hit.status === 'string' ? hit.status : agent.status,
      task: typeof hit.task === 'string' && hit.task ? hit.task : agent.task,
      output: hit.output && typeof hit.output === 'object' ? hit.output : null,
      error: hit.error ? String(hit.error) : null,
      updatedAt: hit.updatedAt || null
    };
  });
}

module.exports = { AGENTS, AGENT_IDS, TEAM_TASK, getAgent, blankAgents, mergeAgents };