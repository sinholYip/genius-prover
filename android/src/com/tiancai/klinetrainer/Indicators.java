package com.tiancai.klinetrainer;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public final class Indicators {
    public static class Gap {
        public int startIdx;
        public int endIdx;
        public double top;
        public double bottom;
        public String type; // "up" | "down"
    }

    public static class Signal {
        public String limit; // "up" | "down" | "brokenUp" | "priedDown" | null
    }

    public static class Result {
        public Double[] ma5;
        public Double[] ma10;
        public Double[] ma20;
        public Double[] ma60;
        public Map<Integer, Double[]> customMa = new HashMap<>();
        public Double[] bollMid;
        public Double[] bollUpper;
        public Double[] bollLower;
        public Double[] macdDif;
        public Double[] macdDea;
        public Double[] macdHist;
        public Double[] kdjK;
        public Double[] kdjD;
        public Double[] kdjJ;
        public Double[] rsi6;
        public Double[] rsi12;
        public Double[] rsi24;
        public Double[] obv;
        public Double[] obvMa;
        public Double[] vr;
        public Double[] vrMa;
        public List<Gap> gaps = new ArrayList<>();
        public Signal[] signals;
    }

    private static Double[] sma(double[] vals, int n) {
        Double[] out = new Double[vals.length];
        if (n < 1) return out;
        double sum = 0;
        for (int i = 0; i < vals.length; i++) {
            sum += vals[i];
            if (i >= n) sum -= vals[i - n];
            if (i >= n - 1) out[i] = sum / n;
        }
        return out;
    }

    private static double[] ema(double[] vals, int n) {
        double[] out = new double[vals.length];
        if (vals.length == 0) return out;
        double k = 2.0 / (n + 1);
        double cur = vals[0];
        out[0] = cur;
        for (int i = 1; i < vals.length; i++) {
            cur = vals[i] * k + cur * (1.0 - k);
            out[i] = cur;
        }
        return out;
    }

    private static Double[] calcRsi(double[] closes, int period) {
        Double[] out = new Double[closes.length];
        if (closes.length <= period) return out;
        double avgGain = 0, avgLoss = 0;
        for (int i = 1; i <= period; i++) {
            double d = closes[i] - closes[i - 1];
            if (d > 0) avgGain += d; else avgLoss -= d;
        }
        avgGain /= period; avgLoss /= period;
        out[period] = avgLoss == 0 ? 100.0 : 100.0 - 100.0 / (1.0 + avgGain / avgLoss);
        for (int i = period + 1; i < closes.length; i++) {
            double d = closes[i] - closes[i - 1];
            avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
            avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
            out[i] = avgLoss == 0 ? 100.0 : 100.0 - 100.0 / (1.0 + avgGain / avgLoss);
        }
        return out;
    }

    public static Result computeAll(List<Models.Bar> bars, Integer limitPct, List<Integer> extraMaPeriods) {
        Result r = new Result();
        int n = bars == null ? 0 : bars.size();
        if (n == 0) {
            r.signals = new Signal[0];
            return r;
        }
        double[] closes = new double[n];
        for (int i = 0; i < n; i++) closes[i] = bars.get(i).close;

        r.ma5 = sma(closes, 5);
        r.ma10 = sma(closes, 10);
        r.ma20 = sma(closes, 20);
        r.ma60 = sma(closes, 60);
        r.customMa.put(5, r.ma5);
        r.customMa.put(10, r.ma10);
        r.customMa.put(20, r.ma20);
        r.customMa.put(60, r.ma60);
        if (extraMaPeriods != null) {
            for (Integer p : extraMaPeriods) {
                if (p != null && p >= 1 && p <= 500 && !r.customMa.containsKey(p)) {
                    r.customMa.put(p, sma(closes, p));
                }
            }
        }

        // BOLL(20, 2)
        r.bollMid = new Double[n];
        r.bollUpper = new Double[n];
        r.bollLower = new Double[n];
        for (int i = 19; i < n; i++) {
            double mid = r.ma20[i];
            double sumSq = 0;
            for (int j = i - 19; j <= i; j++) {
                double diff = closes[j] - mid;
                sumSq += diff * diff;
            }
            double std = Math.sqrt(sumSq / 20.0);
            r.bollMid[i] = mid;
            r.bollUpper[i] = mid + 2.0 * std;
            r.bollLower[i] = mid - 2.0 * std;
        }

        // MACD(12, 26, 9)
        double[] e12 = ema(closes, 12);
        double[] e26 = ema(closes, 26);
        double[] dif = new double[n];
        for (int i = 0; i < n; i++) dif[i] = e12[i] - e26[i];
        double[] dea = ema(dif, 9);
        r.macdDif = new Double[n]; r.macdDea = new Double[n]; r.macdHist = new Double[n];
        for (int i = 0; i < n; i++) {
            r.macdDif[i] = dif[i]; r.macdDea[i] = dea[i]; r.macdHist[i] = 2.0 * (dif[i] - dea[i]);
        }

        // KDJ(9, 3, 3)
        r.kdjK = new Double[n]; r.kdjD = new Double[n]; r.kdjJ = new Double[n];
        double kVal = 50, dVal = 50;
        for (int i = 0; i < n; i++) {
            int s = Math.max(0, i - 8);
            double hi = -1e18, lo = 1e18;
            for (int j = s; j <= i; j++) {
                Models.Bar b = bars.get(j);
                if (b.high > hi) hi = b.high;
                if (b.low < lo) lo = b.low;
            }
            double rsv = hi > lo ? ((bars.get(i).close - lo) / (hi - lo)) * 100.0 : 50.0;
            kVal = (2.0 / 3.0) * kVal + (1.0 / 3.0) * rsv;
            dVal = (2.0 / 3.0) * dVal + (1.0 / 3.0) * kVal;
            r.kdjK[i] = kVal; r.kdjD[i] = dVal; r.kdjJ[i] = 3.0 * kVal - 2.0 * dVal;
        }

        // RSI(6, 12, 24)
        r.rsi6 = calcRsi(closes, 6);
        r.rsi12 = calcRsi(closes, 12);
        r.rsi24 = calcRsi(closes, 24);

        // OBV + MA30
        double[] obvRaw = new double[n];
        r.obv = new Double[n];
        double accObv = 0;
        for (int i = 0; i < n; i++) {
            if (i > 0) {
                double c = bars.get(i).close, p = bars.get(i - 1).close;
                if (c > p) accObv += bars.get(i).vol;
                else if (c < p) accObv -= bars.get(i).vol;
            }
            obvRaw[i] = accObv; r.obv[i] = accObv;
        }
        r.obvMa = sma(obvRaw, 30);

        // VR(26) + MA6
        r.vr = new Double[n];
        double[] vrRaw = new double[n];
        for (int i = 0; i < n; i++) {
            int s = Math.max(0, i - 25);
            double av = 0, bv = 0, cv = 0;
            for (int j = s; j <= i; j++) {
                Models.Bar b = bars.get(j);
                double prev = j > 0 ? bars.get(j - 1).close : b.open;
                if (b.close > prev) av += b.vol;
                else if (b.close < prev) bv += b.vol;
                else cv += b.vol;
            }
            double denom = bv + cv * 0.5;
            double v = denom > 0 ? ((av + cv * 0.5) / denom) * 100.0 : 100.0;
            v = Math.min(500.0, Math.max(10.0, v));
            vrRaw[i] = v; r.vr[i] = v;
        }
        r.vrMa = sma(vrRaw, 6);

        // Unfilled Gaps
        for (int i = 1; i < n; i++) {
            Models.Bar prev = bars.get(i - 1), cur = bars.get(i);
            if (cur.low > prev.high * 1.0005) {
                double top = cur.low, bot = prev.high;
                boolean filled = false;
                for (int j = i + 1; j < n; j++) {
                    double lj = bars.get(j).low;
                    if (lj <= bot) { filled = true; break; }
                    if (lj < top) top = lj;
                }
                if (!filled && top > bot) {
                    Gap g = new Gap(); g.startIdx = i; g.endIdx = n - 1; g.top = top; g.bottom = bot; g.type = "up";
                    r.gaps.add(g);
                }
            } else if (cur.high < prev.low * 0.9995) {
                double top = prev.low, bot = cur.high;
                boolean filled = false;
                for (int j = i + 1; j < n; j++) {
                    double hj = bars.get(j).high;
                    if (hj >= top) { filled = true; break; }
                    if (hj > bot) bot = hj;
                }
                if (!filled && top > bot) {
                    Gap g = new Gap(); g.startIdx = i; g.endIdx = n - 1; g.top = top; g.bottom = bot; g.type = "down";
                    r.gaps.add(g);
                }
            }
        }

        // Daily K limit signals
        r.signals = new Signal[n];
        for (int i = 0; i < n; i++) {
            Signal sig = new Signal();
            if (limitPct != null && limitPct > 0 && i > 0) {
                double prevC = bars.get(i - 1).close;
                Models.Bar b = bars.get(i);
                if (prevC > 0) {
                    double eps = Math.max(0.012, prevC * 0.0018);
                    double upLim = Math.round(prevC * (1.0 + limitPct / 100.0) * 100.0) / 100.0;
                    double dnLim = Math.round(prevC * (1.0 - limitPct / 100.0) * 100.0) / 100.0;
                    if (b.close >= upLim - eps) sig.limit = "up";
                    else if (b.close <= dnLim + eps) sig.limit = "down";
                    else if (b.high >= upLim - eps) sig.limit = "brokenUp";
                    else if (b.low <= dnLim + eps) sig.limit = "priedDown";
                }
            }
            r.signals[i] = sig;
        }
        return r;
    }
}
