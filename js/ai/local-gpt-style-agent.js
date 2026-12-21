// Deterministic local planner for Tank β; it is not an online GPT model.
const memory = new Map();
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function reset(id) {
  if (id) memory.delete(id);
  else memory.clear();
}

export function decide(obs, nnOut = [0, 0, 0, 0], params = {}) {
  const id = obs.id || "beta";
  let mem = memory.get(id);
  if (!mem) {
    mem = { lastHp: obs.hp, defensiveBias: 0.58, decisions: 0 };
    memory.set(id, mem);
  }

  const hpLoss = Math.max(0, (mem.lastHp ?? obs.hp) - obs.hp);
  if (hpLoss > 0.5 || obs.incomingThreat) {
    mem.defensiveBias = clamp(mem.defensiveBias + 0.08, 0.45, 0.92);
  } else {
    mem.defensiveBias = clamp(mem.defensiveBias - 0.008, 0.45, 0.92);
  }
  mem.lastHp = obs.hp;
  mem.decisions++;

  const healthUrgency = 1 - clamp(obs.hp / Math.max(1, obs.maxHp), 0, 1);
  const threatUrgency = obs.incomingThreat ? 1 : 0;
  const enemyPressure = obs.enemyDistance == null ? 0 : clamp(1 - obs.enemyDistance / 280, 0, 1);
  const attackSignal = clamp(nnOut[0] || 0, 0, 1);
  const flankSignal = clamp(nnOut[1] || 0, 0, 1);
  const pickupValue = obs.pickup && obs.pickupDistance != null
    ? clamp(1 - obs.pickupDistance / 380, 0, 1) * (0.45 + healthUrgency * 0.8)
    : 0;
  const fallbackGoal = obs.frontierGoal;
  const candidates = [
    {
      mode: "RETREAT",
      goal: obs.coverGoal,
      score: (0.3 + mem.defensiveBias * 0.38 + clamp(params.threatAversion || 0, 0, 11) * 0.035) *
        (0.35 + enemyPressure + threatUrgency * 0.9) * (1.2 - attackSignal * 0.35)
    },
    {
      mode: "RECOVER",
      goal: obs.pickup,
      score: pickupValue * (0.55 + mem.defensiveBias * 0.45)
    },
    {
      mode: "FLANK",
      goal: obs.flankGoal || fallbackGoal,
      score: (0.12 + flankSignal * (params.flankBias || 1)) * (0.35 + enemyPressure) *
        (1 - threatUrgency * 0.45)
    },
    {
      mode: "ATTACK",
      goal: obs.enemy,
      score: (0.12 + attackSignal * (params.aggression || 1)) * (0.2 + enemyPressure) *
        (1 - threatUrgency * mem.defensiveBias)
    },
    {
      mode: "EXPLORE",
      goal: fallbackGoal,
      score: (0.22 + (1 - mem.defensiveBias) * 0.45) * (1 - threatUrgency * 0.7)
    }
  ].filter(candidate =>
    candidate.goal && Number.isFinite(candidate.goal.x) && Number.isFinite(candidate.goal.y)
  );
  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates[0] || { mode: "HOLD_SAFE", goal: null, score: 0 };

  return {
    mode: chosen.mode,
    goal: chosen.goal ? { x: chosen.goal.x, y: chosen.goal.y } : null,
    confidence: clamp(chosen.score / 1.8, 0.1, 0.99),
    memory: { decisions: mem.decisions, defensiveBias: Number(mem.defensiveBias.toFixed(3)) }
  };
}

export const LocalGPTStyleAgent = Object.freeze({
  decide,
  reset,
  name: "GPT-style Local Planner",
  version: "2.0.0"
});
