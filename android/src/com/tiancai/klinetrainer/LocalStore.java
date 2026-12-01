package com.tiancai.klinetrainer;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;

public final class LocalStore {
    private final Context ctx;
    private final File dir;

    public static class Profile {
        public boolean dark = true;
        public double baseCapital = 500000;
        public double accountEquity = 500000;
        public List<Models.RoundStat> stats = new ArrayList<>();
        public JSONObject chartPrefs = null;
    }

    public static class SavedSession {
        public Models.LevelSession session;
        public int step;
        public int sub5;
        public String period = "day";
        public double cash;
        public int shares;
        public int lockedShares;
        public int lockedOnStep = -1;
        public double positionCostBasis;
        public double costPrice;
        public double totalFee;
        public double startRefPrice;
        public double marginDebt;
        public double accruedInterest;
        public double totalInterestPaid;
        public boolean liquidated;
        public boolean settled;
        public Models.InitialPosition initialPosition;
        public List<Models.TradeRecord> trades = new ArrayList<>();
        public List<Models.Drawing> drawings = new ArrayList<>();
    }

    public LocalStore(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        this.dir = new File(ctx.getFilesDir(), "tiancai_native_v1");
        if (!dir.exists()) dir.mkdirs();
    }

    private String readText(String name) {
        try {
            File f = new File(dir, name);
            if (!f.exists()) return null;
            byte[] buf = new byte[(int) f.length()];
            try (FileInputStream fis = new FileInputStream(f)) {
                int off = 0;
                while (off < buf.length) {
                    int n = fis.read(buf, off, buf.length - off);
                    if (n <= 0) break;
                    off += n;
                }
            }
            return new String(buf, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    private void writeText(String name, String text) {
        try {
            File f = new File(dir, name);
            try (FileOutputStream fos = new FileOutputStream(f)) {
                fos.write(text.getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
        }
    }

    // ==================== PROFILE & CUSTOM MA PREFS ====================
    public Profile loadProfile() {
        Profile p = new Profile();
        try {
            String raw = readText("profile.json");
            if (raw == null || raw.isEmpty()) return p;
            JSONObject o = new JSONObject(raw);
            p.dark = !"light".equals(o.optString("theme", "dark"));
            double bc = o.optDouble("baseCapital", 500000);
            double eq = o.optDouble("accountEquity", bc);
            p.baseCapital = bc > 0 ? bc : 500000;
            p.accountEquity = eq > 0 ? eq : p.baseCapital;
            p.chartPrefs = o.optJSONObject("chartPrefs");
            JSONArray arr = o.optJSONArray("stats");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject s = arr.optJSONObject(i);
                    if (s == null) continue;
                    Models.RoundStat rs = new Models.RoundStat();
                    rs.retPct = s.optDouble("retPct", 0);
                    rs.pnl = s.optDouble("pnl", 0);
                    rs.initialCash = s.optDouble("initialCash", 500000);
                    rs.finalTotal = s.optDouble("finalTotal", 500000);
                    rs.trades = s.optInt("trades", 0);
                    rs.buys = s.optInt("buys", 0);
                    rs.violations = s.optInt("violations", 0);
                    rs.market = s.optString("market", "a");
                    rs.mode = s.optString("mode", "random");
                    rs.ts = s.optLong("ts", 0);
                    p.stats.add(rs);
                }
            }
        } catch (Exception ignored) {
        }
        return p;
    }

    public void saveProfile(Profile p, Theme theme) {
        try {
            JSONObject o = new JSONObject();
            o.put("theme", p.dark ? "dark" : "light");
            o.put("baseCapital", p.baseCapital);
            o.put("accountEquity", p.accountEquity);

            JSONObject cp = new JSONObject();
            cp.put("showTooltip", theme.showTooltip);
            cp.put("customUpColor", theme.customUpColor);
            cp.put("customDownColor", theme.customDownColor);
            cp.put("limitUpColorOn", theme.limitUpColorOn);
            cp.put("limitDownColorOn", theme.limitDownColorOn);
            cp.put("brokenUpColorOn", theme.brokenUpColorOn);
            cp.put("priedDownColorOn", theme.priedDownColorOn);
            cp.put("limitUpColor", theme.limitUpColor);
            cp.put("limitDownColor", theme.limitDownColor);
            cp.put("brokenUpColor", theme.brokenUpColor);
            cp.put("priedDownColor", theme.priedDownColor);
            JSONArray maArr = new JSONArray();
            for (Theme.MaConfig m : theme.maList) {
                JSONObject mo = new JSONObject();
                mo.put("id", m.id);
                mo.put("period", m.period);
                mo.put("color", m.color);
                mo.put("enabled", m.enabled);
                maArr.put(mo);
            }
            cp.put("maList", maArr);
            o.put("chartPrefs", cp);

            JSONArray arr = new JSONArray();
            int start = Math.max(0, p.stats.size() - 500);
            for (int i = start; i < p.stats.size(); i++) {
                Models.RoundStat rs = p.stats.get(i);
                JSONObject s = new JSONObject();
                s.put("retPct", rs.retPct); s.put("pnl", rs.pnl);
                s.put("initialCash", rs.initialCash); s.put("finalTotal", rs.finalTotal);
                s.put("trades", rs.trades); s.put("buys", rs.buys); s.put("violations", rs.violations);
                s.put("market", rs.market); s.put("mode", rs.mode); s.put("ts", rs.ts);
                arr.put(s);
            }
            o.put("stats", arr);
            writeText("profile.json", o.toString());
        } catch (Exception ignored) {
        }
    }

    public void applyPrefsToTheme(Profile p, Theme theme) {
        theme.apply(p.dark);
        if (p.chartPrefs == null) return;
        JSONObject cp = p.chartPrefs;
        theme.showTooltip = cp.optBoolean("showTooltip", true);
        theme.customUpColor = cp.optInt("customUpColor", 0);
        theme.customDownColor = cp.optInt("customDownColor", 0);
        theme.limitUpColorOn = cp.optBoolean("limitUpColorOn", true);
        theme.limitDownColorOn = cp.optBoolean("limitDownColorOn", true);
        theme.brokenUpColorOn = cp.optBoolean("brokenUpColorOn", true);
        theme.priedDownColorOn = cp.optBoolean("priedDownColorOn", false);
        theme.limitUpColor = cp.optInt("limitUpColor", Color.parseColor("#ffd000"));
        theme.limitDownColor = cp.optInt("limitDownColor", Color.parseColor("#9b4dff"));
        theme.brokenUpColor = cp.optInt("brokenUpColor", Color.parseColor("#f272bc"));
        theme.priedDownColor = cp.optInt("priedDownColor", Color.parseColor("#a8b4f8"));
        JSONArray maArr = cp.optJSONArray("maList");
        if (maArr != null && maArr.length() > 0) {
            List<Theme.MaConfig> list = new ArrayList<>();
            for (int i = 0; i < Math.min(maArr.length(), Theme.MAX_MA_COUNT); i++) {
                JSONObject mo = maArr.optJSONObject(i);
                if (mo == null) continue;
                String id = mo.optString("id", "ma_" + (i + 1));
                int period = Math.max(1, Math.min(500, mo.optInt("period", 5)));
                int col = mo.optInt("color", Theme.MA_PALETTE[i % Theme.MA_PALETTE.length]);
                boolean en = mo.optBoolean("enabled", true);
                list.add(new Theme.MaConfig(id, period, col, en));
            }
            if (!list.isEmpty()) theme.maList = list;
        }
        theme.apply(p.dark);
    }

    // ==================== ACTIVE SESSION ====================
    public void saveActiveSession(SavedSession ss) {
        if (ss == null || ss.session == null) return;
        try {
            JSONObject root = new JSONObject();
            Models.LevelSession s = ss.session;
            JSONObject so = new JSONObject();
            so.put("id", s.id); so.put("market", s.market); so.put("duration", s.duration);
            so.put("fq", s.fq); so.put("mode", s.mode); so.put("difficulty", s.difficulty);
            so.put("leverage", s.leverage); so.put("initialCash", s.initialCash);
            so.put("startIdx", s.startIdx); so.put("durationBars", s.durationBars);
            so.put("synthetic", s.synthetic); so.put("revealed", s.revealed);

            JSONObject st = new JSONObject();
            st.put("code", s.stock.code); st.put("name", s.stock.name);
            st.put("secid", s.stock.secid); st.put("market", s.stock.market);
            if (s.stock.limitPct != null) st.put("limitPct", s.stock.limitPct);
            so.put("stock", st);

            JSONArray barsArr = new JSONArray();
            for (Models.Bar b : s.allBars) {
                JSONArray row = new JSONArray();
                row.put(b.date); row.put(b.open); row.put(b.high); row.put(b.low); row.put(b.close);
                row.put(b.vol); row.put(b.amount); row.put(b.pctChg); row.put(b.turnover);
                barsArr.put(row);
            }
            so.put("allBars", barsArr);
            root.put("session", so);

            JSONObject cs = new JSONObject();
            cs.put("step", ss.step); cs.put("sub5", ss.sub5); cs.put("period", ss.period);
            cs.put("cash", ss.cash); cs.put("shares", ss.shares);
            cs.put("lockedShares", ss.lockedShares); cs.put("lockedOnStep", ss.lockedOnStep);
            cs.put("positionCostBasis", ss.positionCostBasis); cs.put("costPrice", ss.costPrice);
            cs.put("totalFee", ss.totalFee); cs.put("startRefPrice", ss.startRefPrice);
            cs.put("marginDebt", ss.marginDebt); cs.put("accruedInterest", ss.accruedInterest);
            cs.put("totalInterestPaid", ss.totalInterestPaid); cs.put("liquidated", ss.liquidated);
            cs.put("settled", ss.settled);
            if (ss.initialPosition != null && ss.initialPosition.shares > 0) {
                JSONObject ip = new JSONObject();
                ip.put("shares", ss.initialPosition.shares);
                ip.put("price", ss.initialPosition.price);
                ip.put("fee", ss.initialPosition.fee);
                cs.put("initialPosition", ip);
            }

            JSONArray trArr = new JSONArray();
            for (Models.TradeRecord t : ss.trades) trArr.put(tradeToJson(t));
            cs.put("trades", trArr);

            JSONArray drArr = new JSONArray();
            for (Models.Drawing d : ss.drawings) {
                JSONObject dObj = new JSONObject();
                dObj.put("id", d.id); dObj.put("type", d.type);
                dObj.put("color", d.color); dObj.put("lineWidth", d.lineWidth);
                dObj.put("dashed", d.dashed); dObj.put("locked", d.locked);
                JSONArray pts = new JSONArray();
                for (Models.DrawPoint pt : d.points) {
                    JSONArray p = new JSONArray();
                    p.put(pt.t); p.put(pt.price);
                    pts.put(p);
                }
                dObj.put("points", pts);
                drArr.put(dObj);
            }
            cs.put("drawings", drArr);

            root.put("client", cs);
            writeText("active_session.json", root.toString());
        } catch (Exception ignored) {
        }
    }

    public SavedSession loadActiveSession() {
        try {
            String raw = readText("active_session.json");
            if (raw == null || raw.isEmpty()) return null;
            JSONObject root = new JSONObject(raw);
            JSONObject so = root.optJSONObject("session");
            JSONObject cs = root.optJSONObject("client");
            if (so == null || cs == null || cs.optBoolean("settled", false)) return null;

            Models.LevelSession s = new Models.LevelSession();
            s.id = so.optString("id");
            s.market = so.optString("market", "a"); s.duration = so.optString("duration", "6m");
            s.fq = so.optString("fq", "qfq"); s.mode = so.optString("mode", "random");
            s.difficulty = so.optString("difficulty", "full"); s.leverage = so.optDouble("leverage", 1.0);
            s.initialCash = so.optDouble("initialCash", 500000); s.startIdx = so.optInt("startIdx", 140);
            s.durationBars = so.optInt("durationBars", 120); s.synthetic = so.optBoolean("synthetic", false);
            s.revealed = so.optBoolean("revealed", false);

            JSONObject st = so.optJSONObject("stock");
            Integer lim = st.has("limitPct") ? st.optInt("limitPct") : null;
            s.stock = new Models.StockInfo(st.optString("code"), st.optString("name"), st.optString("secid"), st.optString("market"), lim);

            JSONArray barsArr = so.optJSONArray("allBars");
            if (barsArr == null || barsArr.length() < 30) return null;
            for (int i = 0; i < barsArr.length(); i++) {
                JSONArray row = barsArr.optJSONArray(i);
                if (row == null || row.length() < 8) continue;
                Models.Bar b = new Models.Bar();
                b.date = row.optString(0);
                b.open = row.optDouble(1); b.high = row.optDouble(2);
                b.low = row.optDouble(3); b.close = row.optDouble(4);
                b.vol = row.optLong(5); b.amount = row.optLong(6);
                b.pctChg = row.optDouble(7); b.turnover = row.optDouble(8, 0);
                s.allBars.add(b);
            }

            SavedSession ss = new SavedSession();
            ss.session = s;
            ss.step = cs.optInt("step", 0); ss.sub5 = cs.optInt("sub5", Models.SUB5_PER_DAY);
            ss.period = cs.optString("period", "day"); ss.cash = cs.optDouble("cash", s.initialCash);
            ss.shares = cs.optInt("shares", 0); ss.lockedShares = cs.optInt("lockedShares", 0);
            ss.lockedOnStep = cs.optInt("lockedOnStep", -1);
            ss.costPrice = cs.optDouble("costPrice", 0);
            ss.positionCostBasis = cs.has("positionCostBasis") ? cs.optDouble("positionCostBasis", 0) : (ss.shares * ss.costPrice);
            ss.totalFee = cs.optDouble("totalFee", 0); ss.startRefPrice = cs.optDouble("startRefPrice", 1);
            ss.marginDebt = cs.optDouble("marginDebt", 0); ss.accruedInterest = cs.optDouble("accruedInterest", 0);
            ss.totalInterestPaid = cs.optDouble("totalInterestPaid", 0); ss.liquidated = cs.optBoolean("liquidated", false);
            JSONObject ip = cs.optJSONObject("initialPosition");
            if (ip != null && ip.optInt("shares", 0) > 0) {
                ss.initialPosition = new Models.InitialPosition();
                ss.initialPosition.shares = ip.optInt("shares");
                ss.initialPosition.price = ip.optDouble("price");
                ss.initialPosition.fee = ip.optDouble("fee");
            }

            JSONArray trArr = cs.optJSONArray("trades");
            if (trArr != null) {
                for (int i = 0; i < trArr.length(); i++) {
                    JSONObject to = trArr.optJSONObject(i);
                    if (to != null) ss.trades.add(tradeFromJson(to));
                }
            }
            JSONArray drArr = cs.optJSONArray("drawings");
            if (drArr != null) {
                for (int i = 0; i < drArr.length(); i++) {
                    JSONObject dObj = drArr.optJSONObject(i);
                    if (dObj == null) continue;
                    Models.Drawing d = new Models.Drawing();
                    d.id = dObj.optString("id"); d.type = dObj.optString("type");
                    d.color = dObj.optInt("color", Color.parseColor("#3ca8dc"));
                    d.lineWidth = (float) dObj.optDouble("lineWidth", 1.5);
                    d.dashed = dObj.optBoolean("dashed", false); d.locked = dObj.optBoolean("locked", false);
                    JSONArray pts = dObj.optJSONArray("points");
                    if (pts != null) {
                        for (int j = 0; j < pts.length(); j++) {
                            JSONArray p = pts.optJSONArray(j);
                            if (p != null && p.length() >= 2) d.points.add(new Models.DrawPoint(p.optDouble(0), p.optDouble(1)));
                        }
                    }
                    ss.drawings.add(d);
                }
            }
            return ss;
        } catch (Exception e) {
            return null;
        }
    }

    // ==================== 逐笔交割单归档 (delivery_orders.jsonl) ====================
    public Models.DeliveryRound buildAndArchiveDeliveryOrder(
            Models.LevelSession s, int step, int sub5, String shape,
            double finalTotal, double cashEnd, int sharesEnd, double costPriceEnd,
            double pnl, double retPct, double holdRetPct, double totalFee, double totalInterest,
            boolean liquidated, Models.InitialPosition initPos, List<Models.TradeRecord> rawTrades) {

        Models.DeliveryRound rec = new Models.DeliveryRound();
        rec.id = s.id != null ? s.id : ("round-" + System.currentTimeMillis());
        rec.settledAt = System.currentTimeMillis();
        rec.settledTime = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA).format(new Date(rec.settledAt));
        rec.market = s.market; rec.mode = s.mode; rec.duration = s.duration;
        rec.fq = s.fq; rec.difficulty = s.difficulty; rec.leverage = s.leverage;
        rec.synthetic = s.synthetic;
        rec.stockCode = s.stock != null ? s.stock.code : "";
        rec.stockName = s.stock != null ? s.stock.name : "";
        rec.limitPct = s.stock != null && s.stock.limitPct != null ? s.stock.limitPct : 10;
        int endIdx = Math.min(s.allBars.size() - 1, s.startIdx + step);
        rec.startDate = s.startIdx < s.allBars.size() ? s.allBars.get(s.startIdx).date : "";
        rec.endDate = endIdx >= 0 && endIdx < s.allBars.size() ? s.allBars.get(endIdx).date : "";
        rec.step = step; rec.totalSteps = s.durationBars;
        rec.shape = shape != null ? shape : "";
        rec.initialCash = r2(s.initialCash); rec.finalTotal = r2(finalTotal);
        rec.cashEnd = r2(cashEnd); rec.sharesEnd = sharesEnd; rec.costPriceEnd = r4(costPriceEnd);
        rec.pnl = r2(pnl); rec.retPct = r2(retPct); rec.holdRetPct = r2(holdRetPct);
        rec.alphaPct = r2(retPct - holdRetPct);
        rec.totalFee = r2(totalFee); rec.totalInterest = r2(totalInterest);
        rec.liquidated = liquidated;

        // Track weighted-average cost independently to compute exact per-sell realized PnL & holding days
        int held = 0;
        double avgCost = 0;
        Integer openStep = null;
        if (initPos != null && initPos.shares > 0) {
            held = initPos.shares;
            avgCost = (initPos.shares * initPos.price + initPos.fee) / initPos.shares;
            openStep = 0;
        }

        int seq = 0;
        for (Models.TradeRecord src : rawTrades) {
            seq++;
            Models.TradeRecord t = new Models.TradeRecord();
            t.seq = seq;
            t.step = src.step; t.sub5 = src.sub5; t.clock = src.clock; t.period = src.period;
            int bIdx = Math.min(s.allBars.size() - 1, s.startIdx + src.step);
            t.date = (bIdx >= 0 && bIdx < s.allBars.size()) ? s.allBars.get(bIdx).date : "";
            t.side = src.side; t.orderType = src.orderType; t.forced = src.forced;
            t.shares = src.shares; t.price = r4(src.price); t.amount = r2(src.amount);
            t.fee = r2(src.fee); t.borrowed = r2(src.borrowed); t.repaid = r2(src.repaid);
            t.ma20 = r4(src.ma20); t.distMa20Pct = r2(src.distMa20Pct);
            t.sharesBefore = held; t.avgCostBefore = held > 0 ? r4(avgCost) : 0;

            if ("buy".equals(t.side)) {
                rec.buyCount++;
                if (t.distMa20Pct >= -1.5) { rec.compliantBuys++; t.trendTag = "right"; }
                else { rec.violationBuys++; t.trendTag = "left"; }
                if (held <= 0) openStep = t.step;
                int newSh = held + t.shares;
                avgCost = newSh > 0 ? (held * avgCost + t.amount + t.fee) / newSh : 0;
                held = newSh;
            } else {
                rec.sellCount++;
                t.trendTag = t.distMa20Pct >= 0 ? "above_ma20" : "below_ma20";
                if (held > 0 && avgCost > 0 && t.shares > 0) {
                    double basis = avgCost * t.shares;
                    double rPnl = (t.price * t.shares - t.fee) - basis;
                    t.realizedPnl = r2(rPnl);
                    t.realizedPnlPct = basis > 0 ? r2((rPnl / basis) * 100.0) : 0.0;
                }
                if (openStep != null) t.holdingDays = Math.max(0, t.step - openStep);
                held = Math.max(0, held - t.shares);
                if (held <= 0) { avgCost = 0; openStep = null; }
            }
            t.sharesAfter = src.sharesAfter >= 0 ? src.sharesAfter : held;
            t.avgCostAfter = held > 0 ? r4(avgCost) : 0;
            t.costAfter = r4(src.costAfter);
            t.cashAfter = r2(src.cashAfter);
            t.equityAfter = r2(src.equityAfter);
            t.positionRatioPct = r2(src.positionRatioPct);
            rec.trades.add(t);
        }
        rec.tradeCount = rec.trades.size();
        appendDeliveryOrder(rec);
        return rec;
    }

    private void appendDeliveryOrder(Models.DeliveryRound rec) {
        try {
            List<Models.DeliveryRound> existing = loadDeliveryOrders();
            for (Models.DeliveryRound e : existing) {
                if (rec.id.equals(e.id)) return;
            }
            File f = new File(dir, "delivery_orders.jsonl");
            try (FileOutputStream fos = new FileOutputStream(f, true)) {
                fos.write((deliveryRoundToJson(rec).toString() + "\n").getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
        }
    }

    public List<Models.DeliveryRound> loadDeliveryOrders() {
        List<Models.DeliveryRound> list = new ArrayList<>();
        File f = new File(dir, "delivery_orders.jsonl");
        if (!f.exists()) return list;
        try (BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                String t = line.trim();
                if (t.isEmpty()) continue;
                try {
                    list.add(deliveryRoundFromJson(new JSONObject(t)));
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {
        }
        Collections.sort(list, (a, b) -> Long.compare(b.settledAt, a.settledAt));
        return list;
    }

    public Models.ArchiveSummary summarizeArchive(List<Models.DeliveryRound> list) {
        Models.ArchiveSummary s = new Models.ArchiveSummary();
        s.totalRounds = list.size();
        double sumRet = 0, sumAlpha = 0;
        for (Models.DeliveryRound r : list) {
            if (r.tradeCount > 0) {
                s.activeRounds++;
                if (r.retPct > 0) s.winRounds++;
                sumRet += r.retPct;
                sumAlpha += r.alphaPct;
            }
            s.totalTrades += r.tradeCount;
            s.totalBuys += r.buyCount;
            s.totalSells += r.sellCount;
            s.violationBuys += r.violationBuys;
            s.netPnl += r.pnl;
            s.totalFee += r.totalFee;
            s.totalInterest += r.totalInterest;
        }
        s.winRatePct = s.activeRounds > 0 ? r2((s.winRounds * 100.0) / s.activeRounds) : 0;
        s.rightSideBuyRatePct = s.totalBuys > 0 ? r2(((s.totalBuys - s.violationBuys) * 100.0) / s.totalBuys) : 100;
        s.avgRetPct = s.activeRounds > 0 ? r2(sumRet / s.activeRounds) : 0;
        s.avgAlphaPct = s.activeRounds > 0 ? r2(sumAlpha / s.activeRounds) : 0;
        return s;
    }

    public String exportArchiveToDownloads(boolean isCsv) {
        List<Models.DeliveryRound> records = loadDeliveryOrders();
        String ts = new SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(new Date());
        String filename = "tiancai-delivery-orders-" + ts + (isCsv ? ".csv" : ".json");
        String mime = isCsv ? "text/csv" : "application/json";
        String content = isCsv ? buildCsv(records) : buildJsonExport(records);
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                ContentResolver cr = ctx.getContentResolver();
                Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri != null) {
                    try (OutputStream os = cr.openOutputStream(uri)) {
                        if (os != null) os.write(bytes);
                    }
                    return "Download/" + filename;
                }
            }
            File outDir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (outDir == null) outDir = dir;
            if (!outDir.exists()) outDir.mkdirs();
            File outFile = new File(outDir, filename);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(bytes);
            }
            return outFile.getAbsolutePath();
        } catch (Exception e) {
            return null;
        }
    }

    private String buildJsonExport(List<Models.DeliveryRound> records) {
        try {
            JSONObject root = new JSONObject();
            root.put("exportedAt", new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA).format(new Date()));
            root.put("total", records.size());
            JSONArray arr = new JSONArray();
            for (Models.DeliveryRound r : records) arr.put(deliveryRoundToJson(r));
            root.put("records", arr);
            return root.toString(2);
        } catch (Exception e) {
            return "[]";
        }
    }

    private String buildCsv(List<Models.DeliveryRound> records) {
        StringBuilder sb = new StringBuilder("\uFEFF");
        sb.append("归档ID,结算时间,市场,模式,杠杆,标的代码,标的名称,行情起止,行情形态,本关收益率(%),躺平基准(%),超额Alpha(%),本关盈亏(元),本关手续费(元),本关利息(元),成交序号,成交日期,成交时刻,周期,方向,委托方式,成交价,股数,手数,成交额(元),单笔手续费(元),成交后持仓(股),成交后仓位(%),摊薄成本,加权成本,MA20偏离(%),顺逆势标签,持仓天数,单笔实现盈亏(元),单笔实现盈亏(%),是否强平\r\n");
        for (Models.DeliveryRound r : records) {
            String span = (!r.startDate.isEmpty() && !r.endDate.isEmpty()) ? (r.startDate + "~" + r.endDate) : "";
            String base = csv(r.id) + "," + csv(r.settledTime) + "," + csv("hk".equals(r.market) ? "港股" : "A股") + ","
                    + csv(Models.modeLabel(r.mode)) + "," + csv(r.leverage + "x") + "," + csv(r.stockCode) + "," + csv(r.stockName) + ","
                    + csv(span) + "," + csv(r.shape) + "," + r.retPct + "," + r.holdRetPct + "," + r.alphaPct + ","
                    + r.pnl + "," + r.totalFee + "," + r.totalInterest;
            if (r.trades.isEmpty()) {
                sb.append(base).append(",0,").append(csv(r.endDate)).append(",15:00,day,空仓,,,0,0,0,0,").append(r.sharesEnd).append(",0,,,,,,,,否\r\n");
                continue;
            }
            for (Models.TradeRecord t : r.trades) {
                String dirZh = t.forced ? "强平卖出" : ("buy".equals(t.side) ? "买入" : "卖出");
                String otZh = "limit".equals(t.orderType) ? "限价" : (t.forced ? "风控强平" : "市价");
                sb.append(base).append(",").append(t.seq).append(",").append(csv(t.date)).append(",").append(csv(t.clock)).append(",")
                        .append(csv(t.period)).append(",").append(csv(dirZh)).append(",").append(csv(otZh)).append(",")
                        .append(t.price).append(",").append(t.shares).append(",").append(Math.round(t.shares / 100.0)).append(",")
                        .append(t.amount).append(",").append(t.fee).append(",").append(t.sharesAfter).append(",").append(t.positionRatioPct).append(",")
                        .append(t.costAfter).append(",").append(t.avgCostAfter).append(",").append(t.distMa20Pct).append(",")
                        .append(csv(Models.trendTagZh(t.trendTag))).append(",")
                        .append(t.holdingDays != null ? t.holdingDays : "").append(",")
                        .append(t.realizedPnl != null ? t.realizedPnl : "").append(",")
                        .append(t.realizedPnlPct != null ? t.realizedPnlPct : "").append(",")
                        .append(t.forced ? "是" : "否").append("\r\n");
            }
        }
        return sb.toString();
    }

    private static String csv(String s) {
        if (s == null) return "";
        if (s.contains(",") || s.contains("\"") || s.contains("\n")) return "\"" + s.replace("\"", "\"\"") + "\"";
        return s;
    }

    private JSONObject tradeToJson(Models.TradeRecord t) throws Exception {
        JSONObject o = new JSONObject();
        o.put("seq", t.seq); o.put("step", t.step); o.put("sub5", t.sub5);
        o.put("date", t.date); o.put("clock", t.clock); o.put("period", t.period);
        o.put("side", t.side); o.put("orderType", t.orderType); o.put("forced", t.forced);
        o.put("shares", t.shares); o.put("price", t.price); o.put("amount", t.amount);
        o.put("fee", t.fee); o.put("borrowed", t.borrowed); o.put("repaid", t.repaid);
        o.put("barIdx", t.barIdx); o.put("sharesBefore", t.sharesBefore); o.put("sharesAfter", t.sharesAfter);
        o.put("costAfter", t.costAfter); o.put("avgCostBefore", t.avgCostBefore); o.put("avgCostAfter", t.avgCostAfter);
        o.put("cashAfter", t.cashAfter); o.put("equityAfter", t.equityAfter); o.put("positionRatioPct", t.positionRatioPct);
        if (t.realizedPnl != null) o.put("realizedPnl", t.realizedPnl);
        if (t.realizedPnlPct != null) o.put("realizedPnlPct", t.realizedPnlPct);
        if (t.holdingDays != null) o.put("holdingDays", t.holdingDays);
        o.put("ma20", t.ma20); o.put("distMa20Pct", t.distMa20Pct); o.put("trendTag", t.trendTag);
        return o;
    }

    private Models.TradeRecord tradeFromJson(JSONObject o) {
        Models.TradeRecord t = new Models.TradeRecord();
        t.seq = o.optInt("seq"); t.step = o.optInt("step"); t.sub5 = o.optInt("sub5", Models.SUB5_PER_DAY);
        t.date = o.optString("date", ""); t.clock = o.optString("clock", "15:00"); t.period = o.optString("period", "day");
        t.side = o.optString("side", "buy"); t.orderType = o.optString("orderType", "market"); t.forced = o.optBoolean("forced");
        t.shares = o.optInt("shares"); t.price = o.optDouble("price"); t.amount = o.optDouble("amount");
        t.fee = o.optDouble("fee"); t.borrowed = o.optDouble("borrowed"); t.repaid = o.optDouble("repaid");
        t.barIdx = o.optInt("barIdx"); t.sharesBefore = o.optInt("sharesBefore"); t.sharesAfter = o.optInt("sharesAfter");
        t.costAfter = o.optDouble("costAfter"); t.avgCostBefore = o.optDouble("avgCostBefore"); t.avgCostAfter = o.optDouble("avgCostAfter");
        t.cashAfter = o.optDouble("cashAfter"); t.equityAfter = o.optDouble("equityAfter"); t.positionRatioPct = o.optDouble("positionRatioPct");
        if (o.has("realizedPnl")) t.realizedPnl = o.optDouble("realizedPnl");
        if (o.has("realizedPnlPct")) t.realizedPnlPct = o.optDouble("realizedPnlPct");
        if (o.has("holdingDays")) t.holdingDays = o.optInt("holdingDays");
        t.ma20 = o.optDouble("ma20"); t.distMa20Pct = o.optDouble("distMa20Pct"); t.trendTag = o.optString("trendTag", "");
        return t;
    }

    private JSONObject deliveryRoundToJson(Models.DeliveryRound r) throws Exception {
        JSONObject o = new JSONObject();
        o.put("id", r.id); o.put("settledAt", r.settledAt); o.put("settledTime", r.settledTime);
        o.put("market", r.market); o.put("mode", r.mode); o.put("duration", r.duration);
        o.put("fq", r.fq); o.put("difficulty", r.difficulty); o.put("leverage", r.leverage);
        o.put("synthetic", r.synthetic); o.put("stockCode", r.stockCode); o.put("stockName", r.stockName);
        o.put("limitPct", r.limitPct); o.put("startDate", r.startDate); o.put("endDate", r.endDate);
        o.put("step", r.step); o.put("totalSteps", r.totalSteps); o.put("shape", r.shape);
        o.put("initialCash", r.initialCash); o.put("finalTotal", r.finalTotal); o.put("cashEnd", r.cashEnd);
        o.put("sharesEnd", r.sharesEnd); o.put("costPriceEnd", r.costPriceEnd); o.put("pnl", r.pnl);
        o.put("retPct", r.retPct); o.put("holdRetPct", r.holdRetPct); o.put("alphaPct", r.alphaPct);
        o.put("totalFee", r.totalFee); o.put("totalInterest", r.totalInterest); o.put("liquidated", r.liquidated);
        o.put("tradeCount", r.tradeCount); o.put("buyCount", r.buyCount); o.put("sellCount", r.sellCount);
        o.put("compliantBuys", r.compliantBuys); o.put("violationBuys", r.violationBuys);
        JSONArray tr = new JSONArray();
        for (Models.TradeRecord t : r.trades) tr.put(tradeToJson(t));
        o.put("trades", tr);
        return o;
    }

    private Models.DeliveryRound deliveryRoundFromJson(JSONObject o) {
        Models.DeliveryRound r = new Models.DeliveryRound();
        r.id = o.optString("id"); r.settledAt = o.optLong("settledAt"); r.settledTime = o.optString("settledTime");
        r.market = o.optString("market", "a"); r.mode = o.optString("mode", "random"); r.duration = o.optString("duration", "6m");
        r.fq = o.optString("fq", "qfq"); r.difficulty = o.optString("difficulty", "full"); r.leverage = o.optDouble("leverage", 1.0);
        r.synthetic = o.optBoolean("synthetic"); r.stockCode = o.optString("stockCode"); r.stockName = o.optString("stockName");
        r.limitPct = o.optInt("limitPct", 10); r.startDate = o.optString("startDate"); r.endDate = o.optString("endDate");
        r.step = o.optInt("step"); r.totalSteps = o.optInt("totalSteps"); r.shape = o.optString("shape");
        r.initialCash = o.optDouble("initialCash"); r.finalTotal = o.optDouble("finalTotal"); r.cashEnd = o.optDouble("cashEnd");
        r.sharesEnd = o.optInt("sharesEnd"); r.costPriceEnd = o.optDouble("costPriceEnd"); r.pnl = o.optDouble("pnl");
        r.retPct = o.optDouble("retPct"); r.holdRetPct = o.optDouble("holdRetPct"); r.alphaPct = o.optDouble("alphaPct");
        r.totalFee = o.optDouble("totalFee"); r.totalInterest = o.optDouble("totalInterest"); r.liquidated = o.optBoolean("liquidated");
        r.tradeCount = o.optInt("tradeCount"); r.buyCount = o.optInt("buyCount"); r.sellCount = o.optInt("sellCount");
        r.compliantBuys = o.optInt("compliantBuys"); r.violationBuys = o.optInt("violationBuys");
        JSONArray tr = o.optJSONArray("trades");
        if (tr != null) {
            for (int i = 0; i < tr.length(); i++) {
                JSONObject to = tr.optJSONObject(i);
                if (to != null) r.trades.add(tradeFromJson(to));
            }
        }
        return r;
    }

    private static double r2(double v) { return Math.round(v * 100.0) / 100.0; }
    private static double r4(double v) { return Math.round(v * 10000.0) / 10000.0; }
}
