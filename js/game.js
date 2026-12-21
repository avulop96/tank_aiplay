import { AIManager } from "./ai/ai-manager.js";
import { LocalGPTStyleAgent } from "./ai/local-gpt-style-agent.js";
import { ARENA_SLOTS } from "./ai/arena-slots.js";
import { GeminiRestProvider } from "./ai/providers/gemini-rest.js";
import { OpenAICompatibleProvider } from "./ai/providers/openai-compatible.js";
import { AnthropicRestProvider } from "./ai/providers/anthropic-rest.js";
import { BattleManager } from "./arena/battle-manager.js";
import { CredentialPolicy } from "./storage/credential-policy.js";

const AI = new AIManager();
AI.registerProvider(new GeminiRestProvider({
  id: "gemini",
  label: "Google Gemini",
  endpoint: "https://generativelanguage.googleapis.com/v1beta/models/",
  model: "gemini-2.0-flash"
}));
AI.registerProvider(new OpenAICompatibleProvider({
  id: "openai",
  label: "OpenAI",
  endpoint: "https://api.openai.com/v1/chat/completions",
  model: "gpt-4.1-mini"
}));
AI.registerProvider(new AnthropicRestProvider({
  id: "anthropic",
  label: "Anthropic",
  endpoint: "https://api.anthropic.com/v1/messages",
  model: "claude-3-5-haiku-latest"
}));
for (const slot of Object.values(ARENA_SLOTS)) AI.setLocalMode(slot.id);

