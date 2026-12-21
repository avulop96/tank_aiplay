// Adapter for providers implementing the OpenAI Chat Completions schema.
import { AIProvider, ProviderError, parseModelJson, readProviderResponse } from "../provider-contract.js";

export class OpenAICompatibleProvider extends AIProvider {
  async decide(request, credentials, { signal } = {}) {
    let response;
    try {
      response = await fetch(this.endpoint, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${credentials.apiKey}`
        },
        body: JSON.stringify({
          model: request.model || this.model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: `${request.systemPrompt || ""}\nReturn only JSON: {"moveGoal":{"x":number,"y":number},"aimMode":"direct|ricochet|lead|hold","fire":boolean,"bomb":boolean,"strategy":"<=32 characters"}.`
            },
            { role: "user", content: JSON.stringify(request.observation) }
          ]
        })
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new ProviderError("OpenAI-compatible network/CORS request failed", "NETWORK_CORS");
    }

    const data = await readProviderResponse(response, "OpenAI-compatible provider");
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new ProviderError("Provider response is missing message content", "INVALID_RESPONSE");
    }
    return parseModelJson(content, "OpenAI-compatible provider");
  }
}
