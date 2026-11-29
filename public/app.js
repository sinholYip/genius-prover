'use strict';

(function () {
  const MODE_LABELS = {
    random: '随机',
    trend: '趋势拿单',
    range: '震荡',
    trap: '陷阱/止损',
    sellwave: '主升浪全程',
    pattern: 'K线形态专项'
  };

  const DIFF_LABELS = {
    full: '初级',
    basic: '中级',
    off: '高级'
  };

  const PERIOD_LABELS = {
    day: '日K',
    week: '周K',
    month: '月K',
    min60: '60分',
    min30: '30分',
    min15: '15分',
    min5: '5分'
  };

  const INTRADAY_PERIODS = new Set(['min60', 'min30', 'min15', 'min5']);
  const SUB5_PER_DAY = 48;
  const STATS_KEY = 'ths_zhixing_stats_v1';
  const THEME_KEY = 'ths_zhixing_theme_v1';
  const CHART_PREFS_KEY = 'ths_chart_prefs_v1';

  const DEFAULT_CHART_PREFS = {
    clickToggleCrosshair: true,
    tooltipMode: 'normal',
    upColor: '#df3c3c',
    downColor: '#1cc25d',
    limitUpColorOn: true,
    limitDownColorOn: true,
    brokenUpColorOn: true,
    priedDownColorOn: false,
    limitUpColor: '#ffd000',
    limitDownColor: '#9b4dff',
    brokenUpColor: '#f272bc',
    priedDownColor: '#a8b4f8'
  };

  let chartPrefs = { ...DEFAULT_CHART_PREFS };

  const $ = id => document.getElementById(id);

  // Global Application State
  const state = {
    active: false,
    settled: false,
    levelId: null,
    market: 'a',
    duration: '6m',
    fq: 'qfq',
    mode: 'random',
    difficulty: 'full',
    limitPct: 10,
    startIdx: 0,
    step: 0,
    sub5: SUB5_PER_DAY,
    clock: '15:00',
    totalSteps: 0,
    period: 'day',
    dailyBars: [],
    currentBars: [],
    revealedDates: null,

    // Account & Position
    initialCash: 500000,
    cash: 500000,
    shares: 0,
    lockedShares: 0, // A-share T+1 bought today
    lockedOnStep: -1,
    costPrice: 0,
    totalFee: 0,
    startRefPrice: 0,
    trades: [],

    // Order UI
    side: 'buy',
    orderType: 'market',
    ratio: 0.5
  };

  let toastTimer = null;
  let chart = null;
  let statsCache = [];
  let persistTimer = null;

  function scheduleSessionSave() {
    if (!state.active || !state.levelId) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(saveActiveSessionNow, 120);
  }

  function saveActiveSessionNow() {
    if (!state.levelId) return;
    const payload = {
      levelId: state.levelId,
      clientState: {
        step: state.step,
        sub5: state.sub5,
        period: state.period,
        cash: state.cash,
        shares: state.shares,
        lockedShares: state.lockedShares,
        lockedOnStep: state.lockedOnStep,
        costPrice: state.costPrice,
        totalFee: state.totalFee,
        startRefPrice: state.startRefPrice,
        trades: state.trades,
        drawings: chart ? chart.exportDrawings() : [],
        settled: state.settled
      }
    };
    fetch('/api/session/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).catch(() => {});
  }

  // ---------- Utilities ----------
  function fmtMoney(n) {
    if (!Number.isFinite(n)) return '0.00';
    return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function showToast(msg, type = 'info', ms = 2600) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'toast' + (type === 'error' ? ' toast-error' : type === 'ok' ? ' toast-ok' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, ms);
  }

  function getFeeRate(market, side) {
    if (market === 'hk') return 0.00125;
    return side === 'buy' ? 0.00026 : 0.00076;
  }

  function getLatestDailyBar() {
    return state.dailyBars.length ? state.dailyBars[state.dailyBars.length - 1] : null;
  }

  function getSellableShares() {
    if (state.market === 'hk') return state.shares;
    const locked = state.lockedOnStep === state.step ? state.lockedShares : 0;
    return Math.max(0, state.shares - locked);
  }

  function mapTradesToCurrentPeriod(bars) {
    if (!state.trades.length || !bars.length) return [];
    const isIntra = INTRADAY_PERIODS.has(state.period);
    const mapped = [];

    for (const t of state.trades) {
      const dIdx = state.startIdx + t.step;
      const tSub5 = t.sub5 || SUB5_PER_DAY;
      let found = -1;

      if (isIntra) {
        found = bars.findIndex(
          b => b.dayIdx === dIdx && (b.sub5Start ?? 1) <= tSub5 && tSub5 <= (b.sub5End ?? SUB5_PER_DAY)
        );
      } else {
        found = bars.findIndex(
          b => (b.dayStartIdx ?? b.dayIdx) <= dIdx && dIdx <= (b.dayEndIdx ?? b.dayIdx)
        );
      }

      if (found >= 0) {
        mapped.push({ barIdx: found, side: t.side, price: t.price });
      }
    }
    return mapped;
  }

  // ---------- Top Strip (Period + MA Legend only; full OHLCV lives in top-right card!) ----------
  function updateChartInfo(barIdx, bar, ind) {
    if (!bar) return;
    const pName = PERIOD_LABELS[state.period] || '日K';
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const maParts = [];
    if ($('ma5-check').checked && ind?.ma5?.[barIdx]) {
      maParts.push(`<span style="color:${isLight ? '#222222' : '#d8d8d8'}">MA5:${window.KlineChart.fmtPrice(ind.ma5[barIdx])}</span>`);
    }
    if ($('ma10-check').checked && ind?.ma10?.[barIdx]) {
      maParts.push(`<span style="color:${isLight ? '#b88212' : '#d9a726'}">MA10:${window.KlineChart.fmtPrice(ind.ma10[barIdx])}</span>`);
    }
    if ($('ma20-check').checked && ind?.ma20?.[barIdx]) {
      maParts.push(`<span style="color:${isLight ? '#b53bc9' : '#c458d6'}">MA20:${window.KlineChart.fmtPrice(ind.ma20[barIdx])}</span>`);
    }
    if ($('ma60-check').checked && ind?.ma60?.[barIdx]) {
      maParts.push(`<span style="color:${isLight ? '#13a14b' : '#24b562'}">MA60:${window.KlineChart.fmtPrice(ind.ma60[barIdx])}</span>`);
    }

    const maHtml = maParts.length ? `<span>均线</span>${maParts.join('')}` : '';
    $('chart-info').innerHTML = `<strong>${pName}</strong>${maHtml}`;
    $('ma-legend').textContent = state.fq === 'hfq' ? '后复权' : '前复权';
  }

  // ---------- Account & Order UI Refresh ----------
  function refreshAccountUI() {
    const latest = getLatestDailyBar();
    const price = latest ? latest.close : 0;
    const mv = state.shares * price;
    const total = state.cash + mv;
    const pnl = total - state.initialCash;
    const pnlPct = state.initialCash > 0 ? (pnl / state.initialCash) * 100 : 0;

    $('val-total').textContent = fmtMoney(total);
    $('val-cash').textContent = fmtMoney(state.cash);
    $('val-mv').textContent = fmtMoney(mv);

    const pnlEl = $('val-pnl');
    const sign = pnl > 0 ? '+' : '';
    pnlEl.textContent = `${sign}${fmtMoney(pnl)} (${sign}${pnlPct.toFixed(2)}%)`;
    pnlEl.className = 'acct-val num ' + (pnl > 0.005 ? 'up' : pnl < -0.005 ? 'down' : 'flat');

    if (state.shares > 0) {
      const sellable = getSellableShares();
      $('pos-info').textContent =
        `持仓 ${state.shares} 股 · 可卖 ${sellable} 股 · 成本 ${window.KlineChart.fmtPrice(state.costPrice)} · 现价 ${window.KlineChart.fmtPrice(price)}`;
    } else {
      $('pos-info').textContent = '未持仓';
    }

    $('order-price-tag').textContent = latest ? `现价 ${window.KlineChart.fmtPrice(price)}` : '现价 --';
    refreshOrderEstimate();
  }

  function computeOrderPreview() {
    const latest = getLatestDailyBar();
    const mktPrice = latest ? latest.close : 0;
    const execPrice = state.orderType === 'limit' ? (parseFloat($('inp-price').value) || mktPrice) : mktPrice;
    const feeRate = getFeeRate(state.market, state.side);

    if (!latest || execPrice <= 0) {
      return { shares: 0, amount: 0, fee: 0, execPrice: 0, mktPrice: 0 };
    }

    let shares = 0;
    if (state.side === 'buy') {
      const budget = state.cash * state.ratio;
      const maxAffordable = Math.floor(budget / (execPrice * (1 + feeRate)) / 100) * 100;
      shares = Math.max(0, maxAffordable);
    } else {
      const sellable = getSellableShares();
      if (state.ratio >= 0.999) {
        shares = sellable;
      } else {
        shares = Math.floor((sellable * state.ratio) / 100) * 100;
        if (shares === 0 && sellable >= 100) shares = 100;
      }
    }

    const amount = shares * execPrice;
    const fee = amount * feeRate;
    return { shares, amount, fee, execPrice, mktPrice };
  }

  function refreshOrderEstimate() {
    const { shares, amount, fee } = computeOrderPreview();
    $('est-fee').textContent = `预计 ${shares} 股 · 金额 ${fmtMoney(amount)} · 手续费 ${fmtMoney(fee)}`;

    // Every timeframe (日/周/月/60/30/15/5分) is synchronized and tradeable immediately on start!
    const canTrade = state.active && !state.settled;
    const atEnd = state.step >= state.totalSteps && state.sub5 >= SUB5_PER_DAY;
    const submitBtn = $('btn-submit');
    submitBtn.disabled = !canTrade;
    submitBtn.textContent = state.side === 'buy' ? '确认买入' : '确认卖出';
    submitBtn.className = 'btn-submit ' + (state.side === 'buy' ? 'btn-buy-exec' : 'btn-sell-exec');

    const nextBtn = $('btn-next');
    nextBtn.disabled = !state.active || state.settled || atEnd;
    nextBtn.textContent = state.active ? `下一根 ▶ (${PERIOD_LABELS[state.period]})` : '下一根 ▶';

    $('m-btn-buy').disabled = !canTrade;
    $('m-btn-sell').disabled = !canTrade;
    $('m-btn-next').disabled = nextBtn.disabled;
  }

  function updatePlayPosUI() {
    if (!state.active) {
      $('kline-pos').textContent = '第 0 / 0 日 · 15:00';
      refreshOrderEstimate();
      return;
    }

    $('kline-pos').textContent = `第 ${state.step} / ${state.totalSteps} 日 · ${state.clock}`;
    refreshOrderEstimate();
  }

  // ---------- API & Level Lifecycle ----------
  async function startLevel() {
    const startBtn = $('btn-start');
    const againBtn = $('btn-again');
    startBtn.disabled = true;
    startBtn.textContent = '正在抽取行情切片…';
    if (againBtn) {
      againBtn.disabled = true;
      againBtn.textContent = '正在切换下一关…';
    }

    const market = $('sel-market').value;
    const initialCash = Math.max(10000, parseFloat($('inp-cash').value) || 500000);
    const duration = $('sel-duration').value;
    const fq = $('sel-fq').value;
    const mode = $('sel-mode').value;
    const difficulty = $('sel-difficulty').value;
    const prevLevelId = state.levelId;

    try {
      const resp = await fetch('/api/level/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ market, initialCash, duration, fq, mode, difficulty, prevLevelId })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || '开局失败');

      // Reset state
      state.active = true;
      state.settled = false;
      state.levelId = data.levelId;
      state.market = data.market;
      state.duration = data.duration;
      state.fq = data.fq;
      state.mode = data.mode;
      state.difficulty = data.difficulty;
      state.limitPct = data.limitPct;
      state.startIdx = data.startIdx;
      state.step = 0;
      state.sub5 = data.sub5 || SUB5_PER_DAY;
      state.clock = data.clock || '15:00';
      state.totalSteps = Math.max(1, data.totalSteps || 120);
      state.period = 'day';
      state.dailyBars = data.dailyBars || data.bars;
      state.currentBars = data.bars;
      state.revealedDates = null;

      state.initialCash = initialCash;
      state.cash = initialCash;
      state.shares = 0;
      state.lockedShares = 0;
      state.lockedOnStep = -1;
      state.costPrice = 0;
      state.totalFee = 0;
      state.trades = [];
      state.startRefPrice = data.bars[data.bars.length - 1]?.close || 1;

      // Apply difficulty preset to standard indicator checkboxes
      if (difficulty === 'full') {
        $('ma5-check').checked = true;
        $('ma10-check').checked = true;
        $('ma20-check').checked = true;
        $('gap-check').checked = true;
        $('limit-check').checked = true;
      } else if (difficulty === 'basic') {
        $('ma5-check').checked = true;
        $('ma10-check').checked = true;
        $('ma20-check').checked = true;
        $('gap-check').checked = false;
        $('limit-check').checked = false;
      } else {
        $('ma5-check').checked = false;
        $('ma10-check').checked = false;
        $('ma20-check').checked = false;
        $('ma60-check').checked = false;
        $('boll-check').checked = false;
        $('gap-check').checked = false;
        $('limit-check').checked = false;
      }
      syncChartOptions();

      // Special mode: sellwave (主升浪全程 — starts fully invested before takeoff!)
      if (mode === 'sellwave' && state.startRefPrice > 0) {
        const feeRate = getFeeRate(market, 'buy');
        const lots = Math.floor(initialCash / (state.startRefPrice * (1 + feeRate)) / 100) * 100;
        if (lots >= 100) {
          const amt = lots * state.startRefPrice;
          const fee = amt * feeRate;
          state.shares = lots;
          state.costPrice = state.startRefPrice;
          state.cash = Math.max(0, initialCash - amt - fee);
          state.totalFee += fee;
          // Initial position is unlocked (acquired prior to start)
          state.lockedShares = 0;
          state.lockedOnStep = -1;
          showToast(
            `已在主升浪启动前满仓 ${(initialCash / 10000).toFixed(0)}w，全程可买卖；开局满仓没钱买，卖出后才可买`,
            'ok',
            4500
          );
        }
      } else {
        showToast('开局成功！可立即下单或点击「下一根 ▶」/ 空格推进 K 线', 'info', 2600);
      }

      // Top bar badges & cards
      const mBadge = $('market-badge');
      mBadge.textContent = market === 'hk' ? '港股' : 'A股';
      mBadge.className = 'ths-badge ' + (market === 'hk' ? 'badge-hk' : 'badge-a');
      $('diff-badge').textContent = `${DIFF_LABELS[difficulty]} · ${MODE_LABELS[mode]}`;
      $('rule-tag').textContent = market === 'hk' ? '港股 T+0 · 无涨跌停' : `A股 T+1 · ${state.limitPct || 10}%涨跌停`;

      $('setup-card').classList.add('hidden');
      $('result-card').classList.add('hidden');
      $('trade-card').classList.remove('hidden');
      $('empty-overlay').classList.add('hidden');

      // Enable period tabs & select 日K
      document.querySelectorAll('.period-tab').forEach(tab => {
        tab.disabled = false;
        tab.classList.toggle('active', tab.dataset.period === 'day');
      });

      // Set limit price placeholder to current price
      $('inp-price').value = state.startRefPrice.toFixed(2);

      // Render chart
      chart.clearDrawings();
      chart.zoomReset();
      chart.setData(state.currentBars, state.limitPct, 'day', mapTradesToCurrentPeriod(state.currentBars), state.shares > 0 ? state.costPrice : null, null);
      refreshAccountUI();
      updatePlayPosUI();
      saveActiveSessionNow();
    } catch (err) {
      showToast('开局失败：' + err.message, 'error', 3500);
    } finally {
      startBtn.disabled = false;
      startBtn.textContent = '开始本关';
      if (againBtn) {
        againBtn.disabled = false;
        againBtn.textContent = '下一关 ▶';
      }
    }
  }

  async function fetchPeriodSnapshot(period, step, sub5) {
    const resp = await fetch(`/api/level/${state.levelId}/kline?period=${period}&step=${step}&sub5=${sub5}`);
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || '周期数据加载失败');
    return data;
  }

  async function switchPeriod(period) {
    if (!state.active || period === state.period) return;
    try {
      const snap = await fetchPeriodSnapshot(period, state.step, state.sub5);
      state.period = period;
      state.currentBars = snap.bars;
      if (snap.dailyBars) state.dailyBars = snap.dailyBars;
      state.clock = snap.clock || state.clock;

      document.querySelectorAll('.period-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.period === period);
      });

      const dates = period === 'day' ? state.revealedDates : null;
      chart.setData(snap.bars, state.limitPct, period, mapTradesToCurrentPeriod(snap.bars), state.shares > 0 ? state.costPrice : null, dates);
      refreshAccountUI();
      updatePlayPosUI();
      scheduleSessionSave();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function nextBar() {
    if (!state.active || state.settled) return;
    if (state.step >= state.totalSteps && state.sub5 >= SUB5_PER_DAY) {
      await settleLevel();
      return;
    }

    try {
      const resp = await fetch(`/api/level/${state.levelId}/advance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          period: state.period,
          step: state.step,
          sub5: state.sub5
        })
      });
      const snap = await resp.json();
      if (!resp.ok) throw new Error(snap.error || '推进失败');

      state.step = snap.step;
      state.sub5 = snap.sub5;
      state.clock = snap.clock || '15:00';
      state.dailyBars = snap.dailyBars;
      state.currentBars = snap.bars;

      // Unlock A-share T+1 shares once we enter a new trading day
      if (state.lockedOnStep < state.step) {
        state.lockedShares = 0;
        state.lockedOnStep = -1;
      }

      const latest = getLatestDailyBar();
      if (latest && state.orderType === 'market') {
        $('inp-price').value = latest.close.toFixed(2);
      }

      chart.setData(
        state.currentBars,
        state.limitPct,
        state.period,
        mapTradesToCurrentPeriod(state.currentBars),
        state.shares > 0 ? state.costPrice : null,
        state.period === 'day' ? state.revealedDates : null
      );
      refreshAccountUI();
      updatePlayPosUI();
      saveActiveSessionNow();

      if (snap.atEnd) {
        showToast('已到达本关最后一根K线，可进行最后操作或点击「结算本关」', 'info', 3000);
      }
    } catch (err) {
      showToast('推进失败：' + err.message, 'error');
    }
  }

  // ---------- Trading Execution ----------
  function executeOrder() {
    if (!state.active || state.settled) return;

    const latest = getLatestDailyBar();
    if (!latest) return;
    const mktPrice = latest.close;

    // Limit order validation (immediate-or-fail against current market price)
    if (state.orderType === 'limit') {
      const lim = parseFloat($('inp-price').value);
      if (!Number.isFinite(lim) || lim <= 0) {
        showToast('请输入有效的委托价格', 'error');
        return;
      }
      if (state.side === 'buy' && lim < mktPrice) {
        showToast(`限价 ${lim.toFixed(2)} 低于市价 ${mktPrice.toFixed(2)}，未能成交`, 'error');
        return;
      }
      if (state.side === 'sell' && lim > mktPrice) {
        showToast(`限价 ${lim.toFixed(2)} 高于市价 ${mktPrice.toFixed(2)}，未能成交`, 'error');
        return;
      }
    }

    const feeRate = getFeeRate(state.market, state.side);
    const execPrice = mktPrice;

    // Compute MA20 relation for objective trend review
    const dailyInd = window.Indicators.computeAll(state.dailyBars, state.limitPct);
    const curBarIdx = state.dailyBars.length - 1;
    const ma20 = dailyInd.ma20[curBarIdx] || execPrice;
    const distMa20Pct = ma20 > 0 ? ((execPrice - ma20) / ma20) * 100 : 0;

    if (state.side === 'buy') {
      const budget = state.cash * state.ratio;
      const shares = Math.floor(budget / (execPrice * (1 + feeRate)) / 100) * 100;
      if (shares < 100) {
        showToast('可用资金不足买入 1 手（100股）', 'error');
        return;
      }
      const amt = shares * execPrice;
      const fee = amt * feeRate;
      const newTotalShares = state.shares + shares;
      const newCost = (state.shares * state.costPrice + amt + fee) / newTotalShares;

      state.cash -= (amt + fee);
      state.shares = newTotalShares;
      state.costPrice = newCost;
      state.totalFee += fee;

      if (state.market === 'a') {
        state.lockedShares = (state.lockedOnStep === state.step ? state.lockedShares : 0) + shares;
        state.lockedOnStep = state.step;
      }

      state.trades.push({
        step: state.step,
        sub5: state.sub5,
        clock: state.clock,
        barIdx: curBarIdx,
        side: 'buy',
        shares,
        price: execPrice,
        amount: amt,
        fee,
        ma20,
        distMa20Pct
      });

      showToast(`买入成交（${PERIOD_LABELS[state.period]} ${state.clock}）：${shares} 股 @ ${window.KlineChart.fmtPrice(execPrice)}`, 'ok');
    } else {
      const sellable = getSellableShares();
      if (sellable <= 0) {
        const msg = state.shares > 0 && state.market === 'a'
          ? 'A股 T+1 限制：当日买入股份次日方可卖出'
          : '当前无可用持仓可卖';
        showToast(msg, 'error');
        return;
      }

      let shares = state.ratio >= 0.999 ? sellable : Math.floor((sellable * state.ratio) / 100) * 100;
      if (shares === 0 && sellable >= 100) shares = 100;
      if (shares > sellable) shares = sellable;

      const amt = shares * execPrice;
      const fee = amt * feeRate;

      state.cash += (amt - fee);
      state.shares -= shares;
      state.totalFee += fee;
      if (state.shares === 0) state.costPrice = 0;

      state.trades.push({
        step: state.step,
        sub5: state.sub5,
        clock: state.clock,
        barIdx: curBarIdx,
        side: 'sell',
        shares,
        price: execPrice,
        amount: amt,
        fee,
        ma20,
        distMa20Pct
      });

      showToast(`卖出成交（${PERIOD_LABELS[state.period]} ${state.clock}）：${shares} 股 @ ${window.KlineChart.fmtPrice(execPrice)}`, 'ok');
    }

    chart.setData(
      state.currentBars,
      state.limitPct,
      state.period,
      mapTradesToCurrentPeriod(state.currentBars),
      state.shares > 0 ? state.costPrice : null,
      state.period === 'day' ? state.revealedDates : null
    );
    refreshAccountUI();
    saveActiveSessionNow();
  }

  // ---------- Settlement & Technical Review ----------
  async function settleLevel() {
    if (!state.active || state.settled) return;
    state.settled = true;

    try {
      const resp = await fetch(`/api/level/${state.levelId}/settle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step: state.step, sub5: state.sub5 })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || '结算失败');

      const latest = getLatestDailyBar();
      const endPrice = latest ? latest.close : state.startRefPrice;
      const finalTotal = state.cash + state.shares * endPrice;
      const pnl = finalTotal - state.initialCash;
      const retPct = state.initialCash > 0 ? (pnl / state.initialCash) * 100 : 0;
      const holdRetPct = state.startRefPrice > 0 ? ((endPrice - state.startRefPrice) / state.startRefPrice) * 100 : 0;

      const pnlCls = pnl > 0.005 ? 'up' : pnl < -0.005 ? 'down' : 'flat';
      const sign = pnl > 0 ? '+' : '';

      // 1. Financial summary
      $('result-body').innerHTML = `
        <div class="res-cell"><div class="res-k">起始资金</div><div class="res-v num">${fmtMoney(state.initialCash)}</div></div>
        <div class="res-cell"><div class="res-k">最终总资产</div><div class="res-v num">${fmtMoney(finalTotal)}</div></div>
        <div class="res-cell"><div class="res-k">剩余持仓</div><div class="res-v num">${state.shares} 股</div></div>
        <div class="res-cell"><div class="res-k">累计手续费</div><div class="res-v num">${fmtMoney(state.totalFee)}</div></div>
        <div class="res-cell span-2">
          <div class="res-k">本关盈亏</div>
          <div class="res-v num ${pnlCls}">${sign}${fmtMoney(pnl)}（${sign}${retPct.toFixed(2)}%）</div>
        </div>
      `;

      // 2. Market shape
      $('review-shape').textContent = `本段行情形态：${data.shape}`;

      // 3. Benchmark compare
      const beat = retPct >= holdRetPct;
      const uSign = retPct >= 0 ? '+' : '';
      const hSign = holdRetPct >= 0 ? '+' : '';
      $('review-compare').innerHTML = `
        <div>你的操作收益：<strong class="num ${retPct >= 0 ? 'up' : 'down'}">${uSign}${retPct.toFixed(2)}%</strong></div>
        <div>起点买入持有不动：<strong class="num ${holdRetPct >= 0 ? 'up' : 'down'}">${hSign}${holdRetPct.toFixed(2)}%</strong></div>
        <div style="margin-top:4px;font-weight:700;color:${beat ? 'var(--down-color)' : '#ff9800'}">
          ${beat ? '✅ 你的操作跑赢了「躺平持有」' : '⚠️ 本关收益跑输「躺平持有」，可复盘仓位与卖点节奏'}
        </div>
      `;

      // 4. MA20 trend execution review
      const buys = state.trades.filter(t => t.side === 'buy');
      const sells = state.trades.filter(t => t.side === 'sell');
      let compliantBuys = 0;
      let violationBuys = 0;

      if (buys.length === 0) {
        $('review-decisions').innerHTML =
          state.mode === 'sellwave'
            ? '<div class="dec-row">主升浪开局满仓，本关未新增买入操作。</div>'
            : '<div class="dec-row">本关全程空仓观望，未执行买入操作。</div>';
      } else {
        const rows = buys.map(b => {
          const dist = b.distMa20Pct ?? 0;
          const ok = dist >= -1.5;
          if (ok) compliantBuys++;
          else violationBuys++;
          const dSign = dist >= 0 ? '+' : '';
          const tag = ok
            ? '<span style="color:#00e5ff">顺势右侧</span>'
            : '<span style="color:#ff6b6b">逆势左侧</span>';
          return `<div class="dec-row num">买入 ${window.KlineChart.fmtPrice(b.price)} · MA20${dist >= 0 ? '上方' : '下方'} ${dSign}${dist.toFixed(1)}% · ${tag}</div>`;
        });
        rows.push(`<div class="dec-summary">共 ${buys.length} 笔买入，${compliantBuys} 笔顺势右侧入场</div>`);
        $('review-decisions').innerHTML = rows.join('');
      }

      // 5. Objective technical review
      const bullets = [];
      if (retPct > 5) {
        bullets.push(`本关盈利 ${retPct.toFixed(2)}%，${beat ? '成功跑赢基准，波段把握与执行力出色。' : '虽有盈利但低于持有不动，上升趋势段可适当放宽止盈。'}`);
      } else if (retPct < -5) {
        bullets.push(`本关回撤 ${Math.abs(retPct).toFixed(2)}%，建议复盘止损纪律，跌破关键支撑或均线时及时控制仓位。`);
      } else {
        bullets.push(`本关整体盈亏平衡（${uSign}${retPct.toFixed(2)}%），有效控制了大回撤，可继续打磨买点节奏。`);
      }

      if (buys.length > 0 && violationBuys === 0) {
        bullets.push('✅ 所有买入均位于 MA20 均线趋势右侧，未在下跌通道中盲目抄底。');
      } else if (violationBuys > 0) {
        bullets.push(`⚠️ 存在 ${violationBuys} 笔 MA20 均线下方逆势抄底操作，下跌趋势企稳前建议控制试错仓位。`);
      }

      const reviewBars = data.reviewBars || [];
      let soldEarly = false;
      for (const s of sells) {
        if ((s.distMa20Pct ?? 0) > 0.5) {
          const rIdx = data.reviewPlayStartOffset + s.step;
          const futureSlice = reviewBars.slice(rIdx + 1, Math.min(reviewBars.length, rIdx + 20));
          const maxAfter = futureSlice.length ? Math.max(...futureSlice.map(x => x.high)) : s.price;
          if (maxAfter > s.price * 1.09) {
            soldEarly = true;
            break;
          }
        }
      }
      if (soldEarly) {
        bullets.push('⚠️ 上升趋势未破位前提前离场，后续行情继续加速，后续可尝试分批止盈或移动止损锁利。');
      }

      if (state.trades.length === 0 && state.mode !== 'sellwave') {
        bullets.push('本关保持高度克制，空仓规避了不确定波动；在形态突破或放量转强时可尝试分批建仓。');
      } else if (state.trades.length > Math.max(8, state.step / 8)) {
        bullets.push(`本关共交易 ${state.trades.length} 笔，频率偏高（累计手续费 ${fmtMoney(state.totalFee)}），减少无效换手可提升净收益。`);
      } else {
        bullets.push(`交易节奏克制（共 ${state.trades.length} 笔，手续费 ${fmtMoney(state.totalFee)}），继续保持耐心等待高胜率形态。`);
      }

      $('review-comment').innerHTML = `<ul>${bullets.map(x => `<li>${x}</li>`).join('')}</ul>`;

      // Show result card & render review mini-chart
      $('trade-card').classList.add('hidden');
      $('result-card').classList.remove('hidden');
      $('reveal-result').classList.add('hidden');
      $('btn-reveal').disabled = false;
      $('btn-reveal').textContent = '揭晓真实名称';

      requestAnimationFrame(() => {
        window.KlineChart.renderReviewChart(
          $('review-chart'),
          reviewBars,
          data.reviewSettleOffset,
          state.trades,
          data.reviewPlayStartOffset
        );
      });

      // Persist stats to both localStorage and backend data/profile.json
      recordRoundStats({
        retPct,
        pnl: +pnl.toFixed(2),
        initialCash: state.initialCash,
        finalTotal: +finalTotal.toFixed(2),
        trades: state.trades.length,
        buys: buys.length,
        violations: violationBuys,
        market: state.market,
        mode: state.mode,
        ts: Date.now()
      });

      saveActiveSessionNow();
      refreshOrderEstimate();
      updatePlayPosUI();
    } catch (err) {
      state.settled = false;
      showToast('结算失败：' + err.message, 'error');
    }
  }

  async function revealStock() {
    if (!state.levelId) return;
    try {
      const resp = await fetch(`/api/level/${state.levelId}/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step: state.step })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || '揭晓失败');

      const mktName = data.market === 'hk' ? '港股' : 'A股';
      const el = $('reveal-result');
      el.innerHTML =
        `真实名称：<strong>${data.name}</strong>（${data.code} · ${mktName}）` +
        `<div style="font-size:11.5px;font-weight:400;color:var(--text-dim);margin-top:2px;">训练区间：${data.startDate} 至 ${data.endDate}${data.synthetic ? '（本地模拟样本）' : ''}</div>`;
      el.classList.remove('hidden');
      $('btn-reveal').disabled = true;
      $('btn-reveal').textContent = '已揭晓';

      // Unlock real dates on main chart for ANY active period (day/week/month/intraday)
      state.revealedDates = data.dates || null;
      try {
        const snap = await fetchPeriodSnapshot(state.period, state.step, state.sub5);
        state.currentBars = snap.bars;
        if (snap.dailyBars) state.dailyBars = snap.dailyBars;
      } catch {
        // fallback to existing bars
      }
      chart.setData(
        state.currentBars,
        state.limitPct,
        state.period,
        mapTradesToCurrentPeriod(state.currentBars),
        state.shares > 0 ? state.costPrice : null,
        state.period === 'day' ? state.revealedDates : null
      );
    } catch (err) {
      showToast('揭晓失败：' + err.message, 'error');
    }
  }

  function resetToSetup() {
    state.active = false;
    state.settled = false;
    state.levelId = null;
    state.dailyBars = [];
    state.currentBars = [];
    state.revealedDates = null;
    state.shares = 0;
    state.lockedShares = 0;
    state.costPrice = 0;
    state.trades = [];
    $('result-card').classList.add('hidden');
    $('trade-card').classList.add('hidden');
    $('setup-card').classList.remove('hidden');
    $('empty-overlay').classList.remove('hidden');
    $('market-badge').textContent = '未开局';
    $('market-badge').className = 'ths-badge badge-neutral';
    $('diff-badge').textContent = '未选关';
    $('chart-info').textContent = '请在右侧「开局设置」中点击「开始本关」进入盲测训练';
    $('ma-legend').textContent = '';
    document.querySelectorAll('.period-tab').forEach(tab => (tab.disabled = true));
    chart.clearDrawings();
    chart.setData([], null, 'day', [], null, null);
    refreshAccountUI();
    updatePlayPosUI();
    fetch('/api/session/clear', { method: 'POST' }).catch(() => {});
  }

  // ---------- Persistent Stats (Backed by Server data/profile.json + localStorage mirror) ----------
  function loadLocalStats() {
    try {
      const raw = localStorage.getItem(STATS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function loadStats() {
    return statsCache.length ? statsCache : loadLocalStats();
  }

  function recordRoundStats(entry) {
    const hist = [...loadStats(), entry].slice(-500);
    statsCache = hist;
    try {
      localStorage.setItem(STATS_KEY, JSON.stringify(hist));
    } catch {
      // ignore storage quota
    }
    fetch('/api/profile/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry)
    }).catch(() => {});
    renderStatsUI();
  }

  function renderStatsUI() {
    const hist = loadStats();
    const n = hist.length;
    $('s-count').textContent = String(n);
    $('stats-count-tag').textContent = n ? `近 ${n} 关` : '本地记录';

    if (n === 0) {
      $('s-win').textContent = '0%';
      $('s-avg').textContent = '0.0%';
      $('s-total').textContent = '0.0%';
      $('stats-diag').textContent = '完成首关后将生成纪律诊断与净值曲线。';
      window.KlineChart.renderStatsCurve($('stats-curve'), []);
      return;
    }

    const wins = hist.filter(r => r.retPct > 0).length;
    const winRate = (wins / n) * 100;
    const totalRet = hist.reduce((s, r) => s + r.retPct, 0);
    const avgRet = totalRet / n;
    const avgTrades = hist.reduce((s, r) => s + (r.trades || 0), 0) / n;
    const totalBuys = hist.reduce((s, r) => s + (r.buys || 0), 0);
    const totalViol = hist.reduce((s, r) => s + (r.violations || 0), 0);
    const violRate = totalBuys > 0 ? (totalViol / totalBuys) * 100 : 0;

    $('s-win').textContent = `${winRate.toFixed(0)}%`;
    const avgEl = $('s-avg');
    avgEl.textContent = `${avgRet >= 0 ? '+' : ''}${avgRet.toFixed(1)}%`;
    avgEl.className = 'stat-val num ' + (avgRet > 0 ? 'up' : avgRet < 0 ? 'down' : 'flat');

    const totEl = $('s-total');
    totEl.textContent = `${totalRet >= 0 ? '+' : ''}${totalRet.toFixed(1)}%`;
    totEl.className = 'stat-val num ' + (totalRet > 0 ? 'up' : totalRet < 0 ? 'down' : 'flat');

    let advice = '保持顺势交易纪律，结合量价形态耐心等待高确定性买点。';
    if (winRate >= 50 && violRate <= 15) {
      advice = '胜率稳定且顺势执行度高，交易系统正在形成正向复利。';
    } else if (violRate > 30) {
      advice = '逆势左侧买入比例偏高，建议减少抄底，等待均线趋势企稳。';
    } else if (avgRet < 0) {
      advice = '整体收益偏弱，重点复盘止损执行力与趋势持仓耐心。';
    }

    $('stats-diag').textContent =
      `平均 ${avgTrades.toFixed(1)} 笔/关 · 顺势买点率 ${(100 - violRate).toFixed(0)}% · ${advice}`;

    window.KlineChart.renderStatsCurve($('stats-curve'), hist);
  }

  // ---------- Indicator & Controls Sync ----------
  function loadChartPrefs() {
    try {
      const raw = localStorage.getItem(CHART_PREFS_KEY);
      if (raw) chartPrefs = { ...DEFAULT_CHART_PREFS, ...JSON.parse(raw) };
    } catch {
      chartPrefs = { ...DEFAULT_CHART_PREFS };
    }
  }

  function saveChartPrefs() {
    try {
      localStorage.setItem(CHART_PREFS_KEY, JSON.stringify(chartPrefs));
    } catch {
      // ignore
    }
    fetch('/api/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chartPrefs })
    }).catch(() => {});
  }

  function syncSettingsModalInputs() {
    $('stg-click-cross').checked = !!chartPrefs.clickToggleCrosshair;
    $('stg-tooltip-mode').value = chartPrefs.tooltipMode || 'normal';
    $('stg-up-color').value = chartPrefs.upColor;
    $('stg-down-color').value = chartPrefs.downColor;
    $('stg-limit-up').checked = !!chartPrefs.limitUpColorOn;
    $('stg-limit-down').checked = !!chartPrefs.limitDownColorOn;
    $('stg-broken-up').checked = !!chartPrefs.brokenUpColorOn;
    $('stg-pried-down').checked = !!chartPrefs.priedDownColorOn;
    $('stg-limit-up-col').value = chartPrefs.limitUpColor;
    $('stg-limit-down-col').value = chartPrefs.limitDownColor;
    $('stg-broken-up-col').value = chartPrefs.brokenUpColor;
    $('stg-pried-down-col').value = chartPrefs.priedDownColor;
    updateSettingsPreview();
  }

  function updateSettingsPreview() {
    const up = $('stg-up-color').value;
    const dn = $('stg-down-color').value;
    $('prev-up-wick').setAttribute('stroke', up);
    $('prev-up-body').setAttribute('fill', up);
    $('prev-dn-wick').setAttribute('stroke', dn);
    $('prev-dn-body').setAttribute('fill', dn);
  }

  function applySettingsFromModal() {
    chartPrefs = {
      clickToggleCrosshair: $('stg-click-cross').checked,
      tooltipMode: $('stg-tooltip-mode').value,
      upColor: $('stg-up-color').value,
      downColor: $('stg-down-color').value,
      limitUpColorOn: $('stg-limit-up').checked,
      limitDownColorOn: $('stg-limit-down').checked,
      brokenUpColorOn: $('stg-broken-up').checked,
      priedDownColorOn: $('stg-pried-down').checked,
      limitUpColor: $('stg-limit-up-col').value,
      limitDownColor: $('stg-limit-down-col').value,
      brokenUpColor: $('stg-broken-up-col').value,
      priedDownColor: $('stg-pried-down-col').value
    };
    saveChartPrefs();
    syncChartOptions();
  }

  function syncChartOptions() {
    if (!chart) return;
    chart.setOptions({
      ma5: $('ma5-check').checked,
      ma10: $('ma10-check').checked,
      ma20: $('ma20-check').checked,
      ma60: $('ma60-check').checked,
      boll: $('boll-check').checked,
      gap: $('gap-check').checked,
      limit: $('limit-check').checked,
      difficulty: state.difficulty,
      ...chartPrefs
    });
  }

  function syncDrawButtons(mode) {
    $('btn-draw-hline').classList.toggle('active', mode === 'hline');
    $('btn-draw-tline').classList.toggle('active', mode === 'tline');
    $('btn-draw-ray').classList.toggle('active', mode === 'ray');
    $('btn-draw-measure').classList.toggle('active', mode === 'measure');
  }

  const DRAW_TYPE_LABELS = {
    hline: '水平线设置',
    tline: '趋势线设置',
    ray: '射线设置',
    measure: '度量目标设置'
  };

  // Remembers manual bar drag position while a drawing stays selected
  const floatBarState = {
    pinnedForId: null,
    dragging: false,
    offsetX: 0,
    offsetY: 0,
    left: 0,
    top: 0
  };

  function closeFloatPopovers() {
    $('dfb-pop-color').classList.add('hidden');
    $('dfb-pop-stroke').classList.add('hidden');
    $('dfb-pop-settings').classList.add('hidden');
  }

  function updateFloatingDrawBar(detail) {
    const bar = $('draw-float-bar');
    if (!detail || !detail.drawing) {
      bar.classList.add('hidden');
      closeFloatPopovers();
      floatBarState.pinnedForId = null;
      return;
    }

    const d = detail.drawing;
    const isNewSel = floatBarState.pinnedForId && floatBarState.pinnedForId !== d.id;
    if (isNewSel) {
      floatBarState.pinnedForId = null;
      closeFloatPopovers();
    }

    // Color square swatch
    $('dfb-color-swatch').style.background = d.color || '#e6b422';
    document.querySelectorAll('#dfb-colors .dfb-color').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.color.toLowerCase() === (d.color || '').toLowerCase());
    });

    // Stroke preview line
    const lw = d.lineWidth || 1.5;
    const sLine = $('dfb-stroke-line');
    sLine.setAttribute('stroke-width', lw <= 1.1 ? '1.3' : lw <= 1.8 ? '2.2' : '3.2');
    sLine.setAttribute('stroke-dasharray', d.dashed ? '4 3' : '');

    document.querySelectorAll('#dfb-pop-stroke [data-width]').forEach(btn => {
      btn.classList.toggle('active', Math.abs(parseFloat(btn.dataset.width) - lw) < 0.25);
    });
    document.querySelectorAll('#dfb-pop-stroke [data-dashed]').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.dashed === '1') === !!d.dashed);
    });

    // Lock icon (closed vs open shackle)
    $('dfb-lock').classList.toggle('active', !!d.locked);
    $('dfb-lock-shackle').setAttribute('d', d.locked ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.6-1.7');

    // Settings inputs
    $('dfb-type').textContent = DRAW_TYPE_LABELS[d.type] || '画线设置';
    if (d.points[0] && document.activeElement !== $('dfb-p1')) {
      $('dfb-p1').value = Number(d.points[0].price).toFixed(3);
    }
    const hasP2 = d.points.length >= 2;
    $('dfb-p2-row').classList.toggle('hidden', !hasP2);
    if (hasP2 && document.activeElement !== $('dfb-p2')) {
      $('dfb-p2').value = Number(d.points[1].price).toFixed(3);
    }

    bar.classList.remove('hidden');

    // Position bar (respect manual drag position if user dragged the grip handle!)
    if (floatBarState.pinnedForId === d.id) return;
    const barW = bar.offsetWidth || 168;
    const barH = bar.offsetHeight || 30;
    const plotW = detail.plotW || 600;
    const plotH = detail.plotH || 300;
    const left = Math.max(8, Math.min(plotW - barW - 8, detail.x - barW / 2));
    let top = detail.y - barH - 10;
    if (top < 8) top = Math.min(plotH - barH - 8, detail.y + 14);
    floatBarState.left = Math.round(left);
    floatBarState.top = Math.round(top);
    bar.style.left = `${floatBarState.left}px`;
    bar.style.top = `${floatBarState.top}px`;
  }

  function applyTheme(theme, persistServer = true) {
    document.documentElement.setAttribute('data-theme', theme);
    $('btn-theme').textContent = theme === 'dark' ? '浅色版' : '经典黑';
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
    if (persistServer) {
      fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme })
      }).catch(() => {});
    }
    if (chart) {
      chart.render();
      if (state.currentBars.length) {
        updateChartInfo(state.currentBars.length - 1, state.currentBars[state.currentBars.length - 1], chart.ind);
      }
    }
    renderStatsUI();
  }

  function toggleFullscreen() {
    const panel = $('chart-panel');
    panel.classList.toggle('is-fullscreen');
    $('btn-fullscreen').classList.toggle('active', panel.classList.contains('is-fullscreen'));
    requestAnimationFrame(() => chart.resize());
  }

  // ---------- Event Binding ----------
  function bindEvents() {
    // Theme switch
    $('btn-theme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    // Start / Next / Settle / Reveal / Next Level / Back to Setup
    $('btn-start').addEventListener('click', startLevel);
    $('btn-next').addEventListener('click', nextBar);
    $('btn-submit').addEventListener('click', executeOrder);
    $('btn-settle').addEventListener('click', settleLevel);
    $('btn-reveal').addEventListener('click', revealStock);
    $('btn-again').addEventListener('click', startLevel);
    $('btn-to-setup').addEventListener('click', resetToSetup);

    // Period tabs
    document.querySelectorAll('.period-tab').forEach(tab => {
      tab.addEventListener('click', () => switchPeriod(tab.dataset.period));
    });

    // Zoom & Draw & Fullscreen
    $('btn-zoom-in').addEventListener('click', () => chart.zoomIn());
    $('btn-zoom-out').addEventListener('click', () => chart.zoomOut());
    $('btn-zoom-reset').addEventListener('click', () => chart.zoomReset());

    $('btn-draw-hline').addEventListener('click', () => {
      const m = chart.setDrawMode('hline');
      syncDrawButtons(m);
      if (m) showToast('水平线：点击主图任意位置放置（支持自动吸附与跨周期同步）', 'info', 2200);
    });
    $('btn-draw-tline').addEventListener('click', () => {
      const m = chart.setDrawMode('tline');
      syncDrawButtons(m);
      if (m) showToast('趋势线：依次点击起点与终点（跨周期同步）', 'info', 2200);
    });
    $('btn-draw-ray').addEventListener('click', () => {
      const m = chart.setDrawMode('ray');
      syncDrawButtons(m);
      if (m) showToast('射线：依次点击起点与方向点，向右无限延伸（跨周期同步）', 'info', 2400);
    });
    $('btn-draw-measure').addEventListener('click', () => {
      const m = chart.setDrawMode('measure');
      syncDrawButtons(m);
      if (m) showToast('度量目标线：点击两点确定基准区间，自动生成 100.00% / 200.00% 目标位', 'info', 2600);
    });
    $('btn-draw-magnet').addEventListener('click', () => {
      const on = chart.setMagnet(!chart.magnetEnabled);
      $('btn-draw-magnet').classList.toggle('active', on);
      showToast(on ? '已开启 K 线高低开收自动吸附' : '已关闭自动吸附（自由定位）', 'info', 1600);
    });
    $('btn-draw-clear').addEventListener('click', () => {
      chart.clearDrawings();
      showToast('已清除全部跨周期画线', 'info', 1600);
    });
    $('btn-chart-settings').addEventListener('click', () => {
      syncSettingsModalInputs();
      $('settings-modal').classList.remove('hidden');
    });
    const closeSettings = () => $('settings-modal').classList.add('hidden');
    $('btn-settings-close').addEventListener('click', closeSettings);
    $('btn-settings-ok').addEventListener('click', () => {
      applySettingsFromModal();
      closeSettings();
    });
    $('settings-modal').addEventListener('click', e => {
      if (e.target === $('settings-modal')) closeSettings();
    });
    $('btn-settings-reset').addEventListener('click', () => {
      chartPrefs = { ...DEFAULT_CHART_PREFS };
      saveChartPrefs();
      syncSettingsModalInputs();
      syncChartOptions();
      showToast('已恢复默认图表与日K变色设置', 'info', 1600);
    });
    ['stg-click-cross', 'stg-tooltip-mode', 'stg-up-color', 'stg-down-color', 'stg-limit-up', 'stg-limit-down', 'stg-broken-up', 'stg-pried-down', 'stg-limit-up-col', 'stg-limit-down-col', 'stg-broken-up-col', 'stg-pried-down-col']
      .forEach(id => $(id).addEventListener('input', () => {
        updateSettingsPreview();
        applySettingsFromModal();
      }));
    $('btn-fullscreen').addEventListener('click', toggleFullscreen);
    window.addEventListener('chart-drawmode-change', e => syncDrawButtons(e.detail));
    window.addEventListener('chart-selection-change', e => updateFloatingDrawBar(e.detail));
    window.addEventListener('chart-drawings-changed', () => scheduleSessionSave());
    window.addEventListener('chart-draw-step', e => {
      const { mode, step } = e.detail || {};
      if (mode === 'measure') {
        if (step === 1) showToast('度量目标线：已选起点 A，请点击波段终点 B', 'info', 2200);
        else if (step === 2) showToast('度量目标线：已选终点 B，请点击起涨/回调点 C 生成目标位', 'info', 2400);
      }
    });

    // Floating drawing toolbar actions & free grip dragging
    const floatBar = $('draw-float-bar');
    floatBar.addEventListener('mousedown', e => e.stopPropagation());

    $('dfb-drag').addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      const wrapRect = $('main-chart-wrap').getBoundingClientRect();
      const barRect = floatBar.getBoundingClientRect();
      floatBarState.dragging = true;
      floatBarState.offsetX = e.clientX - barRect.left;
      floatBarState.offsetY = e.clientY - barRect.top;
      const cur = chart.getSelectedDrawing();
      if (cur) floatBarState.pinnedForId = cur.id;
      floatBarState.wrapRect = wrapRect;
    });

    window.addEventListener('mousemove', e => {
      if (!floatBarState.dragging) return;
      const wrapRect = $('main-chart-wrap').getBoundingClientRect();
      const barW = floatBar.offsetWidth || 168;
      const barH = floatBar.offsetHeight || 30;
      const left = Math.max(4, Math.min(wrapRect.width - barW - 4, e.clientX - wrapRect.left - floatBarState.offsetX));
      const top = Math.max(4, Math.min(wrapRect.height - barH - 4, e.clientY - wrapRect.top - floatBarState.offsetY));
      floatBarState.left = Math.round(left);
      floatBarState.top = Math.round(top);
      floatBar.style.left = `${floatBarState.left}px`;
      floatBar.style.top = `${floatBarState.top}px`;
    });

    window.addEventListener('mouseup', () => {
      floatBarState.dragging = false;
    });

    const togglePopover = popId => {
      const target = $(popId);
      const willOpen = target.classList.contains('hidden');
      closeFloatPopovers();
      if (willOpen) target.classList.remove('hidden');
    };

    $('dfb-color-btn').addEventListener('click', () => togglePopover('dfb-pop-color'));
    $('dfb-stroke-btn').addEventListener('click', () => togglePopover('dfb-pop-stroke'));
    $('dfb-settings-btn').addEventListener('click', () => togglePopover('dfb-pop-settings'));

    document.querySelectorAll('#dfb-colors .dfb-color').forEach(btn => {
      btn.addEventListener('click', () => {
        chart.updateSelectedDrawing({ color: btn.dataset.color });
        closeFloatPopovers();
      });
    });

    document.querySelectorAll('#dfb-pop-stroke [data-width]').forEach(btn => {
      btn.addEventListener('click', () => {
        chart.updateSelectedDrawing({ lineWidth: parseFloat(btn.dataset.width) });
      });
    });

    document.querySelectorAll('#dfb-pop-stroke [data-dashed]').forEach(btn => {
      btn.addEventListener('click', () => {
        chart.updateSelectedDrawing({ dashed: btn.dataset.dashed === '1' });
      });
    });

    $('dfb-p1').addEventListener('change', () => {
      const val = parseFloat($('dfb-p1').value);
      const cur = chart.getSelectedDrawing();
      if (cur && Number.isFinite(val) && val > 0) {
        cur.points[0].price = val;
        chart.render();
      }
    });

    $('dfb-p2').addEventListener('change', () => {
      const val = parseFloat($('dfb-p2').value);
      const cur = chart.getSelectedDrawing();
      if (cur && cur.points.length >= 2 && Number.isFinite(val) && val > 0) {
        cur.points[1].price = val;
        chart.render();
      }
    });

    $('dfb-lock').addEventListener('click', () => {
      closeFloatPopovers();
      const cur = chart.getSelectedDrawing();
      if (!cur) return;
      const locked = !cur.locked;
      chart.updateSelectedDrawing({ locked });
      showToast(locked ? '已锁定画线位置' : '已解锁画线，可拖拽上下移动', 'info', 1500);
    });

    $('dfb-delete').addEventListener('click', () => {
      closeFloatPopovers();
      if (chart.deleteSelectedDrawing()) {
        showToast('已删除选中画线', 'info', 1400);
      }
    });

    // Main overlay checkboxes (no colorblind mode)
    ['ma5-check', 'ma10-check', 'ma20-check', 'ma60-check', 'boll-check', 'gap-check', 'limit-check']
      .forEach(id => $(id).addEventListener('change', syncChartOptions));

    // Dual subchart buttons
    document.querySelectorAll('.sub-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.slot;
        const ind = btn.dataset.ind;
        const group = slot === '1' ? $('grp-sub1') : $('grp-sub2');
        group.querySelectorAll('.sub-btn').forEach(b => b.classList.toggle('active', b === btn));
        chart.setOptions(slot === '1' ? { sub1: ind } : { sub2: ind });
      });
    });

    // Trade controls: Buy / Sell side tabs
    const setSide = side => {
      state.side = side;
      $('tab-buy').classList.toggle('active', side === 'buy');
      $('tab-sell').classList.toggle('active', side === 'sell');
      refreshOrderEstimate();
    };
    $('tab-buy').addEventListener('click', () => setSide('buy'));
    $('tab-sell').addEventListener('click', () => setSide('sell'));

    // Order type radios
    document.querySelectorAll('input[name="order-type"]').forEach(radio => {
      radio.addEventListener('change', () => {
        state.orderType = radio.value;
        $('limit-price-field').classList.toggle('hidden', state.orderType !== 'limit');
        if (state.orderType === 'limit') {
          const latest = getLatestDailyBar();
          if (latest && !$('inp-price').value) $('inp-price').value = latest.close.toFixed(2);
        }
        refreshOrderEstimate();
      });
    });
    $('inp-price').addEventListener('input', refreshOrderEstimate);

    // Position sizing ratios
    document.querySelectorAll('.ratio-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.ratio = parseFloat(btn.dataset.ratio) || 0.5;
        document.querySelectorAll('.ratio-btn').forEach(b => b.classList.toggle('active', b === btn));
        refreshOrderEstimate();
      });
    });

    // Collapsible stats card
    $('stats-toggle').addEventListener('click', () => {
      const body = $('stats-body');
      const hidden = body.classList.toggle('hidden');
      $('stats-arrow').textContent = hidden ? '▸' : '▾';
      if (!hidden) renderStatsUI();
    });

    // Mobile quick bar
    $('m-btn-buy').addEventListener('click', () => {
      setSide('buy');
      executeOrder();
    });
    $('m-btn-sell').addEventListener('click', () => {
      setSide('sell');
      executeOrder();
    });
    $('m-btn-next').addEventListener('click', nextBar);

    // Keyboard shortcuts
    window.addEventListener('keydown', e => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

      if (e.code === 'Space' || e.key === 'ArrowRight') {
        e.preventDefault();
        nextBar();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        chart.zoomIn();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        chart.zoomOut();
      } else if (e.key === '1') {
        switchPeriod('day');
      } else if (e.key === '2') {
        switchPeriod('week');
      } else if (e.key === '3') {
        switchPeriod('month');
      } else if (e.key === '4') {
        switchPeriod('min60');
      } else if (e.key === '5') {
        switchPeriod('min30');
      } else if (e.key === '6') {
        switchPeriod('min15');
      } else if (e.key === '7') {
        switchPeriod('min5');
      } else if (e.key === 'b' || e.key === 'B') {
        setSide('buy');
      } else if (e.key === 's' || e.key === 'S') {
        setSide('sell');
      } else if (e.key === 'Enter') {
        if (state.active && !state.settled && !$('btn-submit').disabled) {
          e.preventDefault();
          executeOrder();
        }
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (chart && chart.getSelectedDrawing()) {
          e.preventDefault();
          chart.deleteSelectedDrawing();
          showToast('已删除选中画线', 'info', 1400);
        }
      } else if (e.key === 'Escape') {
        if ($('chart-panel').classList.contains('is-fullscreen')) {
          toggleFullscreen();
        } else if (chart) {
          chart.deselectDrawing();
        }
      }
    });

    // Responsive resize
    window.addEventListener('resize', () => {
      if (chart) chart.resize();
    });
  }

  // ---------- Hydrate Persistent Profile & Resume Active Session ----------
  async function hydrateFromServer() {
    // 1. Load persistent profile (P&L history + chart settings + theme)
    try {
      const r = await fetch('/api/profile');
      if (r.ok) {
        const prof = await r.json();
        const localStats = loadLocalStats();
        const serverStats = Array.isArray(prof.stats) ? prof.stats : [];
        // Merge by timestamp so nothing from old localStorage is ever lost
        const byTs = new Map();
        for (const s of [...serverStats, ...localStats]) {
          if (s && typeof s.retPct === 'number') byTs.set(s.ts || Math.random(), s);
        }
        const merged = [...byTs.values()].sort((a, b) => (a.ts || 0) - (b.ts || 0)).slice(-500);
        statsCache = merged;
        try { localStorage.setItem(STATS_KEY, JSON.stringify(merged)); } catch {}
        if (merged.length > serverStats.length) {
          fetch('/api/profile', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stats: merged })
          }).catch(() => {});
        }
        if (prof.chartPrefs) {
          chartPrefs = { ...DEFAULT_CHART_PREFS, ...prof.chartPrefs };
          syncChartOptions();
        }
        if (prof.theme) {
          applyTheme(prof.theme, false);
        }
        renderStatsUI();
      }
    } catch {
      renderStatsUI();
    }

    // 2. Seamlessly resume active in-progress round (including holdings, P&L, trades & drawings)
    try {
      const r = await fetch('/api/session/active');
      if (!r.ok) return;
      const data = await r.json();
      if (!data || !data.active || !data.bars || !data.bars.length) return;

      const cs = data.clientState || {};
      state.active = true;
      state.settled = false;
      state.levelId = data.levelId;
      state.market = data.market;
      state.duration = data.duration;
      state.fq = data.fq;
      state.mode = data.mode;
      state.difficulty = data.difficulty;
      state.limitPct = data.limitPct;
      state.startIdx = data.startIdx;
      state.step = data.step || 0;
      state.sub5 = data.sub5 || SUB5_PER_DAY;
      state.clock = data.clock || '15:00';
      state.totalSteps = Math.max(1, data.totalSteps || 120);
      state.period = data.period || 'day';
      state.dailyBars = data.dailyBars || data.bars;
      state.currentBars = data.bars;
      state.revealedDates = null;

      state.initialCash = data.initialCash || 500000;
      state.cash = typeof cs.cash === 'number' ? cs.cash : state.initialCash;
      state.shares = cs.shares || 0;
      state.lockedShares = cs.lockedShares || 0;
      state.lockedOnStep = cs.lockedOnStep ?? -1;
      state.costPrice = cs.costPrice || 0;
      state.totalFee = cs.totalFee || 0;
      state.trades = Array.isArray(cs.trades) ? cs.trades : [];
      state.startRefPrice = cs.startRefPrice || state.dailyBars[state.startIdx]?.close || data.bars[0].close;

      // Sync setup inputs so "下一关" uses the same parameters
      $('sel-market').value = state.market;
      $('inp-cash').value = state.initialCash;
      $('sel-duration').value = state.duration;
      $('sel-fq').value = state.fq;
      $('sel-mode').value = state.mode;
      $('sel-difficulty').value = state.difficulty;

      const mBadge = $('market-badge');
      mBadge.textContent = state.market === 'hk' ? '港股' : 'A股';
      mBadge.className = 'ths-badge ' + (state.market === 'hk' ? 'badge-hk' : 'badge-a');
      $('diff-badge').textContent = `${DIFF_LABELS[state.difficulty]} · ${MODE_LABELS[state.mode]}`;
      $('rule-tag').textContent = state.market === 'hk' ? '港股 T+0 · 无涨跌停' : `A股 T+1 · ${state.limitPct || 10}%涨跌停`;

      $('setup-card').classList.add('hidden');
      $('result-card').classList.add('hidden');
      $('trade-card').classList.remove('hidden');
      $('empty-overlay').classList.add('hidden');

      document.querySelectorAll('.period-tab').forEach(tab => {
        tab.disabled = false;
        tab.classList.toggle('active', tab.dataset.period === state.period);
      });

      const latest = getLatestDailyBar();
      if (latest) $('inp-price').value = latest.close.toFixed(2);

      chart.setData(
        state.currentBars,
        state.limitPct,
        state.period,
        mapTradesToCurrentPeriod(state.currentBars),
        state.shares > 0 ? state.costPrice : null,
        null
      );
      if (Array.isArray(cs.drawings) && cs.drawings.length) {
        chart.importDrawings(cs.drawings);
      }
      refreshAccountUI();
      updatePlayPosUI();
      showToast('已自动恢复上次未结束关卡、持仓盈亏与画线进度', 'ok', 2800);
    } catch {
      // ignore resume error
    }
  }

  // ---------- Bootstrap ----------
  function init() {
    loadChartPrefs();
    chart = new window.KlineChart.ChartEngine($('main-chart'), $('sub-chart'), updateChartInfo);
    const savedTheme = localStorage.getItem(THEME_KEY) || 'dark';
    applyTheme(savedTheme, false);
    syncChartOptions();
    bindEvents();
    renderStatsUI();
    hydrateFromServer();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
