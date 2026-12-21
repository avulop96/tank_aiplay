# Stage 4 — Unified AI and Tactical Control

## Static browser architecture

`index.html` loads only `js/game.js` as an ES module. `game.js` imports `AIManager`, `BattleManager`, `CredentialPolicy`, `ARENA_SLOTS`, the local Tank β planner, and the Gemini/OpenAI-compatible/Anthropic REST adapters. The former global-script provider runtime was removed. All network calls go directly from the browser to the configured provider; there is no backend or proxy.

The simulation engine remains authoritative. AI providers only propose goals and intent. The engine converts goals to walkable A* destinations, owns movement and turret steering, resolves sub-stepped bullet ricochets and collisions, checks bomb escape paths, applies cooldowns, and determines damage, phases, voting, and match outcomes.

## Credentials and failure handling

Provider keys live only in `AIManager` memory. The UI clears the password input after applying, does not render or log the key, and never writes it to `localStorage`, IndexedDB, a URL, or exported telemetry. On `pagehide`, pending requests are aborted where possible, credentials and input values are cleared, and online slots return to local mode. The only persisted data is the validated 6→5→4 neural-network snapshot at `gemini_tank_arena_brains_v1`.

Every provider call uses an `AbortController` with a 4500 ms timeout. Adapters read `response.text()` before checking `response.ok`, so HTML or text error pages yield an explicit HTTP/CORS status instead of a JSON parse exception. Network/CORS failures, non-2xx responses, and invalid schemas increment the tank's fallback counter; local AI continues to run without blocking the frame loop.

## Online action contract

The response schema is:

```json
{
  "moveGoal": { "x": 384, "y": 256 },
  "aimMode": "direct",
  "fire": true,
  "bomb": false,
  "strategy": "hold center"
}
```

Coordinates must be finite and are clamped to the 768×512 arena. `aimMode` must be `direct`, `ricochet`, `lead`, or `hold`; `fire` and `bomb` must be booleans; `strategy` is limited to 32 characters. Online decisions remain usable for at most seven seconds. API fire requests are honored only in `COMBAT`; a bomb request is honored once per decision only when `validateBombPlacement()` finds a useful destructible wall and a safe escape path. During an invalid, missing, expired, or failed online decision the local controller takes over.

## Spatial observation pack

Online requests include a compact 24×16 ASCII map, sampled from the 768×512 world. Symbols are `#` for Titanium/concrete walls, `+` for thin destructible walls, `*` for active bombs, `H` for health pickups, `S` for shield pickups, `E` for living enemies, `A` for the controlled tank, and `.` for open space. The observation also includes each living enemy's id, x/y, HP, shield, and angle; active bombs' x/y, fuse, and blast radius; available pickups; and `hasRicochetShot`/`hasDirectShot` values derived from the engine's firing-solution search.

## Slot behavior and telemetry

The default controllers are `gemini-4-hydrogen` for α, `GPT-style Local Planner` for β, and `Aggressive Breacher Local AI` for γ. Empty slots are omitted from the simulation. The engine maintains four observer seats and spawns one independent `SPARRING BOT` when at most one council tank is active; that bot has its own balanced profile and 0.75-second reload cooldown.

The JSON report includes per-slot K/D, hit accuracy, shots fired/hit, wall-bounce kills, self-bomb hits, mean successful API latency, and API fallback count. The report is assembled from explicit counters only; provider credentials and model request bodies are not included.

## Checks run

- `node --check` over every `.js` file in the project.
- AI module checks: strict action validation and coordinate clamping, HTTP text-before-status handling, abort timeout classification, Gemini key-header/no-query behavior, credential redaction, and neural-output influence on Tank β attack/flank/retreat choices.
- Static HTTP/browser smoke checks: ES-module boot, progression through COMBAT and forced VOTING→RECON at 5×, measured timer progress at 1×/2×/5×, four observer seats, three logs with three slots each, empty-slot behavior and sparring fallback, restore-to-default behavior, and mobile no-overflow at 390px.
- Mocked browser provider success verified the 24×16 observation shape, enemy/bomb/pickup fields, shot flags, latency display, and key-input clearing.
- Mocked HTTP 403 with an HTML body verified readable HTTP/CORS feedback, key-input clearing, and continued phase-timer progress under local fallback.
- A dummy API key was confirmed absent from localStorage, provider request URLs, and telemetry export; pagehide cleared the key input and reset online mode.
