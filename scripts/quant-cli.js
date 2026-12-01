'use strict';

const {
  extractPersonalDna,
  runPortfolioBacktest,
  runMarketScanner,
  runArchivedRoundsPk
} = require('../src/quantEngine');

const cmd = (process.argv[2] || 'scan').toLowerCase();

(async () => {
  if (cmd === 'scan') {
    const query = process.argv[3] || '';
    const scope = process.argv[4] === 'cache' ? 'cache' : 'market';
    const res = await runMarketScanner({ query, scope, limit: 20 });
    if (res.error) {
      console.error(res.error);
      process.exit(1);
    }
    const srcLabel = res.source === 'full_market'
      ? `全A实时行情(活跃池${res.marketLiquidPool}只/剔除ST ${res.excludedStCount}只/深度评估${res.scannedCount}只)`
      : `本地缓存(${res.scannedCount}只)`;
    console.log(`\n[全A风格选股扫描] 数据源: ${srcLabel} | 截止: ${res.latestDate} | 强匹配买点: ${res.triggeredCount} 只 | 站上MA20广度: ${res.marketBreadthPct}%`);
    console.log('-'.repeat(130));
    for (const x of res.items) {
      const light = x.riskLight === 'green' ? '🟢' : x.riskLight === 'red' ? '🔴' : '🟡';
      console.log(
        `${light} ${x.code} ${x.name.padEnd(6)} | ${String(x.score).padStart(3)}分 ${x.signalLabel.padEnd(10)} | 均额:${String(x.avgAmt20Yi).padStart(5)}亿 | 现价:${String(x.close).padStart(7)} (${(x.pctChg >= 0 ? '+' : '') + x.pctChg.toFixed(2)}%) | dMA5:${(x.distMa5 >= 0 ? '+' : '') + x.distMa5.toFixed(1)}% dMA20:${(x.distMa20 >= 0 ? '+' : '') + x.distMa20.toFixed(1)}% | 止损:${x.plan.stopLossPrice} 加仓:${x.plan.addOnPrice} | ${x.reasons.join(' · ')}`
      );
    }
  } else if (cmd === 'backtest') {
    const lookback = ['1y', '2y', '3y'].includes(process.argv[3]) ? process.argv[3] : '2y';
    const slippagePct = process.argv[4] !== undefined ? Number(process.argv[4]) : undefined;
    const res = runPortfolioBacktest({ lookback, ...(slippagePct !== undefined ? { slippagePct } : {}) });
    if (res.error) {
      console.error(res.error);
      process.exit(1);
    }
    console.log(`\n[本地量化策略回测] 周期: ${res.startDate} ~ ${res.endDate} (${res.tradingDays}交易日, ${res.universeCount}只A股, 日均额>=${res.params.minAvgAmtYi}亿, 单边滑点: ${res.params.slippagePct}%)`);
    console.log(`等权持股基准: ${res.benchmarkRetPct >= 0 ? '+' : ''}${res.benchmarkRetPct}%`);
    console.log(`策略组合    : 收益 ${res.enhanced.totalRetPct >= 0 ? '+' : ''}${res.enhanced.totalRetPct}% | 年化 ${res.enhanced.annualRetPct}% | 最大回撤 -${res.enhanced.maxDrawdownPct}% | 夏普 ${res.enhanced.sharpe} | 胜率 ${res.enhanced.winRatePct}% | 盈亏比 ${res.enhanced.payoffRatio} | 交易 ${res.enhanced.closedCount} 笔 | 均持 ${res.enhanced.avgHoldDays} 日 | 费/滑 ${Math.round(res.enhanced.totalFee)}/${Math.round(res.enhanced.totalSlippage)}`);
    console.log(`对照基线    : 收益 ${res.baseline.totalRetPct >= 0 ? '+' : ''}${res.baseline.totalRetPct}% | 年化 ${res.baseline.annualRetPct}% | 最大回撤 -${res.baseline.maxDrawdownPct}% | 夏普 ${res.baseline.sharpe} | 胜率 ${res.baseline.winRatePct}% | 盈亏比 ${res.baseline.payoffRatio} | 交易 ${res.baseline.closedCount} 笔 | 均持 ${res.baseline.avgHoldDays} 日 | 费/滑 ${Math.round(res.baseline.totalFee)}/${Math.round(res.baseline.totalSlippage)}`);
  } else if (cmd === 'pk') {
    const res = runArchivedRoundsPk();
    const s = res.summary;
    console.log(`\n[已归档交割单同台 PK] 匹配 ${res.totalMatched} 关（实战 ${res.activeCount} 关）`);
    console.log(`本人实操: 场均 ${s.userAvgRetPct >= 0 ? '+' : ''}${s.userAvgRetPct}% | 胜率 ${s.userWinRatePct}% | 单关最差 ${s.userWorstPct}%`);
    console.log(`量化克隆: 场均 ${s.cloneAvgRetPct >= 0 ? '+' : ''}${s.cloneAvgRetPct}% | 胜率 ${s.cloneWinRatePct}% | 单关最差 ${s.cloneWorstPct}% | 跑赢本人 ${s.cloneBeatUserCount}/${res.activeCount} 关`);
    console.log(`躺平基准: 场均 ${s.holdAvgRetPct >= 0 ? '+' : ''}${s.holdAvgRetPct}%`);
  } else if (cmd === 'dna') {
    console.log(JSON.stringify(extractPersonalDna(), null, 2));
  } else {
    console.log('用法: node scripts/quant-cli.js [scan [代码/名称] [market|cache] | backtest [1y|2y|3y] [slippage%] | pk | dna]');
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
