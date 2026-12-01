package com.tiancai.klinetrainer;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ConcurrentHashMap;

public final class MarketEngine {
    public static final int PRE_CONTEXT_BARS = 140;
    public static final int FUTURE_REVIEW_BARS = 35;

    private final Context appCtx;
    private final AssetManager assets;
    private final File diskCacheDir;
    private final List<Models.StockInfo> poolA;
    private final List<Models.StockInfo> poolHK;
    private final Map<String, String> bundledFiles = new HashMap<>();
    private final Set<String> diskCachedSecids = Collections.synchronizedSet(new HashSet<>());
    private final Map<String, HistoryData> memCache = new ConcurrentHashMap<>();
    private final Random rng = new Random();
    private volatile String latestDate = "";
    private volatile long onlineCooldownUntil = 0;
    private volatile int consecutiveNetFails = 0;
    private volatile boolean autoSyncStarted = false;
    private volatile boolean stopped = false;

    private static final double[] VOL_WEIGHTS_48 = new double[Models.SUB5_PER_DAY];
    static {
        double sum = 0;
        for (int k = 0; k < Models.SUB5_PER_DAY; k++) {
            double t = k / (double) (Models.SUB5_PER_DAY - 1);
            double v = (1.65 - 2.2 * t * (1.0 - t)) + ((k == 24 || k == 25) ? 0.35 : 0.0);
            VOL_WEIGHTS_48[k] = v;
            sum += v;
        }
        for (int k = 0; k < Models.SUB5_PER_DAY; k++) VOL_WEIGHTS_48[k] /= sum;
    }

    private static class HistoryData {
        String name;
        String fetchedDate = "";
        List<Models.Bar> bars;
    }

    public MarketEngine(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.assets = this.appCtx.getAssets();
        this.diskCacheDir = new File(this.appCtx.getFilesDir(), "klines_cache");
        if (!this.diskCacheDir.exists()) this.diskCacheDir.mkdirs();
        this.poolA = StockPool.defaultAShares();
        this.poolHK = StockPool.defaultHKShares();
        loadBundledIndex();
        loadDiskCacheMeta();
    }

    public int getBundledCount() {
        Set<String> all = new HashSet<>(bundledFiles.keySet());
        synchronized (diskCachedSecids) {
            all.addAll(diskCachedSecids);
        }
        return all.size();
    }

    public String getLatestDate() { return latestDate; }

    public void shutdown() { stopped = true; }

    private void updateLatestDate(String d) {
        if (d != null && d.length() >= 10 && (latestDate.isEmpty() || d.compareTo(latestDate) > 0)) {
            latestDate = d;
        }
    }

