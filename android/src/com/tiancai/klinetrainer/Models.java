package com.tiancai.klinetrainer;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public final class Models {
    public static final int SUB5_PER_DAY = 48;

    public static class StockInfo {
        public String code;
        public String name;
        public String secid;
        public String market; // "a" | "hk"
        public Integer limitPct; // 5 | 10 | 20 | 30 | null

        public StockInfo(String code, String name, String secid, String market, Integer limitPct) {
            this.code = code;
            this.name = name;
            this.secid = secid;
            this.market = market;
            this.limitPct = limitPct;
        }
    }

    public static class Bar {
        public int idx;
        public String date;
        public String clock = "15:00";
        public double open;
        public double high;
        public double low;
        public double close;
        public long vol;
        public long amount;
        public double pctChg;
        public double turnover;
        public int dayIdx;
        public int dayStartIdx;
        public int dayEndIdx;
        public int sub5Start = 1;
        public int sub5End = SUB5_PER_DAY;

        public Bar copy() {
            Bar b = new Bar();
            b.idx = idx; b.date = date; b.clock = clock;
            b.open = open; b.high = high; b.low = low; b.close = close;
            b.vol = vol; b.amount = amount; b.pctChg = pctChg; b.turnover = turnover;
            b.dayIdx = dayIdx; b.dayStartIdx = dayStartIdx; b.dayEndIdx = dayEndIdx;
            b.sub5Start = sub5Start; b.sub5End = sub5End;
            return b;
        }
    }

    public static class InitialPosition {
        public int shares;
        public double price;
        public double fee;
    }

    public static class TradeRecord {
        public int seq;
        public int step;
        public int sub5;
        public String date = "";
        public String clock = "15:00";
        public String period = "day";
        public String side = "buy"; // "buy" | "sell"
        public String orderType = "market"; // "market" | "limit" | "forced"
        public int shares;
        public double price;
        public double amount;
        public double fee;
        public double borrowed;
        public double repaid;
        public int barIdx;
        public int sharesBefore;
        public int sharesAfter;
        public double costAfter;       // 同花顺摊薄成本
        public double avgCostBefore;   // 加权成本
        public double avgCostAfter;
        public double cashAfter;
        public double equityAfter;
        public double positionRatioPct;
        public Double realizedPnl;
        public Double realizedPnlPct;
        public Integer holdingDays;
        public double ma20;
        public double distMa20Pct;
        public String trendTag = ""; // right | left | above_ma20 | below_ma20
        public boolean forced;
    }

    public static class DeliveryRound {
        public String id;
        public long settledAt;
        public String settledTime = "";
        public String market = "a";
        public String mode = "random";
        public String duration = "6m";
        public String fq = "qfq";
        public String difficulty = "full";
        public double leverage = 1.0;
        public boolean synthetic;
        public String stockCode = "";
        public String stockName = "";
        public int limitPct = 10;
        public String startDate = "";
        public String endDate = "";
        public int step;
        public int totalSteps;
        public String shape = "";
        public double initialCash;
        public double finalTotal;
        public double cashEnd;
        public int sharesEnd;
        public double costPriceEnd;
        public double pnl;
        public double retPct;
        public double holdRetPct;
        public double alphaPct;
        public double totalFee;
        public double totalInterest;
        public boolean liquidated;
        public int tradeCount;
        public int buyCount;
        public int sellCount;
        public int compliantBuys;
        public int violationBuys;
        public List<TradeRecord> trades = new ArrayList<>();
    }

    public static class ArchiveSummary {
        public int totalRounds;
        public int activeRounds;
        public int winRounds;
        public double winRatePct;
        public int totalTrades;
        public int totalBuys;
        public int totalSells;
        public int violationBuys;
        public double rightSideBuyRatePct;
        public double netPnl;
        public double totalFee;
        public double totalInterest;
        public double avgRetPct;
        public double avgAlphaPct;
    }

    public static class TradeMarker {
        public int barIdx;
        public String side;
        public double price;

        public TradeMarker(int barIdx, String side, double price) {
            this.barIdx = barIdx;
            this.side = side;
            this.price = price;
        }
    }

    public static class DrawPoint {
        public double t;
        public double price;

        public DrawPoint(double t, double price) {
            this.t = t;
            this.price = price;
        }
    }

    public static class Drawing {
        public String id;
        public String type; // "hline" | "tline" | "ray" | "measure"
        public List<DrawPoint> points = new ArrayList<>();
        public int color;
        public float lineWidth = 1.5f;
        public boolean dashed = false;
        public boolean locked = false;
    }

    public static class RoundStat {
        public double retPct;
        public double pnl;
        public double initialCash;
        public double finalTotal;
        public int trades;
        public int buys;
        public int violations;
        public String market;
        public String mode;
        public long ts;
    }

    public static class LevelSession {
        public String id;
        public String market;
        public String duration;
        public String fq;
        public String mode;
        public String difficulty;
        public double leverage;
        public double initialCash;
        public StockInfo stock;
        public List<Bar> allBars = new ArrayList<>();
        public int startIdx;
        public int durationBars;
        public boolean synthetic;
        public boolean revealed;
        public transient Map<Integer, List<Bar>> intraday5mCache = new HashMap<>();
    }

    public static class PeriodSnap {
        public String period;
        public int step;
        public int sub5;
        public String clock;
        public double livePrice;
        public boolean atEnd;
        public List<Bar> dailyBars;
        public List<Bar> bars;
    }

    public static class ReviewData {
        public String shape;
        public List<Bar> reviewBars;
        public int playStartOffset;
        public int settleOffset;
    }

    public static class RevealData {
        public String name;
        public String code;
        public String market;
        public String startDate;
        public String endDate;
        public boolean synthetic;
        public List<String> dates;
    }

    public static String fmtPrice(double v) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return "--";
        if (Math.abs(v) >= 10.0) return String.format(Locale.US, "%.2f", v);
        return String.format(Locale.US, "%.3f", v);
    }

    public static String fmtMoney(double v) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return "0.00";
        return String.format(Locale.US, "%,.2f", v);
    }

    public static String fmtShortMoney(double v) {
        double a = Math.abs(v);
        if (a >= 1e8) return String.format(Locale.US, "%.2f亿", v / 1e8);
        if (a >= 1e5) return String.format(Locale.US, "%.2f万", v / 1e4);
        return String.format(Locale.US, "%,.0f", v);
    }

    public static String fmtQty(double v) {
        double a = Math.abs(v);
        if (a >= 1e8) return String.format(Locale.US, "%.2f亿", v / 1e8);
        if (a >= 1e6) return String.format(Locale.US, "%.0f万", v / 1e4);
        if (a >= 1e4) return String.format(Locale.US, "%.1f万", v / 1e4);
        return String.valueOf(Math.round(v));
    }

    public static String periodLabel(String p) {
        if ("week".equals(p)) return "周K";
        if ("month".equals(p)) return "月K";
        if ("min60".equals(p)) return "60分";
        if ("min30".equals(p)) return "30分";
        if ("min15".equals(p)) return "15分";
        if ("min5".equals(p)) return "5分";
        return "日K";
    }

    public static String nextStepHint(String p) {
        if ("min60".equals(p)) return "+4根·1日";
        if ("min30".equals(p)) return "+8根·1日";
        if ("min15".equals(p)) return "+16根·1日";
        if ("min5".equals(p)) return "+48根·1日";
        return "+1日";
    }

    public static String modeLabel(String m) {
        if ("trend".equals(m)) return "趋势拿单";
        if ("range".equals(m)) return "箱体震荡";
        if ("trap".equals(m)) return "陷阱止损";
        if ("sellwave".equals(m)) return "主升浪全程";
        if ("pattern".equals(m)) return "K线形态专项";
        return "随机混合";
    }

    public static String diffLabel(String d) {
        if ("basic".equals(d)) return "中级";
        if ("off".equals(d)) return "高级";
        return "初级";
    }

    public static String trendTagZh(String tag) {
        if ("right".equals(tag)) return "顺势右侧";
        if ("left".equals(tag)) return "逆势左侧";
        if ("above_ma20".equals(tag)) return "MA20上方";
        if ("below_ma20".equals(tag)) return "MA20下方";
        return "";
    }
}
