'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getPoolStats, expandPoolFromEastmoney } = require('./src/stockPool');
const {
  SUB5_PER_DAY,
  sub5ToClock,
  getWeekKey,
  getCacheStats,
  prewarmLatestAShareLibrary,
  createLevelData,
  classifyMarketShape,
  buildSyncedDailyBars,
  aggregateByPeriod,
  buildSyncedIntradayBars
} = require('./src/marketData');

const {
  loadProfile,
  saveProfile,
  appendStatRecord,
  loadActiveSession,
  saveActiveSession,
  clearActiveSession,
  loadDeliveryOrders,
  buildDeliveryOrderRecord,
  appendDeliveryOrder,
  exportDeliveryOrdersCsv
} = require('./src/storage');

const {
  getEffectiveDefaults,
  normalizeParams,
  saveQuantConfig,
  extractPersonalDna,
  runPortfolioBacktest,
  runMarketScanner,
  runRoundClonePk,
  runArchivedRoundsPk
} = require('./src/quantEngine');

const PORT = Number(process.env.PORT) || 3456;
const PUBLIC_DIR = path.join(__dirname, 'public');

// Active level sessions kept in memory + persisted to data/active-session.json
const SESSIONS = new Map();
const MAX_SESSIONS = 100;

// Restore persisted active session on startup so server restart never drops in-progress rounds!
(function restorePersistedSession() {
  const saved = loadActiveSession();
  if (saved && saved.session && saved.session.id) {
    SESSIONS.set(saved.session.id, {
      ...saved.session,
      intraday5mCache: new Map(),
      clientState: saved.clientState || null
    });
  }
})();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function stripDates(bars, revealed = false) {
  return bars.map((b, i) => ({
    idx: i,
    ...(revealed && b.date ? { date: b.date } : {}),
    clock: b.clock || '15:00',
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    vol: b.vol,
    amount: b.amount,
    pctChg: b.pctChg,
    turnover: b.turnover ?? 0,
    dayIdx: b.dayIdx !== undefined ? b.dayIdx : b.dayEndIdx,
    dayStartIdx: b.dayStartIdx !== undefined ? b.dayStartIdx : b.dayIdx,
    dayEndIdx: b.dayEndIdx !== undefined ? b.dayEndIdx : b.dayIdx,
    sub5Start: b.sub5Start !== undefined ? b.sub5Start : 1,
    sub5End: b.sub5End !== undefined ? b.sub5End : SUB5_PER_DAY
  }));
}

function getPeriodBarsAtCursor(session, period, step, sub5) {
  const clampedStep = Math.max(0, Math.min(session.durationBars, step));
  const clampedSub5 = Math.max(1, Math.min(SUB5_PER_DAY, sub5));
  const curDayIdx = Math.min(session.allBars.length - 1, session.startIdx + clampedStep);

  const syncedDaily = buildSyncedDailyBars(
    session.allBars,
    curDayIdx,
    clampedSub5,
    session.id,
    session.intraday5mCache
  );

  let periodBars;
  if (period === 'day') {
    periodBars = syncedDaily;
  } else if (period === 'week' || period === 'month') {
    periodBars = aggregateByPeriod(syncedDaily, period);
  } else if (['min60', 'min30', 'min15', 'min5'].includes(period)) {
    periodBars = buildSyncedIntradayBars(
      session.allBars,
      curDayIdx,
      clampedSub5,
      period,
      session.id,
      session.intraday5mCache,
      session.startIdx
    );
  } else {
    throw new Error('不支持的周期');
  }

  const lastBar = periodBars[periodBars.length - 1];
  return {
    step: clampedStep,
    sub5: clampedSub5,
    clock: sub5ToClock(clampedSub5),
    livePrice: lastBar ? lastBar.close : 0,
    dailyBars: stripDates(syncedDaily, session.revealed),
    bars: stripDates(periodBars, session.revealed)
  };
}