    private static String todayDateStr() {
        Calendar c = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
        return String.format(Locale.US, "%04d-%02d-%02d",
                c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH));
    }

    public boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) appCtx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            Network net = cm.getActiveNetwork();
            if (net == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return true;
        }
    }

    private boolean canTryOnline() {
        return !stopped && System.currentTimeMillis() >= onlineCooldownUntil && isNetworkAvailable();
    }

    private void loadDiskCacheMeta() {
        try {
            File[] files = diskCacheDir.listFiles();
            if (files != null) {
                for (File f : files) {
                    String name = f.getName();
                    if (!name.endsWith(".json") || name.startsWith("_")) continue;
                    int u = name.lastIndexOf('_');
                    if (u > 0) diskCachedSecids.add(name.substring(0, u));
                }
            }
            String metaRaw = readDiskText(new File(diskCacheDir, "_sync_meta.json"));
            if (metaRaw != null) {
                JSONObject m = new JSONObject(metaRaw);
                updateLatestDate(m.optString("latestDate", ""));
            }
        } catch (Exception ignored) {
        }
    }

    public void startAutoSyncIfOnline(final Runnable onUpdated) {
        if (autoSyncStarted) return;
        autoSyncStarted = true;
        Thread t = new Thread(() -> {
            if (!canTryOnline()) return;
            try {
                String today = todayDateStr();
                File metaFile = new File(diskCacheDir, "_sync_meta.json");
                String lastSyncDate = "";
                int cursor = 0;
                String metaRaw = readDiskText(metaFile);
                if (metaRaw != null) {
                    try {
                        JSONObject m = new JSONObject(metaRaw);
                        lastSyncDate = m.optString("lastSyncDate", "");
                        cursor = Math.max(0, m.optInt("cursor", 0));
                    } catch (Exception ignored) {}
                }
                if (today.equals(lastSyncDate)) return;

                List<Models.StockInfo> queue = new ArrayList<>();
                Set<String> seen = new HashSet<>();
                for (Models.StockInfo s : poolA) {
                    if (bundledFiles.containsKey(s.secid) && seen.add(s.secid)) queue.add(s);
                }
                for (Models.StockInfo s : poolHK) {
                    if (bundledFiles.containsKey(s.secid) && seen.add(s.secid)) queue.add(s);
                }
                for (Models.StockInfo s : poolA) {
                    if (seen.add(s.secid)) queue.add(s);
                }
                for (Models.StockInfo s : poolHK) {
                    if (seen.add(s.secid)) queue.add(s);
                }
                if (queue.isEmpty()) return;

                int maxPerLaunch = 28;
                int updated = 0;
                int checked = 0;
                int total = queue.size();
                int idx = cursor % total;

                while (checked < total && updated < maxPerLaunch && canTryOnline()) {
                    Models.StockInfo stock = queue.get(idx);
                    idx = (idx + 1) % total;
                    checked++;

                    HistoryData disk = loadDiskCacheStock(stock, "qfq");
                    if (disk != null && today.equals(disk.fetchedDate)) continue;

                    HistoryData online = fetchOnlineStock(stock, "qfq");
                    if (online != null) {
                        online.fetchedDate = today;
                        saveDiskCacheStock(stock, "qfq", online);
                        memCache.put(stock.secid + "_qfq", online);
                        consecutiveNetFails = 0;
                        updated++;
                    } else {
                        consecutiveNetFails++;
                        if (consecutiveNetFails >= 2) {
                            onlineCooldownUntil = System.currentTimeMillis() + 60_000L;
                            break;
                        }
                    }
                    try { Thread.sleep(60); } catch (InterruptedException ie) { break; }
                }

                if (updated > 0 || checked >= total) {
                    JSONObject m = new JSONObject();
                    m.put("lastSyncDate", today);
                    m.put("cursor", idx);
                    m.put("latestDate", latestDate);
                    writeDiskTextAtomic(metaFile, m.toString());
                    if (updated > 0 && onUpdated != null && !stopped) onUpdated.run();
                }
            } catch (Exception ignored) {
            }
        }, "kline-auto-sync");
        t.setPriority(Thread.MIN_PRIORITY);
        t.setDaemon(true);
        t.start();
    }

    private void loadBundledIndex() {
        try {
            String raw = readAssetText("klines/index.json");
            if (raw == null) return;
            JSONObject obj = new JSONObject(raw);
            latestDate = obj.optString("latestDate", "");
            JSONArray items = obj.optJSONArray("items");
            if (items == null) return;

            Set<String> hasA = new HashSet<>();
            for (Models.StockInfo s : poolA) hasA.add(s.secid);
            Set<String> hasHK = new HashSet<>();
            for (Models.StockInfo s : poolHK) hasHK.add(s.secid);

            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null) continue;
                String secid = it.optString("secid");
                String code = it.optString("code");
                String name = it.optString("name", code);
                String market = it.optString("market", "a");
                String file = it.optString("file");
                if (secid.isEmpty() || file.isEmpty()) continue;
                bundledFiles.put(secid, file);

                if ("hk".equals(market)) {
                    if (!hasHK.contains(secid)) {
                        hasHK.add(secid);
                        poolHK.add(new Models.StockInfo(code, name, secid, "hk", null));
                    }
                } else {
                    if (!hasA.contains(secid)) {
                        hasA.add(secid);
                        poolA.add(new Models.StockInfo(code, name, secid, "a", StockPool.inferLimitPct(code, name, "a")));
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }

    private String readAssetText(String path) {
        try (InputStream is = assets.open(path);
             BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder(32768);
            char[] buf = new char[8192];
            int n;
            while ((n = br.read(buf)) != -1) sb.append(buf, 0, n);
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private String httpGet(String urlStr) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(3500);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            StringBuilder sb = new StringBuilder(32768);
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            return sb.toString();
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String readDiskText(File file) {
        if (!file.exists()) return null;
        try (FileInputStream fis = new FileInputStream(file);
             BufferedReader br = new BufferedReader(new InputStreamReader(fis, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder(32768);
            char[] buf = new char[8192];
            int n;
            while ((n = br.read(buf)) != -1) sb.append(buf, 0, n);
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private void writeDiskTextAtomic(File file, String text) {
        File tmp = new File(file.getParentFile(), file.getName() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(text.getBytes(StandardCharsets.UTF_8));
            fos.flush();
        } catch (Exception e) {
            tmp.delete();
            return;
        }
        if (!tmp.renameTo(file)) {
            file.delete();
            tmp.renameTo(file);
        }
    }

    private HistoryData parseCompactStockJson(String raw, String fallbackName) {
        if (raw == null) return null;
        try {
            JSONObject obj = new JSONObject(raw);
            JSONArray arr = obj.optJSONArray("bars");
            if (arr == null || arr.length() < 180) return null;
            List<Models.Bar> bars = new ArrayList<>(arr.length());
            for (int i = 0; i < arr.length(); i++) {
                JSONArray r = arr.optJSONArray(i);
                if (r == null || r.length() < 8) continue;
                Models.Bar b = new Models.Bar();
                b.date = r.optString(0);
                b.open = r.optDouble(1); b.high = r.optDouble(2);
                b.low = r.optDouble(3); b.close = r.optDouble(4);
                b.vol = r.optLong(5); b.amount = r.optLong(6);
                b.pctChg = r.optDouble(7); b.turnover = r.optDouble(8, 0);
                bars.add(b);
            }
            if (bars.size() < 180) return null;
            HistoryData hd = new HistoryData();
            hd.name = obj.optString("name", fallbackName);
            hd.fetchedDate = obj.optString("fetchedDate", "");
            hd.bars = bars;
            updateLatestDate(bars.get(bars.size() - 1).date);
            return hd;
        } catch (Exception e) {
            return null;
        }
    }

    private HistoryData loadDiskCacheStock(Models.StockInfo stock, String fq) {
        File f = new File(diskCacheDir, stock.secid + "_" + fq + ".json");
        return parseCompactStockJson(readDiskText(f), stock.name);
    }

    private void saveDiskCacheStock(Models.StockInfo stock, String fq, HistoryData hd) {
        if (hd == null || hd.bars == null || hd.bars.size() < 180) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("name", hd.name != null ? hd.name : stock.name);
            obj.put("fetchedDate", hd.fetchedDate != null ? hd.fetchedDate : todayDateStr());
            String lastDate = hd.bars.get(hd.bars.size() - 1).date;
            obj.put("latestDate", lastDate);
            JSONArray arr = new JSONArray();
            for (Models.Bar b : hd.bars) {
                JSONArray r = new JSONArray();
                r.put(b.date);
                r.put(b.open); r.put(b.high); r.put(b.low); r.put(b.close);
                r.put(b.vol); r.put(b.amount); r.put(b.pctChg); r.put(b.turnover);
                arr.put(r);
            }
            obj.put("bars", arr);
            writeDiskTextAtomic(new File(diskCacheDir, stock.secid + "_" + fq + ".json"), obj.toString());
            diskCachedSecids.add(stock.secid);
            updateLatestDate(lastDate);
        } catch (Exception ignored) {
        }
    }

    private HistoryData loadBundledStock(Models.StockInfo stock) {
        String file = bundledFiles.get(stock.secid);
        if (file == null) return null;
        return parseCompactStockJson(readAssetText("klines/" + file), stock.name);
    }

    private HistoryData fetchOnlineStock(Models.StockInfo stock, String fq) {
        int fqt = "hfq".equals(fq) ? 2 : 1;
        String url = "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=" + stock.secid
                + "&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt="
                + fqt + "&end=20500101&lmt=1500";
        String body = httpGet(url);
        if (body != null) {
            try {
                JSONObject json = new JSONObject(body);
                JSONObject data = json.optJSONObject("data");
                JSONArray klines = data != null ? data.optJSONArray("klines") : null;
                if (klines != null && klines.length() >= 180) {
                    List<Models.Bar> bars = new ArrayList<>(klines.length());
                    for (int i = 0; i < klines.length(); i++) {
                        String[] p = klines.optString(i).split(",");
                        if (p.length < 7) continue;
                        double o = Double.parseDouble(p[1]), c = Double.parseDouble(p[2]);
                        double h = Double.parseDouble(p[3]), l = Double.parseDouble(p[4]);
                        double volRaw = Double.parseDouble(p[5]), amt = Double.parseDouble(p[6]);
                        if (c <= 0 || h <= 0 || l <= 0) continue;
                        double prevC = bars.isEmpty() ? o : bars.get(bars.size() - 1).close;
                        double pct = p.length > 8 ? Double.parseDouble(p[8]) : (prevC > 0 ? ((c - prevC) / prevC) * 100.0 : 0);
                        double turn = p.length > 10 ? Math.max(0, Double.parseDouble(p[10])) : 0;
                        long volShares = "a".equals(stock.market) ? Math.round(volRaw * 100.0) : Math.round(volRaw);
                        Models.Bar b = new Models.Bar();
                        b.date = p[0]; b.open = round3(o); b.high = round3(h); b.low = round3(l); b.close = round3(c);
                        b.vol = Math.max(0, volShares); b.amount = Math.max(0, Math.round(amt));
                        b.pctChg = round2(pct); b.turnover = round2(turn);
                        bars.add(b);
                    }
                    if (bars.size() >= 180) {
                        HistoryData hd = new HistoryData();
                        hd.name = data.optString("name", stock.name);
                        hd.bars = bars;
                        return hd;
                    }
                }
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private HistoryData getDailyHistory(Models.StockInfo stock, String fq) {
        return getDailyHistory(stock, fq, true);
    }

    private HistoryData getDailyHistory(Models.StockInfo stock, String fq, boolean allowOnlineRefresh) {
        String key = stock.secid + "_" + fq;
        String today = todayDateStr();
        HistoryData cached = memCache.get(key);
        if (cached != null && (today.equals(cached.fetchedDate) || !allowOnlineRefresh || !canTryOnline())) {
            return cached;
        }

        HistoryData local = loadDiskCacheStock(stock, fq);
        if (local == null && "qfq".equals(fq)) {
            local = loadBundledStock(stock);
        }

        // Default: when connected to network, prioritize online refresh first and persist to disk cache
        if (allowOnlineRefresh && canTryOnline() && (local == null || !today.equals(local.fetchedDate))) {
            HistoryData online = fetchOnlineStock(stock, fq);
            if (online != null) {
                online.fetchedDate = today;
                saveDiskCacheStock(stock, fq, online);
                memCache.put(key, online);
                consecutiveNetFails = 0;
                return online;
            } else {
                consecutiveNetFails++;
                if (consecutiveNetFails >= 2) {
                    onlineCooldownUntil = System.currentTimeMillis() + 60_000L;
                }
            }
        }

        if (local != null) {
            memCache.put(key, local);
            return local;
        }
        return cached;
    }

    private static int durationToBars(String duration) {
        if ("1m".equals(duration)) return 20;
        if ("3m".equals(duration)) return 60;
        if ("1y".equals(duration)) return 240;
        if ("2y".equals(duration)) return 480;
        if ("3y".equals(duration)) return 720;
        return 120;
    }

    private double scoreWindowForMode(List<Models.Bar> bars, int startIdx, int durationBars, String mode) {
        int endIdx = startIdx + durationBars - 1;
        if (endIdx >= bars.size()) return -1;
        double firstClose = bars.get(startIdx).close, lastClose = bars.get(endIdx).close;
        if (firstClose <= 0.1) return -1;

        double maxH = -1e18, minL = 1e18, sumAbs = 0;
        int maxIdx = 0, minIdx = 0;
        for (int i = 0; i < durationBars; i++) {
            Models.Bar b = bars.get(startIdx + i);
            if (b.high > maxH) { maxH = b.high; maxIdx = i; }
            if (b.low < minL) { minL = b.low; minIdx = i; }
            if (i > 0) sumAbs += Math.abs(b.close - bars.get(startIdx + i - 1).close);
        }

        double netRet = (lastClose - firstClose) / firstClose;
        double maxGain = (maxH - firstClose) / firstClose;
        double ddFromPeak = maxH > 0 ? (maxH - lastClose) / maxH : 0;
        double swing = (maxH - minL) / Math.max(0.01, minL);
        double eff = sumAbs > 0 ? Math.abs(lastClose - firstClose) / sumAbs : 0;

        if ("random".equals(mode)) return 1.0 + rng.nextDouble();
        if ("trend".equals(mode)) return (Math.abs(netRet) >= 0.25 && eff >= 0.16) ? ((netRet > 0 ? 2 : 1) + Math.abs(netRet) * 2 + eff * 3) : -1;
        if ("range".equals(mode)) return (Math.abs(netRet) <= 0.14 && swing >= 0.18 && swing <= 0.65 && eff <= 0.12) ? (3 - Math.abs(netRet) * 10 + swing) : -1;
        if ("trap".equals(mode)) return (maxGain >= 0.18 && maxIdx >= durationBars * 0.15 && maxIdx <= durationBars * 0.8 && ddFromPeak >= 0.18 && netRet < maxGain * 0.4) ? (2 + maxGain + ddFromPeak * 3) : -1;
        if ("sellwave".equals(mode)) return (maxGain >= 0.42 && maxIdx >= durationBars * 0.35 && minL >= firstClose * 0.82) ? (2 + maxGain * 3) : -1;
        if ("pattern".equals(mode)) {
            boolean isV = minIdx >= durationBars * 0.2 && minIdx <= durationBars * 0.65
                    && (firstClose - minL) / firstClose >= 0.12 && (lastClose - minL) / minL >= 0.25;
            int mid = durationBars / 2;
            double fhH = -1e18, fhL = 1e18;
            for (int i = 0; i < mid; i++) {
                Models.Bar b = bars.get(startIdx + i);
                if (b.high > fhH) fhH = b.high;
                if (b.low < fhL) fhL = b.low;
            }
            boolean isBrk = ((fhH - fhL) / Math.max(0.01, fhL)) <= 0.24 && (maxH - fhH) / Math.max(0.01, fhH) >= 0.20;
            return (isV || isBrk) ? (3 + swing) : -1;
        }
        return 1.0;
    }

    private Models.LevelSession generateSynthetic(String market, String duration, String fq, String mode, String diff, double lev, double cash, int durationBars) {
        int total = PRE_CONTEXT_BARS + durationBars + FUTURE_REVIEW_BARS;
        double price = round2(8 + rng.nextDouble() * 45);
        Integer limitPct = "hk".equals(market) ? null : 10;
        Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        cal.set(2022, rng.nextInt(12), 4);
        List<Models.Bar> bars = new ArrayList<>(total);

        for (int i = 0; i < total; i++) {
            do { cal.add(Calendar.DAY_OF_MONTH, 1); } while (cal.get(Calendar.DAY_OF_WEEK) == Calendar.SATURDAY || cal.get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY);
            double drift = 0.0003, vola = 0.022;
            int rel = i - PRE_CONTEXT_BARS;
            if (rel >= 0 && rel < durationBars) {
                double p = rel / (double) durationBars;
                if ("trend".equals(mode)) { drift = 0.0045; vola = 0.024; }
                else if ("range".equals(mode)) { drift = Math.sin(p * Math.PI * 5) * 0.006; vola = 0.02; }
                else if ("trap".equals(mode)) { drift = p < 0.45 ? 0.0065 : -0.0075; vola = 0.026; }
                else if ("sellwave".equals(mode)) { drift = p < 0.7 ? 0.0085 : -0.005; vola = 0.028; }
                else if ("pattern".equals(mode)) { drift = p < 0.4 ? -0.004 : 0.007; vola = 0.024; }
            }
            double prevC = price;
            double ret = drift + rng.nextGaussian() * vola;
            if (limitPct != null) ret = Math.max(-limitPct / 100.0, Math.min(limitPct / 100.0, ret));
            double o = round2(prevC * (1.0 + rng.nextGaussian() * 0.006));
            double c = Math.max(0.5, round2(prevC * (1.0 + ret)));
            double h = round2(Math.max(o, c) * (1.0 + Math.abs(rng.nextGaussian()) * vola * 0.65));
            double l = Math.max(0.4, round2(Math.min(o, c) * (1.0 - Math.abs(rng.nextGaussian()) * vola * 0.65)));
            if (limitPct != null) {
                h = Math.min(h, round2(prevC * (1.0 + limitPct / 100.0)));
                l = Math.max(l, round2(prevC * (1.0 - limitPct / 100.0)));
            }
            long vol = Math.round((6e6 + rng.nextDouble() * 8e6) * (0.6 + Math.abs(ret) * 28) * (0.7 + rng.nextDouble() * 0.6));
            Models.Bar b = new Models.Bar();
            b.date = String.format(Locale.US, "%04d-%02d-%02d", cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH));
            b.open = o; b.high = h; b.low = l; b.close = c;
            b.vol = vol; b.amount = Math.round(vol * ((o + c + h + l) / 4.0));
            b.pctChg = round2(((c - prevC) / prevC) * 100.0);
            b.turnover = round2(0.6 + Math.abs(ret) * 45 + rng.nextDouble() * 2.5);
            bars.add(b);
            price = c;
        }

        Models.LevelSession s = new Models.LevelSession();
        s.id = Long.toHexString(System.currentTimeMillis()) + Integer.toHexString(rng.nextInt(65536));
        s.market = market; s.duration = duration; s.fq = fq; s.mode = mode;
        s.difficulty = diff; s.leverage = lev; s.initialCash = cash;
        s.stock = new Models.StockInfo("hk".equals(market) ? "09901" : "600888", "hk".equals(market) ? "模拟港股样本" : "模拟A股样本", "0.600888", market, limitPct);
        s.allBars = bars; s.startIdx = PRE_CONTEXT_BARS; s.durationBars = durationBars; s.synthetic = true;
        return s;
    }

    public Models.LevelSession createLevel(String market, String duration, String fq, String mode, String diff, double leverage, double initialCash, String excludeCode) {
        int durationBars = durationToBars(duration);
        int minNeeded = PRE_CONTEXT_BARS + durationBars + 25;

        List<Models.StockInfo> src = "hk".equals(market) ? poolHK : poolA;
        List<Models.StockInfo> bundled = new ArrayList<>();
        List<Models.StockInfo> others = new ArrayList<>();
        for (Models.StockInfo s : src) {
            if (excludeCode != null && excludeCode.equals(s.code)) continue;
            if (bundledFiles.containsKey(s.secid) || diskCachedSecids.contains(s.secid)) bundled.add(s);
            else others.add(s);
        }
        Collections.shuffle(bundled, rng);
        Collections.shuffle(others, rng);
        List<Models.StockInfo> cands = new ArrayList<>(bundled.size() + others.size());
        cands.addAll(bundled);
        cands.addAll(others);

        Models.StockInfo bestStock = null, fbStock = null;
        List<Models.Bar> bestBars = null, fbBars = null;
        int bestStart = 0, fbStart = 0;
        double bestScore = -1;

        int maxAttempts = "random".equals(mode) ? 6 : 20;
        int onlineRefreshBudget = 4;
        String today = todayDateStr();
        for (int a = 0; a < Math.min(maxAttempts, cands.size()); a++) {
            Models.StockInfo st = cands.get(a);
            HistoryData prev = memCache.get(st.secid + "_" + fq);
            boolean needRefresh = (prev == null || !today.equals(prev.fetchedDate));
            boolean allowOnline = onlineRefreshBudget > 0;
            HistoryData hd = getDailyHistory(st, fq, allowOnline);
            if (allowOnline && needRefresh && hd != null && today.equals(hd.fetchedDate)) {
                onlineRefreshBudget--;
            }
            if (hd == null || hd.bars.size() < minNeeded) continue;
            int minStart = PRE_CONTEXT_BARS, maxStart = hd.bars.size() - durationBars - 20;
            if (maxStart <= minStart) continue;

            int samples = "random".equals(mode) ? 4 : 24;
            for (int k = 0; k < samples; k++) {
                int sIdx = minStart + rng.nextInt(maxStart - minStart + 1);
                double sc = scoreWindowForMode(hd.bars, sIdx, durationBars, mode);
                if (fbStock == null) {
                    fbStock = new Models.StockInfo(st.code, hd.name, st.secid, st.market, st.limitPct);
                    fbBars = hd.bars; fbStart = sIdx;
                }
                if (sc > 0 && sc > bestScore) {
                    bestScore = sc;
                    bestStock = new Models.StockInfo(st.code, hd.name, st.secid, st.market, st.limitPct);
                    bestBars = hd.bars; bestStart = sIdx;
                }
            }
            if (bestStock != null && ("random".equals(mode) || bestScore >= 3.2)) break;
        }

        if (bestStock == null) { bestStock = fbStock; bestBars = fbBars; bestStart = fbStart; }
        if (bestStock == null || bestBars == null) {
            return generateSynthetic(market, duration, fq, mode, diff, leverage, initialCash, durationBars);
        }

        int sliceStart = Math.max(0, bestStart - PRE_CONTEXT_BARS);
        int sliceEnd = Math.min(bestBars.size(), bestStart + durationBars + FUTURE_REVIEW_BARS);
        List<Models.Bar> sub = new ArrayList<>(sliceEnd - sliceStart);
        for (int i = sliceStart; i < sliceEnd; i++) sub.add(bestBars.get(i).copy());

        Models.LevelSession s = new Models.LevelSession();
        s.id = Long.toHexString(System.currentTimeMillis()) + Integer.toHexString(rng.nextInt(65536));
        s.market = market; s.duration = duration; s.fq = fq; s.mode = mode;
        s.difficulty = diff; s.leverage = leverage; s.initialCash = initialCash;
        s.stock = bestStock; s.allBars = sub; s.startIdx = bestStart - sliceStart;
        s.durationBars = durationBars; s.synthetic = false;
        return s;
    }

    // ---------- Unified 5-Minute Master Timeline & Daily-Anchored +1d Stepping ----------
    public static String sub5ToClock(int sub5) {
        int s = Math.max(1, Math.min(Models.SUB5_PER_DAY, sub5));
        int totalMin = s <= 24 ? (9 * 60 + 30 + s * 5) : (13 * 60 + (s - 24) * 5);
        return String.format(Locale.US, "%02d:%02d", totalMin / 60, totalMin % 60);
    }

    private static int fnv1a(String s) {
        int h = 0x811c9dc5;
        for (int i = 0; i < s.length(); i++) { h ^= s.charAt(i); h *= 0x01000193; }
        return h == 0 ? 123456789 : h;
    }

    private static List<Models.Bar> getCanonical5mForDay(Models.Bar dayBar, int dayIdx, double prevDayClose, String seedStr, Map<Integer, List<Models.Bar>> cache) {
        if (cache != null && cache.containsKey(dayIdx)) return cache.get(dayIdx);
        int N = Models.SUB5_PER_DAY;
        long s = fnv1a(seedStr + "_" + dayBar.date + "_5m") & 0xffffffffL;
        double[] rands = new double[N * 4 + 16];
        for (int i = 0; i < rands.length; i++) {
            s = (s * 1664525L + 1013904223L) & 0xffffffffL;
            rands[i] = s / 4294967296.0;
        }
        int rPos = 0;
        int hiPos = (int) Math.floor(rands[rPos++] * N);
        int loPos = (int) Math.floor(rands[rPos++] * N);
        if (hiPos == loPos) loPos = (hiPos + 5 + (int) Math.floor(rands[rPos++] * 20)) % N;

        int[] aIdx = new int[4]; double[] aVal = new double[4];
        aIdx[0] = 0; aVal[0] = dayBar.open;
        if (hiPos < loPos) { aIdx[1] = hiPos; aVal[1] = dayBar.high; aIdx[2] = loPos; aVal[2] = dayBar.low; }
        else { aIdx[1] = loPos; aVal[1] = dayBar.low; aIdx[2] = hiPos; aVal[2] = dayBar.high; }
        aIdx[3] = N; aVal[3] = dayBar.close;

        double spanHL = Math.max(0.001, dayBar.high - dayBar.low);
        double[] pts = new double[N + 1];
        pts[0] = dayBar.open; pts[N] = dayBar.close;
        for (int k = 1; k < N; k++) {
            int li = aIdx[0], ri = aIdx[3]; double lv = aVal[0], rv = aVal[3];
            for (int a = 0; a < 3; a++) {
                if (k >= aIdx[a] && k <= aIdx[a + 1]) { li = aIdx[a]; lv = aVal[a]; ri = aIdx[a + 1]; rv = aVal[a + 1]; break; }
            }
            if (k == li) pts[k] = lv;
            else if (k == ri) pts[k] = rv;
            else {
                double frac = (k - li) / (double) Math.max(1, ri - li);
                double base = lv + (rv - lv) * frac;
                double jit = (rands[rPos++] - 0.5) * spanHL * 0.28 * Math.sin(frac * Math.PI);
                pts[k] = Math.max(dayBar.low, Math.min(dayBar.high, base + jit));
            }
        }

        double[] rawW = new double[N]; double wSum = 0;
        for (int k = 0; k < N; k++) { rawW[k] = VOL_WEIGHTS_48[k] * (0.7 + rands[rPos++] * 0.6); wSum += rawW[k]; }

        List<Models.Bar> out = new ArrayList<>(N);
        long accVol = 0, accAmt = 0; double accTurn = 0;
        double prevClose = prevDayClose > 0 ? prevDayClose : dayBar.open;
        for (int k = 0; k < N; k++) {
            double o = pts[k], c = pts[k + 1];
            double h = Math.max(o, c) + rands[rPos++] * Math.min(spanHL * 0.12, Math.max(0, dayBar.high - Math.max(o, c)));
            double l = Math.min(o, c) - rands[rPos++] * Math.min(spanHL * 0.12, Math.max(0, Math.min(o, c) - dayBar.low));
            if (k == hiPos) h = dayBar.high; if (k == loPos) l = dayBar.low;
            h = Math.min(dayBar.high, Math.max(h, Math.max(o, c)));
            l = Math.max(dayBar.low, Math.min(l, Math.min(o, c)));
            long v = k == N - 1 ? Math.max(0, dayBar.vol - accVol) : Math.round(dayBar.vol * (rawW[k] / wSum));
            long amt = k == N - 1 ? Math.max(0, dayBar.amount - accAmt) : Math.round(dayBar.amount * (rawW[k] / wSum));
            double turn = k == N - 1 ? Math.max(0, dayBar.turnover - accTurn) : dayBar.turnover * (rawW[k] / wSum);
            accVol += v; accAmt += amt; accTurn += turn;

            int sub5 = k + 1;
            Models.Bar b = new Models.Bar();
            b.clock = sub5ToClock(sub5); b.date = dayBar.date + " " + b.clock;
            b.dayIdx = dayIdx; b.dayStartIdx = dayIdx; b.dayEndIdx = dayIdx;
            b.sub5Start = sub5; b.sub5End = sub5;
            b.open = round3(o); b.high = round3(h); b.low = round3(l); b.close = round3(c);
            b.vol = v; b.amount = amt;
            b.pctChg = prevClose > 0 ? round2(((c - prevClose) / prevClose) * 100.0) : 0;
            b.turnover = round3(turn);
            out.add(b);
            prevClose = c;
        }
        if (cache != null) cache.put(dayIdx, out);
        return out;
    }

    private static List<Models.Bar> buildSyncedDaily(Models.LevelSession s, int curDayIdx, int sub5) {
        int clampedIdx = Math.max(0, Math.min(s.allBars.size() - 1, curDayIdx));
        int clampedSub = Math.max(1, Math.min(Models.SUB5_PER_DAY, sub5));
        List<Models.Bar> out = new ArrayList<>(clampedIdx + 1);
        for (int i = 0; i < clampedIdx; i++) {
            Models.Bar b = s.allBars.get(i).copy();
            b.dayIdx = i; b.dayStartIdx = i; b.dayEndIdx = i;
            b.sub5Start = 1; b.sub5End = Models.SUB5_PER_DAY; b.clock = "15:00";
            out.add(b);
        }
        Models.Bar curFull = s.allBars.get(clampedIdx);
        if (clampedSub >= Models.SUB5_PER_DAY) {
            Models.Bar b = curFull.copy();
            b.dayIdx = clampedIdx; b.dayStartIdx = clampedIdx; b.dayEndIdx = clampedIdx;
            b.sub5Start = 1; b.sub5End = Models.SUB5_PER_DAY; b.clock = "15:00";
            out.add(b);
            return out;
        }
        double prevC = clampedIdx > 0 ? s.allBars.get(clampedIdx - 1).close : curFull.open;
        List<Models.Bar> day5m = getCanonical5mForDay(curFull, clampedIdx, prevC, s.id, s.intraday5mCache);
        double hi = -1e18, lo = 1e18, turn = 0; long vol = 0, amt = 0;
        for (int i = 0; i < clampedSub; i++) {
            Models.Bar sb = day5m.get(i);
            if (sb.high > hi) hi = sb.high; if (sb.low < lo) lo = sb.low;
            vol += sb.vol; amt += sb.amount; turn += sb.turnover;
        }
        Models.Bar part = new Models.Bar();
        part.date = curFull.date; part.clock = sub5ToClock(clampedSub);
        part.dayIdx = clampedIdx; part.dayStartIdx = clampedIdx; part.dayEndIdx = clampedIdx;
        part.sub5Start = 1; part.sub5End = clampedSub;
        part.open = day5m.get(0).open; part.close = day5m.get(clampedSub - 1).close;
        part.high = hi; part.low = lo; part.vol = vol; part.amount = amt;
        part.pctChg = prevC > 0 ? round2(((part.close - prevC) / prevC) * 100.0) : 0;
        part.turnover = round2(turn);
        out.add(part);
        return out;
    }

    private static String getWeekKey(String dateStr) {
        try {
            String[] p = dateStr.substring(0, 10).split("-");
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            cal.setMinimalDaysInFirstWeek(4); cal.setFirstDayOfWeek(Calendar.MONDAY);
            cal.set(Integer.parseInt(p[0]), Integer.parseInt(p[1]) - 1, Integer.parseInt(p[2]));
            return cal.get(Calendar.YEAR) + "-W" + cal.get(Calendar.WEEK_OF_YEAR);
        } catch (Exception e) { return dateStr; }
    }

    private static List<Models.Bar> aggregatePeriod(List<Models.Bar> daily, String period) {
        List<Models.Bar> groups = new ArrayList<>();
        String curKey = null; Models.Bar cur = null;
        for (int i = 0; i < daily.size(); i++) {
            Models.Bar b = daily.get(i);
            String key = "week".equals(period) ? getWeekKey(b.date) : b.date.substring(0, Math.min(7, b.date.length()));
            if (!key.equals(curKey)) {
                if (cur != null) groups.add(cur);
                curKey = key; cur = b.copy();
                cur.dayStartIdx = b.dayIdx; cur.dayEndIdx = b.dayIdx; cur.sub5Start = 1; cur.sub5End = b.sub5End;
            } else if (cur != null) {
                cur.date = b.date; cur.clock = b.clock;
                cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low);
                cur.close = b.close; cur.vol += b.vol; cur.amount += b.amount;
                cur.turnover = round2(cur.turnover + b.turnover);
                cur.dayEndIdx = b.dayIdx; cur.sub5End = b.sub5End;
            }
        }
        if (cur != null) groups.add(cur);
        for (int i = 0; i < groups.size(); i++) {
            double prev = i > 0 ? groups.get(i - 1).close : groups.get(i).open;
            groups.get(i).pctChg = prev > 0 ? round2(((groups.get(i).close - prev) / prev) * 100.0) : 0;
        }
        return groups;
    }

    private static List<Models.Bar> buildSyncedIntraday(Models.LevelSession s, int curDayIdx, int sub5, String period) {
        int groupSize = "min5".equals(period) ? 1 : "min15".equals(period) ? 3 : "min30".equals(period) ? 6 : 12;
        int daysWin = "min5".equals(period) ? 6 : "min15".equals(period) ? 16 : "min30".equals(period) ? 30 : 60;
        int clampedIdx = Math.max(0, Math.min(s.allBars.size() - 1, curDayIdx));
        int clampedSub = Math.max(1, Math.min(Models.SUB5_PER_DAY, sub5));
        int startDay = Math.max(0, clampedIdx - daysWin + 1);

        List<Models.Bar> out = new ArrayList<>();
        double prevClose = startDay > 0 ? s.allBars.get(startDay - 1).close : s.allBars.get(startDay).open;
        for (int d = startDay; d <= clampedIdx; d++) {
            Models.Bar dayBar = s.allBars.get(d);
            double dayPrev = d > 0 ? s.allBars.get(d - 1).close : dayBar.open;
            List<Models.Bar> day5m = getCanonical5mForDay(dayBar, d, dayPrev, s.id, s.intraday5mCache);
            int limitSub = d == clampedIdx ? clampedSub : Models.SUB5_PER_DAY;
            for (int k = 0; k < limitSub; k += groupSize) {
                int endK = Math.min(limitSub, k + groupSize);
                double hi = -1e18, lo = 1e18, turn = 0; long vol = 0, amt = 0;
                for (int j = k; j < endK; j++) {
                    Models.Bar sb = day5m.get(j);
                    if (sb.high > hi) hi = sb.high; if (sb.low < lo) lo = sb.low;
                    vol += sb.vol; amt += sb.amount; turn += sb.turnover;
                }
                Models.Bar first = day5m.get(k), last = day5m.get(endK - 1);
                Models.Bar bar = new Models.Bar();
                bar.date = last.date; bar.clock = last.clock;
                bar.dayIdx = d; bar.dayStartIdx = d; bar.dayEndIdx = d;
                bar.sub5Start = first.sub5Start; bar.sub5End = last.sub5End;
                bar.open = first.open; bar.close = last.close; bar.high = hi; bar.low = lo;
                bar.vol = vol; bar.amount = amt;
                bar.pctChg = prevClose > 0 ? round2(((bar.close - prevClose) / prevClose) * 100.0) : 0;
                bar.turnover = round2(turn);
                out.add(bar);
                prevClose = bar.close;
            }
        }
        return out;
    }

    private static List<Models.Bar> finalizeBars(List<Models.Bar> src, boolean revealed) {
        List<Models.Bar> out = new ArrayList<>(src.size());
        for (int i = 0; i < src.size(); i++) {
            Models.Bar b = src.get(i).copy();
            b.idx = i;
            if (!revealed) b.date = null;
            out.add(b);
        }
        return out;
    }

    public Models.PeriodSnap getSnapshot(Models.LevelSession s, String period, int step, int sub5) {
        int cStep = Math.max(0, Math.min(s.durationBars, step));
        int cSub = Math.max(1, Math.min(Models.SUB5_PER_DAY, sub5));
        int curDayIdx = Math.min(s.allBars.size() - 1, s.startIdx + cStep);

        List<Models.Bar> syncedDaily = buildSyncedDaily(s, curDayIdx, cSub);
        List<Models.Bar> periodBars;
        if ("day".equals(period)) periodBars = syncedDaily;
        else if ("week".equals(period) || "month".equals(period)) periodBars = aggregatePeriod(syncedDaily, period);
        else periodBars = buildSyncedIntraday(s, curDayIdx, cSub, period);

        Models.PeriodSnap snap = new Models.PeriodSnap();
        snap.period = period; snap.step = cStep; snap.sub5 = cSub; snap.clock = sub5ToClock(cSub);
        snap.atEnd = cStep >= s.durationBars && cSub >= Models.SUB5_PER_DAY;
        snap.dailyBars = finalizeBars(syncedDaily, s.revealed);
        snap.bars = finalizeBars(periodBars, s.revealed);
        snap.livePrice = snap.bars.isEmpty() ? 0 : snap.bars.get(snap.bars.size() - 1).close;
        return snap;
    }

    /**
     * Strictly anchored to daily K-line (+1 trading day per click across ALL timeframes, synced with web server.js):
     * 日K +1日 | 周/月K +1日 | 60分 +4根·1日 | 30分 +8根·1日 | 15分 +16根·1日 | 5分 +48根·1日
     */
    public Models.PeriodSnap advance(Models.LevelSession s, String period, int curStep, int curSub5) {
        int maxStep = s.durationBars;
        int step = Math.max(0, Math.min(maxStep, curStep));
        int sub5 = Math.max(1, Math.min(Models.SUB5_PER_DAY, curSub5));
        if (!(step >= maxStep && sub5 >= Models.SUB5_PER_DAY)) {
            if (sub5 < Models.SUB5_PER_DAY) {
                sub5 = Models.SUB5_PER_DAY;
            } else if (step < maxStep) {
                step += 1;
                sub5 = Models.SUB5_PER_DAY;
            }
        }
        return getSnapshot(s, period, step, sub5);
    }

    public Models.ReviewData buildReview(Models.LevelSession s, int step, int sub5) {
        int cStep = Math.max(0, Math.min(s.durationBars, step));
        int cSub = Math.max(1, Math.min(Models.SUB5_PER_DAY, sub5));
        int endIdx = Math.min(s.allBars.size() - 1, s.startIdx + cStep);
        List<Models.Bar> daily = buildSyncedDaily(s, endIdx, cSub);
        List<Models.Bar> played = daily.subList(Math.min(s.startIdx, daily.size()), daily.size());

        int rStart = Math.max(0, s.startIdx - 15);
        int rEnd = Math.min(s.allBars.size(), endIdx + 36);
        List<Models.Bar> rBars = new ArrayList<>(rEnd - rStart);
        for (int i = rStart; i < rEnd; i++) rBars.add(s.allBars.get(i).copy());
        int settleOff = endIdx - rStart;
        if (cSub < Models.SUB5_PER_DAY && !played.isEmpty() && settleOff < rBars.size()) {
            rBars.get(settleOff).close = played.get(played.size() - 1).close;
        }

        Models.ReviewData rd = new Models.ReviewData();
        rd.shape = classifyShape(played);
        rd.reviewBars = rBars;
        rd.playStartOffset = s.startIdx - rStart;
        rd.settleOffset = settleOff;
        return rd;
    }

    public Models.RevealData reveal(Models.LevelSession s, int step) {
        int cStep = Math.max(0, Math.min(s.durationBars, step));
        s.revealed = true;
        int endIdx = Math.min(s.allBars.size() - 1, s.startIdx + cStep);
        Models.RevealData rd = new Models.RevealData();
        rd.name = s.stock.name; rd.code = s.stock.code; rd.market = s.market;
        rd.startDate = s.allBars.get(s.startIdx).date;
        rd.endDate = s.allBars.get(endIdx).date;
        rd.synthetic = s.synthetic;
        rd.dates = new ArrayList<>(endIdx + 1);
        for (int i = 0; i <= endIdx; i++) rd.dates.add(s.allBars.get(i).date);
        return rd;
    }

    private static String classifyShape(List<Models.Bar> slice) {
        if (slice == null || slice.size() < 5) return "震荡行情（箱体）";
        double first = slice.get(0).close, last = slice.get(slice.size() - 1).close;
        double maxH = -1e18, minL = 1e18; int maxIdx = 0, minIdx = 0;
        for (int i = 0; i < slice.size(); i++) {
            Models.Bar b = slice.get(i);
            if (b.high > maxH) { maxH = b.high; maxIdx = i; }
            if (b.low < minL) { minL = b.low; minIdx = i; }
        }
        double netRet = (last - first) / Math.max(0.01, first);
        double maxGain = (maxH - first) / Math.max(0.01, first);
        double ddPeak = (maxH - last) / Math.max(0.01, maxH);
        double dropMin = (first - minL) / Math.max(0.01, first);
        double rebMin = (last - minL) / Math.max(0.01, minL);
        if (maxGain >= 0.45 && netRet >= 0.25) return "主升浪单边上涨行情";
        if (netRet >= 0.20) return "单边上升趋势行情";
        if (netRet <= -0.20) return "单边下跌趋势行情";
        if (maxGain >= 0.20 && ddPeak >= 0.18 && maxIdx < slice.size() * 0.85) return "冲高回落 / 假突破陷阱行情";
        if (dropMin >= 0.14 && rebMin >= 0.22 && minIdx > slice.size() * 0.15 && minIdx < slice.size() * 0.75) return "V型反转 / 探底回升行情";
        return "震荡行情（箱体）";
    }

    private static double round2(double v) { return Math.round(v * 100.0) / 100.0; }
    private static double round3(double v) { return Math.round(v * 1000.0) / 1000.0; }
}
