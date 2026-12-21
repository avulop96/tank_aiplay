// Anthropic Messages adapter; uses the provider's documented browser-access opt-in.
import { AIProvider, ProviderError, parseModelJson, readProviderResponse } from "../provider-contract.js";

export class AnthropicRestProvider extends AIProvider {
  async decide(request, credentials, { signal } = {}) {
    let response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          "x-api-key": credentials.apiKey,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true"
        },
        body: JSON.stringify({
          model: request.model || this.model,
          max_tokens: 220,
          system: `${request.systemPrompt || ""}\nReturn only JSON: {"moveGoal":{"x":number,"y":number},"aimMode":"direct|ricochet|lead|hold","fire":boolean,"bomb":boolean,"strategy":"<=32 characters"}.`,
          messages: [{ role: "user", content: JSON.stringify(request.observation) }]
        })
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new ProviderError("Anthropic network/CORS request failed", "NETWORK_CORS");
    }

    const data = await readProviderResponse(response, "Anthropic");
    const text = data?.content?.map(part => part.text || "").join("");
    if (!text) throw new ProviderError("Anthropic returned no decision text", "INVALID_RESPONSE");
    return parseModelJson(text, "Anthropic");
  }
}