// Anchored strictly to daily K-line (+1 trading day per click across ALL timeframes):
// 日K +1根 | 60分 +4根 | 30分 +8根 | 15分 +16根 | 5分 +48根 | 周/月K 同步累加该日
function computeNextCursor(session, period, curStep, curSub5) {
  const maxStep = session.durationBars;
  let step = Math.max(0, Math.min(maxStep, curStep));
  let sub5 = Math.max(1, Math.min(SUB5_PER_DAY, curSub5));

  if (step >= maxStep && sub5 >= SUB5_PER_DAY) {
    return { step: maxStep, sub5: SUB5_PER_DAY, atEnd: true };
  }

  if (sub5 < SUB5_PER_DAY) {
    // If resumed from an older mid-day saved session, complete today first
    sub5 = SUB5_PER_DAY;
  } else if (step < maxStep) {
    step += 1;
    sub5 = SUB5_PER_DAY;
  }
  return { step, sub5, atEnd: step >= maxStep && sub5 >= SUB5_PER_DAY };
}

function cleanupOldSessions() {
  if (SESSIONS.size <= MAX_SESSIONS) return;
  const entries = [...SESSIONS.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
  while (SESSIONS.size > MAX_SESSIONS && entries.length) {
    const [id] = entries.shift();
    SESSIONS.delete(id);
  }
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;

  // GET /api/pool
  if (req.method === 'GET' && pathname === '/api/pool') {
    return sendJson(res, 200, { ...getPoolStats(), ...getCacheStats() });
  }

  // GET /api/profile — persistent P&L history, chartPrefs & theme across all browsers/tabs
  if (req.method === 'GET' && pathname === '/api/profile') {
    return sendJson(res, 200, loadProfile());
  }

  // PUT /api/profile — update theme / chartPrefs / merge stats
  if (req.method === 'PUT' && pathname === '/api/profile') {
    const body = await readBody(req);
    return sendJson(res, 200, saveProfile(body));
  }

  // POST /api/profile/record — append completed round P&L record
  if (req.method === 'POST' && pathname === '/api/profile/record') {
    const body = await readBody(req);
    return sendJson(res, 200, appendStatRecord(body));
  }

  // GET /api/delivery-orders — list archived round-by-round & trade-by-trade delivery orders
  if (req.method === 'GET' && pathname === '/api/delivery-orders') {
    const limit = urlObj.searchParams.get('limit') || '100';
    const offset = urlObj.searchParams.get('offset') || '0';
    const order = urlObj.searchParams.get('order') || 'desc';
    return sendJson(res, 200, loadDeliveryOrders({ limit, offset, order }));
  }

  // POST /api/delivery-orders — archive a settled round's complete trade-by-trade delivery order
  if (req.method === 'POST' && pathname === '/api/delivery-orders') {
    const body = await readBody(req);
    let session = body.levelId ? SESSIONS.get(body.levelId) : null;
    if (!session && body.levelId) {
      const saved = loadActiveSession();
      if (saved && saved.session && saved.session.id === body.levelId) {
        session = saved.session;
      }
    }
    const record = buildDeliveryOrderRecord(session, body);
    const result = appendDeliveryOrder(record);
    return sendJson(res, result.ok ? 200 : 500, result);
  }

  // GET /api/delivery-orders/export?format=csv|json — export archived delivery orders
  if (req.method === 'GET' && pathname === '/api/delivery-orders/export') {
    const format = (urlObj.searchParams.get('format') || 'csv').toLowerCase();
    const { records, stats } = loadDeliveryOrders({ order: 'desc' });
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

    if (format === 'json') {
      const payload = JSON.stringify({ exportedAt: now.toISOString(), total: records.length, stats, records }, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="delivery-orders-${stamp}.json"`,
        'Cache-Control': 'no-store'
      });
      return res.end(payload);
    }

    const csv = exportDeliveryOrdersCsv(records);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="delivery-orders-${stamp}.csv"`,
      'Cache-Control': 'no-store'
    });
    return res.end(csv);
  }

  // GET /api/quant/config — load local strategy parameters (stored only in local data/quant-strategy.json)
  if (req.method === 'GET' && pathname === '/api/quant/config') {
    return sendJson(res, 200, getEffectiveDefaults());
  }

  // PUT /api/quant/config — save personal strategy parameters strictly locally
  if (req.method === 'PUT' && pathname === '/api/quant/config') {
    const body = await readBody(req);
    const normalized = normalizeParams(body || {});
    const saved = saveQuantConfig(normalized);
    return sendJson(res, 200, saved || normalized);
  }

  // GET /api/quant/dna — dynamically extract personal quantitative DNA from local delivery orders
  if (req.method === 'GET' && pathname === '/api/quant/dna') {
    return sendJson(res, 200, extractPersonalDna());
  }

  // POST /api/quant/backtest — run multi-stock portfolio backtest on local cached A-shares
  if (req.method === 'POST' && pathname === '/api/quant/backtest') {
    const body = await readBody(req);
    const result = runPortfolioBacktest(body || {});
    if (result.error) return sendJson(res, 400, result);
    return sendJson(res, 200, result);
  }

  // GET /api/quant/scan?scope=market|cache&query=&limit=40... — full A-share market scanner (excludes ST & illiquid)
  if (req.method === 'GET' && pathname === '/api/quant/scan') {
    const params = {
      scope: urlObj.searchParams.get('scope') === 'cache' ? 'cache' : 'market',
      query: urlObj.searchParams.get('query') || '',
      limit: urlObj.searchParams.get('limit') || '40',
      forceRefresh: urlObj.searchParams.get('refresh') === '1'
    };
    const numKeys = ['minAvgAmtYi', 'minMa20SlopePct', 'maxDistMa20Pct', 'pullbackTolPct', 'maxEntryChgPct', 'maxVolRatio', 'initPosPct', 'addPosPct', 'pyramidTriggerPct', 'stopLossPct', 'ma20BreakPct', 'partialTpPct', 'minBreadthPct', 'slippagePct'];
    for (const k of numKeys) {
      const v = urlObj.searchParams.get(k);
      if (v !== null && v !== '') params[k] = Number(v);
    }
    const reqMa60 = urlObj.searchParams.get('requireMa60');
    if (reqMa60 !== null) params.requireMa60 = reqMa60 !== 'false' && reqMa60 !== '0';
    const result = await runMarketScanner(params);
    if (result.error) return sendJson(res, 400, result);
    return sendJson(res, 200, result);
  }

  // POST /api/quant/pk — replay archived delivery orders head-to-head against Quant Clone
  if (req.method === 'POST' && pathname === '/api/quant/pk') {
    const body = await readBody(req);
    return sendJson(res, 200, runArchivedRoundsPk(body || {}));
  }

  // GET /api/session/active — resume in-progress round seamlessly on reload / new tab
  if (req.method === 'GET' && pathname === '/api/session/active') {
    const saved = loadActiveSession();
    if (!saved || !saved.session) return sendJson(res, 200, { active: false });
    let session = SESSIONS.get(saved.session.id);
    if (!session) {
      session = { ...saved.session, intraday5mCache: new Map(), clientState: saved.clientState || null };
      SESSIONS.set(session.id, session);
    }
    const cs = saved.clientState || {};
    if (cs.settled) {
      return sendJson(res, 200, { active: false });
    }
    const period = ['day', 'week', 'month', 'min60', 'min30', 'min15', 'min5'].includes(cs.period) ? cs.period : 'day';
    const step = Math.max(0, Math.min(session.durationBars, parseInt(cs.step ?? '0', 10) || 0));
    const sub5 = Math.max(1, Math.min(SUB5_PER_DAY, parseInt(cs.sub5 ?? String(SUB5_PER_DAY), 10) || SUB5_PER_DAY));
    const snap = getPeriodBarsAtCursor(session, period, step, sub5);
    return sendJson(res, 200, {
      active: true,
      levelId: session.id,
      market: session.market,
      duration: session.duration,
      fq: session.fq,
      mode: session.mode,
      difficulty: session.difficulty,
      leverage: session.leverage || 1,
      slippagePct: Number(session.slippagePct) || 0,
      initialCash: session.initialCash,
      limitPct: session.stock.limitPct,
      startIdx: session.startIdx,
      totalSteps: session.durationBars,
      period,
      ...snap,
      clientState: cs
    });
  }

  // POST /api/session/save — persist live account/position/trades/drawings/cursor
  if (req.method === 'POST' && pathname === '/api/session/save') {
    const body = await readBody(req);
    const session = body.levelId ? SESSIONS.get(body.levelId) : null;
    if (!session) return sendJson(res, 200, { ok: false });
    session.clientState = body.clientState || null;
    saveActiveSession(session, session.clientState);
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/session/clear — clear active session when returning to setup
  if (req.method === 'POST' && pathname === '/api/session/clear') {
    clearActiveSession();
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/level/start
  if (req.method === 'POST' && pathname === '/api/level/start') {
    const body = await readBody(req);
    const market = body.market === 'hk' ? 'hk' : 'a';
    const duration = ['1m', '3m', '6m', '1y', '2y', '3y'].includes(body.duration) ? body.duration : '6m';
    const fq = body.fq === 'hfq' ? 'hfq' : 'qfq';
    const mode = ['random', 'trend', 'range', 'trap', 'sellwave', 'pattern'].includes(body.mode) ? body.mode : 'random';
    const difficulty = ['full', 'basic', 'off'].includes(body.difficulty) ? body.difficulty : 'full';
    const rawLev = Number(body.leverage);
    const leverage = [1, 1.5, 2, 2.25].includes(rawLev) ? rawLev : 1;
    const rawSlip = Number(body.slippagePct);
    const slippagePct = Number.isFinite(rawSlip) ? Math.max(0, Math.min(1.5, rawSlip)) : 0;
    const initialCash = Math.max(10000, Number(body.initialCash) || 500000);
    const prevSession = body.prevLevelId ? SESSIONS.get(body.prevLevelId) : null;
    const excludeCode = prevSession?.stock?.code || null;

    let level = await createLevelData({ market, duration, fq, mode });
    if (excludeCode && level.stock.code === excludeCode) {
      level = await createLevelData({ market, duration, fq, mode });
    }
    const levelId = crypto.randomBytes(8).toString('hex');

    const session = {
      id: levelId,
      createdAt: Date.now(),
      market,
      duration,
      fq,
      mode,
      difficulty,
      leverage,
      slippagePct,
      initialCash,
      stock: level.stock,
      allBars: level.bars, // pre-context + playable + future
      startIdx: level.startIdx,
      durationBars: level.durationBars,
      synthetic: level.synthetic,
      intraday5mCache: new Map(),
      revealed: false
    };

    SESSIONS.set(levelId, session);
    cleanupOldSessions();

    const snap = getPeriodBarsAtCursor(session, 'day', 0, SUB5_PER_DAY);
    saveActiveSession(session, {
      step: 0,
      sub5: SUB5_PER_DAY,
      period: 'day',
      cash: initialCash,
      shares: 0,
      lockedShares: 0,
      lockedOnStep: -1,
      costPrice: 0,
      totalFee: 0,
      totalSlippage: 0,
      trades: [],
      drawings: [],
      marginDebt: 0,
      accruedInterest: 0,
      totalInterestPaid: 0,
      liquidated: false,
      settled: false
    });
    return sendJson(res, 200, {
      levelId,
      market,
      duration,
      fq,
      mode,
      difficulty,
      leverage,
      slippagePct,
      initialCash,
      limitPct: session.stock.limitPct,
      startIdx: session.startIdx,
      totalSteps: session.durationBars,
      step: 0,
      sub5: SUB5_PER_DAY,
      clock: snap.clock,
      livePrice: snap.livePrice,
      synthetic: session.synthetic,
      bars: snap.bars,
      dailyBars: snap.dailyBars
    });
  }

  // GET /api/level/:id/kline?period=day|week|month|min60|min30|min15|min5&step=N&sub5=M
  const klineMatch = pathname.match(/^\/api\/level\/([a-f0-9]+)\/kline$/);
  if (req.method === 'GET' && klineMatch) {
    const session = SESSIONS.get(klineMatch[1]);
    if (!session) return sendJson(res, 404, { error: '关卡不存在或已过期' });

    const period = urlObj.searchParams.get('period') || 'day';
    const step = parseInt(urlObj.searchParams.get('step') || '0', 10) || 0;
    const sub5 = parseInt(urlObj.searchParams.get('sub5') || String(SUB5_PER_DAY), 10) || SUB5_PER_DAY;

    try {
      const snap = getPeriodBarsAtCursor(session, period, step, sub5);
      return sendJson(res, 200, {
        period,
        totalSteps: session.durationBars,
        ...snap
      });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // POST /api/level/:id/advance — advance 1 bar in the active timeframe while keeping ALL timeframes synced
  const advanceMatch = pathname.match(/^\/api\/level\/([a-f0-9]+)\/advance$/);
  if (req.method === 'POST' && advanceMatch) {
    const session = SESSIONS.get(advanceMatch[1]);
    if (!session) return sendJson(res, 404, { error: '关卡不存在或已过期' });

    const body = await readBody(req);
    const period = body.period || 'day';
    const curStep = parseInt(body.step ?? '0', 10) || 0;
    const curSub5 = parseInt(body.sub5 ?? String(SUB5_PER_DAY), 10) || SUB5_PER_DAY;

    const next = computeNextCursor(session, period, curStep, curSub5);
    const snap = getPeriodBarsAtCursor(session, period, next.step, next.sub5);
    return sendJson(res, 200, {
      period,
      totalSteps: session.durationBars,
      atEnd: next.atEnd,
      ...snap
    });
  }

  // POST /api/level/:id/settle
  const settleMatch = pathname.match(/^\/api\/level\/([a-f0-9]+)\/settle$/);
  if (req.method === 'POST' && settleMatch) {
    const session = SESSIONS.get(settleMatch[1]);
    if (!session) return sendJson(res, 404, { error: '关卡不存在或已过期' });

    const body = await readBody(req);
    const step = Math.max(0, Math.min(session.durationBars, parseInt(body.step || '0', 10) || 0));
    const sub5 = Math.max(1, Math.min(SUB5_PER_DAY, parseInt(body.sub5 || String(SUB5_PER_DAY), 10) || SUB5_PER_DAY));
    const endIdx = Math.min(session.allBars.length - 1, session.startIdx + step);
    const playedSlice = buildSyncedDailyBars(session.allBars, endIdx, sub5, session.id, session.intraday5mCache)
      .slice(session.startIdx);
    const shape = classifyMarketShape(playedSlice);

    // Return review trajectory: from startIdx - 15 up to endIdx + 35 (future unseen bars!)
    const reviewStart = Math.max(0, session.startIdx - 15);
    const reviewEnd = Math.min(session.allBars.length, endIdx + 36);
    const reviewBars = session.allBars.slice(reviewStart, reviewEnd).map(b => ({ ...b }));
    const settleOffset = endIdx - reviewStart;
    if (sub5 < SUB5_PER_DAY && playedSlice.length && reviewBars[settleOffset]) {
      reviewBars[settleOffset].close = playedSlice[playedSlice.length - 1].close;
    }

    const quantClone = runRoundClonePk(session, step, { slippagePct: Number(session.slippagePct) || 0 });

    return sendJson(res, 200, {
      shape,
      reviewBars: stripDates(reviewBars),
      reviewPlayStartOffset: session.startIdx - reviewStart,
      reviewSettleOffset: settleOffset,
      futureBarCount: Math.max(0, reviewEnd - 1 - endIdx),
      quantClone
    });
  }

  // POST /api/level/:id/reveal
  const revealMatch = pathname.match(/^\/api\/level\/([a-f0-9]+)\/reveal$/);
  if (req.method === 'POST' && revealMatch) {
    const session = SESSIONS.get(revealMatch[1]);
    if (!session) return sendJson(res, 404, { error: '关卡不存在或已过期' });

    const body = await readBody(req);
    const step = Math.max(0, Math.min(session.durationBars, parseInt(body.step || '0', 10) || 0));
    session.revealed = true;

    const startBar = session.allBars[session.startIdx];
    const endBar = session.allBars[Math.min(session.allBars.length - 1, session.startIdx + step)];
    const visibleDates = session.allBars.slice(0, Math.min(session.allBars.length, session.startIdx + step + 1)).map(b => b.date);

    return sendJson(res, 200, {
      name: session.stock.name,
      code: session.stock.code,
      market: session.market,
      startDate: startBar?.date || '',
      endDate: endBar?.date || '',
      synthetic: session.synthetic,
      dates: visibleDates
    });
  }

  return sendJson(res, 404, { error: 'Not Found' });
}

function serveStatic(req, res, urlObj) {
  let reqPath = urlObj.pathname === '/' ? '/index.html' : urlObj.pathname;
  reqPath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, reqPath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
    } else {
      serveStatic(req, res, urlObj);
    }
  } catch (err) {
    console.error('[Server Error]', err);
    sendJson(res, 500, { error: '服务器内部错误: ' + err.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`天才证明器 · 同花顺操盘终端已启动: http://127.0.0.1:${PORT}`);
  expandPoolFromEastmoney()
    .catch(() => {})
    .finally(() => prewarmLatestAShareLibrary(40).catch(() => {}));
});
