// Gemini REST adapter; calls the provider directly from this browser tab.
import { AIProvider, ProviderError, parseModelJson, readProviderResponse } from "../provider-contract.js";

export class GeminiRestProvider extends AIProvider {
  async decide(request, credentials, { signal } = {}) {
    const model = encodeURIComponent(request.model || this.model);
    const url = `${this.endpoint.replace(/\/$/, "")}/${model}:generateContent`;
    const prompt = [
      request.systemPrompt || "",
      "Return only this JSON schema: {\"moveGoal\":{\"x\":number,\"y\":number},\"aimMode\":\"direct|ricochet|lead|hold\",\"fire\":boolean,\"bomb\":boolean,\"strategy\":\"short text <=32 characters\"}.",
      "Coordinates are in a 768x512 arena. Suggest safe, reachable goals and never claim engine-validated outcomes.",
      "Observation:",
      JSON.stringify(request.observation)
    ].join("\n");
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": credentials.apiKey
        },
        body: JSON.stringify({
          generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
          contents: [{ role: "user", parts: [{ text: prompt }] }]
        })
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw new ProviderError("Gemini network/CORS request failed", "NETWORK_CORS");
    }

    const data = await readProviderResponse(response, "Gemini");
    const text = data?.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("");
    if (!text) throw new ProviderError("Gemini returned no decision text", "INVALID_RESPONSE");
    return parseModelJson(text, "Gemini");
  }
}
