# GEMINI TANK ARENA

Browser-only autonomous tank combat simulator. The project is static HTML, CSS, JavaScript ES modules, and local SVG assets; it has no backend, proxy, build step, or runtime dependency. Open `index.html` from GitHub Pages or another static host. ES modules require an HTTP(S) origin rather than `file://`.

## Architecture

- `js/game.js` is the authoritative simulation: movement/pathfinding, collision and sub-stepped ricochets, bomb escape validation, cooldowns, phase timing, damage, and victory/voting rules.
- `js/ai/ai-manager.js` manages in-memory per-slot modes and credentials. `js/arena/battle-manager.js` schedules asynchronous proposals with a 4.5-second deadline and keeps the simulation on local AI while a request is pending or unavailable.
- Direct browser adapters in `js/ai/providers/` support Gemini REST, OpenAI-compatible Chat Completions, and Anthropic Messages. Provider CORS and direct-browser access policies apply.
- `js/storage/credential-policy.js` documents the key policy. Keys are never persisted or exported; applying a key clears its input, and `pagehide` clears credentials and returns online slots to local mode.
- `js/ai/local-gpt-style-agent.js` is Tank β's independent local planner. The neural network remains a persistent 6→5→4 network under `gemini_tank_arena_brains_v1`; only its weights and match learning data are stored in `localStorage`.
- UI styling and the original arena-mark SVG are local assets in `css/arena-ui.css` and `assets/`.

## Match and controls

Each round runs `RECON` for 30 seconds, `COMBAT` for 300 seconds, and `VOTING` for 4 seconds. The simulation canvas remains 768×512 with six rendering layers, four observer seats, and three logs with three slots each. Use the 1×/2×/5× controls, choose an individual API provider or local AI for each tank, or set a slot to empty. If one or fewer council tanks participate, the engine adds one separate `SPARRING BOT`.

The **Xuất Báo Cáo JSON** control downloads match K/D, accuracy, wall-bounce kills, self-bomb hits, average API latency, and fallback counts. The export is built from an explicit telemetry allowlist and contains no credentials.

## Online action schema

Each provider must return a JSON object with a world-space goal and explicit combat intent:

```json
{
  "moveGoal": { "x": 384, "y": 256 },
  "aimMode": "direct",
  "fire": true,
  "bomb": false,
  "strategy": "hold center"
}
```

`aimMode` is one of `direct`, `ricochet`, `lead`, or `hold`; `strategy` is truncated to 32 characters. The engine validates coordinates, finds a walkable path, controls the turret, and only honors fire/bomb requests during combat. Bomb placement must pass the engine's wall-usefulness and safe-escape checks. Invalid JSON, HTTP errors, CORS failures, or timeouts return control to the local controller.

The online observation includes a 24×16 ASCII tactical map (`#` Titanium/concrete, `+` thin destructible wall, `*` active bomb, `H` health, `S` shield, `E` enemy, `A` self, `.` open), living enemy state, active bombs, available pickups, and direct/ricochet shot flags. These are untrusted observations, not engine authority.

## Validation

See [`docs/STAGE4_UNIFIED_AI_AND_TACTICAL_CONTROL.md`](docs/STAGE4_UNIFIED_AI_AND_TACTICAL_CONTROL.md) for the architecture notes, security boundaries, and executed checks.
