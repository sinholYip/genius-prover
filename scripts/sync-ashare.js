'use strict';

// 拉取并更新最新 A股真实历史 K线库（含前复权 OHLCV 与真实换手率）到本地缓存
const { expandPoolFromEastmoney, getMarketPool } = require('../src/stockPool');
const { getDailyHistory, getCacheStats } = require('../src/marketData');

async function main() {
  const targetCount = Math.max(10, parseInt(process.argv[2] || '120', 10) || 120);
  console.log(`[同步] 正在获取最新 A股股票列表...`);
  await expandPoolFromEastmoney();
  const aPool = getMarketPool('a');
  const batch = aPool.slice(0, Math.min(targetCount, aPool.length));
  console.log(`[同步] 全市场 A股池 ${aPool.length} 只，本次拉取最新 K线 ${batch.length} 只...`);

  let done = 0;
  let ok = 0;
  let idx = 0;
  const concurrency = 6;

  async function worker() {
    while (idx < batch.length) {
      const stock = batch[idx++];
      try {
        const res = await getDailyHistory(stock, 'qfq');
        if (res && res.bars.length >= 180) ok++;
      } catch {
        // skip
      }
      done++;
      if (done % 20 === 0 || done === batch.length) {
        process.stdout.write(`\r[同步] 进度 ${done}/${batch.length}（成功 ${ok} 只）`);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const stats = getCacheStats();
  console.log(`\n[同步完成] 本地 K线库已缓存 ${stats.cachedCount} 只，最新交易日：${stats.latestDate || '未知'}`);
}

main().catch(err => {
  console.error('[同步失败]', err);
  process.exit(1);
});
