# Per-tank API configuration — Stage 3 baseline

This Stage 3 baseline is now integrated into the unified ES-module system; Stage 4 details are in [`STAGE4_UNIFIED_AI_AND_TACTICAL_CONTROL.md`](STAGE4_UNIFIED_AI_AND_TACTICAL_CONTROL.md).

- Every tank has an independent provider selector, model field, RAM-only API-key field, and disconnect-to-default control.
- `default` uses that tank's local controller; `empty` removes that tank from the match.
- Gemini, OpenAI-compatible Chat Completions, and Anthropic Messages are called directly by the browser.
- Online responses use the validated Stage 4 action schema and are applied only by `js/game.js`.
- Requests are asynchronous, rate-limited per tank, and time out after 4500 ms. The local controller continues while a request is pending or unavailable.
- Provider errors are read as text before HTTP status checks so HTML gateway/auth errors remain understandable.
- API keys are never written to localStorage, IndexedDB, URLs, logs, or telemetry. Inputs clear after apply, and page exit clears keys and returns online slots to local mode.

## Limitations

- Provider CORS policy, account settings, model availability, and pricing are controlled by each provider.
- API keys entered in a browser are sent directly to that provider and should not be used on shared devices.
- This project has not been validated with live provider credentials.
