'use strict';

const {
  extractPersonalDna,
  runPortfolioBacktest,
  runDailyScanner,
  runArchivedRoundsPk
} = require('../src/quantEngine');

const cmd = (process.argv[2] || 'scan').toLowerCase();

if (cmd === 'scan') {
  const query = process.argv[3] || '';
  const res = runDailyScanner({ query, limit: 20 });
  if (res.error) {
    console.error(res.error);
    process.exit(1);
  }
  console.log(`\n[个人风格选股扫描] 数据截止: ${res.latestDate} | 扫描: ${res.scannedCount} 只 | 强匹配买点: ${res.triggeredCount} 只 | 市场广度(站上MA20): ${res.marketBreadthPct}%`);
  console.log('-'.repeat(118));
  for (const x of res.items) {
    const light = x.riskLight === 'green' ? '🟢' : x.riskLight === 'red' ? '🔴' : '🟡';
    console.log(
      `${light} ${x.code} ${x.name.padEnd(6)} | ${String(x.score).padStart(3)}分 ${x.signalLabel.padEnd(10)} | 现价:${String(x.close).padStart(7)} (${(x.pctChg >= 0 ? '+' : '') + x.pctChg.toFixed(2)}%) | dMA5:${(x.distMa5 >= 0 ? '+' : '') + x.distMa5.toFixed(1)}% dMA20:${(x.distMa20 >= 0 ? '+' : '') + x.distMa20.toFixed(1)}% | 止损:${x.plan.stopLossPrice} 加仓:${x.plan.addOnPrice} | ${x.reasons.join(' · ')}`
    );
  }
} else if (cmd === 'backtest') {
  const lookback = ['1y', '2y', '3y'].includes(process.argv[3]) ? process.argv[3] : '2y';
  const res = runPortfolioBacktest({ lookback });
  if (res.error) {
    console.error(res.error);
    process.exit(1);
  }
  console.log(`\n[个人量化策略回测] 周期: ${res.startDate} ~ ${res.endDate} (${res.tradingDays}交易日, ${res.universeCount}只A股)`);
  console.log(`等权持股基准: ${res.benchmarkRetPct >= 0 ? '+' : ''}${res.benchmarkRetPct}%`);
  console.log(`进化版策略  : 收益 ${res.enhanced.totalRetPct >= 0 ? '+' : ''}${res.enhanced.totalRetPct}% | 年化 ${res.enhanced.annualRetPct}% | 最大回撤 -${res.enhanced.maxDrawdownPct}% | 夏普 ${res.enhanced.sharpe} | 胜率 ${res.enhanced.winRatePct}% | 盈亏比 ${res.enhanced.payoffRatio} | 交易 ${res.enhanced.closedCount} 笔 | 均持 ${res.enhanced.avgHoldDays} 日`);
  console.log(`原习惯对照  : 收益 ${res.baseline.totalRetPct >= 0 ? '+' : ''}${res.baseline.totalRetPct}% | 年化 ${res.baseline.annualRetPct}% | 最大回撤 -${res.baseline.maxDrawdownPct}% | 夏普 ${res.baseline.sharpe} | 胜率 ${res.baseline.winRatePct}% | 盈亏比 ${res.baseline.payoffRatio} | 交易 ${res.baseline.closedCount} 笔 | 均持 ${res.baseline.avgHoldDays} 日`);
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
  console.log('用法: node scripts/quant-cli.js [scan [代码/名称] | backtest [1y|2y|3y] | pk | dna]');
}
