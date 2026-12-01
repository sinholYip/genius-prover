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
  const MARGIN_ANNUAL_RATE = 0.065; // A股主流券商两融年化利率 6.5%（按日 6.5%/360 计提）
  const MARGIN_WARN_RATIO = 150;    // 警戒线 150%
  const MARGIN_CALL_RATIO = 130;    // 追保线 130%
  const MARGIN_LIQ_RATIO = 115;     // 强平线 115%
  const STATS_KEY = 'ths_zhixing_stats_v1';
  const THEME_KEY = 'ths_zhixing_theme_v1';
  const CHART_PREFS_KEY = 'ths_chart_prefs_v1';

  const DEFAULT_MA_LIST = [
    { id: 'ma_1', period: 5, color: '#d8d8d8', enabled: true },
    { id: 'ma_2', period: 10, color: '#d9a726', enabled: true },
    { id: 'ma_3', period: 20, color: '#c458d6', enabled: true },
    { id: 'ma_4', period: 60, color: '#24b562', enabled: false }
  ];
  const MA_COLOR_PALETTE = [
    '#d8d8d8', '#d9a726', '#c458d6', '#24b562',
    '#3ca8dc', '#ff6b6b', '#ff9f43', '#2ec4b6',
    '#a29bfe', '#f368e0'
  ];
  const MA_SUGGEST_PERIODS = [5, 10, 20, 60, 120, 250, 30, 13, 3, 99, 144, 15];
  const MAX_MA_COUNT = 10;

  function cloneDefaultMaList() {
    return DEFAULT_MA_LIST.map(m => ({ ...m }));
  }

  function sanitizeMaList(list) {
    if (!Array.isArray(list)) return cloneDefaultMaList();
    const out = [];
    for (let i = 0; i < Math.min(list.length, MAX_MA_COUNT); i++) {
      const raw = list[i];
      if (!raw || typeof raw !== 'object') continue;
      const p = Math.max(1, Math.min(500, Math.floor(Number(raw.period) || 5)));
      const col = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color.trim())
        ? raw.color.trim()
        : MA_COLOR_PALETTE[i % MA_COLOR_PALETTE.length];
      const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `ma_${i + 1}`;
      out.push({ id, period: p, color: col, enabled: raw.enabled !== false });
    }
    return out;
  }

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
    priedDownColor: '#a8b4f8',
    maList: cloneDefaultMaList()
  };

  function normalizeChartPrefs(raw) {
    const merged = { ...DEFAULT_CHART_PREFS, ...(raw && typeof raw === 'object' ? raw : {}) };
    merged.maList = sanitizeMaList(raw && typeof raw === 'object' ? raw.maList : undefined);
    return merged;
  }

  let chartPrefs = normalizeChartPrefs(null);
  let maIdSeq = 100;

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
    nakedMaOverride: null, // map { [maId]: boolean } used only during 'off' (纯裸K线) rounds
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

    // Account, Position & A-Share Margin Financing (融资融券)
    leverage: 1,
    initialCash: 500000,
    cash: 500000,
    marginDebt: 0,
    accruedInterest: 0,
    totalInterestPaid: 0,
    marginAlertLevel: 'safe', // safe | warn | call | liquidated
    liquidated: false,
    shares: 0,
    lockedShares: 0, // A-share T+1 bought today
    lockedOnStep: -1,
    positionCostBasis: 0, // 当前持仓周期净投入成本（买入累加、部分卖出扣减，实现同花顺摊薄成本）
    costPrice: 0,
    totalFee: 0,
    slippagePct: 0.1,
    totalSlippage: 0,
    startRefPrice: 0,
    initialPosition: null,
    trades: [],

    // Order UI
    side: 'buy',
    orderType: 'market',
    qtyMode: 'ratio', // 'ratio' | 'lots' | 'amount'
    ratio: 0.5
  };

  let toastTimer = null;
  let chart = null;
  let statsCache = [];
  let profileBaseCapital = 500000;
  let profileAccountEquity = 500000;
  let persistTimer = null;
  let isAdvancing = false;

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
        positionCostBasis: state.positionCostBasis,
        costPrice: state.costPrice,
        totalFee: state.totalFee,
        slippagePct: state.slippagePct,
        totalSlippage: state.totalSlippage,
        startRefPrice: state.startRefPrice,
        initialPosition: state.initialPosition,
        trades: state.trades,
        drawings: chart ? chart.exportDrawings() : [],
        marginDebt: state.marginDebt,
        accruedInterest: state.accruedInterest,
        totalInterestPaid: state.totalInterestPaid,
        liquidated: state.liquidated,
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

  function getActiveMaList() {
    const list = Array.isArray(chartPrefs.maList) ? chartPrefs.maList : cloneDefaultMaList();
    return list.map(m => ({
      ...m,
      enabled: state.nakedMaOverride ? !!state.nakedMaOverride[m.id] : !!m.enabled
    }));
  }

  // ---------- Top Strip (Period + MA Legend only; full OHLCV lives in top-right card!) ----------
  function updateChartInfo(barIdx, bar, ind) {
    if (!bar) return;
    const pName = PERIOD_LABELS[state.period] || '日K';
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const maParts = [];
    for (const item of getActiveMaList()) {
      if (!item.enabled) continue;
      const val = ind?.customMa?.[item.period]?.[barIdx];
      if (val != null && Number.isFinite(val)) {
        const col = window.KlineChart.resolveMaColor(item.color, isLight);
        maParts.push(`<span style="color:${col}">MA${item.period}:${window.KlineChart.fmtPrice(val)}</span>`);
      }
    }

    const maHtml = maParts.length ? `<span>均线</span>${maParts.join('')}` : '';
    $('chart-info').innerHTML = `<strong>${pName}</strong>${maHtml}`;
    $('ma-legend').textContent = state.fq === 'hfq' ? '后复权' : '前复权';
  }

  // ---------- Account, Margin Financing & Order UI Refresh ----------
  function getMarginMetrics(price) {
    const mv = state.shares * price;
    const debtTotal = state.marginDebt + state.accruedInterest;
    const totalAssets = state.cash + mv;
    const equity = totalAssets - debtTotal;
    const maxDebt = state.leverage > 1 ? Math.max(0, equity * (state.leverage - 1)) : 0;
    const availBorrow = Math.max(0, maxDebt - state.marginDebt);
    const buyingPower = Math.max(0, state.cash + availBorrow);
    const ratio = debtTotal > 0.01 ? (totalAssets / debtTotal) * 100 : null;
    return { mv, debtTotal, totalAssets, equity, maxDebt, availBorrow, buyingPower, ratio };
  }

  function refreshAccountUI() {
    const latest = getLatestDailyBar();
    const price = latest ? latest.close : 0;

    // When idle on setup screen (between rounds), show real persisted compounded account capital & total P&L!
    if (!state.active) {
      const eq = profileAccountEquity > 0 ? profileAccountEquity : 500000;
      const base = profileBaseCapital > 0 ? profileBaseCapital : 500000;
      const cumPnl = eq - base;
      const cumPct = base > 0 ? (cumPnl / base) * 100 : 0;
      const sign = cumPnl > 0 ? '+' : '';

      $('lbl-total').textContent = '账户总资产';
      $('lbl-cash').textContent = '可用资金';
      $('lbl-pnl').textContent = '累计盈亏';
      $('val-total').textContent = fmtMoney(eq);
      $('val-cash').textContent = fmtMoney(eq);
      $('val-mv').textContent = '0.00';

      const pnlEl = $('val-pnl');
      pnlEl.textContent = `${sign}${fmtMoney(cumPnl)} (${sign}${cumPct.toFixed(2)}%)`;
      pnlEl.className = 'acct-val num ' + (cumPnl > 0.005 ? 'up' : cumPnl < -0.005 ? 'down' : 'flat');
      $('pos-info').textContent = '未持仓（下关将自动延续当前账户资金）';
      $('margin-info').classList.add('hidden');
      $('order-price-tag').textContent = '现价 --';
      refreshOrderEstimate();
      return;
    }

    const m = getMarginMetrics(price);
    const pnl = m.equity - state.initialCash;
    const pnlPct = state.initialCash > 0 ? (pnl / state.initialCash) * 100 : 0;

    $('lbl-total').textContent = state.leverage > 1 ? '自有净资产' : '总资产';
    $('lbl-cash').textContent = state.leverage > 1 ? '可用额度' : '可用资金';
    $('lbl-pnl').textContent = '浮动盈亏';

    $('val-total').textContent = fmtMoney(m.equity);
    $('val-cash').textContent = fmtMoney(state.leverage > 1 ? m.buyingPower : state.cash);
    $('val-mv').textContent = fmtMoney(m.mv);

    const pnlEl = $('val-pnl');
    const sign = pnl > 0 ? '+' : '';
    pnlEl.textContent = `${sign}${fmtMoney(pnl)} (${sign}${pnlPct.toFixed(2)}%)`;
    pnlEl.className = 'acct-val num ' + (pnl > 0.005 ? 'up' : pnl < -0.005 ? 'down' : 'flat');

    if (state.shares > 0) {
      const sellable = getSellableShares();
      const costStr = state.costPrice <= 0
        ? `${window.KlineChart.fmtPrice(state.costPrice)}（已回本）`
        : window.KlineChart.fmtPrice(state.costPrice);
      $('pos-info').textContent =
        `持仓 ${state.shares} 股 · 可卖 ${sellable} 股 · 摊薄成本 ${costStr} · 现价 ${window.KlineChart.fmtPrice(price)}`;
    } else {
      $('pos-info').textContent = '未持仓';
    }

    const marginEl = $('margin-info');
    if (state.leverage > 1) {
      marginEl.classList.remove('hidden');
      const totalInt = state.totalInterestPaid + state.accruedInterest;
      if (m.debtTotal > 0.01) {
        const ratioVal = m.ratio ?? 999;
        let statusText = '安全';
        let cls = 'margin-info num';
        if (state.liquidated || ratioVal <= MARGIN_LIQ_RATIO) {
          statusText = '触发强平';
          cls += ' margin-danger';
        } else if (ratioVal <= MARGIN_CALL_RATIO) {
          statusText = '追保预警';
          cls += ' margin-danger';
        } else if (ratioVal <= MARGIN_WARN_RATIO) {
          statusText = '警戒区';
          cls += ' margin-warn';
        }
        marginEl.className = cls;
        marginEl.textContent =
          `融资负债 ${fmtMoney(state.marginDebt)} · 维保 ${ratioVal.toFixed(1)}%（${statusText}）· 利息 ${fmtMoney(totalInt)}`;
      } else {
        marginEl.className = 'margin-info num';
        marginEl.textContent =
          `${state.leverage}x两融 · 现金 ${fmtMoney(state.cash)} · 可融 ${fmtMoney(m.availBorrow)} · 利率 6.5%`;
      }
    } else {
      marginEl.classList.add('hidden');
    }

    $('order-price-tag').textContent = latest ? `现价 ${window.KlineChart.fmtPrice(price)}` : '现价 --';
    refreshOrderEstimate();
  }

  function getSlippedExecPrice(mktPrice, side, orderType = 'market', limitVal = null) {
    if (!Number.isFinite(mktPrice) || mktPrice <= 0) return 0;
    const slipRate = Math.max(0, Number(state.slippagePct) || 0) / 100;
    if (side === 'buy') {
      const slipped = +(mktPrice * (1 + slipRate)).toFixed(3);
      if (orderType === 'limit' && Number.isFinite(limitVal) && limitVal > 0) {
        return +Math.min(limitVal, slipped).toFixed(3);
      }
      return slipped;
    }
    const slipped = Math.max(0.01, +(mktPrice * (1 - slipRate)).toFixed(3));
    if (orderType === 'limit' && Number.isFinite(limitVal) && limitVal > 0) {
      return +Math.max(limitVal, slipped).toFixed(3);
    }
    return slipped;
  }

  function computeOrderPreview(overrideExecPrice = null) {
    const latest = getLatestDailyBar();
    const mktPrice = latest ? latest.close : 0;
    const limInput = parseFloat($('inp-price').value);
    const execPrice = overrideExecPrice != null
      ? overrideExecPrice
      : getSlippedExecPrice(mktPrice, state.side, state.orderType, Number.isFinite(limInput) ? limInput : null);
    const feeRate = getFeeRate(state.market, state.side);

    if (!latest || execPrice <= 0) {
      return {
        shares: 0, lots: 0, maxLots: 0, maxAmount: 0,
        amount: 0, fee: 0, slippage: 0, borrow: 0, repay: 0,
        execPrice: 0, mktPrice: 0, exceeded: false
      };
    }

    const m = getMarginMetrics(mktPrice);
    const sellable = getSellableShares();
    const unitBuyCost = execPrice * (1 + feeRate);

    let maxLots = 0;
    let maxAmount = 0;
    let shares = 0;
    let borrow = 0;
    let repay = 0;
    let exceeded = false;

    if (state.side === 'buy') {
      const maxBuyShares = Math.max(0, Math.floor(m.buyingPower / unitBuyCost / 100) * 100);
      maxLots = Math.floor(maxBuyShares / 100);
      maxAmount = Math.max(0, m.buyingPower);

      if (state.qtyMode === 'lots') {
        const rawLots = Math.floor(Number($('inp-lots')?.value) || 0);
        if (rawLots > 0) {
          exceeded = rawLots > maxLots;
          shares = Math.min(rawLots, maxLots) * 100;
        }
      } else if (state.qtyMode === 'amount') {
        const rawAmt = Number($('inp-amount')?.value) || 0;
        if (rawAmt > 0) {
          exceeded = rawAmt > m.buyingPower + 0.01;
          const budget = Math.min(rawAmt, m.buyingPower);
          shares = Math.max(0, Math.floor(budget / unitBuyCost / 100) * 100);
        }
      } else {
        const budget = m.buyingPower * state.ratio;
        shares = Math.max(0, Math.floor(budget / unitBuyCost / 100) * 100);
      }

      const totalNeed = shares * unitBuyCost;
      borrow = Math.max(0, totalNeed - state.cash);
    } else {
      maxLots = Math.floor(sellable / 100);
      maxAmount = sellable * execPrice;

      if (state.qtyMode === 'lots') {
        const rawLots = Math.floor(Number($('inp-lots')?.value) || 0);
        if (rawLots > 0) {
          exceeded = rawLots > maxLots;
          shares = rawLots >= maxLots && sellable > maxLots * 100
            ? sellable
            : Math.min(rawLots, maxLots) * 100;
        }
      } else if (state.qtyMode === 'amount') {
        const rawAmt = Number($('inp-amount')?.value) || 0;
        if (rawAmt > 0) {
          exceeded = rawAmt > maxAmount + 0.01;
          if (rawAmt >= maxAmount - 0.01) {
            shares = sellable;
          } else {
            shares = Math.min(sellable, Math.floor(rawAmt / execPrice / 100) * 100);
          }
        }
      } else {
        if (state.ratio >= 0.999) {
          shares = sellable;
        } else {
          shares = Math.floor((sellable * state.ratio) / 100) * 100;
          if (shares === 0 && sellable >= 100) shares = 100;
        }
      }

      const proceeds = shares * execPrice * (1 - feeRate);
      repay = Math.min(proceeds, m.debtTotal);
    }

    const lots = Math.floor(shares / 100);
    const amount = shares * execPrice;
    const fee = amount * feeRate;
    const slippage = Math.abs(execPrice - mktPrice) * shares;
    return { shares, lots, maxLots, maxAmount, amount, fee, slippage, borrow, repay, execPrice, mktPrice, exceeded };
  }

  function renderTradeLog() {
    const countEl = $('trade-log-count');
    const listEl = $('trade-log-list');
    if (!countEl || !listEl) return;

    const total = state.trades.length;
    countEl.textContent = `共 ${total} 笔`;

    if (total === 0) {
      listEl.innerHTML = '<div class="trade-log-empty">暂无成交记录，买入或卖出后将实时显示</div>';
      return;
    }

    const rows = [...state.trades].reverse().map(t => {
      const badgeCls = t.forced ? 'tlog-force' : (t.side === 'buy' ? 'tlog-buy' : 'tlog-sell');
      const badgeTxt = t.forced ? '强平' : (t.side === 'buy' ? '买' : '卖');
      const lots = Math.round((t.shares || 0) / 100);
      const priceStr = window.KlineChart.fmtPrice(t.price);
      let subMeta = '';
      if (typeof t.sharesAfter === 'number') {
        subMeta = t.sharesAfter <= 0
          ? '已清仓'
          : `成本 ${window.KlineChart.fmtPrice(t.costAfter ?? 0)}`;
      } else {
        subMeta = `手费 ${fmtMoney(t.fee || 0)}`;
      }
      return `
        <div class="tlog-row">
          <span class="tlog-badge ${badgeCls}">${badgeTxt}</span>
          <div class="tlog-col-mid">
            <div class="tlog-line1 num"><span class="tlog-price">${priceStr}</span> × <strong>${lots}手</strong></div>
            <div class="tlog-line2 num">第${t.step}日 · ${subMeta}</div>
          </div>
          <div class="tlog-col-right num">
            <div class="tlog-amt">${fmtMoney(t.amount)}</div>
            <div class="tlog-shares">${t.shares}股</div>
          </div>
        </div>
      `;
    });

    listEl.innerHTML = rows.join('');
  }

  function refreshOrderEstimate() {
    const { shares, lots, maxLots, amount, fee, slippage, borrow, repay, execPrice, exceeded } = computeOrderPreview();
    const maxHintEl = $('qty-max-hint');
    if (maxHintEl) {
      maxHintEl.textContent = state.side === 'buy' ? `可买 ${maxLots} 手` : `可卖 ${maxLots} 手`;
    }

    let extra = '';
    if (state.side === 'buy' && borrow > 0.01) {
      extra = `（含融资 ${fmtMoney(borrow)}）`;
    } else if (state.side === 'sell' && repay > 0.01) {
      extra = `（优先还融 ${fmtMoney(repay)}）`;
    }
    const slipNote = state.slippagePct > 0 && execPrice > 0
      ? ` · 滑点价 ${window.KlineChart.fmtPrice(execPrice)} (约 ${fmtMoney(slippage)})`
      : '';
    const capNote = exceeded ? '（已按上限折算）' : '';
    $('est-fee').textContent = `预计 ${lots} 手（${shares} 股）· 金额 ${fmtMoney(amount)}${extra} · 手续费 ${fmtMoney(fee)}${slipNote}${capNote}`;

    // Every timeframe (日/周/月/60/30/15/5分) is synchronized and tradeable immediately on start!
    const canTrade = state.active && !state.settled;
    const atEnd = state.step >= state.totalSteps && state.sub5 >= SUB5_PER_DAY;
    const submitBtn = $('btn-submit');
    submitBtn.disabled = !canTrade;
    submitBtn.textContent = state.side === 'buy' ? '确认买入' : '确认卖出';
    submitBtn.className = 'btn-submit ' + (state.side === 'buy' ? 'btn-buy-exec' : 'btn-sell-exec');

    const NEXT_STEP_HINT = {
      day: '+1日',
      week: '+1日',
      month: '+1日',
      min60: '+4根·1日',
      min30: '+8根·1日',
      min15: '+16根·1日',
      min5: '+48根·1日'
    };
    const nextBtn = $('btn-next');
    nextBtn.disabled = !state.active || state.settled || atEnd || isAdvancing;
    nextBtn.textContent = state.active ? `下一根 ▶ (${NEXT_STEP_HINT[state.period] || '+1日'})` : '下一根 ▶';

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
    const leverage = parseFloat($('sel-leverage').value) || 1;
    const slippagePct = Math.max(0, parseFloat($('sel-slippage')?.value) || 0);
    const prevLevelId = state.levelId;

    try {
      const resp = await fetch('/api/level/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ market, initialCash, duration, fq, mode, difficulty, leverage, slippagePct, prevLevelId })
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
      state.leverage = data.leverage || 1;
      state.slippagePct = Number.isFinite(Number(data.slippagePct)) ? Number(data.slippagePct) : slippagePct;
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
      state.marginDebt = 0;
      state.accruedInterest = 0;
      state.totalInterestPaid = 0;
      state.marginAlertLevel = 'safe';
      state.liquidated = false;
      state.shares = 0;
      state.lockedShares = 0;
      state.lockedOnStep = -1;
      state.positionCostBasis = 0;
      state.costPrice = 0;
      state.totalFee = 0;
      state.totalSlippage = 0;
      state.initialPosition = null;
      state.trades = [];
      state.startRefPrice = data.bars[data.bars.length - 1]?.close || 1;

      // Apply difficulty preset while preserving user's custom MA settings
      if (difficulty === 'full') {
        state.nakedMaOverride = null;
        $('gap-check').checked = true;
        $('limit-check').checked = true;
      } else if (difficulty === 'basic') {
        state.nakedMaOverride = null;
        $('gap-check').checked = false;
        $('limit-check').checked = false;
      } else {
        state.nakedMaOverride = {};
        $('boll-check').checked = false;
        $('gap-check').checked = false;
        $('limit-check').checked = false;
      }
      renderMainMaChecks();
      syncChartOptions();

      // Special mode: sellwave (主升浪全程 — starts fully invested, respecting selected leverage!)
      if (mode === 'sellwave' && state.startRefPrice > 0) {
        const feeRate = getFeeRate(market, 'buy');
        const targetBudget = initialCash * state.leverage;
        const lots = Math.floor(targetBudget / (state.startRefPrice * (1 + feeRate)) / 100) * 100;
        if (lots >= 100) {
          const amt = lots * state.startRefPrice;
          const fee = amt * feeRate;
          const totalCost = amt + fee;
          state.shares = lots;
          state.positionCostBasis = totalCost;
          state.costPrice = totalCost / lots;
          if (totalCost <= state.cash) {
            state.cash -= totalCost;
          } else {
            const borrow = totalCost - state.cash;
            state.cash = 0;
            state.marginDebt += borrow;
          }
          state.totalFee += fee;
          state.initialPosition = { shares: lots, price: state.startRefPrice, fee };
          state.lockedShares = 0;
          state.lockedOnStep = -1;
          const levHint = state.leverage > 1 ? `（${state.leverage}x两融，已融资 ${fmtMoney(state.marginDebt)}）` : '';
          showToast(`已在主升浪启动前满仓${levHint}，全程可买卖`, 'ok', 4200);
        }
      } else if (state.leverage > 1) {
        const thresholdTip = initialCash < 500000 ? '（注：A股实盘两融门槛为50万，模拟仍可体验）' : '';
        showToast(`已开通 ${state.leverage}x A股两融杠杆（警戒150%/追保130%/强平115% · 年化6.5%）${thresholdTip}`, 'info', 3800);
      } else {
        showToast('开局成功！可立即下单或点击「下一根 ▶」/ 空格推进 K 线', 'info', 2600);
      }

      // Top bar badges & cards
      const mBadge = $('market-badge');
      mBadge.textContent = market === 'hk' ? '港股' : 'A股';
      mBadge.className = 'ths-badge ' + (market === 'hk' ? 'badge-hk' : 'badge-a');
      const levTag = state.leverage > 1 ? ` · ${state.leverage}x两融` : '';
      $('diff-badge').textContent = `${DIFF_LABELS[difficulty]} · ${MODE_LABELS[mode]}${levTag}`;
      $('rule-tag').textContent = (market === 'hk' ? '港股 T+0 · 无涨跌停' : `A股 T+1 · ${state.limitPct || 10}%涨跌停`) + levTag;

      $('setup-card').classList.add('hidden');
      $('result-card').classList.add('hidden');
      $('trade-card').classList.remove('hidden');
      $('trade-log-card').classList.remove('hidden');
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
      renderTradeLog();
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
    if (!state.active || state.settled || isAdvancing) return;
    if (state.step >= state.totalSteps && state.sub5 >= SUB5_PER_DAY) {
      await settleLevel();
      return;
    }

    isAdvancing = true;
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

      const prevStep = state.step;
      state.step = snap.step;
      state.sub5 = snap.sub5;
      state.clock = snap.clock || '15:00';
      state.dailyBars = snap.dailyBars;
      state.currentBars = snap.bars;

      // Accrue daily A-share margin financing interest (6.5% / 360 per trading day)
      const dayDelta = Math.max(0, state.step - prevStep);
      if (dayDelta > 0 && state.marginDebt > 0.01) {
        state.accruedInterest += state.marginDebt * (MARGIN_ANNUAL_RATE / 360) * dayDelta;
      }

      // Unlock A-share T+1 shares once we enter a new trading day
      if (state.lockedOnStep < state.step) {
        state.lockedShares = 0;
        state.lockedOnStep = -1;
      }

      const latest = getLatestDailyBar();
      if (latest && state.orderType === 'market') {
        $('inp-price').value = latest.close.toFixed(2);
      }

      // A-share margin risk control check (150% warn / 130% margin call / 115% forced liquidation)
      if (latest && state.leverage > 1 && (state.marginDebt + state.accruedInterest) > 0.01) {
        const m = getMarginMetrics(latest.close);
        if ((m.ratio !== null && m.ratio <= MARGIN_LIQ_RATIO) || m.equity <= 0) {
          // Forced liquidation!
          const feeRate = getFeeRate(state.market, 'sell');
          const liqShares = state.shares;
          if (liqShares > 0) {
            const liqExecPrice = getSlippedExecPrice(latest.close, 'sell', 'market');
            const amt = liqShares * liqExecPrice;
            const fee = amt * feeRate;
            const slipCost = Math.max(0, (latest.close - liqExecPrice) * liqShares);
            let proceeds = amt - fee;
            const payInt = Math.min(proceeds, state.accruedInterest);
            state.accruedInterest -= payInt;
            state.totalInterestPaid += payInt;
            proceeds -= payInt;
            const payDebt = Math.min(proceeds, state.marginDebt);
            state.marginDebt -= payDebt;
            proceeds -= payDebt;
            state.cash = Math.max(0, state.cash + proceeds);
            state.shares = 0;
            state.lockedShares = 0;
            state.positionCostBasis = 0;
            state.costPrice = 0;
            state.totalFee += fee;
            state.totalSlippage += slipCost;
            const afterLiqMetrics = getMarginMetrics(latest.close);
            state.trades.push({
              step: state.step,
              sub5: state.sub5,
              clock: state.clock,
              period: state.period,
              barIdx: state.dailyBars.length - 1,
              side: 'sell',
              orderType: 'forced',
              shares: liqShares,
              price: liqExecPrice,
              amount: amt,
              fee,
              slippage: slipCost,
              costAfter: 0,
              sharesAfter: 0,
              cashAfter: state.cash,
              equityAfter: afterLiqMetrics.equity,
              positionRatioPct: 0,
              forced: true
            });
          }
          state.liquidated = true;
          state.marginAlertLevel = 'liquidated';
          chart.setData(
            state.currentBars,
            state.limitPct,
            state.period,
            mapTradesToCurrentPeriod(state.currentBars),
            null,
            state.period === 'day' ? state.revealedDates : null
          );
          renderTradeLog();
          refreshAccountUI();
          updatePlayPosUI();
          showToast('⚠️ 维持担保比例跌破 115% 平仓线，已触发 A股两融强制平仓！', 'error', 5000);
          await settleLevel();
          return;
        } else if (m.ratio !== null && m.ratio <= MARGIN_CALL_RATIO) {
          if (state.marginAlertLevel !== 'call') {
            state.marginAlertLevel = 'call';
            showToast(`⚠️ 维持担保比例 ${m.ratio.toFixed(1)}% 跌破 130% 追保线！低于 115% 将强制平仓`, 'error', 4200);
          }
        } else if (m.ratio !== null && m.ratio <= MARGIN_WARN_RATIO) {
          if (state.marginAlertLevel === 'safe') {
            state.marginAlertLevel = 'warn';
            showToast(`⚠️ 维持担保比例 ${m.ratio.toFixed(1)}% 低于 150% 警戒线，注意控制杠杆风险`, 'info', 3400);
          }
        } else {
          state.marginAlertLevel = 'safe';
        }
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
    } finally {
      isAdvancing = false;
      refreshOrderEstimate();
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
    const limVal = state.orderType === 'limit' ? parseFloat($('inp-price').value) : null;
    const execPrice = getSlippedExecPrice(mktPrice, state.side, state.orderType, limVal);

    // Compute MA20 relation for objective trend review
    const dailyInd = window.Indicators.computeAll(state.dailyBars, state.limitPct);
    const curBarIdx = state.dailyBars.length - 1;
    const ma20 = dailyInd.ma20[curBarIdx] || execPrice;
    const distMa20Pct = ma20 > 0 ? ((execPrice - ma20) / ma20) * 100 : 0;

    const preview = computeOrderPreview(execPrice);

    if (state.side === 'buy') {
      const shares = preview.shares;
      if (shares < 100) {
        if (state.qtyMode === 'lots') {
          const rawLots = Math.floor(Number($('inp-lots')?.value) || 0);
          if (rawLots < 1) {
            showToast('请输入至少 1 手的买入数量', 'error');
          } else {
            showToast(state.leverage > 1 ? '可用现金与可融额度不足买入 1 手（100股）' : '可用资金不足买入 1 手（100股）', 'error');
          }
        } else if (state.qtyMode === 'amount') {
          const rawAmt = Number($('inp-amount')?.value) || 0;
          const min1Lot = execPrice * 100 * (1 + feeRate);
          if (rawAmt <= 0) {
            showToast('请输入有效的买入金额', 'error');
          } else if (preview.maxLots < 1) {
            showToast(state.leverage > 1 ? '可用现金与可融额度不足买入 1 手（100股）' : '可用资金不足买入 1 手（100股）', 'error');
          } else {
            showToast(`输入金额不足买入 1 手（100股，至少需 ${fmtMoney(min1Lot)} 元）`, 'error');
          }
        } else {
          showToast(state.leverage > 1 ? '可用现金与可融额度不足买入 1 手（100股）' : '可用资金不足买入 1 手（100股）', 'error');
        }
        return;
      }
      const amt = shares * execPrice;
      const fee = amt * feeRate;
      const slipCost = Math.max(0, (execPrice - mktPrice) * shares);
      const totalCost = amt + fee;
      const prevBasis = state.shares > 0 ? state.positionCostBasis : 0;
      const newTotalShares = state.shares + shares;
      const newBasis = prevBasis + totalCost;
      const newCost = newBasis / newTotalShares;

      let borrowed = 0;
      if (totalCost <= state.cash) {
        state.cash -= totalCost;
      } else {
        borrowed = totalCost - state.cash;
        state.cash = 0;
        state.marginDebt += borrowed;
      }
      state.shares = newTotalShares;
      state.positionCostBasis = newBasis;
      state.costPrice = newCost;
      state.totalFee += fee;
      state.totalSlippage += slipCost;

      if (state.market === 'a') {
        state.lockedShares = (state.lockedOnStep === state.step ? state.lockedShares : 0) + shares;
        state.lockedOnStep = state.step;
      }

      const afterBuyMetrics = getMarginMetrics(mktPrice);
      state.trades.push({
        step: state.step,
        sub5: state.sub5,
        clock: state.clock,
        period: state.period,
        barIdx: curBarIdx,
        side: 'buy',
        orderType: state.orderType,
        shares,
        price: execPrice,
        amount: amt,
        fee,
        slippage: slipCost,
        borrowed,
        costAfter: state.costPrice,
        sharesAfter: state.shares,
        cashAfter: state.cash,
        equityAfter: afterBuyMetrics.equity,
        positionRatioPct: afterBuyMetrics.equity > 0 ? +((afterBuyMetrics.mv / afterBuyMetrics.equity) * 100).toFixed(1) : 0,
        ma20,
        distMa20Pct
      });

      const borrowTip = borrowed > 0.01 ? `（含融资 ${fmtMoney(borrowed)}）` : '';
      showToast(`买入成交：${Math.round(shares / 100)} 手（${shares} 股）@ ${window.KlineChart.fmtPrice(execPrice)}${borrowTip} · 摊薄成本 ${window.KlineChart.fmtPrice(state.costPrice)}`, 'ok');
    } else {
      const sellable = getSellableShares();
      if (sellable <= 0) {
        const msg = state.shares > 0 && state.market === 'a'
          ? 'A股 T+1 限制：当日买入股份次日方可卖出'
          : '当前无可用持仓可卖';
        showToast(msg, 'error');
        return;
      }

      let shares = preview.shares;
      if (shares > sellable) shares = sellable;
      if (shares < 100 && shares < sellable) {
        if (state.qtyMode === 'lots') {
          showToast('请输入至少 1 手的卖出数量', 'error');
        } else if (state.qtyMode === 'amount') {
          showToast(`输入金额不足卖出 1 手（100股，1手约 ${fmtMoney(execPrice * 100)} 元）`, 'error');
        } else {
          showToast('可卖数量不足 1 手', 'error');
        }
        return;
      }

      const amt = shares * execPrice;
      const fee = amt * feeRate;
      const slipCost = Math.max(0, (mktPrice - execPrice) * shares);
      const netProceeds = amt - fee;
      let proceeds = netProceeds;

      // A-share 卖券还款: repay accrued interest first, then margin debt, remainder to cash
      let repaid = 0;
      if (state.accruedInterest > 0.001) {
        const payInt = Math.min(proceeds, state.accruedInterest);
        state.accruedInterest -= payInt;
        state.totalInterestPaid += payInt;
        proceeds -= payInt;
        repaid += payInt;
      }
      if (state.marginDebt > 0.001 && proceeds > 0) {
        const payDebt = Math.min(proceeds, state.marginDebt);
        state.marginDebt -= payDebt;
        proceeds -= payDebt;
        repaid += payDebt;
      }

      state.cash += proceeds;
      state.shares -= shares;
      state.totalFee += fee;
      state.totalSlippage += slipCost;

      // 同花顺摊薄持仓成本：卖出净回款扣减持仓总成本，盈利减仓降低成本线（甚至负成本），亏损减仓抬高成本线
      if (state.shares <= 0) {
        state.shares = 0;
        state.positionCostBasis = 0;
        state.costPrice = 0;
      } else {
        state.positionCostBasis -= netProceeds;
        state.costPrice = state.positionCostBasis / state.shares;
      }

      const afterSellMetrics = getMarginMetrics(mktPrice);
      state.trades.push({
        step: state.step,
        sub5: state.sub5,
        clock: state.clock,
        period: state.period,
        barIdx: curBarIdx,
        side: 'sell',
        orderType: state.orderType,
        shares,
        price: execPrice,
        amount: amt,
        fee,
        slippage: slipCost,
        repaid,
        costAfter: state.shares > 0 ? state.costPrice : 0,
        sharesAfter: state.shares,
        cashAfter: state.cash,
        equityAfter: afterSellMetrics.equity,
        positionRatioPct: afterSellMetrics.equity > 0 ? +((afterSellMetrics.mv / afterSellMetrics.equity) * 100).toFixed(1) : 0,
        ma20,
        distMa20Pct
      });

      const repayTip = repaid > 0.01 ? `（已还融 ${fmtMoney(repaid)}）` : '';
      const costTip = state.shares > 0 ? ` · 新成本 ${window.KlineChart.fmtPrice(state.costPrice)}` : ' · 已清仓';
      showToast(`卖出成交：${Math.round(shares / 100)} 手（${shares} 股）@ ${window.KlineChart.fmtPrice(execPrice)}${repayTip}${costTip}`, 'ok');
    }

    chart.setData(
      state.currentBars,
      state.limitPct,
      state.period,
      mapTradesToCurrentPeriod(state.currentBars),
      state.shares > 0 ? state.costPrice : null,
      state.period === 'day' ? state.revealedDates : null
    );
    renderTradeLog();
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
      const endMetrics = getMarginMetrics(endPrice);
      const finalTotal = endMetrics.equity;
      const pnl = finalTotal - state.initialCash;
      const retPct = state.initialCash > 0 ? (pnl / state.initialCash) * 100 : 0;
      const holdRetPct = state.startRefPrice > 0 ? ((endPrice - state.startRefPrice) / state.startRefPrice) * 100 : 0;
      const totalInterest = state.totalInterestPaid + state.accruedInterest;

      const pnlCls = pnl > 0.005 ? 'up' : pnl < -0.005 ? 'down' : 'flat';
      const sign = pnl > 0 ? '+' : '';

      // 1. Financial summary (includes leverage & margin interest when enabled)
      const marginCells = state.leverage > 1
        ? `
          <div class="res-cell"><div class="res-k">两融杠杆</div><div class="res-v num">${state.leverage}x${state.liquidated ? '（已强平）' : ''}</div></div>
          <div class="res-cell"><div class="res-k">累计融资利息</div><div class="res-v num">${fmtMoney(totalInterest)}</div></div>
        `
        : '';
      const slipCell = state.slippagePct > 0
        ? `<div class="res-cell span-2"><div class="res-k">实盘滑点成本（单边 ${state.slippagePct}%）</div><div class="res-v num">${fmtMoney(state.totalSlippage)}</div></div>`
        : '';
      $('result-body').innerHTML = `
        <div class="res-cell"><div class="res-k">起始资金</div><div class="res-v num">${fmtMoney(state.initialCash)}</div></div>
        <div class="res-cell"><div class="res-k">${state.leverage > 1 ? '最终自有净资产' : '最终总资产'}</div><div class="res-v num">${fmtMoney(finalTotal)}</div></div>
        <div class="res-cell"><div class="res-k">剩余持仓</div><div class="res-v num">${state.shares} 股</div></div>
        <div class="res-cell"><div class="res-k">累计手续费</div><div class="res-v num">${fmtMoney(state.totalFee)}</div></div>
        ${marginCells}
        ${slipCell}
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

      // 3b. Quant Clone Head-to-Head PK (zero blind-test spoiler)
      const qpkEl = $('review-quant-pk');
      if (qpkEl) {
        const qc = data.quantClone;
        if (qc && typeof qc.retPct === 'number') {
          const cSign = qc.retPct >= 0 ? '+' : '';
          const userBeatClone = retPct >= qc.retPct;
          const tradeLines = Array.isArray(qc.trades) && qc.trades.length
            ? qc.trades.map(t => {
              const sTxt = t.side === 'buy' ? '买' : '卖';
              const rTxt = t.realizedPnlPct !== null && t.realizedPnlPct !== undefined
                ? ` [${t.realizedPnlPct >= 0 ? '+' : ''}${Number(t.realizedPnlPct).toFixed(1)}%]`
                : '';
              return `第${(t.step || 0) + 1}日 ${sTxt}@${window.KlineChart.fmtPrice(t.price)} (${escHtml(t.reason || '')}${rTxt})`;
            }).join(' · ')
            : (qc.skippedLowLiq
              ? `本关标的 20 日均成交额不足 ${qc.minAvgAmtYi || 2} 亿元，量化克隆自动空仓避开低流动性小盘股。`
              : '本关未触发多头回踩买点，量化克隆全程空仓观望。');
          qpkEl.innerHTML = `
            <div class="rpk-head">
              <span>量化克隆同台 PK（你的DNA + 风控）</span>
              <button type="button" class="archive-inline-btn" id="btn-rpk-open-lab">打开实验室</button>
            </div>
            <div class="rpk-grid num">
              <div class="rpk-cell">
                <div class="rpk-k">你的手工</div>
                <div class="rpk-v ${retPct >= 0 ? 'up' : 'down'}">${uSign}${retPct.toFixed(2)}%</div>
              </div>
              <div class="rpk-cell">
                <div class="rpk-k">量化克隆 (${qc.buyCount}买/${qc.sellCount}卖)</div>
                <div class="rpk-v ${qc.retPct >= 0 ? 'up' : 'down'}">${cSign}${qc.retPct.toFixed(2)}%</div>
              </div>
              <div class="rpk-cell">
                <div class="rpk-k">克隆最大回撤</div>
                <div class="rpk-v">-${Number(qc.maxDrawdownPct || 0).toFixed(2)}%</div>
              </div>
            </div>
            <div style="margin-bottom:4px;font-weight:600;color:${userBeatClone ? '#00d2ff' : '#ffd000'}">
              ${userBeatClone ? '🏆 本关你的手工执行跑赢了量化克隆！' : `🤖 量化克隆本关领先 ${(qc.retPct - retPct).toFixed(2)}%，可对照下方买卖节奏复盘`}
            </div>
            <div class="rpk-trades num">${tradeLines}</div>
          `;
          qpkEl.classList.remove('hidden');
          $('btn-rpk-open-lab')?.addEventListener('click', () => openQuantModal('pk'));
        } else {
          qpkEl.classList.add('hidden');
        }
      }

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

      if (state.liquidated) {
        bullets.unshift('🚨 本关因维持担保比例跌破 115% 平仓线触发 A股两融强制平仓——高杠杆下必须前置止损，绝不可死扛跌破 130% 追保线。');
      } else if (state.leverage > 1 && totalInterest > 0) {
        bullets.push(`本关启用 ${state.leverage}x 两融杠杆，累计融资利息 ${fmtMoney(totalInterest)}，注意持仓周期与资金成本匹配。`);
      }

      $('review-comment').innerHTML = `<ul>${bullets.map(x => `<li>${x}</li>`).join('')}</ul>`;

      // Show result card & render review mini-chart
      $('trade-card').classList.add('hidden');
      $('trade-log-card').classList.add('hidden');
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

      // Update persistent compounded account equity so next round / new tab starts from real ending balance!
      profileAccountEquity = Math.max(10000, +finalTotal.toFixed(2));
      $('inp-cash').value = Math.round(profileAccountEquity);

      // Persist stats to both localStorage and backend data/profile.json
      const settledAt = Date.now();
      recordRoundStats({
        retPct,
        pnl: +pnl.toFixed(2),
        initialCash: state.initialCash,
        finalTotal: profileAccountEquity,
        trades: state.trades.length,
        buys: buys.length,
        violations: violationBuys,
        market: state.market,
        mode: state.mode,
        ts: settledAt
      });

      // Persist full trade-by-trade delivery order archive to local data/delivery-orders.jsonl
      archiveDeliveryOrder({
        levelId: state.levelId,
        step: state.step,
        sub5: state.sub5,
        clock: state.clock,
        market: state.market,
        mode: state.mode,
        duration: state.duration,
        fq: state.fq,
        difficulty: state.difficulty,
        leverage: state.leverage,
        limitPct: state.limitPct,
        shape: data.shape,
        settledAt,
        initialPosition: state.initialPosition,
        summary: {
          initialCash: state.initialCash,
          finalTotal: profileAccountEquity,
          cashEnd: state.cash,
          sharesEnd: state.shares,
          costPriceEnd: state.shares > 0 ? state.costPrice : 0,
          pnl: +pnl.toFixed(2),
          retPct,
          holdRetPct,
          startRefPrice: state.startRefPrice,
          endPrice,
          totalFee: +state.totalFee.toFixed(2),
          totalSlippage: +state.totalSlippage.toFixed(2),
          slippagePct: state.slippagePct,
          totalInterest: +totalInterest.toFixed(2),
          liquidated: state.liquidated
        },
        trades: state.trades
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
    state.nakedMaOverride = null;
    renderMainMaChecks();
    state.dailyBars = [];
    state.currentBars = [];
    state.revealedDates = null;
    state.shares = 0;
    state.lockedShares = 0;
    state.marginDebt = 0;
    state.accruedInterest = 0;
    state.totalInterestPaid = 0;
    state.liquidated = false;
    state.marginAlertLevel = 'safe';
    state.positionCostBasis = 0;
    state.costPrice = 0;
    state.totalSlippage = 0;
    state.initialPosition = null;
    state.trades = [];
    $('result-card').classList.add('hidden');
    $('trade-card').classList.add('hidden');
    $('trade-log-card').classList.add('hidden');
    $('setup-card').classList.remove('hidden');
    $('empty-overlay').classList.remove('hidden');
    renderTradeLog();
    $('market-badge').textContent = '未开局';
    $('market-badge').className = 'ths-badge badge-neutral';
    $('diff-badge').textContent = '未选关';
    $('chart-info').textContent = '请在右侧「开局设置」中点击「开始本关」进入盲测训练';
    $('ma-legend').textContent = '';
    document.querySelectorAll('.period-tab').forEach(tab => (tab.disabled = true));
    $('inp-cash').value = Math.round(profileAccountEquity > 0 ? profileAccountEquity : 500000);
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

  // ---------- Local Trade-by-Trade Delivery Order Archive ----------
  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function updateArchiveCountUI(total) {
    const n = Math.max(0, Number(total) || 0);
    const badge = $('archive-count-badge');
    if (badge) badge.textContent = `${n} 关`;
    const modalTag = $('archive-modal-count');
    if (modalTag) modalTag.textContent = `共 ${n} 关`;
  }

  async function refreshArchiveCount() {
    try {
      const r = await fetch('/api/delivery-orders?limit=1');
      if (!r.ok) return;
      const data = await r.json();
      if (data && typeof data.total === 'number') {
        updateArchiveCountUI(data.total);
      }
    } catch {
      // ignore
    }
  }

  async function archiveDeliveryOrder(payload) {
    const tipEl = $('archive-saved-tip');
    if (tipEl) tipEl.textContent = '正在归档本关逐笔交割单...';
    try {
      const r = await fetch('/api/delivery-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const res = await r.json();
      if (r.ok && res && res.ok) {
        updateArchiveCountUI(res.total);
        if (tipEl) {
          tipEl.textContent = `✓ 本关逐笔交割单已自动归档（累计 ${res.total} 关）`;
        }
      } else if (tipEl) {
        tipEl.textContent = '交割单归档失败，可稍后重试';
      }
    } catch {
      if (tipEl) tipEl.textContent = '交割单归档失败（离线）';
    }
  }

  function downloadDeliveryOrders(format = 'csv') {
    const fmt = format === 'json' ? 'json' : 'csv';
    const a = document.createElement('a');
    a.href = `/api/delivery-orders/export?format=${fmt}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`正在导出本地交割单（${fmt.toUpperCase()}）...`, 'info', 2000);
  }

  function renderArchiveModal(data) {
    const total = data?.total || 0;
    const stats = data?.stats || {};
    const records = Array.isArray(data?.records) ? data.records : [];
    updateArchiveCountUI(total);

    const summaryEl = $('archive-summary-bar');
    if (summaryEl) {
      const netCls = (stats.netPnl || 0) > 0 ? 'up' : (stats.netPnl || 0) < 0 ? 'down' : 'flat';
      const netSign = (stats.netPnl || 0) > 0 ? '+' : '';
      const alphaCls = (stats.avgAlphaPct || 0) > 0 ? 'up' : (stats.avgAlphaPct || 0) < 0 ? 'down' : 'flat';
      const alphaSign = (stats.avgAlphaPct || 0) > 0 ? '+' : '';
      summaryEl.innerHTML = `
        <div class="arc-stat"><div class="arc-stat-k">归档关数</div><div class="arc-stat-v num">${total} 关（实战 ${stats.activeRounds || 0}）</div></div>
        <div class="arc-stat"><div class="arc-stat-k">总成交笔数</div><div class="arc-stat-v num">${stats.totalTrades || 0} 笔（${stats.totalBuys || 0}买/${stats.totalSells || 0}卖）</div></div>
        <div class="arc-stat"><div class="arc-stat-k">实战胜率</div><div class="arc-stat-v num">${(stats.winRatePct || 0).toFixed(1)}%</div></div>
        <div class="arc-stat"><div class="arc-stat-k">累计盈亏</div><div class="arc-stat-v num ${netCls}">${netSign}${fmtMoney(stats.netPnl || 0)}</div></div>
        <div class="arc-stat"><div class="arc-stat-k">顺势买点率</div><div class="arc-stat-v num">${(stats.rightSideBuyRatePct ?? 100).toFixed(1)}%</div></div>
        <div class="arc-stat"><div class="arc-stat-k">场均超额 Alpha</div><div class="arc-stat-v num ${alphaCls}">${alphaSign}${(stats.avgAlphaPct || 0).toFixed(2)}%</div></div>
      `;
    }

    const listEl = $('archive-list');
    if (!listEl) return;
    if (!records.length) {
      listEl.innerHTML = '<div class="archive-empty">暂无归档交割单，结算任意一关后将自动保存逐笔成交明细至本地 data/delivery-orders.jsonl。</div>';
      return;
    }

    listEl.innerHTML = records.map((r, idx) => {
      const s = r.summary || {};
      const pr = r.periodRange || {};
      const st = r.stock || {};
      const retPct = Number(s.retPct) || 0;
      const holdRetPct = Number(s.holdRetPct) || 0;
      const alphaPct = Number(s.alphaPct) || 0;
      const pnl = Number(s.pnl) || 0;
      const retCls = retPct > 0.0001 ? 'up' : retPct < -0.0001 ? 'down' : 'flat';
      const alphaCls = alphaPct > 0.0001 ? 'up' : alphaPct < -0.0001 ? 'down' : 'flat';
      const retSign = retPct > 0 ? '+' : '';
      const pnlSign = pnl > 0 ? '+' : '';
      const alphaSign = alphaPct > 0 ? '+' : '';
      const holdSign = holdRetPct > 0 ? '+' : '';
      const stockLabel = st.code ? `${st.name || ''} (${st.code})` : '未知标的';
      const dateSpan = pr.startDate && pr.endDate ? `${pr.startDate} ~ ${pr.endDate}` : '';
      const mktLabel = r.market === 'hk' ? '港股' : 'A股';
      const modeLabel = MODE_LABELS[r.mode] || r.mode || '';
      const levLabel = (r.leverage || 1) > 1 ? ` · ${r.leverage}x两融` : '';
      const trades = Array.isArray(r.trades) ? r.trades : [];
      const expanded = idx === 0;

      let tableHtml = '<div class="archive-empty" style="padding:12px;">本关全程空仓观望，无逐笔成交。</div>';
      if (trades.length > 0) {
        const rowsHtml = trades.map(t => {
          const sideCls = t.forced ? 'arc-side-force' : (t.side === 'buy' ? 'arc-side-buy' : 'arc-side-sell');
          const sideTxt = t.forced ? '强平' : (t.side === 'buy' ? '买入' : '卖出');
          const periodTxt = PERIOD_LABELS[t.period] || t.period || '日K';
          const priceTxt = window.KlineChart.fmtPrice(t.price);
          const posTxt = t.positionRatioPct !== null && t.positionRatioPct !== undefined ? `${Number(t.positionRatioPct).toFixed(1)}%` : '--';
          const costTxt = t.costAfter > 0 ? window.KlineChart.fmtPrice(t.costAfter) : '--';
          let maTxt = '--';
          if (t.distMa20Pct !== null && t.distMa20Pct !== undefined) {
            const d = Number(t.distMa20Pct);
            const dSign = d >= 0 ? '+' : '';
            if (t.side === 'buy') {
              const tagCls = t.trendTag === 'left' ? 'arc-tag-left' : 'arc-tag-right';
              const tagTxt = t.trendTag === 'left' ? '左侧' : '右侧';
              maTxt = `<span class="${tagCls}">${dSign}${d.toFixed(1)}% ${tagTxt}</span>`;
            } else {
              maTxt = `${dSign}${d.toFixed(1)}%`;
            }
          }
          let rPnlTxt = '--';
          if (t.side === 'sell' && t.realizedPnl !== null && t.realizedPnl !== undefined) {
            const rp = Number(t.realizedPnl);
            const rpPct = Number(t.realizedPnlPct) || 0;
            const rpCls = rp > 0 ? 'up' : rp < 0 ? 'down' : 'flat';
            const rpSign = rp > 0 ? '+' : '';
            const holdDaysTxt = t.holdingDays !== null && t.holdingDays !== undefined ? `/${t.holdingDays}日` : '';
            rPnlTxt = `<span class="${rpCls}">${rpSign}${fmtMoney(rp)} (${rpSign}${rpPct.toFixed(1)}%${holdDaysTxt})</span>`;
          }
          return `
            <tr>
              <td class="num">${t.seq || ''}</td>
              <td class="num">${escHtml(t.date || `第${(t.step || 0) + 1}日`)} ${escHtml(t.clock || '')}</td>
              <td>${escHtml(periodTxt)}</td>
              <td class="${sideCls}">${sideTxt}</td>
              <td class="num">${priceTxt}</td>
              <td class="num">${t.lots || Math.round((t.shares || 0) / 100)}手 (${t.shares || 0})</td>
              <td class="num">${fmtMoney(t.amount || 0)}</td>
              <td class="num">${fmtMoney(t.fee || 0)}</td>
              <td class="num">${posTxt}</td>
              <td class="num">${costTxt}</td>
              <td class="num">${maTxt}</td>
              <td class="num">${rPnlTxt}</td>
            </tr>
          `;
        }).join('');

        tableHtml = `
          <div class="arc-table-wrap">
            <table class="archive-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>成交日期/时刻</th>
                  <th>周期</th>
                  <th>方向</th>
                  <th>成交价</th>
                  <th>手数(股)</th>
                  <th>成交额</th>
                  <th>手续费</th>
                  <th>仓位</th>
                  <th>摊薄成本</th>
                  <th>MA20偏离</th>
                  <th>实现盈亏/持股</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        `;
      }

      return `
        <div class="archive-round">
          <div class="archive-round-head" data-arc-toggle="${idx}">
            <div class="arc-head-main">
              <span class="arc-stock">${escHtml(stockLabel)}</span>
              <span class="arc-meta num">${escHtml(r.settledTime || '')}</span>
              <span class="arc-meta">${escHtml(mktLabel)} · ${escHtml(modeLabel)}${escHtml(levLabel)}</span>
              ${dateSpan ? `<span class="arc-meta num">${escHtml(dateSpan)}</span>` : ''}
              ${r.shape ? `<span class="arc-shape-tag">${escHtml(r.shape)}</span>` : ''}
            </div>
            <div class="arc-head-right num">
              <span class="${retCls}">${retSign}${retPct.toFixed(2)}% (${pnlSign}${fmtMoney(pnl)})</span>
              <span class="arc-meta">${s.buyCount || 0}买/${s.sellCount || 0}卖</span>
              <span class="arc-chevron">${expanded ? '▾' : '▸'}</span>
            </div>
          </div>
          <div class="archive-round-detail ${expanded ? '' : 'hidden'}" data-arc-detail="${idx}">
            <div class="arc-round-metrics num">
              <span>起止资金：${fmtMoney(s.initialCash || 0)} → ${fmtMoney(s.finalTotal || 0)}</span>
              <span>躺平基准：${holdSign}${holdRetPct.toFixed(2)}%</span>
              <span class="${alphaCls}">超额 Alpha：${alphaSign}${alphaPct.toFixed(2)}%</span>
              <span>手续费：${fmtMoney(s.totalFee || 0)}${(s.totalInterest || 0) > 0 ? ` · 利息：${fmtMoney(s.totalInterest)}` : ''}</span>
              <span>左侧买点：${s.violationBuys || 0}/${s.buyCount || 0}</span>
              ${s.sharesEnd > 0 ? `<span>结算余仓：${s.sharesEnd} 股</span>` : ''}
              ${s.liquidated ? '<span style="color:#ff9800;font-weight:700;">已触发两融强平</span>' : ''}
            </div>
            ${tableHtml}
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-arc-toggle]').forEach(head => {
      head.addEventListener('click', () => {
        const idx = head.getAttribute('data-arc-toggle');
        const detail = listEl.querySelector(`[data-arc-detail="${idx}"]`);
        const chev = head.querySelector('.arc-chevron');
        if (!detail) return;
        const hidden = detail.classList.toggle('hidden');
        if (chev) chev.textContent = hidden ? '▸' : '▾';
      });
    });
  }

  async function openArchiveModal() {
    const modal = $('archive-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    const listEl = $('archive-list');
    if (listEl) {
      listEl.innerHTML = '<div class="archive-empty">正在读取本地交割单归档...</div>';
    }
    try {
      const r = await fetch('/api/delivery-orders?limit=200');
      if (!r.ok) throw new Error('读取失败');
      const data = await r.json();
      renderArchiveModal(data);
    } catch (err) {
      if (listEl) {
        listEl.innerHTML = `<div class="archive-empty">读取本地归档失败：${escHtml(err.message)}</div>`;
      }
    }
  }

  // ---------- Personal Quant Lab (Backtest / Daily Scanner / DNA & PK) ----------
  let activeQuantTab = 'backtest';
  let lastQuantCurves = null;
  let quantConfigLoaded = false;

  function applyQuantConfigToUI(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    if ($('qp-lookback') && cfg.lookback) $('qp-lookback').value = cfg.lookback;
    if ($('qp-min-amt') && cfg.minAvgAmtYi !== undefined) $('qp-min-amt').value = String(cfg.minAvgAmtYi);
    if ($('qp-max-hold') && cfg.maxHoldings !== undefined) $('qp-max-hold').value = String(cfg.maxHoldings);
    if ($('qp-init-pos') && cfg.initPosPct !== undefined) $('qp-init-pos').value = String(cfg.initPosPct);
    if ($('qp-add-pos') && cfg.addPosPct !== undefined) $('qp-add-pos').value = String(cfg.addPosPct);
    if ($('qp-stop-loss') && cfg.stopLossPct !== undefined) $('qp-stop-loss').value = String(cfg.stopLossPct);
    if ($('qp-ma20-break') && cfg.ma20BreakPct !== undefined) $('qp-ma20-break').value = String(cfg.ma20BreakPct);
    if ($('qp-trail-act') && cfg.trailActivatePct !== undefined) $('qp-trail-act').value = String(cfg.trailActivatePct);
    if ($('qp-breadth') && cfg.minBreadthPct !== undefined) $('qp-breadth').value = String(cfg.minBreadthPct);
    if ($('qp-slippage') && cfg.slippagePct !== undefined) $('qp-slippage').value = String(cfg.slippagePct);
    if ($('qp-ma60') && cfg.requireMa60 !== undefined) $('qp-ma60').checked = Boolean(cfg.requireMa60);
  }

  async function ensureQuantConfigLoaded() {
    if (quantConfigLoaded) return;
    quantConfigLoaded = true;
    try {
      const r = await fetch('/api/quant/config');
      if (r.ok) {
        const cfg = await r.json();
        applyQuantConfigToUI(cfg);
      }
    } catch {
      // ignore
    }
  }

  async function saveQuantConfigLocal() {
    try {
      const params = getQuantParamsFromUI();
      const r = await fetch('/api/quant/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      if (!r.ok) throw new Error('保存失败');
      showToast('已保存策略参数至本地 data/quant-strategy.json', 'ok', 2400);
    } catch (err) {
      showToast('保存本地策略失败：' + err.message, 'error', 2600);
    }
  }

  function getQuantParamsFromUI() {
    return {
      lookback: $('qp-lookback')?.value || '2y',
      minAvgAmtYi: Math.max(0, Number($('qp-min-amt')?.value ?? 2) || 0),
      maxHoldings: Number($('qp-max-hold')?.value) || 5,
      initPosPct: Number($('qp-init-pos')?.value) || 10,
      addPosPct: Number($('qp-add-pos')?.value) ?? 10,
      stopLossPct: Number($('qp-stop-loss')?.value) || 10,
      ma20BreakPct: Number($('qp-ma20-break')?.value) ?? 6,
      trailActivatePct: Number($('qp-trail-act')?.value) || 20,
      minBreadthPct: Number($('qp-breadth')?.value) || 0,
      slippagePct: Math.max(0, Number($('qp-slippage')?.value) || 0),
      requireMa60: $('qp-ma60') ? $('qp-ma60').checked : true
    };
  }

  function drawQuantCurves(canvas, curves) {
    if (!canvas || !curves || !Array.isArray(curves.dates) || !curves.dates.length) return;
    lastQuantCurves = curves;
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || 880));
    const h = Math.max(160, Math.round(rect.height || 200));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const bg = isLight ? '#ffffff' : '#0f1115';
    const gridCol = isLight ? '#e6e8ec' : '#22262f';
    const textCol = isLight ? '#555c68' : '#8c94a3';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const seriesList = [
      { data: curves.benchmark || [], color: '#9aa0a6', width: 1.3, dash: [3, 3] },
      { data: curves.baseline || [], color: '#00d2ff', width: 1.5, dash: [6, 4] },
      { data: curves.enhanced || [], color: '#ff5252', width: 2.1, dash: [] }
    ];

    let minV = 0;
    let maxV = 0;
    for (const s of seriesList) {
      for (const v of s.data) {
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
    const padSpan = Math.max(5, (maxV - minV) * 0.12);
    minV -= padSpan;
    maxV += padSpan;

    const padL = 48;
    const padR = 54;
    const padT = 14;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const n = curves.dates.length;

    const toX = idx => padL + (n > 1 ? (idx / (n - 1)) * plotW : 0);
    const toY = val => padT + ((maxV - val) / (maxV - minV || 1)) * plotH;

    // Horizontal grid
    ctx.font = '10.5px Consolas, monospace';
    ctx.fillStyle = textCol;
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const val = minV + ((maxV - minV) * g) / 4;
      const y = Math.round(toY(val)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${val >= 0 ? '+' : ''}${val.toFixed(0)}%`, padL - 6, y + 3.5);
    }

    // Zero baseline
    const zeroY = Math.round(toY(0)) + 0.5;
    ctx.strokeStyle = isLight ? '#c0c6d0' : '#3a404d';
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(w - padR, zeroY);
    ctx.stroke();

    // X-axis date ticks
    ctx.fillStyle = textCol;
    ctx.textAlign = 'center';
    const tickCount = Math.min(5, n);
    for (let t = 0; t < tickCount; t++) {
      const idx = Math.round((t * (n - 1)) / Math.max(1, tickCount - 1));
      const x = toX(idx);
      ctx.fillText(String(curves.dates[idx] || '').slice(0, 10), x, h - 6);
    }

    // Draw curves
    for (const s of seriesList) {
      if (!s.data.length) continue;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.setLineDash(s.dash);
      ctx.beginPath();
      for (let i = 0; i < s.data.length; i++) {
        const x = toX(i);
        const y = toY(s.data[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();

      const lastVal = s.data[s.data.length - 1];
      const ly = Math.max(padT + 8, Math.min(h - padB - 4, toY(lastVal)));
      ctx.fillStyle = s.color;
      ctx.textAlign = 'left';
      ctx.fillText(`${lastVal >= 0 ? '+' : ''}${lastVal.toFixed(1)}%`, w - padR + 5, ly + 3.5);
    }
  }

  async function runQuantBacktestUI() {
    const metaEl = $('qbt-meta');
    const sumEl = $('qbt-summary');
    const tradesEl = $('qbt-trades');
    if (metaEl) metaEl.textContent = '正在本地缓存 A 股库上运行多股组合回测...';
    try {
      const params = getQuantParamsFromUI();
      const r = await fetch('/api/quant/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '回测失败');

      const e = data.enhanced;
      const b = data.baseline;
      if (metaEl) {
        metaEl.textContent = `区间：${data.startDate} ~ ${data.endDate}（${data.tradingDays} 个交易日 · ${data.universeCount} 只真实 A 股 · 流动性≥${data.params?.minAvgAmtYi ?? params.minAvgAmtYi}亿 · 最大持股 ${params.maxHoldings} 只 · 单边滑点 ${data.params?.slippagePct ?? params.slippagePct}%）`;
      }

      const fmtPct = v => `${v >= 0 ? '+' : ''}${Number(v || 0).toFixed(2)}%`;
      const clsPct = v => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

      if (sumEl) {
        sumEl.innerHTML = `
          <div class="qcmp-card qcmp-primary">
            <div class="qcmp-title"><span>进化量化策略（你的DNA+风控）</span><span class="num ${clsPct(e.totalRetPct)}">${fmtPct(e.totalRetPct)}</span></div>
            <div class="qcmp-rows num">
              <div>年化收益：<strong class="${clsPct(e.annualRetPct)}">${fmtPct(e.annualRetPct)}</strong></div>
              <div>最大回撤：<strong class="down">-${e.maxDrawdownPct.toFixed(2)}%</strong></div>
              <div>夏普比率：<strong>${e.sharpe.toFixed(2)}</strong></div>
              <div>胜率/盈亏比：<strong>${e.winRatePct}% / ${e.payoffRatio}</strong></div>
              <div>盈亏因子：<strong>${e.profitFactor}</strong></div>
              <div>平仓/均持：<strong>${e.closedCount} 笔 / ${e.avgHoldDays}日</strong></div>
              <div>净盈亏：<strong class="${clsPct(e.netPnl)}">${e.netPnl >= 0 ? '+' : ''}${fmtMoney(e.netPnl)}</strong></div>
              <div>费 / 滑点：<strong>${fmtMoney(e.totalFee)} / ${fmtMoney(e.totalSlippage || 0)}</strong></div>
            </div>
          </div>
          <div class="qcmp-card">
            <div class="qcmp-title"><span>原习惯对照（固定轻仓+左侧补仓）</span><span class="num ${clsPct(b.totalRetPct)}">${fmtPct(b.totalRetPct)}</span></div>
            <div class="qcmp-rows num">
              <div>年化收益：<strong class="${clsPct(b.annualRetPct)}">${fmtPct(b.annualRetPct)}</strong></div>
              <div>最大回撤：<strong class="down">-${b.maxDrawdownPct.toFixed(2)}%</strong></div>
              <div>夏普比率：<strong>${b.sharpe.toFixed(2)}</strong></div>
              <div>胜率/盈亏比：<strong>${b.winRatePct}% / ${b.payoffRatio}</strong></div>
              <div>盈亏因子：<strong>${b.profitFactor}</strong></div>
              <div>平仓/均持：<strong>${b.closedCount} 笔 / ${b.avgHoldDays}日</strong></div>
              <div>净盈亏：<strong class="${clsPct(b.netPnl)}">${b.netPnl >= 0 ? '+' : ''}${fmtMoney(b.netPnl)}</strong></div>
              <div>费 / 滑点：<strong>${fmtMoney(b.totalFee)} / ${fmtMoney(b.totalSlippage || 0)}</strong></div>
            </div>
          </div>
          <div class="qcmp-card">
            <div class="qcmp-title"><span>等权持股基准（同期全池）</span><span class="num ${clsPct(data.benchmarkRetPct)}">${fmtPct(data.benchmarkRetPct)}</span></div>
            <div class="qcmp-rows num">
              <div>策略超额 Alpha：<strong class="${clsPct(e.totalRetPct - data.benchmarkRetPct)}">${fmtPct(e.totalRetPct - data.benchmarkRetPct)}</strong></div>
              <div>最大回撤区间：<strong>${escHtml(e.maxDdWindow || '-')}</strong></div>
              <div>期末净值：<strong>${fmtMoney(e.finalEquity)}</strong></div>
              <div>期末持仓：<strong>${e.openCount} 只</strong></div>
            </div>
          </div>
        `;
      }

      requestAnimationFrame(() => drawQuantCurves($('quant-bt-canvas'), data.curves));

      if (tradesEl) {
        const rows = Array.isArray(data.recentTrades) ? data.recentTrades : [];
        if (!rows.length) {
          tradesEl.innerHTML = '<div class="archive-empty" style="padding:14px;">当前参数条件下暂无平仓记录，可适当放宽参数重试。</div>';
        } else {
          tradesEl.innerHTML = `
            <table class="archive-table">
              <thead>
                <tr>
                  <th>标的</th>
                  <th>买入日</th>
                  <th>卖出日</th>
                  <th>持股</th>
                  <th>买入均价</th>
                  <th>卖出价</th>
                  <th>股数</th>
                  <th>实现盈亏</th>
                  <th>盈亏%</th>
                  <th>出场原因</th>
                </tr>
              </thead>
              <tbody>
                ${rows.map(t => `
                  <tr>
                    <td>${escHtml(t.code)} ${escHtml(t.name)}</td>
                    <td class="num">${escHtml(t.openDate)}</td>
                    <td class="num">${escHtml(t.closeDate)}</td>
                    <td class="num">${t.holdingDays}日</td>
                    <td class="num">${window.KlineChart.fmtPrice(t.buyPrice)}</td>
                    <td class="num">${window.KlineChart.fmtPrice(t.sellPrice)}</td>
                    <td class="num">${t.shares}</td>
                    <td class="num ${clsPct(t.pnl)}">${t.pnl >= 0 ? '+' : ''}${fmtMoney(t.pnl)}</td>
                    <td class="num ${clsPct(t.pnlPct)}">${t.pnlPct >= 0 ? '+' : ''}${Number(t.pnlPct).toFixed(2)}%</td>
                    <td>${escHtml(t.reason)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `;
        }
      }
    } catch (err) {
      if (metaEl) metaEl.textContent = `回测出错：${err.message}`;
    }
  }

  async function runQuantScanUI() {
    const metaEl = $('qscan-meta');
    const tblEl = $('qscan-table');
    const scope = $('qscan-scope')?.value === 'cache' ? 'cache' : 'market';
    if (tblEl) {
      tblEl.innerHTML = scope === 'market'
        ? '<div class="archive-empty">正在扫描全 A 股实时行情（自动剔除 ST/退市与低流动性标的），首次约需 3～6 秒...</div>'
        : '<div class="archive-empty">正在扫描本地缓存 A 股池...</div>';
    }
    try {
      const params = getQuantParamsFromUI();
      const q = ($('qscan-query')?.value || '').trim();
      const qs = new URLSearchParams({
        scope,
        query: q,
        limit: '50',
        minAvgAmtYi: String(params.minAvgAmtYi),
        initPosPct: String(params.initPosPct),
        addPosPct: String(params.addPosPct),
        stopLossPct: String(params.stopLossPct),
        ma20BreakPct: String(params.ma20BreakPct),
        minBreadthPct: String(params.minBreadthPct),
        slippagePct: String(params.slippagePct),
        requireMa60: params.requireMa60 ? '1' : '0'
      });
      const r = await fetch(`/api/quant/scan?${qs.toString()}`);
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '扫描失败');

      if (metaEl) {
        const warn = data.regimeWarning ? ' · ⚠️ 市场广度偏弱建议轻仓/空仓' : '';
        const srcText = data.source === 'full_market'
          ? `全A活跃非ST池 ${data.marketLiquidPool || 0} 只（已剔除ST ${data.excludedStCount || 0} 只）· 深度评估 ${data.scannedCount} 只`
          : `本地缓存 ${data.scannedCount} 只（已剔除<${params.minAvgAmtYi}亿 ${data.filteredLowLiqCount || 0} 只）`;
        metaEl.textContent = `截止 ${data.latestDate || '--'} · ${srcText} · 强匹配买点 ${data.triggeredCount} 只 · 站上MA20广度 ${data.marketBreadthPct}%${warn}`;
      }

      const items = Array.isArray(data.items) ? data.items : [];
      if (!items.length) {
        tblEl.innerHTML = '<div class="archive-empty">未找到匹配的标的（可清空搜索框查看全池排序）。</div>';
        return;
      }

      tblEl.innerHTML = `
        <table class="archive-table">
          <thead>
            <tr>
              <th>风控灯 / 信号</th>
              <th>标的</th>
              <th>DNA分</th>
              <th>20日均额</th>
              <th>现价 / 涨跌</th>
              <th>距MA5 / MA20</th>
              <th>量比</th>
              <th>建议首仓/加仓</th>
              <th>硬止损价</th>
              <th>加仓触发价</th>
              <th>止盈参考</th>
              <th>命中特征</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(x => {
              const chgCls = x.pctChg > 0 ? 'up' : x.pctChg < 0 ? 'down' : 'flat';
              const lightCls = x.riskLight === 'green' ? 'qlight-green' : x.riskLight === 'red' ? 'qlight-red' : 'qlight-yellow';
              const scoreCls = x.score >= 85 ? 'qscore-pill qscore-hi' : 'qscore-pill';
              const amtCls = x.liqPass ? '' : 'down';
              return `
                <tr>
                  <td><span class="qlight ${lightCls}"><i class="qlight-dot"></i>${escHtml(x.signalLabel)}</span></td>
                  <td><strong>${escHtml(x.code)}</strong> ${escHtml(x.name)}</td>
                  <td class="num"><span class="${scoreCls}">${x.score}</span></td>
                  <td class="num ${amtCls}">${Number(x.avgAmt20Yi || 0).toFixed(2)}亿</td>
                  <td class="num">${window.KlineChart.fmtPrice(x.close)} <span class="${chgCls}">(${x.pctChg >= 0 ? '+' : ''}${x.pctChg.toFixed(2)}%)</span></td>
                  <td class="num">${x.distMa5 >= 0 ? '+' : ''}${x.distMa5.toFixed(1)}% / ${x.distMa20 >= 0 ? '+' : ''}${x.distMa20.toFixed(1)}%</td>
                  <td class="num">${x.volRatio.toFixed(2)}x</td>
                  <td class="num">${x.plan.initPosPct}% + ${x.plan.addPosPct}%</td>
                  <td class="num down">${window.KlineChart.fmtPrice(x.plan.stopLossPrice)}</td>
                  <td class="num up">${window.KlineChart.fmtPrice(x.plan.addOnPrice)}</td>
                  <td class="num">${window.KlineChart.fmtPrice(x.plan.takeProfitPrice)}</td>
                  <td style="text-align:left;color:var(--text-dim);">${escHtml((x.reasons || []).join(' · ') || '空头/破位')}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    } catch (err) {
      if (tblEl) tblEl.innerHTML = `<div class="archive-empty">扫描出错：${escHtml(err.message)}</div>`;
    }
  }

  async function runQuantPkUI() {
    const dnaEl = $('qpk-dna');
    const sumEl = $('qpk-summary');
    const tblEl = $('qpk-table');
    if (tblEl) tblEl.innerHTML = '<div class="archive-empty">正在对已归档交割单执行量化克隆逐关 PK...</div>';
    try {
      const params = getQuantParamsFromUI();
      const [dnaResp, pkResp] = await Promise.all([
        fetch('/api/quant/dna'),
        fetch('/api/quant/pk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params)
        })
      ]);
      const dna = await dnaResp.json();
      const pk = await pkResp.json();

      if (dnaEl && dna) {
        const wb = dna.winBuyProfile || {};
        const lb = dna.lossBuyProfile || {};
        const sp = dna.sellProfile || {};
        const pa = dna.positionAsymmetry || {};
        const le = dna.liquidityEdge || {};
        dnaEl.innerHTML = `
          <div class="qdna-card num">
            <div class="qdna-k">盈利关买点 DNA（${wb.count || 0} 笔）</div>
            <div>MA5&gt;MA20：<strong>${wb.ma5GtMa20Pct || 0}%</strong> · MA20&gt;MA60：<strong>${wb.ma20GtMa60Pct || 0}%</strong></div>
            <div>均距 MA5：<strong>${wb.avgDistMa5Pct >= 0 ? '+' : ''}${wb.avgDistMa5Pct || 0}%</strong> · 均量比：<strong>${wb.avgVolRatio || 0}x</strong></div>
            <div>买入当日均涨跌：<strong>${wb.avgDayChgPct >= 0 ? '+' : ''}${wb.avgDayChgPct || 0}%</strong></div>
          </div>
          <div class="qdna-card num">
            <div class="qdna-k">流动性胜率分化（门槛 ${le.thresholdYi || 2} 亿）</div>
            <div>高流动性(≥${le.thresholdYi || 2}亿)：<strong class="up">${le.hiLiqCount || 0}关 · 胜率 ${le.hiLiqWinRatePct || 0}% · 均 +${le.hiLiqAvgRetPct || 0}%</strong></div>
            <div>低流动性(&lt;${le.thresholdYi || 2}亿)：<strong class="down">${le.loLiqCount || 0}关 · 胜率 ${le.loLiqWinRatePct || 0}% · 均 ${le.loLiqAvgRetPct >= 0 ? '+' : ''}${le.loLiqAvgRetPct || 0}%</strong></div>
            <div>高流动性净赚：<strong class="up">+${fmtMoney(le.hiLiqNetPnl || 0)}</strong></div>
          </div>
          <div class="qdna-card num">
            <div class="qdna-k">卖出特征（${sp.winCount || 0}盈 / ${sp.lossCount || 0}亏）</div>
            <div>盈利卖均赚：<strong class="up">+${sp.avgWinPct || 0}%</strong>（均持 ${sp.avgWinHoldDays || 0}日）</div>
            <div>止损卖均亏：<strong class="down">${sp.avgLossPct || 0}%</strong>（均距MA20 ${sp.avgLossDistMa20Pct || 0}%）</div>
          </div>
          <div class="qdna-card num">
            <div class="qdna-k">仓位纪律 &amp; 亏损警示</div>
            <div>单标投入上限：<strong>≤20%</strong>（10%首仓+10%盈利加仓，涨破20%移动止盈）</div>
            <div>主升浪均峰值：<strong>${pa.bullAvgPeakPosPct || 0}%</strong> · 下跌均峰值：<strong class="down">${pa.bearAvgPeakPosPct || 0}%</strong>（破20%红线！）</div>
            <div>亏损买点均距 MA20：<strong class="down">${lb.avgDistMa20Pct || 0}%</strong></div>
          </div>
        `;
      }

      const s = pk?.summary || {};
      const fmtPct = v => `${v >= 0 ? '+' : ''}${Number(v || 0).toFixed(2)}%`;
      const clsPct = v => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');
      if (sumEl) {
        sumEl.innerHTML = `
          <div class="qcmp-card">
            <div class="qcmp-title"><span>本人手工实操（${pk.activeCount || 0} 关）</span><span class="num ${clsPct(s.userAvgRetPct)}">均 ${fmtPct(s.userAvgRetPct)}</span></div>
            <div class="qcmp-rows num">
              <div>回合胜率：<strong>${s.userWinRatePct || 0}%</strong></div>
              <div>最差单关：<strong class="down">${fmtPct(s.userWorstPct)}</strong></div>
            </div>
          </div>
          <div class="qcmp-card qcmp-primary">
            <div class="qcmp-title"><span>量化克隆（当前参数）</span><span class="num ${clsPct(s.cloneAvgRetPct)}">均 ${fmtPct(s.cloneAvgRetPct)}</span></div>
            <div class="qcmp-rows num">
              <div>回合胜率：<strong>${s.cloneWinRatePct || 0}%</strong></div>
              <div>最差单关：<strong class="down">${fmtPct(s.cloneWorstPct)}</strong></div>
              <div>跑赢本人：<strong>${s.cloneBeatUserCount || 0} / ${pk.activeCount || 0} 关</strong></div>
              <div>场均差值：<strong class="${clsPct((s.cloneAvgRetPct || 0) - (s.userAvgRetPct || 0))}">${fmtPct((s.cloneAvgRetPct || 0) - (s.userAvgRetPct || 0))}</strong></div>
            </div>
          </div>
          <div class="qcmp-card">
            <div class="qcmp-title"><span>同期标的躺平均值</span><span class="num ${clsPct(s.holdAvgRetPct)}">均 ${fmtPct(s.holdAvgRetPct)}</span></div>
            <div class="qcmp-rows num">
              <div>已匹配归档：<strong>${pk.totalMatched || 0} 关</strong></div>
              <div>实战关数：<strong>${pk.activeCount || 0} 关</strong></div>
            </div>
          </div>
        `;
      }

      const rows = Array.isArray(pk?.rows) ? pk.rows : [];
      if (!rows.length) {
        tblEl.innerHTML = '<div class="archive-empty">暂无可匹配的归档交割单。</div>';
        return;
      }

      tblEl.innerHTML = `
        <table class="archive-table">
          <thead>
            <tr>
              <th>结算时间</th>
              <th>标的</th>
              <th>行情形态</th>
              <th>本人收益</th>
              <th>量化克隆</th>
              <th>克隆回撤</th>
              <th>克隆-本人</th>
              <th>躺平基准</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(r => `
              <tr>
                <td class="num">${escHtml(r.settledTime || '')}</td>
                <td>${escHtml(r.code)} ${escHtml(r.name)}</td>
                <td>${escHtml(r.shape)}</td>
                <td class="num ${clsPct(r.userRetPct)}">${fmtPct(r.userRetPct)} (${r.userTrades}笔)</td>
                <td class="num ${clsPct(r.cloneRetPct)}">${fmtPct(r.cloneRetPct)} (${r.cloneTrades}笔)</td>
                <td class="num down">-${Number(r.cloneMaxDdPct || 0).toFixed(2)}%</td>
                <td class="num ${clsPct(r.diffPct)}">${fmtPct(r.diffPct)}</td>
                <td class="num ${clsPct(r.holdRetPct)}">${fmtPct(r.holdRetPct)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } catch (err) {
      if (tblEl) tblEl.innerHTML = `<div class="archive-empty">PK 加载失败：${escHtml(err.message)}</div>`;
    }
  }

  function switchQuantTab(tab) {
    activeQuantTab = ['backtest', 'scan', 'pk'].includes(tab) ? tab : 'backtest';
    document.querySelectorAll('.quant-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.qtab === activeQuantTab);
    });
    ['backtest', 'scan', 'pk'].forEach(t => {
      $(`qpanel-${t}`)?.classList.toggle('hidden', t !== activeQuantTab);
    });
    if (activeQuantTab === 'backtest') {
      runQuantBacktestUI();
    } else if (activeQuantTab === 'scan') {
      runQuantScanUI();
    } else {
      runQuantPkUI();
    }
  }

  async function openQuantModal(tab = 'backtest') {
    const modal = $('quant-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    await ensureQuantConfigLoaded();
    switchQuantTab(tab);
  }

  // ---------- Indicator & Controls Sync ----------
  function loadChartPrefs() {
    try {
      const raw = localStorage.getItem(CHART_PREFS_KEY);
      chartPrefs = normalizeChartPrefs(raw ? JSON.parse(raw) : null);
    } catch {
      chartPrefs = normalizeChartPrefs(null);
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

  function renderMainMaChecks() {
    const wrap = $('ma-checks-wrap');
    if (!wrap) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const activeList = getActiveMaList();
    wrap.innerHTML = '';
    activeList.forEach(item => {
      const label = document.createElement('label');
      label.className = 'ind-check';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!item.enabled;
      cb.dataset.maId = item.id;
      cb.addEventListener('change', () => {
        if (state.nakedMaOverride) {
          state.nakedMaOverride[item.id] = cb.checked;
        } else {
          const target = chartPrefs.maList.find(m => m.id === item.id);
          if (target) {
            target.enabled = cb.checked;
            saveChartPrefs();
          }
        }
        syncChartOptions();
      });

      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = window.KlineChart.resolveMaColor(item.color, isLight);

      label.appendChild(cb);
      label.appendChild(dot);
      label.appendChild(document.createTextNode(`MA${item.period}`));
      wrap.appendChild(label);
    });
  }

  function renderSettingsMaList(focusId = null) {
    const container = $('stg-ma-list');
    const addBtn = $('btn-stg-ma-add');
    if (!container) return;
    const list = chartPrefs.maList || [];
    if (addBtn) addBtn.disabled = list.length >= MAX_MA_COUNT;

    container.innerHTML = '';
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'stg-ma-empty';
      empty.textContent = '暂无均线，点击右上角「＋ 新增均线」或选择上方预设';
      container.appendChild(empty);
      return;
    }

    list.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'stg-ma-item';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!item.enabled;
      cb.title = '显示 / 隐藏此均线';
      cb.addEventListener('change', () => {
        item.enabled = cb.checked;
        if (state.nakedMaOverride) state.nakedMaOverride[item.id] = cb.checked;
        saveChartPrefs();
        renderMainMaChecks();
        syncChartOptions();
      });

      const prefix = document.createElement('span');
      prefix.className = 'stg-ma-prefix';
      prefix.textContent = 'MA';

      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'stg-ma-num';
      num.min = '1';
      num.max = '500';
      num.step = '1';
      num.value = String(item.period);
      num.title = '输入均线日数（1～500）';
      num.addEventListener('input', () => {
        const v = Math.floor(Number(num.value));
        if (Number.isFinite(v) && v >= 1 && v <= 500) {
          item.period = v;
          saveChartPrefs();
          renderMainMaChecks();
          syncChartOptions();
        }
      });
      num.addEventListener('change', () => {
        const v = Math.max(1, Math.min(500, Math.floor(Number(num.value) || item.period || 5)));
        item.period = v;
        num.value = String(v);
        saveChartPrefs();
        renderMainMaChecks();
        syncChartOptions();
      });

      const unit = document.createElement('span');
      unit.className = 'stg-ma-unit';
      unit.textContent = '日';

      const col = document.createElement('input');
      col.type = 'color';
      col.className = 'stg-col-pick';
      col.value = item.color;
      col.title = '设置均线颜色';
      col.addEventListener('input', () => {
        item.color = col.value;
        saveChartPrefs();
        renderMainMaChecks();
        syncChartOptions();
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'stg-ma-del';
      del.textContent = '✕';
      del.title = '删除此均线';
      del.addEventListener('click', () => {
        chartPrefs.maList.splice(idx, 1);
        if (state.nakedMaOverride) delete state.nakedMaOverride[item.id];
        saveChartPrefs();
        renderSettingsMaList();
        renderMainMaChecks();
        syncChartOptions();
      });

      row.appendChild(cb);
      row.appendChild(prefix);
      row.appendChild(num);
      row.appendChild(unit);
      row.appendChild(col);
      row.appendChild(del);
      container.appendChild(row);

      if (focusId && item.id === focusId) {
        setTimeout(() => {
          num.focus();
          num.select();
        }, 0);
      }
    });
  }

  function addCustomMa() {
    if (!Array.isArray(chartPrefs.maList)) chartPrefs.maList = cloneDefaultMaList();
    if (chartPrefs.maList.length >= MAX_MA_COUNT) {
      showToast(`最多支持同时配置 ${MAX_MA_COUNT} 条均线`, 'info', 1800);
      return;
    }
    const usedPeriods = new Set(chartPrefs.maList.map(m => m.period));
    let nextPeriod = MA_SUGGEST_PERIODS.find(p => !usedPeriods.has(p));
    if (!nextPeriod) {
      const maxP = chartPrefs.maList.reduce((acc, m) => Math.max(acc, m.period), 0);
      nextPeriod = Math.min(500, maxP + 10);
    }
    const usedColors = new Set(chartPrefs.maList.map(m => String(m.color || '').toLowerCase()));
    const nextColor = MA_COLOR_PALETTE.find(c => !usedColors.has(c.toLowerCase()))
      || MA_COLOR_PALETTE[chartPrefs.maList.length % MA_COLOR_PALETTE.length];
    const id = `ma_${Date.now()}_${++maIdSeq}`;
    chartPrefs.maList.push({ id, period: nextPeriod, color: nextColor, enabled: true });
    if (state.nakedMaOverride) state.nakedMaOverride[id] = true;
    saveChartPrefs();
    renderSettingsMaList(id);
    renderMainMaChecks();
    syncChartOptions();
  }

  function applyMaPreset(key) {
    let nextList;
    if (key === 'classic6') {
      nextList = [
        { id: 'ma_1', period: 5, color: '#d8d8d8', enabled: true },
        { id: 'ma_2', period: 10, color: '#d9a726', enabled: true },
        { id: 'ma_3', period: 20, color: '#c458d6', enabled: true },
        { id: 'ma_4', period: 60, color: '#24b562', enabled: true },
        { id: 'ma_5', period: 120, color: '#3ca8dc', enabled: true },
        { id: 'ma_6', period: 250, color: '#ff6b6b', enabled: true }
      ];
    } else if (key === 'fib') {
      nextList = [
        { id: 'ma_1', period: 5, color: '#d8d8d8', enabled: true },
        { id: 'ma_2', period: 13, color: '#d9a726', enabled: true },
        { id: 'ma_3', period: 21, color: '#c458d6', enabled: true },
        { id: 'ma_4', period: 55, color: '#24b562', enabled: true },
        { id: 'ma_5', period: 144, color: '#3ca8dc', enabled: true }
      ];
    } else {
      nextList = cloneDefaultMaList();
    }
    chartPrefs.maList = nextList;
    if (state.nakedMaOverride) {
      state.nakedMaOverride = {};
      nextList.forEach(m => { state.nakedMaOverride[m.id] = !!m.enabled; });
    }
    saveChartPrefs();
    renderSettingsMaList();
    renderMainMaChecks();
    syncChartOptions();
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
    renderSettingsMaList();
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
      ...chartPrefs,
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
      priedDownColor: $('stg-pried-down-col').value,
      maList: sanitizeMaList(chartPrefs.maList)
    };
    saveChartPrefs();
    renderMainMaChecks();
    syncChartOptions();
  }

  function syncChartOptions() {
    if (!chart) return;
    chart.setOptions({
      boll: $('boll-check').checked,
      gap: $('gap-check').checked,
      limit: $('limit-check').checked,
      difficulty: state.difficulty,
      ...chartPrefs,
      maList: getActiveMaList()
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
    renderMainMaChecks();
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
      if (m) showToast('趋势线：依次点击起点与终点，按住 Shift 自动水平对齐', 'info', 2400);
    });
    $('btn-draw-ray').addEventListener('click', () => {
      const m = chart.setDrawMode('ray');
      syncDrawButtons(m);
      if (m) showToast('射线：依次点击起点与方向点无限延伸，按住 Shift 自动水平对齐', 'info', 2600);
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

    // Local delivery order archive modal & export buttons
    const closeArchive = () => $('archive-modal')?.classList.add('hidden');
    $('btn-open-archive')?.addEventListener('click', openArchiveModal);
    $('btn-result-archive')?.addEventListener('click', openArchiveModal);
    $('btn-export-archive-csv')?.addEventListener('click', () => downloadDeliveryOrders('csv'));
    $('btn-archive-csv')?.addEventListener('click', () => downloadDeliveryOrders('csv'));
    $('btn-archive-json')?.addEventListener('click', () => downloadDeliveryOrders('json'));
    $('btn-archive-close')?.addEventListener('click', closeArchive);
    $('btn-archive-ok')?.addEventListener('click', closeArchive);
    $('archive-modal')?.addEventListener('click', e => {
      if (e.target === $('archive-modal')) closeArchive();
    });

    // Personal Quant Lab modal events
    const closeQuant = () => $('quant-modal')?.classList.add('hidden');
    $('btn-quant-lab')?.addEventListener('click', () => openQuantModal(activeQuantTab));
    $('btn-quant-close')?.addEventListener('click', closeQuant);
    $('btn-quant-ok')?.addEventListener('click', closeQuant);
    $('quant-modal')?.addEventListener('click', e => {
      if (e.target === $('quant-modal')) closeQuant();
    });
    document.querySelectorAll('.quant-tab').forEach(btn => {
      btn.addEventListener('click', () => switchQuantTab(btn.dataset.qtab));
    });
    $('btn-quant-save')?.addEventListener('click', saveQuantConfigLocal);
    $('btn-quant-run')?.addEventListener('click', () => switchQuantTab(activeQuantTab));
    $('btn-qscan-go')?.addEventListener('click', runQuantScanUI);
    $('qscan-scope')?.addEventListener('change', runQuantScanUI);
    $('qscan-query')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runQuantScanUI();
      }
    });
    window.addEventListener('resize', () => {
      if (lastQuantCurves && $('quant-modal') && !$('quant-modal').classList.contains('hidden') && activeQuantTab === 'backtest') {
        drawQuantCurves($('quant-bt-canvas'), lastQuantCurves);
      }
    });
    $('btn-settings-reset').addEventListener('click', () => {
      chartPrefs = normalizeChartPrefs(null);
      if (state.nakedMaOverride) state.nakedMaOverride = null;
      saveChartPrefs();
      syncSettingsModalInputs();
      renderMainMaChecks();
      syncChartOptions();
      showToast('已恢复默认图表、均线与日K变色设置', 'info', 1600);
    });
    $('btn-stg-ma-add').addEventListener('click', addCustomMa);
    document.querySelectorAll('[data-ma-preset]').forEach(btn => {
      btn.addEventListener('click', () => applyMaPreset(btn.dataset.maPreset));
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

    // Main overlay checkboxes (MA checkboxes are dynamically bound in renderMainMaChecks)
    ['boll-check', 'gap-check', 'limit-check']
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

    // Position sizing mode switcher: 按比例 / 按手数 / 按金额
    const setQtyMode = qmode => {
      state.qtyMode = qmode;
      document.querySelectorAll('#qty-mode-tabs .qty-mode-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.qmode === qmode);
      });
      $('qty-panel-ratio').classList.toggle('hidden', qmode !== 'ratio');
      $('qty-panel-lots').classList.toggle('hidden', qmode !== 'lots');
      $('qty-panel-amount').classList.toggle('hidden', qmode !== 'amount');
      refreshOrderEstimate();
    };
    document.querySelectorAll('#qty-mode-tabs .qty-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => setQtyMode(btn.dataset.qmode));
    });

    // Mode 1: Position sizing ratios
    document.querySelectorAll('.ratio-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.ratio = parseFloat(btn.dataset.ratio) || 0.5;
        document.querySelectorAll('.ratio-btn').forEach(b => b.classList.toggle('active', b === btn));
        refreshOrderEstimate();
      });
    });

    // Mode 2: Sizing by lots (手数, 1手=100股)
    $('inp-lots').addEventListener('input', refreshOrderEstimate);
    document.querySelectorAll('#lots-quick-btns .quick-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.lots;
        if (val === 'max') {
          const { maxLots } = computeOrderPreview();
          $('inp-lots').value = String(maxLots);
        } else {
          $('inp-lots').value = val;
        }
        refreshOrderEstimate();
      });
    });

    // Mode 3: Sizing by amount (金额, 元)
    $('inp-amount').addEventListener('input', refreshOrderEstimate);
    document.querySelectorAll('#amt-quick-btns .quick-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.amt;
        if (val === 'max') {
          const { maxAmount } = computeOrderPreview();
          $('inp-amount').value = String(Math.floor(maxAmount * 100) / 100);
        } else {
          $('inp-amount').value = val;
        }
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
      const settingsOpen = !$('settings-modal').classList.contains('hidden');
      const archiveOpen = $('archive-modal') && !$('archive-modal').classList.contains('hidden');
      const quantOpen = $('quant-modal') && !$('quant-modal').classList.contains('hidden');
      if (settingsOpen || archiveOpen || quantOpen) {
        if (e.key === 'Escape') {
          $('settings-modal').classList.add('hidden');
          $('archive-modal')?.classList.add('hidden');
          $('quant-modal')?.classList.add('hidden');
        }
        return;
      }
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
        profileBaseCapital = Number.isFinite(prof.baseCapital) && prof.baseCapital > 0 ? prof.baseCapital : 500000;
        profileAccountEquity = Number.isFinite(prof.accountEquity) && prof.accountEquity > 0 ? prof.accountEquity : profileBaseCapital;
        $('inp-cash').value = Math.round(profileAccountEquity);
        try { localStorage.setItem(STATS_KEY, JSON.stringify(merged)); } catch {}
        if (merged.length > serverStats.length) {
          fetch('/api/profile', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stats: merged })
          }).catch(() => {});
        }
        if (prof.chartPrefs) {
          chartPrefs = normalizeChartPrefs(prof.chartPrefs);
          renderMainMaChecks();
          syncChartOptions();
        }
        if (prof.theme) {
          applyTheme(prof.theme, false);
        }
        renderStatsUI();
        refreshAccountUI();
      }
    } catch {
      renderStatsUI();
      refreshAccountUI();
    }

    refreshArchiveCount();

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
      state.nakedMaOverride = state.difficulty === 'off' ? {} : null;
      renderMainMaChecks();
      syncChartOptions();
      state.leverage = data.leverage || 1;
      state.slippagePct = Number.isFinite(Number(data.slippagePct)) ? Number(data.slippagePct) : (Number(cs.slippagePct) || 0);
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
      state.marginDebt = cs.marginDebt || 0;
      state.accruedInterest = cs.accruedInterest || 0;
      state.totalInterestPaid = cs.totalInterestPaid || 0;
      state.liquidated = !!cs.liquidated;
      state.marginAlertLevel = 'safe';
      state.shares = cs.shares || 0;
      state.lockedShares = cs.lockedShares || 0;
      state.lockedOnStep = cs.lockedOnStep ?? -1;
      state.costPrice = cs.costPrice || 0;
      state.positionCostBasis = typeof cs.positionCostBasis === 'number'
        ? cs.positionCostBasis
        : state.costPrice * state.shares;
      state.totalFee = cs.totalFee || 0;
      state.totalSlippage = cs.totalSlippage || 0;
      state.initialPosition = cs.initialPosition || null;
      state.trades = Array.isArray(cs.trades) ? cs.trades : [];
      state.startRefPrice = cs.startRefPrice || state.dailyBars[state.startIdx]?.close || data.bars[0].close;

      // Sync setup inputs so "下一关" uses the same parameters
      $('sel-market').value = state.market;
      $('inp-cash').value = state.initialCash;
      $('sel-duration').value = state.duration;
      $('sel-fq').value = state.fq;
      $('sel-mode').value = state.mode;
      $('sel-difficulty').value = state.difficulty;
      $('sel-leverage').value = String(state.leverage);
      if ($('sel-slippage')) $('sel-slippage').value = String(state.slippagePct);

      const mBadge = $('market-badge');
      mBadge.textContent = state.market === 'hk' ? '港股' : 'A股';
      mBadge.className = 'ths-badge ' + (state.market === 'hk' ? 'badge-hk' : 'badge-a');
      const levTag = state.leverage > 1 ? ` · ${state.leverage}x两融` : '';
      $('diff-badge').textContent = `${DIFF_LABELS[state.difficulty]} · ${MODE_LABELS[state.mode]}${levTag}`;
      $('rule-tag').textContent = (state.market === 'hk' ? '港股 T+0 · 无涨跌停' : `A股 T+1 · ${state.limitPct || 10}%涨跌停`) + levTag;

      $('setup-card').classList.add('hidden');
      $('result-card').classList.add('hidden');
      $('trade-card').classList.remove('hidden');
      $('trade-log-card').classList.remove('hidden');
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
      renderTradeLog();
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
    renderMainMaChecks();
    syncChartOptions();
    bindEvents();
    renderStatsUI();
    hydrateFromServer();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