let battleManager;

  // =========================================================================
  // 1. CONSTANTS & DETERMINISTIC SIMULATION CONFIG
  // =========================================================================
  const ARENA_W = 768;
  const ARENA_H = 512;
  const SUB_CELL = 16; // 48 x 32 high-res navigation & brain sub-grid
  const GRID_COLS = ARENA_W / SUB_CELL; // 48
  const GRID_ROWS = ARENA_H / SUB_CELL; // 32

  const TANK_RADIUS = 13;
  const NAV_PADDING = TANK_RADIUS + 3; // 16px Minkowski clearance
  const BULLET_RADIUS = 3.5;
  const BULLET_SPEED = 360;
  const MAX_BULLET_BOUNCES = 2;
  const RESPAWN_SECONDS = 5.0;

  const BOMB_FUSE = 1.45;
  const BOMB_BLAST_RADIUS = 88;
  const BOMB_SAFE_DIST = BOMB_BLAST_RADIUS + TANK_RADIUS + 12; // 113px
  const BOMB_RECHARGE = 13.0;
  const MAX_BOMBS = 3;

  const RECON_DURATION = 30.0;
  const COMBAT_DURATION = 300.0; // 5 minutes
  const VOTE_DISPLAY_DURATION = 4.0;

  const STORAGE_KEY = 'gemini_tank_arena_brains_v1';
  const SNAPSHOT_VERSION = 1;

  // Map memory cell states
  const MEM_UNKNOWN = 0;
  const MEM_CLEAR = 1;
  const MEM_COVER = 2;
  const MEM_CROSSROAD = 3;
  const MEM_WALL_THIN = 4;
  const MEM_WALL_SOLID = 5;
  const MEM_CLEARED_RUBBLE = 6;

  // =========================================================================
  // 2. SOUND ENGINE (SAFE PROCEDURAL WEB AUDIO)
  // =========================================================================
  let soundEnabled = true;
  let audioCtx = null;
  function playTone(freq, dur, type = 'triangle', gainVal = 0.04) {
    if (!soundEnabled) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
      gain.gain.setValueAtTime(gainVal, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + dur);
    } catch (_) {}
  }

  // =========================================================================
  // 3. AI DOCTRINES & PERSISTENT BRAIN SNAPSHOT SYSTEM (P1)
  // =========================================================================
  const AI_PROFILES = {
    alpha: {
      id: 'alpha',
      name: 'TANK α',
      model: 'gemini-4-hydrogen',
      color: '#38bdf8',
      doctrine: 'Phòng Thủ Nảy Tường & Bẫy Chốt',
      baseParams: {
        threatAversion: 7.2,
        ricochetBias: 1.45,
        coverPeekBias: 1.40,
        flankBias: 0.85,
        bombBias: 0.90,
        aggression: 0.72
      }
    },
    beta: {
      id: 'beta',
      name: 'TANK β',
      model: 'GPT-style Local Planner',
      color: '#fb923c',
      doctrine: 'Cơ Động Đánh Sườn & Tranh Vật Phẩm',
      baseParams: {
        threatAversion: 4.8,
        ricochetBias: 0.95,
        coverPeekBias: 1.00,
        flankBias: 1.50,
        bombBias: 1.00,
        aggression: 1.05
      }
    },
    gamma: {
      id: 'gamma',
      name: 'TANK γ',
      model: 'Aggressive Breacher Local AI',
      color: '#f43f5e',
      doctrine: 'Áp Sát Phá Vách & Truy Sát',
      baseParams: {
        threatAversion: 3.1,
        ricochetBias: 0.85,
        coverPeekBias: 0.75,
        flankBias: 1.15,
        bombBias: 1.45,
        aggression: 1.38
      }
    }
  };

  const SPARRING_PROFILE = {
    id: 'bot_sparring',
    name: 'SPARRING BOT',
    model: 'arena-drone-v1',
    color: '#a78bfa',
    doctrine: 'Mục Tiêu Huấn Luyện Hội Đồng',
    baseParams: {
      threatAversion: 5.2,
      ricochetBias: 1.0,
      coverPeekBias: 1.0,
      flankBias: 1.0,
      bombBias: 1.0,
      aggression: 1.0
    },
    reloadCooldown: 0.75
  };

  function createDefaultWeights(seedOffset, profile) {
    const W1 = [];
    for (let i = 0; i < 6; i++) {
      const row = [];
      for (let h = 0; h < 5; h++) {
        const s = Math.sin((i + 1) * 12.9898 + (h + 1) * 78.233 + seedOffset) * 43758.5453;
        row.push(((s - Math.floor(s)) * 2 - 1) * 0.45);
      }
      W1.push(row);
    }
    const W2 = [];
    for (let h = 0; h < 5; h++) {
      const row = [];
      for (let o = 0; o < 4; o++) {
        const s = Math.cos((h + 2) * 39.346 + (o + 1) * 11.135 + seedOffset) * 24634.6345;
        let val = ((s - Math.floor(s)) * 2 - 1) * 0.4;
        if (o === 1) val += (profile.baseParams.flankBias - 1) * 0.35;
        if (o === 3) val += (profile.baseParams.bombBias - 1) * 0.35;
        row.push(clamp(val, -2.0, 2.0));
      }
      W2.push(row);
    }
    return { W1, W2 };
  }

  function createDefaultPersistentBrain(key, profile = AI_PROFILES[key]) {
    const prof = profile;
    const seed = key === 'alpha' ? 1.1 : key === 'beta' ? 2.7 : key === 'gamma' ? 4.3 : 6.1;
    const { W1, W2 } = createDefaultWeights(seed, prof);
    return {
      W1,
      W2,
      params: { ...prof.baseParams },
      nnUpdates: 0,
      memEdits: 0,
      studyProgress: 0,
      totalKills: 0,
      totalDeaths: 0,
      votesFight: 0,
      votesSit: 0,
      lastVote: 'CHƯA BỎ PHIẾU',
      lastExecLevel: 0
    };
  }

  function setPersistStatus(msg, isErr = false) {
    const el = document.getElementById('persistStatus');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isErr ? '#fca5a5' : '#34d399';
    el.style.borderColor = isErr ? 'rgba(239,68,68,0.45)' : 'rgba(52,211,153,0.35)';
  }

  function validateBrainSnapshot(data) {
    if (!data || typeof data !== 'object') return false;
    if (data.version !== SNAPSHOT_VERSION || !data.brains) return false;
    for (const key of ['alpha', 'beta', 'gamma']) {
      const b = data.brains[key];
      if (!b || typeof b !== 'object') return false;
      if (!Array.isArray(b.W1) || b.W1.length !== 6) return false;
      for (const row of b.W1) {
        if (!Array.isArray(row) || row.length !== 5 || row.some(v => typeof v !== 'number' || !Number.isFinite(v))) return false;
      }
      if (!Array.isArray(b.W2) || b.W2.length !== 5) return false;
      for (const row of b.W2) {
        if (!Array.isArray(row) || row.length !== 4 || row.some(v => typeof v !== 'number' || !Number.isFinite(v))) return false;
      }
      if (!b.params || typeof b.params !== 'object') return false;
      for (const pKey of ['threatAversion', 'ricochetBias', 'coverPeekBias', 'flankBias', 'bombBias', 'aggression']) {
        if (typeof b.params[pKey] !== 'number' || !Number.isFinite(b.params[pKey])) return false;
      }
      for (const cKey of ['nnUpdates', 'memEdits', 'studyProgress', 'totalKills', 'totalDeaths', 'votesFight', 'votesSit']) {
        if (typeof b[cKey] !== 'number' || !Number.isFinite(b[cKey]) || b[cKey] < 0) return false;
      }
    }
    return true;
  }

  function saveBrainSnapshot(reason = 'Tự động') {
    try {
      const payload = {
        version: SNAPSHOT_VERSION,
        savedAt: Date.now(),
        roundNumber: state.round,
        brains: {}
      };
      for (const key of ['alpha', 'beta', 'gamma']) {
        const b = persistentBrains[key];
        payload.brains[key] = {
          W1: b.W1.map(r => r.map(v => Number(v.toFixed(5)))),
          W2: b.W2.map(r => r.map(v => Number(v.toFixed(5)))),
          params: { ...b.params },
          nnUpdates: b.nnUpdates,
          memEdits: b.memEdits,
          studyProgress: Number(b.studyProgress.toFixed(2)),
          totalKills: b.totalKills,
          totalDeaths: b.totalDeaths,
          votesFight: b.votesFight,
          votesSit: b.votesSit,
          lastVote: b.lastVote,
          lastExecLevel: b.lastExecLevel
        };
      }
      if (!validateBrainSnapshot(payload)) {
        setPersistStatus('Lỗi kiểm tra dữ liệu lưu — giữ nguyên bản cũ', true);
        return false;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      setPersistStatus(`Đã lưu não AI (${reason})`);
      return true;
    } catch (e) {
      setPersistStatus('Không thể ghi localStorage', true);
      return false;
    }
  }

  function loadBrainSnapshot() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        setPersistStatus('Khởi tạo não mặc định v1');
        return false;
      }
      const parsed = JSON.parse(raw);
      if (!validateBrainSnapshot(parsed)) {
        setPersistStatus('Snapshot hỏng — fallback mặc định', true);
        return false;
      }
      for (const key of ['alpha', 'beta', 'gamma']) {
        persistentBrains[key] = parsed.brains[key];
      }
      if (typeof parsed.roundNumber === 'number' && parsed.roundNumber >= 1) {
        state.round = parsed.roundNumber;
      }
      setPersistStatus(`Đã khôi phục não AI (Vòng ${state.round})`);
      return true;
    } catch (_) {
      setPersistStatus('Lỗi đọc bộ nhớ — fallback mặc định', true);
      return false;
    }
  }

  function resetAllBrains() {
    if (!confirm('Xác nhận xóa toàn bộ trọng số W1/W2, tiến độ học tập và lịch sử của 3 AI về mặc định?')) {
      return;
    }
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    for (const key of ['alpha', 'beta', 'gamma']) {
      persistentBrains[key] = createDefaultPersistentBrain(key);
    }
    LocalGPTStyleAgent.reset();
    state.round = 1;
    initMatchEntities(true);
    setPersistStatus('Đã reset toàn bộ não AI về mặc định');
    flushAllUI(true);
  }

  // =========================================================================
  // 4. GLOBAL STATE (SEPARATING PERSISTENT BRAIN vs MATCH vs COUNCIL)
  // =========================================================================
  const persistentBrains = {
    alpha: createDefaultPersistentBrain('alpha'),
    beta: createDefaultPersistentBrain('beta'),
    gamma: createDefaultPersistentBrain('gamma')
  };

  const state = {
    round: 1,
    phase: 'RECON', // 'RECON' | 'COMBAT' | 'VOTING'
    phaseTimer: RECON_DURATION,
    simSpeed: 1,
    inspectedId: 'alpha',
    layers: {
      mem: true,
      threat: true,
      lidar: true,
      path: true
    },
    obstacles: [],
    navGrid: new Uint8Array(GRID_COLS * GRID_ROWS), // 0 = walkable, 1 = Minkowski blocked
    threatGrid: new Float32Array(GRID_COLS * GRID_ROWS),
    tanks: [],
    bullets: [],
    bombs: [],
    pickups: [],
    particles: [],
    shockwaves: [],
    seats: [null, null, null, null], // tank ids seated in GHẾ 01..04
    logs: {
      alpha: { thought: 'Khởi động cảm biến LIDAR...', scan: 'Đã quét 0% bản đồ', mem: 'Khởi tạo tham số phòng thủ', exec: 0 },
      beta:  { thought: 'Khởi động cảm biến LIDAR...', scan: 'Đã quét 0% bản đồ', mem: 'Khởi tạo tham số cơ động', exec: 0 },
      gamma: { thought: 'Khởi động cảm biến LIDAR...', scan: 'Đã quét 0% bản đồ', mem: 'Khởi tạo tham số áp chế', exec: 0 }
    }
  };

  battleManager = new BattleManager(AI, updateProviderStatus);

  // =========================================================================
  // 5. MATH & GEOMETRY UTILITIES
  // =========================================================================
  function clamp(v, min, max) { return v < min ? min : v > max ? max : v; }
  function dist(x1, y1, x2, y2) { return Math.hypot(x2 - x1, y2 - y1); }
  function lerpAngle(a, b, t) {
    let diff = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    return a + diff * clamp(t, 0, 1);
  }
  function angleDiffAbs(a, b) {
    let diff = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    return Math.abs(diff);
  }
  function worldToGrid(x, y) {
    return {
      c: clamp(Math.floor(x / SUB_CELL), 0, GRID_COLS - 1),
      r: clamp(Math.floor(y / SUB_CELL), 0, GRID_ROWS - 1)
    };
  }
  function gridToWorld(c, r) {
    return {
      x: (c + 0.5) * SUB_CELL,
      y: (r + 0.5) * SUB_CELL
    };
  }

  // Swept Segment vs Expanded AABB (Liang-Barsky Slab Method)
  function intersectRayAABB(x0, y0, dx, dy, minX, minY, maxX, maxY) {
    let t0 = 0.0;
    let t1 = 1.0;
    let nx = 0, ny = 0;

    const p = [-dx, dx, -dy, dy];
    const q = [x0 - minX, maxX - x0, y0 - minY, maxY - y0];
    const normals = [[-1, 0], [1, 0], [0, -1], [0, 1]];

    for (let i = 0; i < 4; i++) {
      if (Math.abs(p[i]) < 1e-8) {
        if (q[i] < 0) return null;
      } else {
        const t = q[i] / p[i];
        if (p[i] < 0) {
          if (t > t1) return null;
          if (t > t0) {
            t0 = t;
            nx = normals[i][0];
            ny = normals[i][1];
          }
        } else {
          if (t < t0) return null;
          if (t < t1) t1 = t;
        }
      }
    }
    if (t0 > t1 || t0 < 0 || t0 > 1) return null;
    // Handle case where point starts just on edge moving inward
    if (t0 === 0 && (nx === 0 && ny === 0)) {
      const dLeft = Math.abs(x0 - minX);
      const dRight = Math.abs(maxX - x0);
      const dTop = Math.abs(y0 - minY);
      const dBot = Math.abs(maxY - y0);
      const m = Math.min(dLeft, dRight, dTop, dBot);
      if (m === dLeft && dx > 0) { nx = -1; ny = 0; }
      else if (m === dRight && dx < 0) { nx = 1; ny = 0; }
      else if (m === dTop && dy > 0) { nx = 0; ny = -1; }
      else if (m === dBot && dy < 0) { nx = 0; ny = 1; }
      else return null;
    }
    return { t: t0, nx, ny };
  }

  // Swept Segment vs Circle
  function intersectSegmentCircle(x0, y0, dx, dy, cx, cy, r) {
    const fx = x0 - cx;
    const fy = y0 - cy;
    const a = dx * dx + dy * dy;
    if (a < 1e-8) return null;
    const b = 2 * (fx * dx + fy * dy);
    const c = fx * fx + fy * fy - r * r;
    let disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    disc = Math.sqrt(disc);
    const t = (-b - disc) / (2 * a);
    if (t >= 0 && t <= 1) return t;
    return null;
  }

  // =========================================================================
  // 6. PROCEDURAL SLENDER MULTI-SIZE OBSTACLE MAP + MINKOWSKI NAV GRID (P1)
  // =========================================================================
  let nextObstacleId = 1;

  function generateLogicalMap() {
    state.obstacles = [];
    nextObstacleId = 1;

    // 1. Central Titanium Core Pillars (Unbreakable, symmetrical)
    const cx = ARENA_W / 2;
    const cy = ARENA_H / 2;
    const coreOffsets = [
      { x: cx - 72, y: cy - 52, w: 16, h: 42 },
      { x: cx + 56, y: cy - 52, w: 16, h: 42 },
      { x: cx - 72, y: cy + 10, w: 16, h: 42 },
      { x: cx + 56, y: cy + 10, w: 16, h: 42 }
    ];
    for (const o of coreOffsets) {
      state.obstacles.push({
        id: nextObstacleId++,
        x: o.x, y: o.y, w: o.w, h: o.h,
        kind: 'TITANIUM',
        hp: Infinity,
        maxHp: Infinity
      });
    }

    // 2. Spawn zones (4 corners kept clear)
    const spawnZones = [
      { x: 56, y: 56 },
      { x: ARENA_W - 56, y: 56 },
      { x: 56, y: ARENA_H - 56 },
      { x: ARENA_W - 56, y: ARENA_H - 56 }
    ];

    // 3. Slender multi-size destructible bars (lengths 44..136px, thickness 10px thin / 15px concrete)
    const candidateCount = 34;
    for (let attempt = 0; attempt < candidateCount * 4 && state.obstacles.length < 28; attempt++) {
      const horiz = Math.random() < 0.52;
      const isConcrete = Math.random() < 0.36;
      const thick = isConcrete ? 15 : 10;
      const len = Math.floor(44 + Math.random() * 92); // 44px to 136px
      const w = horiz ? len : thick;
      const h = horiz ? thick : len;

      const x = Math.floor(68 + Math.random() * (ARENA_W - 136 - w));
      const y = Math.floor(56 + Math.random() * (ARENA_H - 112 - h));

      // Keep clear of spawns
      let nearSpawn = false;
      for (const sp of spawnZones) {
        if (x - 42 < sp.x && x + w + 42 > sp.x && y - 42 < sp.y && y + h + 42 > sp.y) {
          nearSpawn = true;
          break;
        }
      }
      if (nearSpawn) continue;

      // Ensure minimum corridor spacing (at least 36px gap between parallel bars so tanks never wedge)
      let tooClose = false;
      for (const ex of state.obstacles) {
        if (x - 36 < ex.x + ex.w && x + w + 36 > ex.x && y - 36 < ex.y + ex.h && y + h + 36 > ex.y) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const obs = {
        id: nextObstacleId++,
        x, y, w, h,
        kind: isConcrete ? 'CONCRETE' : 'THIN',
        hp: isConcrete ? 2 : 1,
        maxHp: isConcrete ? 2 : 1
      };
      state.obstacles.push(obs);
      rebuildNavGrid();

      // Verify full arena connectivity via BFS from all 4 spawn corners
      if (!verifyArenaConnectivity(spawnZones)) {
        state.obstacles.pop();
        rebuildNavGrid();
      }
    }

    rebuildNavGrid();
    spawnInitialPickups();
  }

  function rebuildNavGrid() {
    state.navGrid.fill(0);
    for (let r = 0; r < GRID_ROWS; r++) {
      const wy = (r + 0.5) * SUB_CELL;
      for (let c = 0; c < GRID_COLS; c++) {
        const wx = (c + 0.5) * SUB_CELL;
        const idx = r * GRID_COLS + c;
        // Outer arena Minkowski padding
        if (wx < NAV_PADDING || wx > ARENA_W - NAV_PADDING || wy < NAV_PADDING || wy > ARENA_H - NAV_PADDING) {
          state.navGrid[idx] = 1;
          continue;
        }
        // Obstacle Minkowski padding (prevents tank corner clipping & micro-oscillation)
        for (let i = 0; i < state.obstacles.length; i++) {
          const o = state.obstacles[i];
          if (wx >= o.x - NAV_PADDING && wx <= o.x + o.w + NAV_PADDING &&
              wy >= o.y - NAV_PADDING && wy <= o.y + o.h + NAV_PADDING) {
            state.navGrid[idx] = 1;
            break;
          }
        }
      }
    }
  }

  function verifyArenaConnectivity(spawnZones) {
    const start = worldToGrid(spawnZones[0].x, spawnZones[0].y);
    const startIdx = start.r * GRID_COLS + start.c;
    if (state.navGrid[startIdx] !== 0) return false;

    const visited = new Uint8Array(GRID_COLS * GRID_ROWS);
    const queue = [startIdx];
    visited[startIdx] = 1;
    let head = 0;
    const dirs = [[1,0],[-1,0],[0,1],[0,-1]];

    while (head < queue.length) {
      const cur = queue[head++];
      const cr = Math.floor(cur / GRID_COLS);
      const cc = cur % GRID_COLS;
      for (const [dr, dc] of dirs) {
        const nr = cr + dr, nc = cc + dc;
        if (nr < 0 || nr >= GRID_ROWS || nc < 0 || nc >= GRID_COLS) continue;
        const nIdx = nr * GRID_COLS + nc;
        if (!visited[nIdx] && state.navGrid[nIdx] === 0) {
          visited[nIdx] = 1;
          queue.push(nIdx);
        }
      }
    }

    for (const sp of spawnZones) {
      const g = worldToGrid(sp.x, sp.y);
      if (!visited[g.r * GRID_COLS + g.c]) return false;
    }
    return true;
  }

  function spawnInitialPickups() {
    state.pickups = [];
    const spots = [
      { x: ARENA_W / 2, y: ARENA_H / 2, type: 'HP' },
      { x: ARENA_W / 2, y: 74, type: 'SHIELD' },
      { x: ARENA_W / 2, y: ARENA_H - 74, type: 'HP' },
      { x: 110, y: ARENA_H / 2, type: 'SHIELD' },
      { x: ARENA_W - 110, y: ARENA_H / 2, type: 'HP' }
    ];
    for (const s of spots) {
      const safe = findNearestWalkableWorld(s.x, s.y);
      state.pickups.push({
        x: safe.x,
        y: safe.y,
        type: s.type,
        active: true,
        respawnTimer: 0
      });
    }
  }

  function findNearestWalkableWorld(wx, wy) {
    const g = worldToGrid(wx, wy);
    if (state.navGrid[g.r * GRID_COLS + g.c] === 0) return gridToWorld(g.c, g.r);
    for (let rad = 1; rad < 15; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          const nr = g.r + dr, nc = g.c + dc;
          if (nr >= 0 && nr < GRID_ROWS && nc >= 0 && nc < GRID_COLS) {
            if (state.navGrid[nr * GRID_COLS + nc] === 0) return gridToWorld(nc, nr);
          }
        }
      }
    }
    return { x: ARENA_W / 2, y: ARENA_H / 2 };
  }

  // =========================================================================
  // 7. A* SUB-GRID PATHFINDER (ANTI-CORNER-CUTTING + THREAT AWARE)
  // =========================================================================
  function findPathAStar(sx, sy, tx, ty, threatWeight = 1.0, avoidCircle = null) {
    const startG = worldToGrid(sx, sy);
    let goalG = worldToGrid(tx, ty);
    if (state.navGrid[goalG.r * GRID_COLS + goalG.c] !== 0) {
      const alt = findNearestWalkableWorld(tx, ty);
      goalG = worldToGrid(alt.x, alt.y);
    }
    const startIdx = startG.r * GRID_COLS + startG.c;
    const goalIdx = goalG.r * GRID_COLS + goalG.c;
    if (startIdx === goalIdx) return [gridToWorld(goalG.c, goalG.r)];

    const total = GRID_COLS * GRID_ROWS;
    const gScore = new Float32Array(total).fill(1e9);
    const fScore = new Float32Array(total).fill(1e9);
    const cameFrom = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);

    gScore[startIdx] = 0;
    fScore[startIdx] = Math.hypot(goalG.c - startG.c, goalG.r - startG.r);

    const open = [startIdx];
    const neighbors = [
      [1, 0, 1.0], [-1, 0, 1.0], [0, 1, 1.0], [0, -1, 1.0],
      [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]
    ];

    let iterations = 0;
    while (open.length > 0 && iterations++ < 950) {
      let bestPos = 0;
      for (let i = 1; i < open.length; i++) {
        if (fScore[open[i]] < fScore[open[bestPos]]) bestPos = i;
      }
      const cur = open[bestPos];
      open[bestPos] = open[open.length - 1];
      open.pop();

      if (cur === goalIdx) {
        const path = [];
        let trace = cur;
        while (trace !== -1 && trace !== startIdx) {
          const tr = Math.floor(trace / GRID_COLS);
          const tc = trace % GRID_COLS;
          path.push(gridToWorld(tc, tr));
          trace = cameFrom[trace];
        }
        path.reverse();
        return path;
      }

      closed[cur] = 1;
      const cr = Math.floor(cur / GRID_COLS);
      const cc = cur % GRID_COLS;

      for (const [dr, dc, stepCost] of neighbors) {
        const nr = cr + dr, nc = cc + dc;
        if (nr < 0 || nr >= GRID_ROWS || nc < 0 || nc >= GRID_COLS) continue;
        const nIdx = nr * GRID_COLS + nc;
        if (closed[nIdx] || state.navGrid[nIdx] !== 0) continue;

        // Prevent diagonal corner cutting across Minkowski boundaries
        if (dr !== 0 && dc !== 0) {
          if (state.navGrid[(cr + dr) * GRID_COLS + cc] !== 0 ||
              state.navGrid[cr * GRID_COLS + (cc + dc)] !== 0) {
            continue;
          }
        }

        let extraCost = state.threatGrid[nIdx] * threatWeight;
        if (avoidCircle) {
          const wx = (nc + 0.5) * SUB_CELL;
          const wy = (nr + 0.5) * SUB_CELL;
          const d = Math.hypot(wx - avoidCircle.x, wy - avoidCircle.y);
          if (d < avoidCircle.r) extraCost += 25.0;
        }

        const tentativeG = gScore[cur] + stepCost + extraCost;
        if (tentativeG < gScore[nIdx]) {
          cameFrom[nIdx] = cur;
          gScore[nIdx] = tentativeG;
          fScore[nIdx] = tentativeG + Math.hypot(goalG.c - nc, goalG.r - nr);
          if (!open.includes(nIdx)) open.push(nIdx);
        }
      }
    }
    return [];
  }

  // =========================================================================
  // 8. TANK ENTITY & PHANTOM-WALL-FREE MAP MEMORY (P1)
  // =========================================================================
  function ensureTankLog(tank) {
    if (!tank || !tank.id) return null;
    if (!state.logs[tank.id]) {
      state.logs[tank.id] = {
        thought: tank.isSparringBot ? 'Mục tiêu huấn luyện đang hoạt động' : 'Đang khởi tạo AI...',
        scan: 'Đang đồng bộ bản đồ',
        mem: 'Không lưu bộ nhớ Hội đồng cho bot',
        exec: 0
      };
    }
    return state.logs[tank.id];
  }

  function createTankEntity(key, spawnPt, isSparringBot = false) {
    const prof = isSparringBot
      ? SPARRING_PROFILE
      : AI_PROFILES[key];

    const brain = isSparringBot
      ? createDefaultPersistentBrain('sparring', SPARRING_PROFILE)
      : persistentBrains[key];

    const entity = {
      id: prof.id,
      name: prof.name,
      model: prof.model,
      color: prof.color,
      doctrine: prof.doctrine,
      isSparringBot,
      isCouncilMember: !isSparringBot,
      isSeated: false,
      seatIndex: -1,

      x: spawnPt.x,
      y: spawnPt.y,
      angle: Math.atan2(ARENA_H / 2 - spawnPt.y, ARENA_W / 2 - spawnPt.x),
      turretAngle: Math.atan2(ARENA_H / 2 - spawnPt.y, ARENA_W / 2 - spawnPt.x),
      speed: isSparringBot ? 102 : 114,
      turnSpeed: 4.4,

      hp: 100,
      maxHp: 100,
      shield: isSparringBot ? 20 : 25,
      maxShield: 50,
      alive: true,
      respawnTimer: 0,

      reloadTimer: 0,
      reloadCooldown: isSparringBot
        ? SPARRING_PROFILE.reloadCooldown
        : key === 'gamma' ? 0.56 : key === 'beta' ? 0.64 : 0.72,
      bombsAvailable: MAX_BOMBS,
      bombRechargeTimer: 0,

      kills: 0,
      deaths: 0,
      ricochetKills: 0,
      shotsFired: 0,
      shotsHit: 0,
      damageDealt: 0,
      damageTaken: 0,
      selfBombHits: 0,

      brain, // reference to persistentBrain
      mapMemory: new Uint8Array(GRID_COLS * GRID_ROWS), // fresh per map!
      lidarRays: [],
      path: [],
      pathTimer: 0,
      aiMode: 'THĂM DÒ',
      targetPos: null,
      escapeBombId: null,
      steerHoldTimer: 0,
      preferredTurnDir: 1,

      // Neural net live activations & RL trace
      nnInput: [0, 0, 0, 0, 0, 0],
      nnHidden: [0, 0, 0, 0, 0],
      nnOutput: [0, 0, 0, 0],
      lastTrace: null
    };
    ensureTankLog(entity);
    return entity;
  }

  function initMatchEntities(resetScores = true) {
    if (resetScores) LocalGPTStyleAgent.reset();
    const spawns = [
      findNearestWalkableWorld(58, 58),
      findNearestWalkableWorld(ARENA_W - 58, 58),
      findNearestWalkableWorld(ARENA_W / 2, ARENA_H - 58)
    ];

    const oldMap = {};
    for (const t of state.tanks) {
      if (t.isCouncilMember) oldMap[t.id] = t;
    }

    state.bullets = [];
    state.bombs = [];
    state.particles = [];
    state.shockwaves = [];

    const councilKeys = ['alpha', 'beta', 'gamma'].filter(key => AI.getSlotMode(key) !== 'empty');
    const newTanks = [];

    councilKeys.forEach(key => {
      const idx = ['alpha', 'beta', 'gamma'].indexOf(key);
      const prev = oldMap[key];
      const t = createTankEntity(key, spawns[idx], false);
      if (!resetScores && prev) {
        t.isSeated = prev.isSeated;
        t.seatIndex = prev.seatIndex;
      }
      newTanks.push(t);
    });

    state.tanks = newTanks;
    reconcileCouncilSeatsAndSparringBot();
  }

  function syncActiveSlots() {
    for (let i = state.tanks.length - 1; i >= 0; i--) {
      const tank = state.tanks[i];
      if (tank.isCouncilMember && AI.getSlotMode(tank.id) === 'empty') {
        state.tanks.splice(i, 1);
      }
    }
    for (const key of ['alpha', 'beta', 'gamma']) {
      if (AI.getSlotMode(key) === 'empty' || state.tanks.some(tank => tank.id === key)) continue;
      state.tanks.push(createTankEntity(key, findSafeRespawnPoint(null), false));
    }
    reconcileCouncilSeatsAndSparringBot();
    markLogDirty(true);
  }

  // P0: Resolve All-Sit Deadlock without forcing any Council AI to fight
  function reconcileCouncilSeatsAndSparringBot() {
    state.seats = [null, null, null, null];
    const council = state.tanks.filter(t => t.isCouncilMember);

    for (const t of council) {
      if (t.isSeated) {
        let slot = t.seatIndex;
        if (slot < 0 || slot > 3 || state.seats[slot] !== null) {
          slot = state.seats.findIndex(s => s === null);
        }
        if (slot !== -1) {
          t.seatIndex = slot;
          state.seats[slot] = t.id;
        } else {
          t.isSeated = false;
          t.seatIndex = -1;
        }
      }
    }

    const activeCouncilCount = council.filter(t => !t.isSeated).length;
    const existingBotIdx = state.tanks.findIndex(t => t.isSparringBot);

    if (activeCouncilCount <= 1) {
      // Spawn exactly 1 Sparring Bot when 0 or 1 Council AI is active
      if (existingBotIdx === -1) {
        const safePt = findSafeRespawnPoint(null);
        const bot = createTankEntity('beta', safePt, true);
        state.tanks.push(bot);
      }
    } else {
      // >= 2 Council AIs active -> remove Sparring Bot
      if (existingBotIdx !== -1) {
        state.tanks.splice(existingBotIdx, 1);
      }
    }
  }

  // P1: Synchronize WALL_DESTROYED to ALL AIs (including seated observers!)
  function broadcastWallDestroyed(wall) {
    rebuildNavGrid();
    const minC = clamp(Math.floor((wall.x - 10) / SUB_CELL), 0, GRID_COLS - 1);
    const maxC = clamp(Math.floor((wall.x + wall.w + 10) / SUB_CELL), 0, GRID_COLS - 1);
    const minR = clamp(Math.floor((wall.y - 10) / SUB_CELL), 0, GRID_ROWS - 1);
    const maxR = clamp(Math.floor((wall.y + wall.h + 10) / SUB_CELL), 0, GRID_ROWS - 1);

    for (const t of state.tanks) {
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const idx = r * GRID_COLS + c;
          if (t.mapMemory[idx] === MEM_WALL_THIN || t.mapMemory[idx] === MEM_WALL_SOLID || t.mapMemory[idx] === MEM_UNKNOWN) {
            t.mapMemory[idx] = MEM_CLEARED_RUBBLE;
          }
        }
      }
      t.pathTimer = 0; // force fresh A* route
      if (t.isCouncilMember) {
        ensureTankLog(t).scan = `Đồng bộ WALL_DESTROYED #${wall.id} (${t.isSeated ? 'Từ Ghế Học' : 'LIDAR'})`;
      }
    }
    markLogDirty(true);
  }

  // =========================================================================
  // 9. LIDAR SENSORS & BRAIN MAP VERIFICATION (P1)
  // =========================================================================
  function castLidar(tank) {
    const numRays = 12;
    const maxDist = 230;
    tank.lidarRays = [];

    for (let i = 0; i < numRays; i++) {
      const ang = tank.angle + (i / numRays) * Math.PI * 2;
      const dx = Math.cos(ang) * maxDist;
      const dy = Math.sin(ang) * maxDist;

      let bestT = 1.0;
      let hitObs = null;

      // Arena boundary
      const wallHit = intersectRayAABB(tank.x, tank.y, dx, dy, 0, 0, ARENA_W, ARENA_H);
      // Note: intersectRayAABB enters from outside; for inside-out ray, check 4 outer lines:
      if (dx > 0) bestT = Math.min(bestT, (ARENA_W - tank.x) / dx);
      if (dx < 0) bestT = Math.min(bestT, -tank.x / dx);
      if (dy > 0) bestT = Math.min(bestT, (ARENA_H - tank.y) / dy);
      if (dy < 0) bestT = Math.min(bestT, -tank.y / dy);

      for (const o of state.obstacles) {
        const hit = intersectRayAABB(tank.x, tank.y, dx, dy, o.x, o.y, o.x + o.w, o.y + o.h);
        if (hit && hit.t < bestT) {
          bestT = hit.t;
          hitObs = o;
        }
      }

      const endX = tank.x + dx * bestT;
      const endY = tank.y + dy * bestT;
      tank.lidarRays.push({ x: endX, y: endY, dist: bestT * maxDist, hitObs });

      // March along ray to update mapMemory & clear stale phantom walls
      const steps = Math.floor((bestT * maxDist) / (SUB_CELL * 0.7));
      for (let s = 0; s < steps; s++) {
        const frac = s / Math.max(1, steps);
        const px = tank.x + (endX - tank.x) * frac;
        const py = tank.y + (endY - tank.y) * frac;
        const g = worldToGrid(px, py);
        const idx = g.r * GRID_COLS + g.c;
        const prev = tank.mapMemory[idx];

        if (prev === MEM_WALL_THIN || prev === MEM_WALL_SOLID) {
          // LIDAR confirms obstacle no longer exists!
          tank.mapMemory[idx] = MEM_CLEARED_RUBBLE;
        } else if (prev === MEM_UNKNOWN) {
          // Classify tactical feature: crossroads vs cover near wall vs clear
          const openNeighbors = countWalkableNeighbors(g.c, g.r);
          if (openNeighbors <= 5 && state.navGrid[idx] === 0) {
            tank.mapMemory[idx] = MEM_COVER;
          } else if (openNeighbors >= 8) {
            tank.mapMemory[idx] = MEM_CROSSROAD;
          } else {
            tank.mapMemory[idx] = MEM_CLEAR;
          }
        }
      }

      // Mark detected obstacle cell
      if (hitObs) {
        const hg = worldToGrid(endX + Math.cos(ang) * 4, endY + Math.sin(ang) * 4);
        const hIdx = hg.r * GRID_COLS + hg.c;
        tank.mapMemory[hIdx] = hitObs.kind === 'THIN' ? MEM_WALL_THIN : MEM_WALL_SOLID;
      }
    }
  }

  function countWalkableNeighbors(c, r) {
    let cnt = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < GRID_ROWS && nc >= 0 && nc < GRID_COLS && state.navGrid[nr * GRID_COLS + nc] === 0) {
          cnt++;
        }
      }
    }
    return cnt;
  }

  // =========================================================================
  // 10. RICOCHET SOLVER & LINE OF SIGHT
  // =========================================================================
  function hasDirectLineOfSight(x0, y0, x1, y1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    for (const o of state.obstacles) {
      const hit = intersectRayAABB(x0, y0, dx, dy, o.x - 3, o.y - 3, o.x + o.w + 3, o.y + o.h + 3);
      if (hit && hit.t < 1.0) return false;
    }
    return true;
  }

  function findFiringSolution(tank, target) {
    const directAng = Math.atan2(target.y - tank.y, target.x - tank.x);
    if (hasDirectLineOfSight(tank.x, tank.y, target.x, target.y)) {
      return { angle: directAng, bounces: 0 };
    }

    // Search 36 angles for 1-2 bounce ricochet shot
    const maxRange = 540;
    for (let i = 0; i < 36; i++) {
      const testAng = directAng + ((i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 18));
      let rx = tank.x + Math.cos(testAng) * (TANK_RADIUS + 4);
      let ry = tank.y + Math.sin(testAng) * (TANK_RADIUS + 4);
      let rdx = Math.cos(testAng);
      let rdy = Math.sin(testAng);
      let remDist = maxRange;
      let bounces = 0;

      while (remDist > 10 && bounces <= 2) {
        const segX = rdx * remDist;
        const segY = rdy * remDist;

        // Check self-hit after bounce
        if (bounces > 0) {
          const selfT = intersectSegmentCircle(rx, ry, segX, segY, tank.x, tank.y, TANK_RADIUS + 4);
          if (selfT !== null && selfT < 0.95) break;
        }

        // Find earliest wall hit
        let bestWallT = 1.0;
        let hitNorm = null;

        if (rdx > 0) { const t = (ARENA_W - BULLET_RADIUS - rx) / segX; if (t < bestWallT) { bestWallT = t; hitNorm = [-1, 0]; } }
        if (rdx < 0) { const t = (BULLET_RADIUS - rx) / segX; if (t < bestWallT) { bestWallT = t; hitNorm = [1, 0]; } }
        if (rdy > 0) { const t = (ARENA_H - BULLET_RADIUS - ry) / segY; if (t < bestWallT) { bestWallT = t; hitNorm = [0, -1]; } }
        if (rdy < 0) { const t = (BULLET_RADIUS - ry) / segY; if (t < bestWallT) { bestWallT = t; hitNorm = [0, 1]; } }

        for (const o of state.obstacles) {
          const h = intersectRayAABB(
            rx, ry, segX, segY,
            o.x - BULLET_RADIUS, o.y - BULLET_RADIUS,
            o.x + o.w + BULLET_RADIUS, o.y + o.h + BULLET_RADIUS
          );
          if (h && h.t < bestWallT) {
            bestWallT = h.t;
            hitNorm = [h.nx, h.ny];
          }
        }

        // Check enemy hit before wall
        const enemyT = intersectSegmentCircle(rx, ry, segX, segY, target.x, target.y, TANK_RADIUS + 2);
        if (enemyT !== null && enemyT < bestWallT) {
          return { angle: testAng, bounces };
        }

        if (!hitNorm || bestWallT >= 1.0) break;
        rx += segX * bestWallT + hitNorm[0] * 0.2;
        ry += segY * bestWallT + hitNorm[1] * 0.2;
        const dot = rdx * hitNorm[0] + rdy * hitNorm[1];
        rdx = rdx - 2 * dot * hitNorm[0];
        rdy = rdy - 2 * dot * hitNorm[1];
        remDist *= (1 - bestWallT);
        bounces++;
      }
    }
    return null;
  }

  // =========================================================================
  // 11. BOMB AI: ESCAPE PATH & TIMING VALIDATION (P1)
  // =========================================================================
  function validateBombPlacement(tank, bombX, bombY) {
    // 1. Check if there is at least one destructible wall within blast radius
    let breaksUsefulWall = false;
    for (const o of state.obstacles) {
      if (o.kind === 'TITANIUM') continue;
      const cx = clamp(bombX, o.x, o.x + o.w);
      const cy = clamp(bombY, o.y, o.y + o.h);
      if (dist(bombX, bombY, cx, cy) <= BOMB_BLAST_RADIUS - 6) {
        breaksUsefulWall = true;
        break;
      }
    }
    if (!breaksUsefulWall) return { valid: false, escapePath: [] };

    // 2. Find nearest walkable cell outside BOMB_SAFE_DIST (113px)
    const startG = worldToGrid(tank.x, tank.y);
    let bestEscapeCell = null;
    let bestScore = 1e9;

    for (let r = 1; r < GRID_ROWS - 1; r++) {
      for (let c = 1; c < GRID_COLS - 1; c++) {
        const idx = r * GRID_COLS + c;
        if (state.navGrid[idx] !== 0) continue;
        const wx = (c + 0.5) * SUB_CELL;
        const wy = (r + 0.5) * SUB_CELL;
        const dFromBomb = dist(wx, wy, bombX, bombY);
        if (dFromBomb < BOMB_SAFE_DIST) continue;

        // Avoid escaping into another active bomb
        let nearOtherBomb = false;
        for (const b of state.bombs) {
          if (dist(wx, wy, b.x, b.y) < BOMB_SAFE_DIST) { nearOtherBomb = true; break; }
        }
        if (nearOtherBomb) continue;

        const dFromTank = Math.hypot(wx - tank.x, wy - tank.y);
        if (dFromTank > 230) continue;
        const score = dFromTank + state.threatGrid[idx] * 18;
        if (score < bestScore) {
          bestScore = score;
          bestEscapeCell = { x: wx, y: wy };
        }
      }
    }

    if (!bestEscapeCell) return { valid: false, escapePath: [] };

    // 3. Compute actual A* escape path & realistic traversal time (including hull turn time!)
    const escapePath = findPathAStar(tank.x, tank.y, bestEscapeCell.x, bestEscapeCell.y, 1.2);
    if (!escapePath || escapePath.length === 0) return { valid: false, escapePath: [] };

    let totalLen = 0;
    let prevX = tank.x, prevY = tank.y;
    for (const wp of escapePath) {
      totalLen += dist(prevX, prevY, wp.x, wp.y);
      prevX = wp.x;
      prevY = wp.y;
    }

    const firstHeading = Math.atan2(escapePath[0].y - tank.y, escapePath[0].x - tank.x);
    const turnTime = angleDiffAbs(tank.angle, firstHeading) / tank.turnSpeed;
    const moveTime = totalLen / (tank.speed * 0.88);
    const totalEscapeTime = turnTime + moveTime;

    // Must reach safe zone at least 0.35s before detonation
    if (totalEscapeTime > (BOMB_FUSE - 0.35)) {
      return { valid: false, escapePath: [] };
    }

    return { valid: true, escapePath };
  }

  // =========================================================================
  // 12. NEURAL NETWORK FORWARD & BOUNDED REINFORCEMENT (6 -> 5 -> 4)
  // =========================================================================
  function forwardNeuralNet(tank, inputs) {
    tank.nnInput = inputs;
    const { W1, W2 } = tank.brain;
    const hidden = new Array(5).fill(0);
    for (let h = 0; h < 5; h++) {
      let sum = 0;
      for (let i = 0; i < 6; i++) sum += inputs[i] * W1[i][h];
      hidden[h] = Math.tanh(sum);
    }
    tank.nnHidden = hidden;

    const out = new Array(4).fill(0);
    for (let o = 0; o < 4; o++) {
      let sum = 0;
      for (let h = 0; h < 5; h++) sum += hidden[h] * W2[h][o];
      out[o] = 1 / (1 + Math.exp(-sum)); // sigmoid [0..1]
    }
    tank.nnOutput = out;

    let bestAct = 0;
    for (let o = 1; o < 4; o++) {
      if (out[o] > out[bestAct]) bestAct = o;
    }
    tank.lastTrace = {
      inputs: [...inputs],
      hidden: [...hidden],
      actionIdx: bestAct
    };
    return out;
  }

  function reinforceNeuralNet(tank, reward, reason) {
    if (!tank.isCouncilMember || !tank.lastTrace) return;
    const { inputs, hidden, actionIdx } = tank.lastTrace;
    const { W1, W2, params } = tank.brain;
    const lr = 0.032;

    // Bounded policy-gradient update with L2 decay (prevents runaway weights)
    for (let h = 0; h < 5; h++) {
      const grad2 = reward * hidden[h];
      W2[h][actionIdx] = clamp(W2[h][actionIdx] * 0.996 + lr * grad2, -2.5, 2.5);
      const errH = grad2 * W2[h][actionIdx] * (1 - hidden[h] * hidden[h]);
      for (let i = 0; i < 6; i++) {
        W1[i][h] = clamp(W1[i][h] * 0.996 + lr * 0.5 * errH * inputs[i], -2.5, 2.5);
      }
    }

    tank.brain.nnUpdates++;

    // Autonomous tactical self-modification inside AI's own memory
    if (tank.brain.nnUpdates % 3 === 0) {
      if (reward < 0) {
        params.threatAversion = clamp(params.threatAversion + 0.25, 2.0, 11.0);
        params.coverPeekBias = clamp(params.coverPeekBias + 0.06, 0.5, 2.0);
      } else {
        if (actionIdx === 1) params.flankBias = clamp(params.flankBias + 0.06, 0.5, 2.0);
        if (actionIdx === 2) params.ricochetBias = clamp(params.ricochetBias + 0.06, 0.5, 2.0);
        if (actionIdx === 3) params.bombBias = clamp(params.bombBias + 0.06, 0.5, 2.0);
      }
      tank.brain.memEdits++;
      tank.brain.lastExecLevel = clamp(Math.round(45 + Math.min(55, tank.brain.memEdits * 2.5)), 0, 100);
      ensureTankLog(tank).mem = `Tự sửa (${reason}): Né=${params.threatAversion.toFixed(1)}, Nảy=${params.ricochetBias.toFixed(2)}, Bom=${params.bombBias.toFixed(2)}`;
      markLogDirty(true);
    }

    if (tank.brain.nnUpdates % 12 === 0) {
      saveBrainSnapshot(`Học mốc #${tank.brain.nnUpdates}`);
    }
  }

  // =========================================================================
  // 13. AI DECISION & STEERING CONTROLLER
  // =========================================================================
  function updateThreatGrid() {
    state.threatGrid.fill(0);

    // Project active bullets
    for (const b of state.bullets) {
      for (let step = 0; step <= 8; step++) {
        const px = b.x + b.vx * (step * 0.08);
        const py = b.y + b.vy * (step * 0.08);
        if (px < 0 || px >= ARENA_W || py < 0 || py >= ARENA_H) break;
        const g = worldToGrid(px, py);
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = g.r + dr, nc = g.c + dc;
            if (nr >= 0 && nr < GRID_ROWS && nc >= 0 && nc < GRID_COLS) {
              state.threatGrid[nr * GRID_COLS + nc] += 1.4;
            }
          }
        }
      }
    }

    // Project armed bomb blast zones
    for (const bomb of state.bombs) {
      const bg = worldToGrid(bomb.x, bomb.y);
      const radCells = Math.ceil(BOMB_SAFE_DIST / SUB_CELL);
      for (let dr = -radCells; dr <= radCells; dr++) {
        for (let dc = -radCells; dc <= radCells; dc++) {
          const nr = bg.r + dr, nc = bg.c + dc;
          if (nr >= 0 && nr < GRID_ROWS && nc >= 0 && nc < GRID_COLS) {
            const d = Math.hypot(dc * SUB_CELL, dr * SUB_CELL);
            if (d <= BOMB_SAFE_DIST) {
              state.threatGrid[nr * GRID_COLS + nc] += 4.5;
            }
          }
        }
      }
    }
  }

  function createSpatialObservation(tank, nearestEnemy) {
    const columns = 24;
    const rows = 16;
    const cellWidth = ARENA_W / columns;
    const cellHeight = ARENA_H / rows;
    const grid = Array.from({ length: rows }, () => Array(columns).fill('.'));
    const mark = (x, y, symbol) => {
      const col = clamp(Math.floor(x / cellWidth), 0, columns - 1);
      const row = clamp(Math.floor(y / cellHeight), 0, rows - 1);
      grid[row][col] = symbol;
    };

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const x = (col + 0.5) * cellWidth;
        const y = (row + 0.5) * cellHeight;
        const obstacle = state.obstacles.find(o =>
          x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h
        );
        if (obstacle) {
          grid[row][col] = obstacle.kind === 'TITANIUM' || obstacle.kind === 'CONCRETE' ? '#' : '+';
        }
      }
    }

    for (const bomb of state.bombs) mark(bomb.x, bomb.y, '*');
    const activePickups = state.pickups.filter(pickup => pickup.active);
    for (const pickup of activePickups) mark(pickup.x, pickup.y, pickup.type === 'HP' ? 'H' : 'S');
    const livingEnemies = state.tanks.filter(other =>
      other.id !== tank.id && other.alive && !other.isSeated
    );
    for (const enemy of livingEnemies) mark(enemy.x, enemy.y, 'E');
    mark(tank.x, tank.y, 'A');

    let hasRicochetShot = false;
    let hasDirectShot = false;
    for (const enemy of livingEnemies) {
      const solution = findFiringSolution(tank, enemy);
      if (solution?.bounces > 0) hasRicochetShot = true;
      if (solution?.bounces === 0) hasDirectShot = true;
    }

    return {
      arena: { width: ARENA_W, height: ARENA_H },
      map: grid.map(row => row.join('')).join('\n'),
      self: {
        id: tank.id,
        x: Math.round(tank.x),
        y: Math.round(tank.y),
        hp: Math.round(tank.hp),
        shield: Math.round(tank.shield),
        angle: Number(tank.angle.toFixed(3))
      },
      enemies: livingEnemies.map(enemy => ({
        id: enemy.id,
        x: Math.round(enemy.x),
        y: Math.round(enemy.y),
        hp: Math.round(enemy.hp),
        shield: Math.round(enemy.shield),
        angle: Number(enemy.angle.toFixed(3))
      })),
      bombs: state.bombs.map(bomb => ({
        x: Math.round(bomb.x),
        y: Math.round(bomb.y),
        fuse: Number(bomb.fuse.toFixed(2)),
        blastRadius: BOMB_BLAST_RADIUS
      })),
      pickups: activePickups.map(pickup => ({
        x: Math.round(pickup.x),
        y: Math.round(pickup.y),
        type: pickup.type
      })),
      hasRicochetShot,
      hasDirectShot,
      nearestEnemyId: nearestEnemy?.id || null,
      phase: state.phase
    };
  }

  function updateTankAI(tank, dt) {
    if (tank.isSeated) {
      // Seated AI actively studies the match from its observer chair
      if (tank.isCouncilMember && state.phase === 'COMBAT') {
        tank.brain.studyProgress = clamp(tank.brain.studyProgress + dt * 0.35, 0, 100);
      }
      return;
    }

    if (!tank.alive) {
      tank.respawnTimer -= dt;
      if (tank.respawnTimer <= 0) {
        const safePt = findSafeRespawnPoint(tank);
        tank.x = safePt.x;
        tank.y = safePt.y;
        tank.hp = tank.maxHp;
        tank.shield = 25;
        tank.alive = true;
        tank.path = [];
        tank.escapeBombId = null;
        spawnParticles(tank.x, tank.y, tank.color, 14);
      }
      return;
    }

    tank.reloadTimer = Math.max(0, tank.reloadTimer - dt);
    if (tank.bombsAvailable < MAX_BOMBS) {
      tank.bombRechargeTimer += dt;
      if (tank.bombRechargeTimer >= BOMB_RECHARGE) {
        tank.bombRechargeTimer = 0;
        tank.bombsAvailable++;
      }
    }

    castLidar(tank);

    const enemies = state.tanks.filter(o => o.id !== tank.id && o.alive && !o.isSeated);
    let nearestEnemy = null;
    let nearestEnemyDist = 1e9;
    for (const e of enemies) {
      const d = dist(tank.x, tank.y, e.x, e.y);
      if (d < nearestEnemyDist) {
        nearestEnemyDist = d;
        nearestEnemy = e;
      }
    }

    // Check incoming bullet proximity
    let incomingThreat = 0;
    for (const b of state.bullets) {
      if (b.ownerId === tank.id) continue;
      if (dist(tank.x, tank.y, b.x, b.y) < 130) { incomingThreat = 1; break; }
    }

    // Check nearby thin wall
    let nearThinWall = false;
    for (const o of state.obstacles) {
      if (o.kind !== 'TITANIUM') {
        const cx = clamp(tank.x, o.x, o.x + o.w);
        const cy = clamp(tank.y, o.y, o.y + o.h);
        if (dist(tank.x, tank.y, cx, cy) <= 58) { nearThinWall = true; break; }
      }
    }

    // Check active pickup
    let bestPickup = null;
    let bestPickupDist = 1e9;
    for (const p of state.pickups) {
      if (!p.active) continue;
      const d = dist(tank.x, tank.y, p.x, p.y);
      if (d < bestPickupDist) { bestPickupDist = d; bestPickup = p; }
    }

    const inputs = [
      nearestEnemy ? clamp(1 - nearestEnemyDist / 500, 0, 1) : 0,
      nearestEnemy && hasDirectLineOfSight(tank.x, tank.y, nearestEnemy.x, nearestEnemy.y) ? 1 : 0,
      incomingThreat,
      nearThinWall ? 1 : 0,
      clamp(1 - tank.hp / tank.maxHp, 0, 1),
      bestPickup ? clamp(1 - bestPickupDist / 450, 0, 1) : 0
    ];
    const nnOut = forwardNeuralNet(tank, inputs);
    const params = tank.brain.params;
    const onlineEnabled = AI.getSlotMode(tank.id) === 'online' && state.phase === 'COMBAT';
    if (onlineEnabled && battleManager.canRequestTankTurn(tank.id)) {
      battleManager.requestTankTurn(tank.id, createSpatialObservation(tank, nearestEnemy));
    }
    const onlineDecision = onlineEnabled ? battleManager.getDecision(tank.id) : null;
    tank.onlineAction = onlineDecision?.action || null;

    // 1. Highest Priority: Escaping an armed bomb blast radius
    let activeBombThreat = null;
    for (const b of state.bombs) {
      if (dist(tank.x, tank.y, b.x, b.y) < BOMB_SAFE_DIST) {
        activeBombThreat = b;
        break;
      }
    }

    if (activeBombThreat) {
      tank.aiMode = 'THOÁT BOM';
      if (tank.path.length === 0 || tank.escapeBombId !== activeBombThreat.id) {
        const esc = validateBombPlacement(tank, activeBombThreat.x, activeBombThreat.y);
        if (esc.escapePath.length > 0) {
          tank.path = esc.escapePath;
        } else {
          // Emergency away vector
          const awayAng = Math.atan2(tank.y - activeBombThreat.y, tank.x - activeBombThreat.x);
          const safePt = findNearestWalkableWorld(
            tank.x + Math.cos(awayAng) * 130,
            tank.y + Math.sin(awayAng) * 130
          );
          tank.path = findPathAStar(tank.x, tank.y, safePt.x, safePt.y, 0.5);
        }
        tank.escapeBombId = activeBombThreat.id;
      }
    } else {
      tank.escapeBombId = null;
      tank.pathTimer -= dt;

      if (state.phase === 'RECON') {
        tank.aiMode = 'THĂM DÒ 30s';
        if (tank.pathTimer <= 0 || tank.path.length === 0) {
          tank.pathTimer = 0.45;
          const frontier = findFrontierTarget(tank);
          tank.path = findPathAStar(tank.x, tank.y, frontier.x, frontier.y, 0.5);
        }
      } else if (state.phase === 'COMBAT') {
        // Choose tactical objective based on personality + neural outputs
        const newOnlineDecision = onlineDecision && tank.lastOnlineDecisionAt !== onlineDecision.at;
        if (tank.pathTimer <= 0 || tank.path.length === 0 || newOnlineDecision) {
          tank.pathTimer = 0.32;
          let goal = null;

          if (onlineDecision) {
            const proposal = onlineDecision.action;
            tank.aiMode = `API-${tank.id.toUpperCase()}: ${proposal.strategy || proposal.aimMode}`;
            const safeGoal = findNearestWalkableWorld(proposal.moveGoal.x, proposal.moveGoal.y);
            goal = safeGoal;
            tank.lastOnlineDecisionAt = onlineDecision.at;
          } else if (tank.id === 'beta') {
            const coverGoal = nearestEnemy ? findCoverGoal(tank, nearestEnemy) : null;
            const frontierGoal = findFrontierTarget(tank);
            const flankGoal = nearestEnemy ? findFlankGoal(tank, nearestEnemy) : null;
            const plan = LocalGPTStyleAgent.decide({
              id: tank.id, hp: tank.hp, maxHp: tank.maxHp, shield: tank.shield,
              enemyDistance: nearestEnemy ? nearestEnemyDist : null, incomingThreat,
              pickup: bestPickup ? { x: bestPickup.x, y: bestPickup.y } : null,
              pickupDistance: bestPickup ? bestPickupDist : null, coverGoal, flankGoal,
              enemy: nearestEnemy ? { x: nearestEnemy.x, y: nearestEnemy.y } : null,
              frontierGoal
            }, nnOut, params);
            tank.aiMode = `GPT-LOCAL: ${plan.mode}`;
            goal = plan.goal;
            tank.localAgentMeta = plan.memory;
          } else if ((tank.hp < 55 || tank.shield < 15) && bestPickup && bestPickupDist < 360) {
            tank.aiMode = 'TRANH VẬT PHẨM';
            goal = { x: bestPickup.x, y: bestPickup.y };
          } else if (nearestEnemy) {
            if (tank.id === 'alpha' && tank.reloadTimer > 0.25) {
              tank.aiMode = 'THÒ THỤT GÓC';
              goal = findCoverGoal(tank, nearestEnemy);
            } else if (nnOut[1] > 0.62) {
              tank.aiMode = 'ĐÁNH SƯỜN';
              goal = findFlankGoal(tank, nearestEnemy);
            } else {
              tank.aiMode = tank.id === 'gamma' ? 'ÁP SÁT TRUY SÁT' : 'KIỂM SOÁT TRỤC';
              goal = { x: nearestEnemy.x, y: nearestEnemy.y };
            }
          } else {
            tank.aiMode = 'TUẦN TRA';
            goal = findFrontierTarget(tank);
          }

          if (goal) {
            tank.path = findPathAStar(tank.x, tank.y, goal.x, goal.y, params.threatAversion * 0.25);
          }
        }

        if (onlineDecision) {
          if (onlineDecision.action.bomb && tank.lastOnlineBombDecisionAt !== onlineDecision.at) {
            tank.lastOnlineBombDecisionAt = onlineDecision.at;
            if (nearestEnemy && tank.bombsAvailable > 0) {
              const check = validateBombPlacement(tank, tank.x, tank.y);
              if (check.valid) {
                placeBomb(tank);
                tank.path = check.escapePath;
                tank.aiMode = 'API ĐẶT BOM AN TOÀN';
              }
            }
          }
        } else if (nearestEnemy && tank.bombsAvailable > 0 && nearThinWall &&
            !hasDirectLineOfSight(tank.x, tank.y, nearestEnemy.x, nearestEnemy.y) &&
            nearestEnemyDist < 260 && (nnOut[3] * params.bombBias > 0.58)) {
          const check = validateBombPlacement(tank, tank.x, tank.y);
          if (check.valid) {
            placeBomb(tank);
            tank.path = check.escapePath;
            tank.aiMode = 'ĐẶT BOM PHÁ VÁCH';
          }
        }
      }
    }

    // Smooth steering along A* waypoints (anti-micro-oscillation)
    if (tank.path.length > 0) {
      const wp = tank.path[0];
      if (dist(tank.x, tank.y, wp.x, wp.y) < 12) {
        tank.path.shift();
      }
    }

    if (tank.path.length > 0) {
      const wp = tank.path[0];
      const desiredAng = Math.atan2(wp.y - tank.y, wp.x - tank.x);
      tank.angle = lerpAngle(tank.angle, desiredAng, clamp(tank.turnSpeed * dt * 2.2, 0, 1));
      const align = Math.max(0.35, Math.cos(angleDiffAbs(tank.angle, desiredAng)));
      const moveSpeed = tank.speed * align;
      tank.x += Math.cos(tank.angle) * moveSpeed * dt;
      tank.y += Math.sin(tank.angle) * moveSpeed * dt;
    }

    // The engine resolves all aiming, cooldown, and firing; API actions only request it.
    if (nearestEnemy) {
      const sol = findFiringSolution(tank, nearestEnemy);
      const directAngle = Math.atan2(nearestEnemy.y - tank.y, nearestEnemy.x - tank.x);
      let aimAng = sol ? sol.angle : directAngle;
      if (tank.onlineAction) {
        switch (tank.onlineAction.aimMode) {
          case 'hold':
            aimAng = tank.angle;
            break;
          case 'direct':
            aimAng = directAngle;
            break;
          case 'lead': {
            const travelTime = Math.min(1.1, dist(tank.x, tank.y, nearestEnemy.x, nearestEnemy.y) / BULLET_SPEED);
            const leadX = clamp(nearestEnemy.x + Math.cos(nearestEnemy.angle) * nearestEnemy.speed * travelTime, 0, ARENA_W);
            const leadY = clamp(nearestEnemy.y + Math.sin(nearestEnemy.angle) * nearestEnemy.speed * travelTime, 0, ARENA_H);
            aimAng = Math.atan2(leadY - tank.y, leadX - tank.x);
            break;
          }
          case 'ricochet':
            aimAng = sol?.bounces > 0 ? sol.angle : directAngle;
            break;
        }
      }
      tank.turretAngle = lerpAngle(tank.turretAngle, aimAng, clamp(dt * 10, 0, 1));

      const aligned = angleDiffAbs(tank.turretAngle, aimAng) < 0.14;
      if (state.phase === 'COMBAT' && tank.reloadTimer <= 0 && aligned &&
          (tank.onlineAction ? tank.onlineAction.fire === true : Boolean(sol))) {
        fireBullet(tank, tank.turretAngle);
      }
    } else {
      tank.turretAngle = lerpAngle(tank.turretAngle, tank.angle, clamp(dt * 6, 0, 1));
    }

    if (tank.isCouncilMember) {
      const explored = countExploredPct(tank);
      ensureTankLog(tank).thought = `[${tank.aiMode}] ${nearestEnemy ? `Mục tiêu ${nearestEnemy.name} (${Math.round(nearestEnemyDist)}px)` : 'Quét không gian'}`;
      ensureTankLog(tank).scan = `Đã nhớ ${explored}% map • LIDAR 12 tia • Bom: ${tank.bombsAvailable}/${MAX_BOMBS}`;
    }
  }

  function countExploredPct(tank) {
    let known = 0;
    for (let i = 0; i < tank.mapMemory.length; i++) {
      if (tank.mapMemory[i] !== MEM_UNKNOWN) known++;
    }
    return Math.min(100, Math.round((known / tank.mapMemory.length) * 100));
  }

  function findFrontierTarget(tank) {
    for (let tries = 0; tries < 25; tries++) {
      const c = 2 + Math.floor(Math.random() * (GRID_COLS - 4));
      const r = 2 + Math.floor(Math.random() * (GRID_ROWS - 4));
      const idx = r * GRID_COLS + c;
      if (state.navGrid[idx] === 0 && tank.mapMemory[idx] === MEM_UNKNOWN) {
        return gridToWorld(c, r);
      }
    }
    return findNearestWalkableWorld(
      80 + Math.random() * (ARENA_W - 160),
      80 + Math.random() * (ARENA_H - 160)
    );
  }

  function findCoverGoal(tank, enemy) {
    let best = null;
    let bestScore = 1e9;
    for (let r = 2; r < GRID_ROWS - 2; r += 2) {
      for (let c = 2; c < GRID_COLS - 2; c += 2) {
        const idx = r * GRID_COLS + c;
        if (state.navGrid[idx] !== 0) continue;
        const wx = (c + 0.5) * SUB_CELL;
        const wy = (r + 0.5) * SUB_CELL;
        const dEnemy = dist(wx, wy, enemy.x, enemy.y);
        if (dEnemy < 110 || dEnemy > 320) continue;
        if (!hasDirectLineOfSight(wx, wy, enemy.x, enemy.y)) {
          const score = dist(tank.x, tank.y, wx, wy) + Math.abs(dEnemy - 190);
          if (score < bestScore) { bestScore = score; best = { x: wx, y: wy }; }
        }
      }
    }
    return best || { x: enemy.x, y: enemy.y };
  }

  function findFlankGoal(tank, enemy) {
    const perp = enemy.angle + (tank.preferredTurnDir * Math.PI * 0.55);
    return findNearestWalkableWorld(
      enemy.x + Math.cos(perp) * 125,
      enemy.y + Math.sin(perp) * 125
    );
  }

  function findSafeRespawnPoint(forTank) {
    const candidates = [
      { x: 58, y: 58 },
      { x: ARENA_W - 58, y: 58 },
      { x: 58, y: ARENA_H - 58 },
      { x: ARENA_W - 58, y: ARENA_H - 58 },
      { x: ARENA_W / 2, y: 58 },
      { x: ARENA_W / 2, y: ARENA_H - 58 }
    ];
    let bestPt = findNearestWalkableWorld(candidates[0].x, candidates[0].y);
    let bestSafety = -1e9;

    for (const c of candidates) {
      const w = findNearestWalkableWorld(c.x, c.y);
      let minThreatDist = 999;
      for (const other of state.tanks) {
        if (forTank && other.id === forTank.id) continue;
        if (!other.alive || other.isSeated) continue;
        minThreatDist = Math.min(minThreatDist, dist(w.x, w.y, other.x, other.y));
      }
      for (const b of state.bombs) {
        minThreatDist = Math.min(minThreatDist, dist(w.x, w.y, b.x, b.y) - 60);
      }
      if (minThreatDist > bestSafety) {
        bestSafety = minThreatDist;
        bestPt = w;
      }
    }
    return bestPt;
  }

  // =========================================================================
  // 14. COMBAT ACTIONS: BULLETS, BOMBS & SWEPT COLLISION PHYSICS (P0)
  // =========================================================================
  function fireBullet(tank, angle) {
    tank.reloadTimer = tank.reloadCooldown;
    tank.shotsFired++;
    const muzzleDist = TANK_RADIUS + BULLET_RADIUS + 2;
    const bx = tank.x + Math.cos(angle) * muzzleDist;
    const by = tank.y + Math.sin(angle) * muzzleDist;

    // Prevent firing into wall if muzzle is right against obstacle
    for (const o of state.obstacles) {
      if (bx > o.x - 2 && bx < o.x + o.w + 2 && by > o.y - 2 && by < o.y + o.h + 2) {
        return;
      }
    }

    state.bullets.push({
      ownerId: tank.id,
      color: tank.color,
      x: bx,
      y: by,
      vx: Math.cos(angle) * BULLET_SPEED,
      vy: Math.sin(angle) * BULLET_SPEED,
      bounces: 0,
      maxBounces: MAX_BULLET_BOUNCES,
      damage: 34,
      trail: []
    });
    playTone(520, 0.06, 'square', 0.025);
  }

  let nextBombId = 1;
  function placeBomb(tank) {
    if (tank.bombsAvailable <= 0) return;
    tank.bombsAvailable--;
    const bomb = {
      id: nextBombId++,
      ownerId: tank.id,
      color: tank.color,
      x: tank.x,
      y: tank.y,
      fuse: BOMB_FUSE
    };
    state.bombs.push(bomb);
    tank.escapeBombId = bomb.id;
    playTone(220, 0.12, 'sawtooth', 0.035);
  }

  function detonateBomb(bomb) {
    spawnShockwave(bomb.x, bomb.y, bomb.color);
    spawnParticles(bomb.x, bomb.y, '#f59e0b', 22);
    playTone(95, 0.28, 'sawtooth', 0.06);

    const owner = state.tanks.find(t => t.id === bomb.ownerId);

    // Damage destructible obstacles within blast radius
    let destroyedAny = false;
    for (let i = state.obstacles.length - 1; i >= 0; i--) {
      const o = state.obstacles[i];
      if (o.kind === 'TITANIUM') continue;
      const cx = clamp(bomb.x, o.x, o.x + o.w);
      const cy = clamp(bomb.y, o.y, o.y + o.h);
      if (dist(bomb.x, bomb.y, cx, cy) <= BOMB_BLAST_RADIUS) {
        o.hp -= 1;
        spawnParticles(cx, cy, '#94a3b8', 10);
        if (o.hp <= 0) {
          const removed = state.obstacles.splice(i, 1)[0];
          destroyedAny = true;
          broadcastWallDestroyed(removed);
          if (owner) reinforceNeuralNet(owner, 0.45, 'Phá vách thành công');
        }
      }
    }
    if (destroyedAny) rebuildNavGrid();

    // Damage tanks in blast radius
    for (const t of state.tanks) {
      if (!t.alive || t.isSeated) continue;
      const d = dist(bomb.x, bomb.y, t.x, t.y);
      if (d <= BOMB_BLAST_RADIUS) {
        const dmg = Math.round(65 * (1 - d / (BOMB_BLAST_RADIUS + 20)));
        if (t.id === bomb.ownerId) {
          t.selfBombHits++;
          reinforceNeuralNet(t, -1.0, 'Tự dính bom');
        } else if (owner) {
          reinforceNeuralNet(owner, 0.6, 'Trúng địch bằng bom');
        }
        applyDamage(t, dmg, owner, false);
      }
    }
  }

  function applyDamage(target, amount, attacker, isRicochet) {
    if (!target.alive || amount <= 0) return;
    target.damageTaken += amount;
    reinforceNeuralNet(target, -0.35, 'Nhận sát thương');

    if (target.shield > 0) {
      const absorbed = Math.min(target.shield, amount);
      target.shield -= absorbed;
      amount -= absorbed;
    }
    target.hp -= amount;

    if (attacker && attacker.id !== target.id) {
      attacker.damageDealt += amount;
      reinforceNeuralNet(attacker, isRicochet ? 0.55 : 0.4, isRicochet ? 'Bắn nảy trúng' : 'Bắn trúng');
    } else if (attacker && isRicochet) {
      reinforceNeuralNet(attacker, -0.6, 'Tự bắn nảy trúng mình');
    }

    if (target.hp <= 0) {
      target.hp = 0;
      target.alive = false;
      target.respawnTimer = RESPAWN_SECONDS;
      target.deaths++;
      if (target.isCouncilMember) target.brain.totalDeaths++;
      spawnParticles(target.x, target.y, target.color, 26);
      spawnShockwave(target.x, target.y, target.color);

      if (attacker && attacker.id !== target.id) {
        attacker.kills++;
        if (isRicochet) attacker.ricochetKills++;
        if (attacker.isCouncilMember) attacker.brain.totalKills++;
        reinforceNeuralNet(attacker, 1.0, `Hạ ${target.name}`);
      }
      markLogDirty(true);
    }
  }

  // P0: Continuous Swept Bullet Sub-stepping (Tunnel-proof at 1x, 2x, 5x)
  function stepBulletsSubStep(subDt) {
    for (let i = state.bullets.length - 1; i >= 0; i--) {
      const b = state.bullets[i];
      let remFrac = 1.0;
      let destroyed = false;
      let reflectionsInSubStep = 0;

      while (remFrac > 1e-4 && reflectionsInSubStep <= 4) {
        const dx = b.vx * subDt * remFrac;
        const dy = b.vy * subDt * remFrac;

        let bestT = 1.0;
        let hitNormal = null;

        // 1. Arena outer walls
        if (dx > 0) { const t = (ARENA_W - BULLET_RADIUS - b.x) / dx; if (t >= 0 && t < bestT) { bestT = t; hitNormal = [-1, 0]; } }
        if (dx < 0) { const t = (BULLET_RADIUS - b.x) / dx; if (t >= 0 && t < bestT) { bestT = t; hitNormal = [1, 0]; } }
        if (dy > 0) { const t = (ARENA_H - BULLET_RADIUS - b.y) / dy; if (t >= 0 && t < bestT) { bestT = t; hitNormal = [0, -1]; } }
        if (dy < 0) { const t = (BULLET_RADIUS - b.y) / dy; if (t >= 0 && t < bestT) { bestT = t; hitNormal = [0, 1]; } }

        // 2. All obstacle bars (expanded by BULLET_RADIUS)
        for (let j = 0; j < state.obstacles.length; j++) {
          const o = state.obstacles[j];
          const hit = intersectRayAABB(
            b.x, b.y, dx, dy,
            o.x - BULLET_RADIUS, o.y - BULLET_RADIUS,
            o.x + o.w + BULLET_RADIUS, o.y + o.h + BULLET_RADIUS
          );
          if (hit && hit.t < bestT) {
            bestT = hit.t;
            hitNormal = [hit.nx, hit.ny];
          }
        }

        // 3. Check swept hit against tanks before wall impact
        let hitTank = null;
        let bestTankT = bestT;
        for (const t of state.tanks) {
          if (!t.alive || t.isSeated) continue;
          if (t.id === b.ownerId && b.bounces === 0) continue;
          const tt = intersectSegmentCircle(b.x, b.y, dx, dy, t.x, t.y, TANK_RADIUS + BULLET_RADIUS);
          if (tt !== null && tt <= bestTankT) {
            bestTankT = tt;
            hitTank = t;
          }
        }

        if (hitTank) {
          b.x += dx * bestTankT;
          b.y += dy * bestTankT;
          const attacker = state.tanks.find(t => t.id === b.ownerId);
          if (attacker) attacker.shotsHit++;
          applyDamage(hitTank, b.damage, attacker, b.bounces > 0);
          spawnParticles(b.x, b.y, b.color, 8);
          destroyed = true;
          break;
        }

        if (hitNormal && bestT < 1.0) {
          // Advance to contact point + tiny normal push-out
          b.x += dx * bestT + hitNormal[0] * 0.08;
          b.y += dy * bestT + hitNormal[1] * 0.08;
          const dot = b.vx * hitNormal[0] + b.vy * hitNormal[1];
          b.vx -= 2 * dot * hitNormal[0];
          b.vy -= 2 * dot * hitNormal[1];
          b.bounces++;
          reflectionsInSubStep++;
          remFrac *= (1 - bestT);
          spawnParticles(b.x, b.y, '#e2e8f0', 4);

          if (b.bounces > b.maxBounces) {
            destroyed = true;
            break;
          }
        } else {
          b.x += dx;
          b.y += dy;
          break;
        }
      }

      if (destroyed) {
        state.bullets.splice(i, 1);
      } else {
        b.trail.push({ x: b.x, y: b.y });
        if (b.trail.length > 7) b.trail.shift();
      }
    }
  }

  // Full-body Circle vs Obstacle & Tank resolution (prevents corner clipping)
  function resolveTankPhysics() {
    for (const t of state.tanks) {
      if (!t.alive || t.isSeated) continue;
      t.x = clamp(t.x, TANK_RADIUS + 2, ARENA_W - TANK_RADIUS - 2);
      t.y = clamp(t.y, TANK_RADIUS + 2, ARENA_H - TANK_RADIUS - 2);

      for (const o of state.obstacles) {
        const cx = clamp(t.x, o.x, o.x + o.w);
        const cy = clamp(t.y, o.y, o.y + o.h);
        const dx = t.x - cx;
        const dy = t.y - cy;
        const dSq = dx * dx + dy * dy;
        if (dSq < TANK_RADIUS * TANK_RADIUS) {
          const d = Math.sqrt(dSq) || 0.001;
          const overlap = TANK_RADIUS - d;
          t.x += (dx / d) * overlap;
          t.y += (dy / d) * overlap;
        }
      }
    }

    // Tank-to-tank soft elastic separation
    for (let i = 0; i < state.tanks.length; i++) {
      const a = state.tanks[i];
      if (!a.alive || a.isSeated) continue;
      for (let j = i + 1; j < state.tanks.length; j++) {
        const b = state.tanks[j];
        if (!b.alive || b.isSeated) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const minD = TANK_RADIUS * 2;
        if (d < minD) {
          const push = (minD - d) * 0.5;
          a.x -= (dx / d) * push;
          a.y -= (dy / d) * push;
          b.x += (dx / d) * push;
          b.y += (dy / d) * push;
        }
      }
    }
  }

  // =========================================================================
  // 15. COUNCIL AUTONOMOUS VOTING (UNFORCED)
  // =========================================================================
  function runCouncilVoting() {
    state.phase = 'VOTING';
    state.phaseTimer = VOTE_DISPLAY_DURATION;
    state.bullets = [];
    state.bombs = [];

    const council = state.tanks.filter(t => t.isCouncilMember);
    for (const t of council) {
      const kd = (t.kills + 1) / (t.deaths + 1);
      const confidence = kd * 0.45 + (t.brain.studyProgress / 100) * 0.3 + Math.random() * 0.35;
      // AI freely chooses to FIGHT or SIT & LEARN (never forced!)
      const wantsToFight = t.isSeated ? confidence > 0.48 : confidence > 0.56;

      if (wantsToFight) {
        t.isSeated = false;
        t.seatIndex = -1;
        t.brain.votesFight++;
        t.brain.lastVote = 'ĐẤU TIẾP';
        ensureTankLog(t).thought = `Bỏ phiếu: ĐẤU TIẾP (Tự tin ${(confidence * 100).toFixed(0)}%)`;
      } else {
        t.isSeated = true;
        t.brain.votesSit++;
        t.brain.lastVote = 'NGỒI GHẾ HỌC';
        ensureTankLog(t).thought = `Bỏ phiếu: NGỒI GHẾ HỌC (Quan sát chiến thuật)`;
      }
    }

    reconcileCouncilSeatsAndSparringBot();
    saveBrainSnapshot(`Hội đồng Vòng ${state.round}`);
    markLogDirty(true);
  }

  function startNextRound() {
    state.round++;
    state.phase = 'RECON';
    state.phaseTimer = RECON_DURATION;
    for (const t of state.tanks) {
      t.hp = t.maxHp;
      t.shield = 25;
      t.alive = true;
      t.bombsAvailable = MAX_BOMBS;
      if (!t.isSeated) {
        const pt = findSafeRespawnPoint(t);
        t.x = pt.x;
        t.y = pt.y;
      }
    }
    markLogDirty(true);
  }

  // =========================================================================
  // 16. BOUNDED VISUAL EFFECTS POOLS (ZERO MEMORY LEAK - P2)
  // =========================================================================
  function spawnParticles(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      if (state.particles.length >= 160) state.particles.shift();
      const ang = Math.random() * Math.PI * 2;
      const spd = 40 + Math.random() * 140;
      state.particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.35 + Math.random() * 0.25,
        maxLife: 0.6,
        color
      });
    }
  }

  function spawnShockwave(x, y, color) {
    if (state.shockwaves.length >= 18) state.shockwaves.shift();
    state.shockwaves.push({ x, y, r: 8, maxR: BOMB_BLAST_RADIUS, life: 0.35, color });
  }

  // =========================================================================
  // 17. MASTER SIMULATION STEP (FIXED SUB-STEPPING)
  // =========================================================================
  function updateSimulation(rawDt) {
    const totalSimDt = rawDt * state.simSpeed;
    // Dynamic sub-steps proportional to bullet speed & simSpeed (never tunnels 10px walls!)
    const maxDispPerStep = 3.0;
    const subSteps = Math.max(1, Math.ceil((BULLET_SPEED * totalSimDt) / maxDispPerStep));
    const subDt = totalSimDt / subSteps;

    // Phase timer
    state.phaseTimer -= totalSimDt;
    if (state.phase === 'RECON' && state.phaseTimer <= 0) {
      state.phase = 'COMBAT';
      state.phaseTimer = COMBAT_DURATION;
      markLogDirty(true);
    } else if (state.phase === 'COMBAT' && state.phaseTimer <= 0) {
      runCouncilVoting();
    } else if (state.phase === 'VOTING' && state.phaseTimer <= 0) {
      startNextRound();
    }

    updateThreatGrid();

    // Update AIs once per frame (or 2 slices at 5x)
    const aiSlices = state.simSpeed >= 5 ? 2 : 1;
    const aiDt = totalSimDt / aiSlices;
    for (let s = 0; s < aiSlices; s++) {
      for (const t of state.tanks) {
        updateTankAI(t, aiDt);
      }
    }

    // Sub-stepped physics & swept bullet collisions
    for (let s = 0; s < subSteps; s++) {
      stepBulletsSubStep(subDt);
      resolveTankPhysics();
    }

    // Bombs countdown
    for (let i = state.bombs.length - 1; i >= 0; i--) {
      state.bombs[i].fuse -= totalSimDt;
      if (state.bombs[i].fuse <= 0) {
        const detonated = state.bombs.splice(i, 1)[0];
        detonateBomb(detonated);
      }
    }

    // Pickups
    for (const p of state.pickups) {
      if (!p.active) {
        p.respawnTimer -= totalSimDt;
        if (p.respawnTimer <= 0) p.active = true;
        continue;
      }
      for (const t of state.tanks) {
        if (!t.alive || t.isSeated) continue;
        if (dist(t.x, t.y, p.x, p.y) <= TANK_RADIUS + 12) {
          if (p.type === 'HP' && t.hp < t.maxHp) {
            t.hp = Math.min(t.maxHp, t.hp + 40);
            p.active = false;
            p.respawnTimer = 14;
            reinforceNeuralNet(t, 0.35, 'Ăn +40 HP');
            break;
          } else if (p.type === 'SHIELD' && t.shield < t.maxShield) {
            t.shield = Math.min(t.maxShield, t.shield + 50);
            p.active = false;
            p.respawnTimer = 14;
            reinforceNeuralNet(t, 0.35, 'Ăn +50 Khiên');
            break;
          }
        }
      }
    }

    // Particles & shockwaves compaction
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const pt = state.particles[i];
      pt.x += pt.vx * rawDt;
      pt.y += pt.vy * rawDt;
      pt.life -= rawDt;
      if (pt.life <= 0) state.particles.splice(i, 1);
    }
    for (let i = state.shockwaves.length - 1; i >= 0; i--) {
      const sw = state.shockwaves[i];
      sw.life -= rawDt;
      sw.r += (sw.maxR - sw.r) * clamp(rawDt * 12, 0, 1);
      if (sw.life <= 0) state.shockwaves.splice(i, 1);
    }
  }

  // =========================================================================
  // 18. 6-LAYER CANVAS RENDERER
  // =========================================================================
  const canvas = document.getElementById('arenaCanvas');
  const ctx = canvas.getContext('2d');

  function renderArena() {
    // LAYER 1: Dark Tactical Grid Background
    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);
    ctx.strokeStyle = 'rgba(30, 45, 74, 0.42)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= ARENA_W; x += 32) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ARENA_H); ctx.stroke();
    }
    for (let y = 0; y <= ARENA_H; y += 32) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(ARENA_W, y); ctx.stroke();
    }

    const inspected = state.tanks.find(t => t.id === state.inspectedId) || state.tanks[0];

    // LAYER 2: Inspected AI Brain Memory & Threat Grid
    if (inspected && (state.layers.mem || state.layers.threat)) {
      for (let r = 0; r < GRID_ROWS; r++) {
        for (let c = 0; c < GRID_COLS; c++) {
          const idx = r * GRID_COLS + c;
          const x = c * SUB_CELL;
          const y = r * SUB_CELL;
          if (state.layers.mem) {
            const m = inspected.mapMemory[idx];
            if (m === MEM_COVER) {
              ctx.fillStyle = 'rgba(52, 211, 153, 0.14)';
              ctx.fillRect(x, y, SUB_CELL, SUB_CELL);
            } else if (m === MEM_CROSSROAD) {
              ctx.fillStyle = 'rgba(245, 158, 11, 0.11)';
              ctx.fillRect(x, y, SUB_CELL, SUB_CELL);
            } else if (m === MEM_CLEARED_RUBBLE) {
              ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
              ctx.fillRect(x, y, SUB_CELL, SUB_CELL);
            }
          }
          if (state.layers.threat && state.threatGrid[idx] > 0.2) {
            const alpha = Math.min(0.45, state.threatGrid[idx] * 0.08);
            ctx.fillStyle = `rgba(239, 68, 68, ${alpha})`;
            ctx.fillRect(x, y, SUB_CELL, SUB_CELL);
          }
        }
      }
    }

    // LAYER 3: Pickups
    for (const p of state.pickups) {
      if (!p.active) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
      ctx.fillStyle = p.type === 'HP' ? 'rgba(16,185,129,0.22)' : 'rgba(59,130,246,0.22)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.type === 'HP' ? '#10b981' : '#3b82f6';
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(p.type === 'HP' ? '+HP' : '+SH', p.x, p.y + 3);
    }

    // LAYER 4: Armed Bombs & Swept Bullets
    for (const b of state.bombs) {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.02);
      ctx.beginPath();
      ctx.arc(b.x, b.y, BOMB_BLAST_RADIUS, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(239, 68, 68, ${0.25 + pulse * 0.35})`;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(b.x, b.y, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(b.fuse.toFixed(1), b.x, b.y - 10);
    }

    for (const b of state.bullets) {
      if (b.trail.length > 1) {
        ctx.beginPath();
        ctx.moveTo(b.trail[0].x, b.trail[0].y);
        for (const pt of b.trail) ctx.lineTo(pt.x, pt.y);
        ctx.strokeStyle = b.color;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      ctx.arc(b.x, b.y, BULLET_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
    }

    // LAYER 5: Multi-Size Slender Destructible & Titanium Obstacle Bars
    for (const o of state.obstacles) {
      if (o.kind === 'TITANIUM') {
        ctx.fillStyle = '#1e293b';
        ctx.strokeStyle = '#38bdf8';
      } else if (o.kind === 'CONCRETE') {
        ctx.fillStyle = '#334155';
        ctx.strokeStyle = '#94a3b8';
      } else {
        ctx.fillStyle = '#273549';
        ctx.strokeStyle = '#64748b';
      }
      ctx.lineWidth = 1.5;
      ctx.fillRect(o.x, o.y, o.w, o.h);
      ctx.strokeRect(o.x, o.y, o.w, o.h);

      // Draw crack lines on damaged concrete (hp === 1 of 2)
      if (o.kind === 'CONCRETE' && o.hp === 1) {
        ctx.strokeStyle = '#f87171';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(o.x + 3, o.y + 3);
        ctx.lineTo(o.x + o.w * 0.5, o.y + o.h * 0.6);
        ctx.lineTo(o.x + o.w - 3, o.y + 3);
        ctx.stroke();
      }
    }

    // LAYER 6: Tanks, LIDAR, A* Paths, Observer Scan Beams & FX
    for (const t of state.tanks) {
      // If seated in one of the 4 observer seats, draw observation beam from seat edge
      if (t.isSeated && t.seatIndex >= 0) {
        const seatX = (t.seatIndex % 2 === 0) ? ARENA_W * 0.25 : ARENA_W * 0.75;
        const seatY = (t.seatIndex < 2) ? 4 : ARENA_H - 4;
        const focus = state.tanks.find(a => !a.isSeated && a.alive);
        if (focus) {
          ctx.beginPath();
          ctx.moveTo(seatX, seatY);
          ctx.lineTo(focus.x, focus.y);
          ctx.strokeStyle = t.color;
          ctx.globalAlpha = 0.22;
          ctx.setLineDash([5, 5]);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }
        continue;
      }

      if (!t.alive) {
        ctx.beginPath();
        ctx.arc(t.x, t.y, TANK_RADIUS, 0, Math.PI * 2);
        ctx.strokeStyle = t.color;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = t.color;
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`Hồi sinh ${t.respawnTimer.toFixed(1)}s`, t.x, t.y + 3);
        continue;
      }

      // LIDAR rays for inspected AI
      if (inspected && t.id === inspected.id && state.layers.lidar) {
        for (const ray of t.lidarRays) {
          ctx.beginPath();
          ctx.moveTo(t.x, t.y);
          ctx.lineTo(ray.x, ray.y);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      // A* Path for inspected AI
      if (inspected && t.id === inspected.id && state.layers.path && t.path.length > 0) {
        ctx.beginPath();
        ctx.moveTo(t.x, t.y);
        for (const wp of t.path) ctx.lineTo(wp.x, wp.y);
        ctx.strokeStyle = t.color;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Tank hull
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.angle);
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = t.color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.roundRect(-TANK_RADIUS, -TANK_RADIUS + 2, TANK_RADIUS * 2, (TANK_RADIUS - 2) * 2, 4);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Turret barrel
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.turretAngle);
      ctx.fillStyle = t.color;
      ctx.fillRect(0, -2.5, TANK_RADIUS + 6, 5);
      ctx.beginPath();
      ctx.arc(0, 0, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Label & mini HP bar
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(t.name, t.x, t.y - 18);

      const barW = 28;
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(t.x - barW / 2, t.y + 16, barW, 3.5);
      ctx.fillStyle = t.color;
      ctx.fillRect(t.x - barW / 2, t.y + 16, barW * (t.hp / t.maxHp), 3.5);
    }

    // Shockwaves & particles
    for (const sw of state.shockwaves) {
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = clamp(sw.life * 2.5, 0, 1);
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    for (const pt of state.particles) {
      ctx.fillStyle = pt.color;
      ctx.globalAlpha = clamp(pt.life / pt.maxLife, 0, 1);
      ctx.fillRect(pt.x - 2, pt.y - 2, 4, 4);
      ctx.globalAlpha = 1;
    }
  }

  // =========================================================================
  // 19. THROTTLED TELEMETRY & NEURAL NET MINI-WIDGET (P2)
  // =========================================================================
  let logDirty = true;
  let immediateFlush = false;
  let lastUITime = 0;
  const UI_THROTTLE_MS = 350;

  function markLogDirty(urgent = false) {
    logDirty = true;
    if (urgent) immediateFlush = true;
  }

  function renderNeuralMiniWidget(tank) {
    const nnCanvas = document.getElementById('nnCanvas');
    const nctx = nnCanvas.getContext('2d');
    const W = nnCanvas.width, H = nnCanvas.height;
    nctx.fillStyle = '#080d19';
    nctx.fillRect(0, 0, W, H);

    const layers = [
      { vals: tank.nnInput, x: 46, labels: ['Địch', 'Tầm', 'Đạn', 'Vách', 'HP', 'Item'] },
      { vals: tank.nnHidden, x: 170, labels: ['H1', 'H2', 'H3', 'H4', 'H5'] },
      { vals: tank.nnOutput, x: 290, labels: ['Tiến', 'Sườn', 'Bắn', 'Bom'] }
    ];

    const getYs = (count) => {
      const step = (H - 26) / Math.max(1, count - 1);
      return Array.from({ length: count }, (_, i) => 13 + i * step);
    };
    const ys = layers.map(l => getYs(l.vals.length));

    // Connections W1 & W2
    const matrices = [tank.brain.W1, tank.brain.W2];
    for (let m = 0; m < 2; m++) {
      const mat = matrices[m];
      for (let i = 0; i < mat.length; i++) {
        for (let j = 0; j < mat[i].length; j++) {
          const w = mat[i][j];
          nctx.beginPath();
          nctx.moveTo(layers[m].x, ys[m][i]);
          nctx.lineTo(layers[m + 1].x, ys[m + 1][j]);
          nctx.strokeStyle = w >= 0 ? `rgba(56, 189, 248, ${Math.min(0.85, Math.abs(w) * 0.45)})` : `rgba(244, 63, 94, ${Math.min(0.85, Math.abs(w) * 0.45)})`;
          nctx.lineWidth = Math.max(0.6, Math.abs(w) * 1.4);
          nctx.stroke();
        }
      }
    }

    // Nodes
    for (let l = 0; l < layers.length; l++) {
      for (let i = 0; i < layers[l].vals.length; i++) {
        const v = layers[l].vals[i];
        const x = layers[l].x, y = ys[l][i];
        nctx.beginPath();
        nctx.arc(x, y, 7, 0, Math.PI * 2);
        nctx.fillStyle = v > 0.5 ? tank.color : '#1e293b';
        nctx.fill();
        nctx.strokeStyle = '#94a3b8';
        nctx.lineWidth = 1;
        nctx.stroke();

        nctx.fillStyle = '#cbd5e1';
        nctx.font = '10px sans-serif';
        nctx.textAlign = l === 0 ? 'right' : l === 2 ? 'left' : 'center';
        const tx = l === 0 ? x - 11 : l === 2 ? x + 11 : x;
        const ty = l === 1 ? y - 10 : y + 3;
        nctx.fillText(layers[l].labels[i], tx, ty);
      }
    }

    document.getElementById('nnOwnerLabel').textContent = `${tank.name} (${tank.model})`;
    document.getElementById('nnOwnerLabel').style.color = tank.color;
    document.getElementById('nnMeta').textContent =
      `Cập nhật W1/W2: ${tank.brain.nnUpdates} • Tự sửa nhớ: ${tank.brain.memEdits} • Thực thi: ${tank.brain.lastExecLevel}%`;
  }

  function flushAllUI(force = false) {
    const now = performance.now();
    if (!force && !immediateFlush && (!logDirty || now - lastUITime < UI_THROTTLE_MS)) {
      return;
    }
    lastUITime = now;
    logDirty = false;
    immediateFlush = false;

    // Header Phase & Timer
    const badge = document.getElementById('phaseBadge');
    const tLabel = document.getElementById('timerLabel');
    const tVal = document.getElementById('timerVal');

    if (state.phase === 'RECON') {
      badge.className = 'phase-pill recon';
      badge.textContent = `VÒNG ${state.round} • GIAI ĐOẠN 1: KHÓA SÚNG THĂM DÒ ĐỊA HÌNH (30s)`;
      tLabel.textContent = 'THĂM DÒ CÒN:';
    } else if (state.phase === 'COMBAT') {
      badge.className = 'phase-pill';
      badge.textContent = `VÒNG ${state.round} • GIAI ĐOẠN 2: CHIẾN ĐẤU TỰ TRỊ & TỰ SỬA VÙNG NHỚ`;
      tLabel.textContent = 'ĐẤU CÒN:';
    } else {
      badge.className = 'phase-pill vote';
      badge.textContent = `VÒNG ${state.round} • GIAI ĐOẠN 3: HỘI ĐỒNG AI TỰ BỎ PHIẾU`;
      tLabel.textContent = 'VÒNG MỚI SAU:';
    }

    const secs = Math.max(0, Math.ceil(state.phaseTimer));
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    tVal.textContent = `${mm}:${ss}`;

    // 4 Observer Seats
    for (let i = 0; i < 4; i++) {
      const card = document.getElementById(`seat-${i}`);
      const st = document.getElementById(`seat-status-${i}`);
      const body = document.getElementById(`seat-body-${i}`);
      const prog = document.getElementById(`seat-prog-${i}`);
      const occupantId = state.seats[i];
      const occupant = occupantId ? state.tanks.find(t => t.id === occupantId) : null;

      if (occupant) {
        card.classList.add('occupied');
        card.style.borderColor = occupant.color;
        st.textContent = 'ĐANG HỌC';
        st.style.color = occupant.color;
        body.innerHTML = `<strong style="color:${occupant.color}">${occupant.name}</strong> (${occupant.model}) đang phân tích góc nảy tường & vị trí bom`;
        prog.style.width = `${occupant.brain.studyProgress.toFixed(0)}%`;
        prog.style.background = occupant.color;
      } else {
        card.classList.remove('occupied');
        card.style.borderColor = '#243656';
        st.textContent = 'TRỐNG';
        st.style.color = '#7c8ea8';
        body.textContent = 'Sẵn sàng đón AI nghỉ học';
        prog.style.width = '0%';
      }
    }

    // Roster Cards
    const rosterEl = document.getElementById('aiRoster');
    rosterEl.innerHTML = state.tanks.map(t => {
      const acc = t.shotsFired > 0 ? Math.round((t.shotsHit / t.shotsFired) * 100) : 0;
      const statusTxt = t.isSeated ? `NGỒI GHẾ 0${t.seatIndex + 1}` : !t.alive ? `HỒI SINH ${t.respawnTimer.toFixed(1)}s` : t.aiMode;
      const sel = t.id === state.inspectedId ? 'selected' : '';
      return `
        <div class="ai-card ${sel}" style="border-color:${t.id === state.inspectedId ? t.color : '#1e2d4a'}" data-select-ai="${t.id}">
          <div class="ai-card-top">
            <div><strong style="color:${t.color}">${t.name}</strong> <span style="color:#94a3b8;font-size:11px;">${t.model}</span></div>
            <span class="ai-state-tag" style="color:${t.color}">${statusTxt}</span>
          </div>
          <div style="font-size:11px;color:#94a3b8;margin-top:2px;">Học thuyết: ${t.doctrine}</div>
          <div class="ai-stats">
            <span>HP/Sh: <strong>${Math.round(t.hp)}+${Math.round(t.shield)}</strong></span>
            <span>K/D: <strong>${t.kills}/${t.deaths}</strong></span>
            <span>Nảy: <strong>${t.ricochetKills}</strong></span>
            <span>Acc: <strong>${acc}%</strong></span>
            <span>Học: <strong>${t.brain.studyProgress.toFixed(0)}%</strong></span>
          </div>
        </div>
      `;
    }).join('');

    rosterEl.querySelectorAll('[data-select-ai]').forEach(el => {
      el.onclick = () => {
        const id = el.getAttribute('data-select-ai');
        if (['alpha', 'beta', 'gamma'].includes(id)) {
          state.inspectedId = id;
          document.querySelectorAll('.ai-tab').forEach(b => b.classList.toggle('active', b.dataset.ai === id));
          flushAllUI(true);
        }
      };
    });

    // Inspected Neural Net
    const inspected = state.tanks.find(t => t.id === state.inspectedId) || state.tanks[0];
    if (inspected) renderNeuralMiniWidget(inspected);

    // 3 Logs (Strictly 3 slots each: alpha, beta, gamma)
    const keys = ['alpha', 'beta', 'gamma'];
    document.getElementById('log1Grid').innerHTML = keys.map(k => {
      const t = state.tanks.find(x => x.id === k);
      const b = persistentBrains[k];
      const profile = AI_PROFILES[k];
      return `
        <div class="log-slot" style="border-top:2px solid ${profile.color}">
          <div class="log-slot-head"><span style="color:${profile.color}">${profile.name}</span><span>${t ? (t.isSeated ? 'GHẾ HỌC' : t.aiMode) : 'SLOT TRỐNG'}</span></div>
          <div class="log-slot-body">${state.logs[k].thought}</div>
          <div class="log-slot-foot">Phiếu gần nhất: ${b.lastVote} (${b.votesFight}Đ/${b.votesSit}H)</div>
        </div>
      `;
    }).join('');

    document.getElementById('log2Grid').innerHTML = keys.map(k => {
      const t = state.tanks.find(x => x.id === k);
      const profile = AI_PROFILES[k];
      return `
        <div class="log-slot" style="border-top:2px solid ${profile.color}">
          <div class="log-slot-head"><span style="color:${profile.color}">${profile.name}</span><span>${t ? `Map Vòng ${state.round}` : 'SLOT TRỐNG'}</span></div>
          <div class="log-slot-body">${state.logs[k].scan}</div>
          <div class="log-slot-foot">Vật cản còn: ${state.obstacles.length} thanh</div>
        </div>
      `;
    }).join('');

    document.getElementById('log3Grid').innerHTML = keys.map(k => {
      const t = state.tanks.find(x => x.id === k);
      const b = persistentBrains[k];
      const profile = AI_PROFILES[k];
      return `
        <div class="log-slot" style="border-top:2px solid ${profile.color}">
          <div class="log-slot-head"><span style="color:${profile.color}">${profile.name}</span><span>${t ? `Thực thi: ${b.lastExecLevel}%` : 'SLOT TRỐNG'}</span></div>
          <div class="log-slot-body">${state.logs[k].mem}</div>
          <div class="log-slot-foot">W1/W2 updates: ${b.nnUpdates} • Tổng K/D: ${b.totalKills}/${b.totalDeaths}</div>
        </div>
      `;
    }).join('');
  }

  // =========================================================================
  // 20. EVENT LISTENERS & TAB VISIBILITY PROTECTION (P2)
  // =========================================================================
  function providerCardFor(id) {
    return document.querySelector(`[data-provider-tank="${id}"]`);
  }

  function updateProviderStatus(id, result) {
    const card = providerCardFor(id);
    if (!card) return;
    const mode = AI.getSlotMode(id);
    const status = card.querySelector('.provider-status');
    const latency = card.querySelector('.provider-latency');
    const telemetry = battleManager.getTelemetry(id);
    if (latency) latency.textContent = `Latency: ${telemetry.averageLatencyMs || '—'} ms`;
    if (!status || mode !== 'online') return;
    if (result?.error) {
      status.textContent = `API lỗi (${result.error}); đang dùng AI nội bộ`;
    } else if (result?.latencyMs) {
      status.textContent = 'API hoạt động; điều khiển an toàn bởi engine';
    }
  }

  function refreshProviderCards() {
    for (const id of Object.keys(ARENA_SLOTS)) {
      const card = providerCardFor(id);
      if (!card) continue;
      const mode = AI.getSlotMode(id);
      const select = card.querySelector('[data-field="provider"]');
      const status = card.querySelector('.provider-status');
      const latency = card.querySelector('.provider-latency');
      const competitor = AI.listCompetitors().find(item => item.id === id);
      if (select) select.value = mode === 'online' ? competitor?.providerId || 'default' : mode;
      if (status && mode === 'default') status.textContent = `Đang dùng ${ARENA_SLOTS[id].localModel}`;
      if (status && mode === 'empty') status.textContent = 'Slot trống — không tham chiến';
      if (latency) {
        const average = battleManager.getTelemetry(id).averageLatencyMs;
        latency.textContent = `Latency: ${average ? `${average} ms` : '— ms'}`;
      }
    }
  }

  function setupProviderControls() {
    document.querySelectorAll('[data-provider-tank]').forEach(card => {
      const id = card.dataset.providerTank;
      const keyInput = card.querySelector('[data-field="key"]');
      card.querySelector('[data-action="apply"]').addEventListener('click', () => {
        const provider = card.querySelector('[data-field="provider"]').value;
        const model = card.querySelector('[data-field="model"]').value.trim();
        const apiKey = keyInput.value.trim();
        const status = card.querySelector('.provider-status');
        try {
          if (provider === 'default') {
            AI.setLocalMode(id);
          } else if (provider === 'empty') {
            AI.setEmptyMode(id);
          } else {
            AI.configureCompetitor({
              id,
              name: ARENA_SLOTS[id].label,
              providerId: provider,
              model,
              apiKey
            });
          }
          battleManager.clearDecision(id);
          syncActiveSlots();
          refreshProviderCards();
          if (provider === 'online' || (provider !== 'default' && provider !== 'empty')) {
            status.textContent = 'Đã cấu hình API; chờ quyết định đầu tiên';
          }
          flushAllUI(true);
        } catch (error) {
          status.textContent = `Không thể áp dụng: ${error.message}`;
        } finally {
          keyInput.value = '';
        }
      });

      card.querySelector('[data-action="disconnect"]').addEventListener('click', () => {
        AI.setLocalMode(id);
        battleManager.clearDecision(id);
        keyInput.value = '';
        card.querySelector('[data-field="model"]').value = '';
        syncActiveSlots();
        refreshProviderCards();
        flushAllUI(true);
      });
    });
    refreshProviderCards();
  }

  function exportMatchTelemetry() {
    const tanks = Object.keys(ARENA_SLOTS).map(id => {
      const tank = state.tanks.find(item => item.id === id);
      const api = battleManager.getTelemetry(id);
      return {
        id,
        mode: AI.getSlotMode(id),
        kills: tank?.kills || 0,
        deaths: tank?.deaths || 0,
        accuracy: tank?.shotsFired ? Number((tank.shotsHit / tank.shotsFired).toFixed(4)) : 0,
        shotsFired: tank?.shotsFired || 0,
        shotsHit: tank?.shotsHit || 0,
        wallBounceKills: tank?.ricochetKills || 0,
        selfBombHits: tank?.selfBombHits || 0,
        averageApiLatencyMs: api.averageLatencyMs,
        apiFallbackCount: api.fallbackCount
      };
    });
    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      round: state.round,
      phase: state.phase,
      phaseSecondsRemaining: Number(state.phaseTimer.toFixed(2)),
      tanks
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `gemini-tank-arena-report-round-${state.round}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  }

  let lastFrameTime = performance.now();

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      saveBrainSnapshot('Tạm rời trang');
    } else {
      // Drop hidden-tab elapsed time; never attempt a giant catch-up simulation.
      lastFrameTime = performance.now();
    }
  });
  window.addEventListener('pagehide', () => {
    saveBrainSnapshot('Đóng hoặc tải lại trang');
    if (CredentialPolicy.clearOnPageExit) {
      AI.clearCredentials();
      for (const id of Object.keys(ARENA_SLOTS)) {
        if (AI.getSlotMode(id) === 'online') AI.setLocalMode(id);
      }
    }
    document.querySelectorAll('[data-field="key"]').forEach(input => { input.value = ''; });
    battleManager.stop();
  });
  window.addEventListener('pageshow', () => {
    battleManager.start();
    refreshProviderCards();
  });

  document.getElementById('btnNewMap').onclick = () => {
    LocalGPTStyleAgent.reset();
    for (const id of Object.keys(ARENA_SLOTS)) battleManager.clearDecision(id);
    generateLogicalMap();
    for (const t of state.tanks) {
      t.mapMemory.fill(MEM_UNKNOWN); // Reset map terrain memory, keep persistentBrain!
      t.path = [];
      if (!t.isSeated) {
        const pt = findSafeRespawnPoint(t);
        t.x = pt.x;
        t.y = pt.y;
      }
    }
    state.bullets = [];
    state.bombs = [];
    markLogDirty(true);
    flushAllUI(true);
  };

  document.querySelectorAll('.speed-btn').forEach(btn => {
    btn.onclick = () => {
      state.simSpeed = Number(btn.dataset.speed) || 1;
      document.querySelectorAll('.speed-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    };
  });

  document.getElementById('btnForceVote').onclick = () => {
    if (state.phase !== 'VOTING') {
      runCouncilVoting();
      flushAllUI(true);
    }
  };

  document.getElementById('btnSound').onclick = (e) => {
    soundEnabled = !soundEnabled;
    e.target.textContent = soundEnabled ? '🔊 SFX: Bật' : '🔇 SFX: Tắt';
  };

  document.getElementById('btnResetBrain').onclick = resetAllBrains;
  document.getElementById('btnExportTelemetry').onclick = exportMatchTelemetry;

  document.querySelectorAll('.ai-tab').forEach(btn => {
    btn.onclick = () => {
      state.inspectedId = btn.dataset.ai;
      document.querySelectorAll('.ai-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      flushAllUI(true);
    };
  });

  const layerMap = { togMem: 'mem', togThreat: 'threat', togLidar: 'lidar', togPath: 'path' };
  Object.entries(layerMap).forEach(([btnId, key]) => {
    document.getElementById(btnId).onclick = (e) => {
      state.layers[key] = !state.layers[key];
      e.target.classList.toggle('active', state.layers[key]);
    };
  });

  function mainLoop(now) {
    // Clamp rawDt <= 0.05s to prevent frame spikes on tab return
    const rawDt = Math.min((now - lastFrameTime) / 1000, 0.05);
    lastFrameTime = now;

    updateSimulation(rawDt);
    renderArena();
    markLogDirty(false);
    flushAllUI(false);

    requestAnimationFrame(mainLoop);
  }

  // Bootstrap
  loadBrainSnapshot();
  generateLogicalMap();
  initMatchEntities(true);
  setupProviderControls();
  battleManager.start();
  flushAllUI(true);
  requestAnimationFrame(mainLoop);
