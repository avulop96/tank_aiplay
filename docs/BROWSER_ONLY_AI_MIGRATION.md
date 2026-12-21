# Browser-only AI architecture

The migration to native ES modules is complete. `index.html` loads `js/game.js` as one module entry point; the game module imports the provider contract, AI and battle managers, slot manifest, credential policy, local beta planner, and three direct-browser adapters.

The browser sends requests directly to providers. There is no backend, Node.js server, proxy, build step, or server-side credential storage. The UI supports local, online, and empty modes per slot. See [`STAGE4_UNIFIED_AI_AND_TACTICAL_CONTROL.md`](STAGE4_UNIFIED_AI_AND_TACTICAL_CONTROL.md) for action validation, spatial observations, fallback behavior, telemetry, and validation details.

## Provider verification before production use

Before entering a live API key, verify the provider's current endpoint, browser CORS support, required headers, available model IDs, JSON output support, rate limits, and billing behavior. The game has been smoke-tested with mocked provider responses, not live credentials.
