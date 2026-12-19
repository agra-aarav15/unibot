'use strict';

/**
 * Idea -> team.
 *
 * A user types one sentence about what they want to build. This module turns
 * that into six agent records, runs the agents that are actually wired to the
 * engine, and records honest status for the rest.
 *
 * Storage: settings key `team` in SQLite. Shape:
 *   {
 *     idea: string,
 *     startedAt: ISO-8601,
 *     finishedAt: ISO-8601 | null,
 *     runId: string | null,
 *     runDate: 'YYYY-MM-DD' | null,
 *     agents: [{ id, status, task, output, error, updatedAt }]
 *   }
 *
 * Output dictionaries are what the dashboards render:
 *   research -> { niche, buyer, painPoint, angle, format, priceUsd, outline[] }
 *   coding   -> { artifact, outboxDir, format, title, priceUsd, sections, files[] }
 *   marketing-> { title, description, tags[], priceUsd, gumroad, itch }
 *   operations-> { queuedJobs, runsToday, pending, lastRunAt, scheduleHour }
 */

const { AGENT_IDS, getAgent, mergeAgents } = require('./agents');
const { localDateKey } = require('../core/scheduler');
// Loaded eagerly on purpose. src/routines/run.js also pulls src/team/team.js
// (for its own imports), so a lazy require here would hand back a partial
// module on whichever side wins the race.
const { runRoutine } = require('../routines/run');

const TEAM_KEY = 'team';
const MAX_IDEA = 400;
const NOT_WIRED_MESSAGE = 'Not wired yet — this agent has a task and a dashboard, but nothing runs it in v0.1.';

function cleanIdea(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_IDEA);
}

/**
 * A fresh, unsaved roster with every agent at its honest starting point:
 * the ones the engine cannot run already say so before any idea is typed.
 */
function emptyTeam() {
  const at = new Date().toISOString();
  return {
    idea: '',
    startedAt: null,
    finishedAt: null,
    runId: null,
    runDate: null,
    agents: mergeAgents([]).map((agent) =>
      getAgent(agent.id).engine === 'not-wired'
        ? { ...agent, status: 'not-wired', output: { note: NOT_WIRED_MESSAGE }, updatedAt: at }
        : agent
    )
  };
}

function loadTeam(store) {
  const saved = store.getSetting(TEAM_KEY, null);
  if (!saved || typeof saved !== 'object') return emptyTeam();
  return {
    idea: typeof saved.idea === 'string' ? saved.idea : '',
    startedAt: saved.startedAt || null,
    finishedAt: saved.finishedAt || null,
    runId: saved.runId || null,
    runDate: saved.runDate || null,
    agents: mergeAgents(saved.agents)
  };
}

/** Write one agent's row inside the stored team, leaving the others untouched. */
function patchAgent(store, id, patch) {
  if (!getAgent(id)) return loadTeam(store);
  const team = loadTeam(store);
  team.agents = team.agents.map((agent) =>
    agent.id === id
      ? {
          ...agent,
          ...patch,
          id,
          updatedAt: patch.updatedAt || new Date().toISOString()
        }
      : agent
  );
  store.setSetting(TEAM_KEY, team);
  return team;
}

/**
 * Start a team for an idea.
 *
 * The roster is written before any work begins, so a crash mid-run still
 * leaves every agent's task on the dashboard. Agents that are not wired are
 * parked at `not-wired` immediately, with the reason attached.
 */
function startTeam(store, { idea }) {
  const cleaned = cleanIdea(idea);
  if (!cleaned) throw new Error('type an idea first');

  const startedAt = new Date().toISOString();
  const agents = mergeAgents([]).map((agent) => {
    const meta = getAgent(agent.id);
    if (meta.engine === 'not-wired') {
      return {
        ...agent,
        status: 'not-wired',
        error: null,
        output: { note: NOT_WIRED_MESSAGE },
        updatedAt: startedAt
      };
    }
    return { ...agent, status: 'queued', updatedAt: startedAt };
  });

  const team = {
    idea: cleaned,
    startedAt,
    finishedAt: null,
    runId: null,
    runDate: localDateKey(),
    agents
  };
  store.setSetting(TEAM_KEY, team);
  return team;
}

