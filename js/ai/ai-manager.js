// Browser-side AI orchestration. Credentials and slot modes stay in memory.
import { validateDecision, ProviderError } from "./provider-contract.js";

export class AIManager {
  #competitors = new Map();
  #providers = new Map();
  #slotModes = new Map();
  #controllers = new Map();

  registerProvider(provider) {
    this.#providers.set(provider.id, provider);
  }

  setLocalMode(id) {
    this.removeCompetitor(id);
    this.#slotModes.set(id, "default");
  }

  setEmptyMode(id) {
    this.removeCompetitor(id);
    this.#slotModes.set(id, "empty");
  }

  configureCompetitor({ id, name, providerId, model, apiKey, systemPrompt = "" }) {
    if (!id || !providerId || !model || !apiKey) {
      throw new Error("Tank, provider, model, and API key are required.");
    }
    if (!this.#providers.has(providerId)) {
      throw new ProviderError(`Provider not registered: ${providerId}`, "UNKNOWN_PROVIDER");
    }
    this.removeCompetitor(id);
    this.#competitors.set(id, {
      id,
      name: name || id,
      providerId,
      model,
      apiKey,
      systemPrompt,
      enabled: true
    });
    this.#slotModes.set(id, "online");
  }

  getSlotMode(id) {
    return this.#slotModes.get(id) || "default";
  }

  removeCompetitor(id) {
    const competitor = this.#competitors.get(id);
    if (competitor) competitor.apiKey = "";
    this.#competitors.delete(id);
    this.#abortRequests(id);
  }

  listCompetitors() {
    return [...this.#competitors.values()].map(({ apiKey, ...safe }) => ({
      ...safe,
      hasApiKey: Boolean(apiKey)
    }));
  }

  async requestDecision(id, observation, { timeoutMs = 4500 } = {}) {
    const competitor = this.#competitors.get(id);
    if (!competitor || !competitor.enabled) {
      throw new ProviderError("Competitor unavailable", "DISABLED");
    }
    const provider = this.#providers.get(competitor.providerId);
    if (!provider) throw new ProviderError("Provider not registered", "UNKNOWN_PROVIDER");
    if (!competitor.apiKey) throw new ProviderError("Missing API key", "MISSING_KEY");

    const controller = new AbortController();
    if (!this.#controllers.has(id)) this.#controllers.set(id, new Set());
    this.#controllers.get(id).add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const raw = await provider.decide({
        observation,
        model: competitor.model,
        systemPrompt: competitor.systemPrompt
      }, { apiKey: competitor.apiKey }, { signal: controller.signal });
      return validateDecision(raw);
    } catch (error) {
      if (error?.name === "AbortError" || controller.signal.aborted) {
        throw new ProviderError(`API request timed out after ${timeoutMs} ms`, "TIMEOUT");
      }
      if (error instanceof TypeError) {
        throw new ProviderError("Network/CORS error; using the local AI fallback.", "NETWORK_CORS");
      }
      throw error;
    } finally {
      clearTimeout(timer);
      this.#controllers.get(id)?.delete(controller);
      if (this.#controllers.get(id)?.size === 0) this.#controllers.delete(id);
    }
  }

  clearCredential(id) {
    const competitor = this.#competitors.get(id);
    if (competitor) competitor.apiKey = "";
    this.#abortRequests(id);
  }

  clearCredentials() {
    for (const [id, competitor] of this.#competitors) {
      competitor.apiKey = "";
      this.#abortRequests(id);
    }
  }

  #abortRequests(id) {
    for (const controller of this.#controllers.get(id) || []) controller.abort();
    this.#controllers.delete(id);
  }
}
