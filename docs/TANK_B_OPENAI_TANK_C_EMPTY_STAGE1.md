# Tank B / Tank C replacement — Stage 1

## Requested roster
- Tank A: preserved as `gemini-4-hydrogen` exactly as present in the uploaded source.
- Tank B: relabeled for OpenAI / ChatGPT. Direct browser endpoint is set to the official OpenAI Chat Completions URL in `js/ai/arena-slots.js`; model ID and user API key are intentionally not guessed or embedded.
- Tank C: provider/model/endpoint cleared in the slot manifest and relabeled as an empty Claude-reserved slot.

## Important integration boundary
This is Stage 1 (roster and slot configuration). The existing `game.js` simulation still runs its original built-in local AI logic. It does **not** yet send Tank B decisions to OpenAI, and Tank C is not yet removed from the simulation loop. The existing adapters/AI manager are not connected to the game loop. The labels must not be mistaken for a live provider connection.

## Credentials
No API key is stored in source. The browser-only design must accept a key from the user at runtime and keep it in memory only. ChatGPT Free subscription does not include free API usage. Claude Free subscription likewise does not supply an Anthropic API key.

## Next integration stage
1. Add a runtime provider settings panel for Tank B (model, API key, connection test, clear key).
2. Connect observation snapshots to the async provider scheduler, outside the render loop.
3. Apply validated decisions only at simulation boundaries, with deterministic local fallback on timeout/error.
4. Keep Tank C disabled until Anthropic API credentials and a supported browser-call path are supplied.