/** Cheap facts Operations can report without asking the model anything. */
function operationsOutput(store) {
  const runDate = localDateKey();
  const runs = store.listRuns(20);
  const settings = store.allSettings();
  const today = store.runForDate(runDate);
  return {
    queuedJobs: store.pendingCount(),
    runsToday: today ? 1 : 0,
    pending: store.pendingCount(),
    totalRuns: runs.length,
    lastRunAt: runs[0] ? runs[0].started_at || null : null,
    scheduleHour: typeof settings.schedule?.hour === 'number' ? settings.schedule.hour : null
  };
}

/**
 * Run a whole team for an idea.
 *
 * `runRoutine` is the real engine: research -> produce -> listing -> write.
 * Every `onStage` event it emits is translated straight into agent rows, so a
 * dashboard polled mid-run shows each agent moving from running to done as its
 * real step finishes.
 *
 * Returns the final team plus the routine result (or the error).
 */
async function runTeam({ store, config, provider, idea, runDate = localDateKey(), log = console }) {
  const team = startTeam(store, { idea });
  const at = (id, patch) => patchAgent(store, id, patch);

  try {
    const result = await runRoutine({
      store,
      config,
      provider,
      runDate,
      niche: team.idea,
      log,
      onStage: (stage, data = {}) => {
        if (stage === 'research') {
          at('research', { status: 'running', error: null });
          at('operations', { status: 'running' });
        }
        if (stage === 'research:done' && data.idea) {
          at('research', {
            status: 'done',
            output: {
              niche: data.idea.niche,
              buyer: data.idea.buyer,
              painPoint: data.idea.painPoint,
              angle: data.idea.angle,
              format: data.idea.format,
              priceUsd: data.idea.priceUsd,
              outline: data.idea.outline || []
            }
          });
        }
        if (stage === 'produce') at('coding', { status: 'running', error: null });
        if (stage === 'produce:done' && data.product) {
          at('coding', {
            status: 'done',
            output: {
              title: data.product.title,
              format: data.idea.format,
              sections: (data.product.sections || []).map((s) => s.heading),
              pendingFile: true
            }
          });
        }
        if (stage === 'listing') at('marketing', { status: 'running', error: null });
        if (stage === 'listing:done' && data.listing) {
          at('marketing', {
            status: 'done',
            output: {
              title: data.listing.title,
              description: data.listing.description,
              tags: data.listing.tags,
              priceUsd: data.listing.priceUsd,
              gumroad: data.listing.gumroad,
              itch: data.listing.itch
            }
          });
        }
        if (stage === 'done' && data.run) {
          at('coding', {
            status: 'done',
            output: {
              title: data.product.title,
              format: data.run.format,
              sections: (data.product.sections || []).map((s) => s.heading),
              artifact: data.artifact,
              outboxDir: data.outboxDir,
              priceUsd: data.run.price_usd
            }
          });
          at('operations', { status: 'done', output: operationsOutput(store) });
        }
      }
    });

    const finished = {
      ...loadTeam(store),
      finishedAt: new Date().toISOString(),
      runId: result.run.id,
      runDate
    };
    const byId = new Map(finished.agents.map((a) => [a.id, a]));
    // A fresh roster order, with saved rows merged in.
    finished.agents = mergeAgents(
      AGENT_IDS.map((id) => {
        const agent = byId.get(id) || { id };
        if (getAgent(id).engine === 'not-wired') {
          return { ...agent, status: 'not-wired', output: { note: NOT_WIRED_MESSAGE } };
        }
        return agent;
      })
    );
    store.setSetting(TEAM_KEY, finished);
    return { team: finished, result, error: null };
  } catch (err) {
    const message = String((err && err.message) || err).slice(0, 2000);
    for (const id of AGENT_IDS) {
      const meta = getAgent(id);
      if (meta.engine === 'not-wired') continue;
      const row = loadTeam(store).agents.find((a) => a.id === id);
      if (row && row.status === 'running') {
        at(id, { status: 'failed', error: message });
      } else if (row && row.status === 'queued') {
        at(id, { status: 'idle', error: message });
      }
    }
    const failedTeam = { ...loadTeam(store), finishedAt: new Date().toISOString() };
    store.setSetting(TEAM_KEY, failedTeam);
    return { team: failedTeam, result: null, error: message };
  }
}

module.exports = {
  TEAM_KEY,
  MAX_IDEA,
  NOT_WIRED_MESSAGE,
  cleanIdea,
  emptyTeam,
  loadTeam,
  startTeam,
  runTeam,
  operationsOutput
};