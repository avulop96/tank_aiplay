# Tank B — GPT-style Local Agent (Stage 2)

## What changed
- Added `js/ai/local-gpt-style-agent.js`.
- Loaded it before `js/game.js` from `index.html`.
- Renamed Tank B inspector label to `GPT-style Local Agent`.
- Integrated the planner into Tank B's combat navigation objective selection.

## Runtime behavior
The local planner follows an observe → evaluate → plan → adapt loop. It evaluates defensive cover, recovery pickups, exploration/frontier navigation, and safe repositioning. It maintains small in-memory per-match adaptation state (recent HP loss / incoming-threat response and decision count).

Tank B does not call OpenAI, does not need an API key, and does not require a server or network connection.

## Important distinction
This is original deterministic JavaScript decision logic inspired by deliberative agent architecture. It is not ChatGPT, not an OpenAI model, and does not contain GPT weights or natural-language reasoning. The existing game engine still owns movement execution, collision, damage, weapons, cooldowns, and automatic firing. The local planner currently chooses Tank B's navigation objective; it does not replace every part of the original AI/neural-network pipeline.

## Validation
- `node --check js/ai/local-gpt-style-agent.js`: PASS
- `node --check js/game.js`: PASS
- Local planner smoke test: PASS
- Full browser gameplay / long-run simulation: NOT YET VERIFIED
