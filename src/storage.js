'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PROFILE_PATH = path.join(DATA_DIR, 'profile.json');
const ACTIVE_SESSION_PATH = path.join(DATA_DIR, 'active-session.json');

const DEFAULT_PROFILE = {
  theme: 'dark',
  chartPrefs: null,
  stats: [] // [{ retPct, pnl, initialCash, finalTotal, trades, buys, violations, market, mode, ts }]
};

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    // ignore
  }
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWriteJson(filePath, obj) {
  ensureDataDir();
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
    } catch {
      // ignore disk write error
    }
  }
}

function loadProfile() {
  const data = safeReadJson(PROFILE_PATH, null);
  if (!data || typeof data !== 'object') {
    return { ...DEFAULT_PROFILE, stats: [] };
  }
  return {
    theme: data.theme === 'light' ? 'light' : 'dark',
    chartPrefs: data.chartPrefs && typeof data.chartPrefs === 'object' ? data.chartPrefs : null,
    stats: Array.isArray(data.stats) ? data.stats : []
  };
}

function saveProfile(patch) {
  const cur = loadProfile();
  const next = {
    theme: patch.theme === 'light' || patch.theme === 'dark' ? patch.theme : cur.theme,
    chartPrefs: patch.chartPrefs !== undefined ? patch.chartPrefs : cur.chartPrefs,
    stats: Array.isArray(patch.stats) ? patch.stats.slice(-500) : cur.stats
  };
  safeWriteJson(PROFILE_PATH, next);
  return next;
}

function appendStatRecord(entry) {
  const cur = loadProfile();
  // Deduplicate by timestamp if already recorded
  if (entry.ts && cur.stats.some(s => s.ts === entry.ts)) {
    return cur;
  }
  cur.stats.push(entry);
  cur.stats = cur.stats.slice(-500);
  safeWriteJson(PROFILE_PATH, cur);
  return cur;
}

function loadActiveSession() {
  const data = safeReadJson(ACTIVE_SESSION_PATH, null);
  if (!data || !data.session || !data.session.id || !Array.isArray(data.session.allBars)) {
    return null;
  }
  return data;
}

function saveActiveSession(session, clientState) {
  if (!session) return;
  // Strip non-serializable Map cache before saving
  const serializableSession = {
    id: session.id,
    createdAt: session.createdAt,
    market: session.market,
    duration: session.duration,
    fq: session.fq,
    mode: session.mode,
    difficulty: session.difficulty,
    leverage: session.leverage || 1,
    initialCash: session.initialCash,
    stock: session.stock,
    allBars: session.allBars,
    startIdx: session.startIdx,
    durationBars: session.durationBars,
    synthetic: session.synthetic,
    revealed: session.revealed
  };
  safeWriteJson(ACTIVE_SESSION_PATH, {
    savedAt: Date.now(),
    session: serializableSession,
    clientState: clientState || null
  });
}

function clearActiveSession() {
  try {
    if (fs.existsSync(ACTIVE_SESSION_PATH)) {
      fs.unlinkSync(ACTIVE_SESSION_PATH);
    }
  } catch {
    // ignore
  }
}

module.exports = {
  loadProfile,
  saveProfile,
  appendStatRecord,
  loadActiveSession,
  saveActiveSession,
  clearActiveSession
};
