package com.tiancai.klinetrainer;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.View;

import java.util.ArrayList;
import java.util.List;

public final class MiniChartViews {
    public static class ReviewChartView extends View {
        private final Theme T;
        private List<Models.Bar> bars = new ArrayList<>();
        private int settleOffset = 0, playStartOffset = 0;
        private List<Models.TradeRecord> trades = new ArrayList<>();
        private final Paint pFill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pStroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pDash = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        public ReviewChartView(Context ctx, Theme theme) {
            super(ctx); this.T = theme;
            pFill.setStyle(Paint.Style.FILL); pStroke.setStyle(Paint.Style.STROKE); pDash.setStyle(Paint.Style.STROKE);
        }

        public void setReview(Models.ReviewData rd, List<Models.TradeRecord> trs) {
            this.bars = rd != null && rd.reviewBars != null ? rd.reviewBars : new ArrayList<>();
            this.settleOffset = rd != null ? rd.settleOffset : 0;
            this.playStartOffset = rd != null ? rd.playStartOffset : 0;
            this.trades = trs != null ? trs : new ArrayList<>();
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            super.onDraw(c);
            float w = getWidth(), h = getHeight(), d = getResources().getDisplayMetrics().density;
            c.drawColor(T.bgCanvas);
            if (bars.size() < 2) return;
            float padL = 8 * d, padR = 8 * d, padT = 16 * d, padB = 10 * d;
            float innerW = w - padL - padR, innerH = h - padT - padB;
            double minP = 1e18, maxP = -1e18;
            for (Models.Bar b : bars) { if (b.close < minP) minP = b.close; if (b.close > maxP) maxP = b.close; }
            double span = Math.max(0.01, maxP - minP);
            int split = Math.max(0, Math.min(bars.size() - 1, settleOffset));
            float splitX = padL + (split / (float) (bars.size() - 1)) * innerW;

            pFill.setColor(Color.argb(18, 0, 229, 255)); c.drawRect(splitX, padT, w - padR, h - padB, pFill);

            path.reset();
            for (int i = 0; i <= split; i++) {
                float x = padL + (i / (float) (bars.size() - 1)) * innerW;
                float y = (float) (padT + ((maxP - bars.get(i).close) / span) * innerH);
                if (i == 0) path.moveTo(x, y); else path.lineTo(x, y);
            }
            pStroke.setColor(T.upColor); pStroke.setStrokeWidth(1.6f * d); c.drawPath(path, pStroke);

            if (split < bars.size() - 1) {
                path.reset();
                for (int i = split; i < bars.size(); i++) {
                    float x = padL + (i / (float) (bars.size() - 1)) * innerW;
                    float y = (float) (padT + ((maxP - bars.get(i).close) / span) * innerH);
                    if (i == split) path.moveTo(x, y); else path.lineTo(x, y);
                }
                pDash.setColor(Color.parseColor("#00e5ff")); pDash.setStrokeWidth(1.4f * d);
                pDash.setPathEffect(new DashPathEffect(new float[]{3 * d, 2 * d}, 0));
                c.drawPath(path, pDash);
            }

            pDash.setColor(Color.parseColor("#00e5ff")); pDash.setStrokeWidth(1f * d);
            pDash.setPathEffect(new DashPathEffect(new float[]{4 * d, 3 * d}, 0));
            c.drawLine(splitX, padT - 4 * d, splitX, h - padB, pDash);
            pText.setColor(Color.parseColor("#00e5ff")); pText.setTextSize(9.5f * d); pText.setTextAlign(Paint.Align.LEFT);
            c.drawText("未来", Math.min(w - 28 * d, splitX + 4 * d), 11 * d, pText);

            for (Models.TradeRecord tr : trades) {
                int rIdx = playStartOffset + tr.step;
                if (rIdx < 0 || rIdx >= bars.size()) continue;
                float x = padL + (rIdx / (float) (bars.size() - 1)) * innerW;
                float y = (float) (padT + ((maxP - bars.get(rIdx).close) / span) * innerH);
                pFill.setColor("buy".equals(tr.side) ? Color.parseColor("#e1251b") : Color.parseColor("#1677ff"));
                c.drawCircle(x, y, 5 * d, pFill);
                pText.setColor(Color.WHITE); pText.setTextSize(8 * d); pText.setTextAlign(Paint.Align.CENTER);
                c.drawText("buy".equals(tr.side) ? "B" : "S", x, y + 3 * d, pText);
            }
        }
    }

    public static class EquityCurveView extends View {
        private final Theme T;
        private List<Models.RoundStat> history = new ArrayList<>();
        private final Paint pFill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pStroke = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pDash = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        public EquityCurveView(Context ctx, Theme theme) {
            super(ctx); this.T = theme;
            pFill.setStyle(Paint.Style.FILL); pStroke.setStyle(Paint.Style.STROKE); pDash.setStyle(Paint.Style.STROKE);
        }

        public void setHistory(List<Models.RoundStat> list) {
            this.history = list != null ? list : new ArrayList<>();
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            super.onDraw(c);
            float w = getWidth(), h = getHeight(), d = getResources().getDisplayMetrics().density;
            c.drawColor(T.bgCanvas);
            if (history.isEmpty()) {
                pText.setColor(T.axisText); pText.setTextSize(11 * d); pText.setTextAlign(Paint.Align.CENTER);
                c.drawText("暂无关卡净值曲线", w * 0.5f, h * 0.5f + 4 * d, pText);
                return;
            }
            double[] pts = new double[history.size() + 1];
            double acc = 0, minV = 0, maxV = 0;
            for (int i = 0; i < history.size(); i++) {
                acc += history.get(i).retPct; pts[i + 1] = acc;
                if (acc < minV) minV = acc; if (acc > maxV) maxV = acc;
            }
            double span = Math.max(1.0, maxV - minV);
            float pad = 10 * d, iw = w - pad * 2, ih = h - pad * 2;
            float zy = (float) (pad + ((maxV - 0) / span) * ih);
            pDash.setColor(T.grid); pDash.setStrokeWidth(1f * d);
            pDash.setPathEffect(new DashPathEffect(new float[]{2 * d, 2 * d}, 0));
            c.drawLine(pad, zy, w - pad, zy, pDash);

            path.reset();
            for (int i = 0; i < pts.length; i++) {
                float x = pad + (i / (float) Math.max(1, pts.length - 1)) * iw;
                float y = (float) (pad + ((maxV - pts[i]) / span) * ih);
                if (i == 0) path.moveTo(x, y); else path.lineTo(x, y);
            }
            int col = pts[pts.length - 1] >= 0 ? T.upColor : T.downColor;
            pStroke.setColor(col); pStroke.setStrokeWidth(1.8f * d); c.drawPath(path, pStroke);
            pFill.setColor(col); c.drawCircle(pad + iw, (float) (pad + ((maxV - pts[pts.length - 1]) / span) * ih), 3.2f * d, pFill);
        }
    }
}
