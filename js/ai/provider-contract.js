// Provider contract for browser-only AI competitors. No server or proxy is used.
export class ProviderError extends Error {
  constructor(message, code = "PROVIDER_ERROR") {
    super(message);
    this.name = "ProviderError";
    this.code = code;
  }
}

export class AIProvider {
  constructor({ id, label, endpoint, model }) {
    this.id = id;
    this.label = label;
    this.endpoint = endpoint;
    this.model = model;
  }

  async decide(_request, _credentials, _options = {}) {
    throw new ProviderError(`${this.label} adapter is not implemented`, "NOT_IMPLEMENTED");
  }
}

export function validateDecision(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProviderError("AI response must be a JSON object", "INVALID_RESPONSE");
  }

  const x = value.moveGoal?.x;
  const y = value.moveGoal?.y;
  if (typeof x !== "number" || typeof y !== "number" ||
      !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new ProviderError("AI response requires a finite moveGoal.x and moveGoal.y", "INVALID_RESPONSE");
  }
  if (!["direct", "ricochet", "lead", "hold"].includes(value.aimMode)) {
    throw new ProviderError("AI response has an unsupported aimMode", "INVALID_RESPONSE");
  }
  if (typeof value.fire !== "boolean" || typeof value.bomb !== "boolean") {
    throw new ProviderError("AI response fire and bomb fields must be booleans", "INVALID_RESPONSE");
  }
  if (typeof value.strategy !== "string") {
    throw new ProviderError("AI response strategy must be a string", "INVALID_RESPONSE");
  }

  return {
    moveGoal: {
      x: Math.max(0, Math.min(768, x)),
      y: Math.max(0, Math.min(512, y))
    },
    aimMode: value.aimMode,
    fire: value.fire,
    bomb: value.bomb,
    strategy: value.strategy.slice(0, 32)
  };
}

export async function readProviderResponse(response, providerName) {
  const rawText = await response.text();
  if (!response.ok) {
    throw new ProviderError(
      `${providerName} HTTP ${response.status}. Check API access, credentials, and browser CORS.`,
      "HTTP_ERROR"
    );
  }
  try {
    return JSON.parse(rawText);
  } catch {
    throw new ProviderError(`${providerName} returned invalid JSON`, "INVALID_JSON");
  }
}

export function parseModelJson(text, providerName) {
  const raw = String(text || "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) {
    throw new ProviderError(`${providerName} returned no JSON decision`, "INVALID_RESPONSE");
  }
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new ProviderError(`${providerName} returned invalid decision JSON`, "INVALID_JSON");
  }
}
