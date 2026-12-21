// Browser-only participant definitions shared by the UI and game engine.
export const ARENA_SLOTS = Object.freeze({
  alpha: Object.freeze({
    id: "alpha",
    label: "TANK α",
    provider: "gemini",
    model: "gemini-4-hydrogen",
    localModel: "gemini-4-hydrogen",
    enabled: true,
    note: "Local Gemini-inspired controller; no key required."
  }),
  beta: Object.freeze({
    id: "beta",
    label: "TANK β",
    provider: "openai",
    model: "",
    localModel: "GPT-style Local Planner",
    endpoint: "https://api.openai.com/v1/chat/completions",
    enabled: true,
    requiresUserApiKey: true,
    note: "Uses the local GPT-style planner unless an API is configured."
  }),
  gamma: Object.freeze({
    id: "gamma",
    label: "TANK γ",
    provider: null,
    model: null,
    localModel: "Aggressive Breacher Local AI",
    endpoint: null,
    enabled: true,
    requiresUserApiKey: false,
    note: "Uses the local aggressive breacher controller unless an API is configured."
  })
});
