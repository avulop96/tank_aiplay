// Schedules untrusted AI proposals without blocking the authoritative simulation.
export class BattleManager {
  constructor(aiManager, onDecision = () => {}, {
    validityMs = 7000,
    requestIntervalMs = 2200
  } = {}) {
    this.aiManager = aiManager;
    this.onDecision = onDecision;
    this.validityMs = validityMs;
    this.requestIntervalMs = requestIntervalMs;
    this.running = false;
    this.pending = new Map();
    this.latest = new Map();
    this.lastRequestAt = new Map();
    this.generations = new Map();
    this.stats = new Map();
  }

  requestTankTurn(tankId, observation) {
    if (!this.canRequestTankTurn(tankId)) return;
    const now = performance.now();
    this.lastRequestAt.set(tankId, now);
    const generation = this.generations.get(tankId) || 0;
    const startedAt = performance.now();
    const request = this.aiManager.requestDecision(tankId, observation, { timeoutMs: 4500 })
      .then(action => {
        if (!this.running || generation !== (this.generations.get(tankId) || 0)) return;
        const latencyMs = Math.round(performance.now() - startedAt);
        const stat = this.#statFor(tankId);
        stat.latencyTotalMs += latencyMs;
        stat.latencySamples++;
        const decision = { action, at: performance.now(), latencyMs };
        this.latest.set(tankId, decision);
        this.onDecision(tankId, decision);
      })
      .catch(error => {
        if (!this.running || generation !== (this.generations.get(tankId) || 0)) return;
        const stat = this.#statFor(tankId);
        stat.fallbackCount++;
        stat.lastError = error?.message || "Provider request failed";
        this.onDecision(tankId, { error: stat.lastError });
      })
      .finally(() => this.pending.delete(tankId));
    this.pending.set(tankId, request);
  }

  canRequestTankTurn(tankId) {
    return this.running &&
      !this.pending.has(tankId) &&
      performance.now() - (this.lastRequestAt.get(tankId) || 0) >= this.requestIntervalMs;
  }

  getDecision(tankId) {
    const decision = this.latest.get(tankId);
    return decision && performance.now() - decision.at <= this.validityMs ? decision : null;
  }

  getTelemetry(tankId) {
    const stat = this.#statFor(tankId);
    return {
      averageLatencyMs: stat.latencySamples
        ? Math.round(stat.latencyTotalMs / stat.latencySamples)
        : 0,
      responseCount: stat.latencySamples,
      fallbackCount: stat.fallbackCount,
      lastError: stat.lastError
    };
  }

  clearDecision(tankId) {
    this.generations.set(tankId, (this.generations.get(tankId) || 0) + 1);
    this.latest.delete(tankId);
    this.lastRequestAt.delete(tankId);
  }

  start() {
    this.running = true;
  }

  stop() {
    this.running = false;
    for (const id of new Set([...this.latest.keys(), ...this.pending.keys()])) {
      this.clearDecision(id);
    }
  }

  #statFor(tankId) {
    if (!this.stats.has(tankId)) {
      this.stats.set(tankId, {
        latencyTotalMs: 0,
        latencySamples: 0,
        fallbackCount: 0,
        lastError: ""
      });
    }
    return this.stats.get(tankId);
  }
}
