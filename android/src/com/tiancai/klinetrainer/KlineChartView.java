package com.tiancai.klinetrainer;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public class KlineChartView extends View {
    public interface Listener {
        void onFocusBar(int barIdx, Models.Bar bar, Indicators.Result ind);
        void onSubTap(int slot);
        void onDrawingSelectionChanged(Models.Drawing selected);
        void onDrawModeChanged(String mode);
        void onDrawStep(String mode, int step);
        void onDrawingsChanged();
    }

    private final Theme T;
    private Listener listener;

    private List<Models.Bar> bars = new ArrayList<>();
    private Integer limitPct = 10;
    private Indicators.Result ind;
    private List<Models.TradeMarker> trades = new ArrayList<>();
    private Double costPrice = null; // can be negative when diluted cost < 0!
    private String period = "day";
    private List<String> revealedDates = null;

    // Display options (custom MAs live in T.maList; nakedMaOverride temporarily overrides during 'off' mode)
    public Map<String, Boolean> nakedMaOverride = null;
    public boolean optBoll = false, optGap = true, optLimit = true;
    public String sub1 = "VOL", sub2 = "MACD";

    // Viewport state
    private int visibleCount = 52;
    private int rightOffset = 0;

    // Cached plot geometry
    private float plotW, mainH, subTop, subH, axisW, mainPadTop, mainPadBot;
    private int visStart, visEnd;
    private double minP = 0, maxP = 1;
    private float stepX = 10f;

    // Crosshair state
    private boolean crossActive = false;
    private float crossX, crossY;
    private int crossBarIdx = -1;

    // Drawing state
    private String drawMode = null;
    private boolean magnetEnabled = true;
    private final List<Models.DrawPoint> pendingPts = new ArrayList<>();
    private final List<Models.Drawing> drawings = new ArrayList<>();
    private String selectedId = null;
    private int drawSeq = 1;

    private boolean snapVisible = false;
    private float snapX, snapY;
    private String snapLabel = null;
    private float drawPreviewX, drawPreviewY;
    private boolean drawPreviewActive = false;

    // Touch gesture state
    private final ScaleGestureDetector scaleDetector;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int touchMode = 0;
    private float downX, downY, lastX, lastY;
    private boolean moved = false;
    private int panStartOffset = 0;

    private Models.Drawing dragDrawing = null;
    private int dragHandleIdx = -1;
    private List<Models.DrawPoint> dragOrigPts = null;
    private double dragOrigPrice, dragOrigT;

    private final Paint pFill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint pStroke = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint pDash = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint pText = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path linePath = new Path();
    private final DashPathEffect gridDash, lineDash, dotDash;

    private final Runnable longPressTask = () -> {
        if (touchMode == 1 && !moved && !bars.isEmpty()) {
            touchMode = 3;
            crossActive = true;
            crossX = Math.max(0, Math.min(plotW, lastX));
            crossY = Math.max(mainPadTop, Math.min(mainH - mainPadBot, lastY));
            crossBarIdx = xToBarIdx(crossX);
            performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK, HapticFeedbackConstants.FLAG_IGNORE_GLOBAL_SETTING);
            emitFocus(crossBarIdx);
            invalidate();
        }
    };

    public KlineChartView(Context ctx, Theme theme) {
        super(ctx);
        this.T = theme;
        setLayerType(LAYER_TYPE_HARDWARE, null);

        pFill.setStyle(Paint.Style.FILL);
        pStroke.setStyle(Paint.Style.STROKE);
        pDash.setStyle(Paint.Style.STROKE);
        pText.setTypeface(Typeface.MONOSPACE);

        float d = ctx.getResources().getDisplayMetrics().density;
        gridDash = new DashPathEffect(new float[]{2f * d, 3f * d}, 0);
        lineDash = new DashPathEffect(new float[]{5f * d, 4f * d}, 0);
        dotDash = new DashPathEffect(new float[]{3f * d, 3f * d}, 0);

        scaleDetector = new ScaleGestureDetector(ctx, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override
            public boolean onScaleBegin(ScaleGestureDetector d) {
                touchMode = 2;
                handler.removeCallbacks(longPressTask);
                crossActive = false;
                return true;
            }
            @Override
            public boolean onScale(ScaleGestureDetector d) {
                float factor = d.getScaleFactor();
                if (factor > 0.05f) {
                    visibleCount = Math.max(16, Math.min(280, Math.round(visibleCount / factor)));
                    invalidate();
                }
                return true;
            }
        });
    }

    public void setListener(Listener l) { this.listener = l; }

    public boolean isMaEnabled(Theme.MaConfig m) {
        if (nakedMaOverride != null) {
            Boolean v = nakedMaOverride.get(m.id);
            return v != null && v;
        }
        return m.enabled;
    }

    public void setData(List<Models.Bar> newBars, Integer limPct, String newPeriod,
                        List<Models.TradeMarker> newTrades, Double newCost, List<String> revDates) {
        boolean periodChanged = !period.equals(newPeriod);
        boolean wasEmpty = bars.isEmpty();
        this.bars = newBars != null ? newBars : new ArrayList<>();
        this.limitPct = limPct;
        this.period = newPeriod != null ? newPeriod : "day";
        this.trades = newTrades != null ? newTrades : new ArrayList<>();
        this.costPrice = newCost;
        this.revealedDates = revDates;
        this.ind = this.bars.isEmpty() ? null : Indicators.computeAll(this.bars, limPct, T.getMaPeriods());

        if (periodChanged || wasEmpty) {
            rightOffset = 0;
            crossActive = false;
        } else if (rightOffset > 0) {
            rightOffset = Math.min(rightOffset, Math.max(0, bars.size() - 10));
        }
        invalidate();
        if (!bars.isEmpty()) emitFocus(bars.size() - 1);
    }

    public void recomputeIndicators() {
        if (!bars.isEmpty()) {
            this.ind = Indicators.computeAll(this.bars, this.limitPct, T.getMaPeriods());
            invalidate();
            emitLatestFocus();
        }
    }

    public void zoomReset() {
        visibleCount = getWidth() > getHeight() ? 80 : 52;
        rightOffset = 0;
        crossActive = false;
        invalidate();
    }

    public String setDrawMode(String mode) {
        drawMode = (mode != null && mode.equals(drawMode)) ? null : mode;
        pendingPts.clear();
        snapVisible = false;
        drawPreviewActive = false;
        if (drawMode != null) {
            selectedId = null;
            if (listener != null) listener.onDrawingSelectionChanged(null);
        }
        if (listener != null) listener.onDrawModeChanged(drawMode);
        invalidate();
        return drawMode;
    }

    public boolean toggleMagnet() {
        magnetEnabled = !magnetEnabled;
        if (!magnetEnabled) snapVisible = false;
        invalidate();
        return magnetEnabled;
    }

    public boolean isMagnetEnabled() { return magnetEnabled; }

    public void clearDrawings() {
        drawings.clear(); pendingPts.clear(); selectedId = null; snapVisible = false;
        if (listener != null) { listener.onDrawingSelectionChanged(null); listener.onDrawingsChanged(); }
        invalidate();
    }

    public List<Models.Drawing> exportDrawings() { return new ArrayList<>(drawings); }

    public void importDrawings(List<Models.Drawing> list) {
        drawings.clear();
        if (list != null) drawings.addAll(list);
        drawSeq = drawings.size() + 10;
        selectedId = null;
        if (listener != null) listener.onDrawingSelectionChanged(null);
        invalidate();
    }

    public Models.Drawing getSelectedDrawing() {
        if (selectedId == null) return null;
        for (Models.Drawing d : drawings) if (selectedId.equals(d.id)) return d;
        return null;
    }

    public void updateSelectedDrawing(Integer color, Float width, Boolean dashed, Boolean locked) {
        Models.Drawing d = getSelectedDrawing();
        if (d == null) return;
        if (color != null) d.color = color;
        if (width != null) d.lineWidth = width;
        if (dashed != null) d.dashed = dashed;
        if (locked != null) d.locked = locked;
        if (listener != null) { listener.onDrawingSelectionChanged(d); listener.onDrawingsChanged(); }
        invalidate();
    }

    public boolean deleteSelectedDrawing() {
        if (selectedId == null) return false;
        boolean removed = false;
        for (int i = drawings.size() - 1; i >= 0; i--) {
            if (selectedId.equals(drawings.get(i).id)) { drawings.remove(i); removed = true; break; }
        }
        selectedId = null;
        if (listener != null) { listener.onDrawingSelectionChanged(null); listener.onDrawingsChanged(); }
        invalidate();
        return removed;
    }

    public void emitLatestFocus() {
        if (!bars.isEmpty()) emitFocus(crossActive && crossBarIdx >= 0 ? crossBarIdx : bars.size() - 1);
    }

    private void emitFocus(int idx) {
        if (listener == null || bars.isEmpty()) return;
        int safe = Math.max(0, Math.min(bars.size() - 1, idx));
        listener.onFocusBar(safe, bars.get(safe), ind);
    }

    // ---------- Coordinates & Snap ----------
    private double dtPerBar() {
        if ("min5".equals(period)) return 1;
        if ("min15".equals(period)) return 3;
        if ("min30".equals(period)) return 6;
        if ("min60".equals(period)) return 12;
        if ("week".equals(period)) return 240;
        if ("month".equals(period)) return 1008;
        return 48;
    }

    private double barTStart(Models.Bar b) { return b.dayStartIdx * 48.0 + b.sub5Start; }
    private double barTEnd(Models.Bar b) { return b.dayEndIdx * 48.0 + b.sub5End; }
    private float barIdxToX(int idx) { return (idx - visStart + 0.5f) * stepX; }

    private int xToBarIdx(float x) {
        if (visEnd <= visStart || stepX <= 0) return -1;
        return Math.max(visStart, Math.min(visEnd - 1, visStart + (int) Math.floor(x / stepX)));
    }

    private float priceToY(double p) {
        float innerH = mainH - mainPadTop - mainPadBot;
        if (maxP <= minP) return mainPadTop + innerH * 0.5f;
        return (float) (mainPadTop + ((maxP - p) / (maxP - minP)) * innerH);
    }

    private double yToPrice(float y) {
        float innerH = mainH - mainPadTop - mainPadBot;
        if (innerH <= 0) return minP;
        return minP + (1.0 - (y - mainPadTop) / innerH) * (maxP - minP);
    }

    private float tToX(double t) {
        int len = bars.size();
        if (len == 0) return 0;
        double dt = dtPerBar();
        double firstStart = barTStart(bars.get(0)), lastEnd = barTEnd(bars.get(len - 1));
        if (t < firstStart) return (float) (barIdxToX(0) - ((firstStart - t) / dt) * stepX);
        if (t > lastEnd) return (float) (barIdxToX(len - 1) + ((t - lastEnd) / dt) * stepX);

        int lo = 0, hi = len - 1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            Models.Bar b = bars.get(mid);
            double ts = barTStart(b), te = barTEnd(b);
            if (t >= ts && t <= te) return barIdxToX(mid);
            if (t < ts) hi = mid - 1; else lo = mid + 1;
        }
        int i0 = Math.max(0, Math.min(len - 1, hi)), i1 = Math.max(0, Math.min(len - 1, lo));
        if (i0 == i1) return barIdxToX(i0);
        double t0 = barTEnd(bars.get(i0)), t1 = barTStart(bars.get(i1));
        double frac = t1 > t0 ? (t - t0) / (t1 - t0) : 0.5;
        return (float) (barIdxToX(i0) + frac * (barIdxToX(i1) - barIdxToX(i0)));
    }

    private double xToT(float x) {
        int len = bars.size();
        if (len == 0 || stepX <= 0) return 0;
        double dt = dtPerBar(), cont = x / stepX + visStart - 0.5;
        if (cont <= 0) return barTEnd(bars.get(0)) + cont * dt;
        if (cont >= len - 1) return barTEnd(bars.get(len - 1)) + (cont - (len - 1)) * dt;
        return barTEnd(bars.get(Math.max(0, Math.min(len - 1, (int) Math.round(cont)))));
    }

    private static class SnapResult { double t, price; float x, y; boolean snapped; String label; }

    private SnapResult snapPoint(float x, float y) {
        SnapResult sr = new SnapResult();
        sr.t = xToT(x); sr.price = yToPrice(y); sr.x = x; sr.y = y;
        int idx = xToBarIdx(x);
        float snapRad = Theme.dpF(getContext(), 18f);
        if (magnetEnabled && idx >= 0 && idx < bars.size()) {
            Models.Bar b = bars.get(idx);
            String[] lbls = {"高", "低", "开", "收"};
            double[] vals = {b.high, b.low, b.open, b.close};
            int best = -1; float bestD = snapRad;
            for (int k = 0; k < 4; k++) {
                float d = Math.abs(priceToY(vals[k]) - y);
                if (d < bestD) { bestD = d; best = k; }
            }
            if (best >= 0) {
                sr.t = barTEnd(b); sr.price = vals[best];
                sr.x = barIdxToX(idx); sr.y = priceToY(vals[best]);
                sr.snapped = true; sr.label = "吸·" + lbls[best] + " " + Models.fmtPrice(vals[best]);
            }
        }
        return sr;
    }

    private static float distToSeg(float px, float py, float x1, float y1, float x2, float y2) {
        float dx = x2 - x1, dy = y2 - y1, lenSq = dx * dx + dy * dy;
        if (lenSq < 1e-4f) return (float) Math.hypot(px - x1, py - y1);
        float t = Math.max(0f, Math.min(1f, ((px - x1) * dx + (py - y1) * dy) / lenSq));
        return (float) Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    }

    private float[] rayEnd(float x1, float y1, float x2, float y2) {
        float dx = x2 - x1, dy = y2 - y1, len = (float) Math.hypot(dx, dy);
        if (len < 1e-3f) return new float[]{x2, y2};
        float sc = (Math.max(plotW, mainH) * 4f) / len;
        return new float[]{x1 + dx * sc, y1 + dy * sc};
    }

    private Object[] hitTestDrawing(float x, float y) {
        float tol = Theme.dpF(getContext(), 20f);
        for (int i = drawings.size() - 1; i >= 0; i--) {
            Models.Drawing d = drawings.get(i);
            if ("hline".equals(d.type) && !d.points.isEmpty()) {
                if (Math.abs(y - priceToY(d.points.get(0).price)) <= tol) return new Object[]{d, 0};
            } else if (d.points.size() >= 2) {
                float x1 = tToX(d.points.get(0).t), y1 = priceToY(d.points.get(0).price);
                float x2 = tToX(d.points.get(1).t), y2 = priceToY(d.points.get(1).price);
                if (Math.hypot(x - x1, y - y1) <= tol) return new Object[]{d, 0};
                if (Math.hypot(x - x2, y - y2) <= tol) return new Object[]{d, 1};
                if ("tline".equals(d.type) && distToSeg(x, y, x1, y1, x2, y2) <= tol) return new Object[]{d, -1};
                if ("ray".equals(d.type)) {
                    float[] re = rayEnd(x1, y1, x2, y2);
                    if (distToSeg(x, y, x1, y1, re[0], re[1]) <= tol) return new Object[]{d, -1};
                }
                if ("measure".equals(d.type)) {
                    float lx = Math.min(x1, x2), rx = Math.max(Math.max(x1, x2), lx + Theme.dpF(getContext(), 24));
                    double lo = Math.min(d.points.get(0).price, d.points.get(1).price);
                    double hi = Math.max(d.points.get(0).price, d.points.get(1).price);
                    float ty = priceToY(hi + 2 * (hi - lo)), by = priceToY(lo);
                    if (x >= lx - tol * 0.5f && x <= rx + tol * 0.5f && y >= Math.min(ty, by) - tol * 0.5f && y <= Math.max(ty, by) + tol * 0.5f) {
                        return new Object[]{d, -1};
                    }
                }
            }
        }
        return null;
    }

    private void placeDrawPoint(float x, float y) {
        SnapResult sr = snapPoint(x, y);
        Models.DrawPoint pt = new Models.DrawPoint(sr.t, sr.price);
        if ("hline".equals(drawMode)) {
            Models.Drawing d = new Models.Drawing();
            d.id = "d_" + (drawSeq++); d.type = "hline"; d.points.add(pt);
            d.color = Color.parseColor("#3ca8dc"); d.lineWidth = 1.5f; d.dashed = true;
            drawings.add(d); selectedId = d.id; drawMode = null; pendingPts.clear();
            snapVisible = false; drawPreviewActive = false;
            if (listener != null) { listener.onDrawModeChanged(null); listener.onDrawingSelectionChanged(d); listener.onDrawingsChanged(); }
            invalidate();
            return;
        }
        pendingPts.add(pt);
        if (pendingPts.size() >= 2) {
            Models.Drawing d = new Models.Drawing();
            d.id = "d_" + (drawSeq++); d.type = drawMode;
            d.points.add(pendingPts.get(0)); d.points.add(pendingPts.get(1));
            d.color = "measure".equals(drawMode) ? Color.parseColor("#e6b422") : Color.parseColor("#3ca8dc");
            d.lineWidth = 1.5f;
            drawings.add(d); selectedId = d.id; drawMode = null; pendingPts.clear();
            snapVisible = false; drawPreviewActive = false;
            if (listener != null) { listener.onDrawModeChanged(null); listener.onDrawingSelectionChanged(d); listener.onDrawingsChanged(); }
        } else if (listener != null) {
            listener.onDrawStep(drawMode, 1);
        }
        invalidate();
    }

    @Override
    public boolean onTouchEvent(MotionEvent e) {
        if (bars.isEmpty()) return super.onTouchEvent(e);
        scaleDetector.onTouchEvent(e);
        if (scaleDetector.isInProgress()) return true;

        int action = e.getActionMasked();
        float x = e.getX(), y = e.getY();

        if (action == MotionEvent.ACTION_DOWN) {
            downX = x; downY = y; lastX = x; lastY = y; moved = false;
            handler.removeCallbacks(longPressTask);
            if (y >= subTop) { touchMode = 6; return true; }
            if (x > plotW) return true;

            if (drawMode != null) {
                touchMode = 4; drawPreviewActive = true; drawPreviewX = x; drawPreviewY = y;
                SnapResult sr = snapPoint(x, y);
                snapVisible = sr.snapped; snapX = sr.x; snapY = sr.y; snapLabel = sr.label;
                invalidate();
                return true;
            }
            Object[] hit = hitTestDrawing(x, y);
            if (hit != null) {
                Models.Drawing d = (Models.Drawing) hit[0];
                selectedId = d.id; touchMode = 5;
                if (!d.locked) {
                    dragDrawing = d; dragHandleIdx = (Integer) hit[1];
                    dragOrigPts = new ArrayList<>();
                    for (Models.DrawPoint p : d.points) dragOrigPts.add(new Models.DrawPoint(p.t, p.price));
                    dragOrigPrice = yToPrice(y); dragOrigT = xToT(x);
                } else dragDrawing = null;
                if (listener != null) listener.onDrawingSelectionChanged(d);
                invalidate();
                return true;
            }
            touchMode = 1; panStartOffset = rightOffset;
            handler.postDelayed(longPressTask, 230);
            return true;
        }
        if (action == MotionEvent.ACTION_POINTER_DOWN) { handler.removeCallbacks(longPressTask); touchMode = 2; return true; }
        if (action == MotionEvent.ACTION_MOVE) {
            if (e.getPointerCount() > 1 || touchMode == 2) return true;
            lastX = x; lastY = y;
            if (Math.hypot(x - downX, y - downY) > Theme.dpF(getContext(), 7f)) { moved = true; handler.removeCallbacks(longPressTask); }

            if (touchMode == 4) {
                float cx = Math.max(0, Math.min(plotW, x)), cy = Math.max(mainPadTop, Math.min(mainH - mainPadBot, y));
                drawPreviewX = cx; drawPreviewY = cy;
                SnapResult sr = snapPoint(cx, cy);
                snapVisible = sr.snapped; snapX = sr.x; snapY = sr.y; snapLabel = sr.label;
                invalidate();
                return true;
            }
            if (touchMode == 5 && dragDrawing != null) {
                float cx = Math.max(0, Math.min(plotW, x)), cy = Math.max(mainPadTop, Math.min(mainH - mainPadBot, y));
                if ("hline".equals(dragDrawing.type)) {
                    SnapResult sr = snapPoint(cx, cy);
                    dragDrawing.points.get(0).price = Math.max(0.01, sr.price);
                    snapVisible = sr.snapped; snapX = sr.x; snapY = sr.y; snapLabel = sr.label;
                } else if (dragHandleIdx >= 0 && dragHandleIdx < dragDrawing.points.size()) {
                    SnapResult sr = snapPoint(cx, cy);
                    dragDrawing.points.set(dragHandleIdx, new Models.DrawPoint(sr.t, Math.max(0.01, sr.price)));
                    snapVisible = sr.snapped; snapX = sr.x; snapY = sr.y; snapLabel = sr.label;
                } else {
                    double dP = yToPrice(cy) - dragOrigPrice;
                    double dT = Math.abs(cx - downX) < Theme.dpF(getContext(), 10f) ? 0 : (xToT(cx) - dragOrigT);
                    snapVisible = false;
                    for (int i = 0; i < dragOrigPts.size(); i++) {
                        Models.DrawPoint op = dragOrigPts.get(i);
                        dragDrawing.points.set(i, new Models.DrawPoint(op.t + dT, Math.max(0.01, op.price + dP)));
                    }
                }
                invalidate();
                return true;
            }
            if (touchMode == 3) {
                crossX = Math.max(0, Math.min(plotW, x));
                crossY = Math.max(mainPadTop, Math.min(mainH - mainPadBot, y));
                crossBarIdx = xToBarIdx(crossX);
                emitFocus(crossBarIdx);
                invalidate();
                return true;
            }
            if (touchMode == 1 && moved) {
                crossActive = false;
                int barDelta = Math.round((x - downX) / Math.max(2f, stepX));
                int maxOff = Math.max(0, bars.size() - Math.min(visibleCount, bars.size()));
                rightOffset = Math.max(0, Math.min(maxOff, panStartOffset + barDelta));
                invalidate();
            }
            return true;
        }
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            handler.removeCallbacks(longPressTask);
            if (touchMode == 4) { drawPreviewActive = false; placeDrawPoint(drawPreviewX, drawPreviewY); }
            else if (touchMode == 5 && dragDrawing != null) {
                dragDrawing = null; snapVisible = false;
                if (listener != null) listener.onDrawingsChanged();
                invalidate();
            } else if (touchMode == 3) {
                crossActive = false; emitFocus(bars.size() - 1); invalidate();
            } else if (touchMode == 6 && !moved && listener != null) {
                listener.onSubTap((y - subTop) < (subH * 0.5f) ? 1 : 2);
            } else if (touchMode == 1 && !moved && selectedId != null) {
                selectedId = null; if (listener != null) listener.onDrawingSelectionChanged(null); invalidate();
            }
            touchMode = 0;
            return true;
        }
        return true;
    }

    // ---------- Canvas Rendering ----------
    @Override
    protected void onDraw(Canvas c) {
        super.onDraw(c);
        float cw = getWidth(), ch = getHeight();
        if (cw < 40 || ch < 40) return;
        float d = getResources().getDisplayMetrics().density;

        c.drawColor(T.bgCanvas);
        axisW = Theme.dpF(getContext(), cw < 480 * d ? 54f : 62f);
        plotW = Math.max(60f, cw - axisW);
        mainH = ch * 0.635f; subTop = mainH; subH = ch - subTop;
        mainPadTop = 16f * d; mainPadBot = 18f * d;

        pStroke.setColor(T.axisLine); pStroke.setStrokeWidth(1f * d);
        c.drawLine(plotW, 0, plotW, ch, pStroke);
        c.drawLine(0, subTop, cw, subTop, pStroke);

        if (bars.isEmpty() || ind == null) return;

        int len = bars.size(), vis = Math.max(16, visibleCount);
        if (len <= vis) { visStart = 0; visEnd = len; }
        else { visEnd = Math.max(vis, len - rightOffset); visStart = Math.max(0, visEnd - vis); }
        int count = visEnd - visStart;
        stepX = plotW / vis;
        float candleW = stepX <= 2.2f ? 1f : Math.max(1f, Math.min((float) Math.floor(stepX) - 1.5f, (float) Math.floor(stepX * 0.78f)));

        minP = 1e18; maxP = -1e18;
        for (int i = visStart; i < visEnd; i++) {
            Models.Bar b = bars.get(i);
            if (b.low < minP) minP = b.low;
            if (b.high > maxP) maxP = b.high;
            if (optBoll && ind.bollUpper[i] != null) {
                if (ind.bollUpper[i] > maxP) maxP = ind.bollUpper[i];
                if (ind.bollLower[i] < minP) minP = ind.bollLower[i];
            }
        }
        if (costPrice != null && costPrice > 0 && costPrice > minP * 0.85 && costPrice < maxP * 1.15) {
            minP = Math.min(minP, costPrice);
            maxP = Math.max(maxP, costPrice);
        }
        double pad = Math.max(0.05, (maxP - minP) * 0.08);
        minP = Math.max(0.01, minP - pad);
        maxP = maxP + pad;

        drawMainChart(c, d, count, candleW);
        drawSubCharts(c, d, candleW);
    }

    private void drawMainChart(Canvas c, float d, int count, float candleW) {
        pDash.setColor(T.grid); pDash.setStrokeWidth(0.8f * d); pDash.setPathEffect(gridDash);
        pText.setTextSize(9.5f * d); pText.setTextAlign(Paint.Align.LEFT);
        for (int r = 0; r <= 4; r++) {
            double p = minP + ((maxP - minP) * r) / 4.0;
            float y = priceToY(p);
            c.drawLine(0, y, plotW, y, pDash);
            pText.setColor(T.axisUp);
            c.drawText(Models.fmtPrice(p), plotW + 3.5f * d, y + 3.2f * d, pText);
        }

        int xStep = Math.max(1, (int) Math.ceil(count / 5.0));
        boolean isIntra = period.startsWith("min");
        pText.setColor(T.axisText); pText.setTextSize(9.2f * d);
        for (int i = visStart; i < visEnd; i += xStep) {
            float x = barIdxToX(i);
            c.drawLine(x, mainPadTop, x, mainH - mainPadBot, pDash);
            Models.Bar b = bars.get(i);
            String lbl = b.date != null ? (isIntra ? b.date.substring(Math.min(5, b.date.length())) : b.date.substring(Math.min(2, b.date.length())))
                    : (revealedDates != null && i < revealedDates.size() ? revealedDates.get(i).substring(Math.min(2, revealedDates.get(i).length()))
                    : (isIntra ? ("D" + (b.dayIdx + 1) + " " + b.clock) : ("#" + (i + 1))));
            if (x < 26f * d) { pText.setTextAlign(Paint.Align.LEFT); c.drawText(lbl, Math.max(2f * d, x), mainH - 4.5f * d, pText); }
            else if (x > plotW - 26f * d) { pText.setTextAlign(Paint.Align.RIGHT); c.drawText(lbl, Math.min(plotW - 2f * d, x), mainH - 4.5f * d, pText); }
            else { pText.setTextAlign(Paint.Align.CENTER); c.drawText(lbl, x, mainH - 4.5f * d, pText); }
        }

        c.save();
        c.clipRect(0, 0, plotW, mainH - mainPadBot);

        if (optGap) {
            pText.setTextSize(9f * d); pText.setTextAlign(Paint.Align.LEFT);
            for (Indicators.Gap g : ind.gaps) {
                if (g.endIdx < visStart || g.startIdx >= visEnd) continue;
                float x1 = Math.max(0, barIdxToX(Math.max(visStart, g.startIdx)));
                float yTop = priceToY(g.top), yBot = priceToY(g.bottom);
                pFill.setColor(T.gapFill);
                c.drawRect(x1, yTop, plotW, Math.max(yTop + 2f * d, yBot), pFill);
                if (yBot + 12f * d < mainH - mainPadBot) {
                    pText.setColor(T.gapText);
                    c.drawText(Models.fmtPrice(g.bottom) + "-" + Models.fmtPrice(g.top), x1, yBot + 10f * d, pText);
                }
            }
        }

        if (optBoll) {
            drawSeries(c, ind.bollUpper, T.boll, 1f * d, dotDash);
            drawSeries(c, ind.bollMid, Color.parseColor("#9aa8bd"), 1f * d, dotDash);
            drawSeries(c, ind.bollLower, T.boll, 1f * d, dotDash);
        }

        int hiIdx = visStart, loIdx = visStart;
        pStroke.setStrokeWidth(Math.max(1f, 0.9f * d));
        for (int i = visStart; i < visEnd; i++) {
            Models.Bar b = bars.get(i);
            if (b.high > bars.get(hiIdx).high) hiIdx = i;
            if (b.low < bars.get(loIdx).low) loIdx = i;
            int col = b.close >= b.open ? T.upColor : T.downColor;
            if (optLimit && "day".equals(period) && i < ind.signals.length && ind.signals[i].limit != null) {
                String lim = ind.signals[i].limit;
                if ("up".equals(lim) && T.limitUpColorOn) col = T.limitUpColor;
                else if ("down".equals(lim) && T.limitDownColorOn) col = T.limitDownColor;
                else if ("brokenUp".equals(lim) && T.brokenUpColorOn) col = T.brokenUpColor;
                else if ("priedDown".equals(lim) && T.priedDownColorOn) col = T.priedDownColor;
            }
            float x = barIdxToX(i), yH = priceToY(b.high), yL = priceToY(b.low), yO = priceToY(b.open), yC = priceToY(b.close);
            float top = Math.min(yO, yC), bot = Math.max(top + 1f * d, Math.max(yO, yC));
            pStroke.setColor(col); c.drawLine(x, yH, x, yL, pStroke);
            pFill.setColor(col); c.drawRect(x - candleW * 0.5f, top, x + candleW * 0.5f, bot, pFill);
        }

        if (count >= 3) {
            pText.setTextSize(9.5f * d); pText.setColor(T.axisText);
            Models.Bar hb = bars.get(hiIdx); float hx = barIdxToX(hiIdx), hy = Math.max(mainPadTop + 6f * d, priceToY(hb.high));
            if (hx > plotW * 0.72f) { pText.setTextAlign(Paint.Align.RIGHT); c.drawText(Models.fmtPrice(hb.high) + " →", hx - 3f * d, hy + 3f * d, pText); }
            else { pText.setTextAlign(Paint.Align.LEFT); c.drawText("← " + Models.fmtPrice(hb.high), hx + 3f * d, hy + 3f * d, pText); }
            Models.Bar lb = bars.get(loIdx); float lx = barIdxToX(loIdx), ly = Math.min(mainH - mainPadBot - 6f * d, priceToY(lb.low));
            if (lx > plotW * 0.72f) { pText.setTextAlign(Paint.Align.RIGHT); c.drawText(Models.fmtPrice(lb.low) + " →", lx - 3f * d, ly + 3f * d, pText); }
            else { pText.setTextAlign(Paint.Align.LEFT); c.drawText("← " + Models.fmtPrice(lb.low), lx + 3f * d, ly + 3f * d, pText); }
        }

        // Dynamic Custom Moving Averages (1..500 days!)
        for (Theme.MaConfig m : T.maList) {
            if (!isMaEnabled(m)) continue;
            Double[] arr = ind.customMa.get(m.period);
            if (arr != null) drawSeries(c, arr, T.resolveMaColor(m.color), 1.1f * d, null);
        }

        for (Models.TradeMarker tr : trades) {
            if (tr.barIdx < visStart || tr.barIdx >= visEnd) continue;
            Models.Bar b = bars.get(tr.barIdx);
            float bx = Math.max(8f * d, Math.min(plotW - 8f * d, barIdxToX(tr.barIdx)));
            if ("buy".equals(tr.side)) drawBadge(c, d, bx, Math.min(mainH - mainPadBot - 9f * d, priceToY(b.low) + 14f * d), "B", Color.parseColor("#e1251b"));
            else drawBadge(c, d, bx, Math.max(mainPadTop + 9f * d, priceToY(b.high) - 14f * d), "S", Color.parseColor("#1677ff"));
        }

        if (costPrice != null && costPrice > 0) {
            float cy = priceToY(costPrice);
            if (cy >= mainPadTop && cy <= mainH - mainPadBot) {
                pDash.setColor(T.thsGold); pDash.setStrokeWidth(1.1f * d); pDash.setPathEffect(lineDash);
                c.drawLine(0, cy, plotW, cy, pDash);
            }
        }

        for (Models.Drawing dr : drawings) renderDrawing(c, d, dr, dr.id != null && dr.id.equals(selectedId));

        if (drawMode != null && drawPreviewActive) {
            SnapResult sr = snapPoint(drawPreviewX, drawPreviewY);
            Models.DrawPoint curPt = new Models.DrawPoint(sr.t, sr.price);
            if ("hline".equals(drawMode)) {
                Models.Drawing tmp = new Models.Drawing();
                tmp.type = "hline"; tmp.points.add(curPt); tmp.color = Color.parseColor("#3ca8dc"); tmp.lineWidth = 1.2f; tmp.dashed = true;
                renderDrawing(c, d, tmp, false);
            } else if (!pendingPts.isEmpty()) {
                Models.Drawing tmp = new Models.Drawing();
                tmp.type = drawMode; tmp.points.add(pendingPts.get(0)); tmp.points.add(curPt);
                tmp.color = "measure".equals(drawMode) ? Color.parseColor("#e6b422") : Color.parseColor("#3ca8dc");
                tmp.lineWidth = 1.4f; tmp.dashed = true;
                renderDrawing(c, d, tmp, true);
            }
        }

        if (snapVisible) {
            pStroke.setColor(Color.parseColor("#e6b422")); pStroke.setStrokeWidth(1.6f * d); c.drawCircle(snapX, snapY, 5.5f * d, pStroke);
            pFill.setColor(Color.parseColor("#e6b422")); c.drawCircle(snapX, snapY, 2.2f * d, pFill);
            if (snapLabel != null) {
                pText.setTextSize(9.5f * d); pText.setTextAlign(Paint.Align.LEFT);
                float tw = pText.measureText(snapLabel) + 8f * d;
                float lx = Math.min(plotW - tw - 4f * d, snapX + 8f * d), ly = Math.max(mainPadTop + 2f * d, snapY - 18f * d);
                pFill.setColor(Color.argb(235, 26, 27, 30)); c.drawRect(lx, ly, lx + tw, ly + 15f * d, pFill);
                pStroke.setStrokeWidth(0.8f * d); c.drawRect(lx, ly, lx + tw, ly + 15f * d, pStroke);
                pText.setColor(Color.parseColor("#e6b422")); c.drawText(snapLabel, lx + 4f * d, ly + 11f * d, pText);
            }
        }
        c.restore();

        // Right-axis tags
        for (Models.Drawing dr : drawings) {
            if ("hline".equals(dr.type) && !dr.points.isEmpty()) {
                float y = priceToY(dr.points.get(0).price);
                if (y >= mainPadTop && y <= mainH - mainPadBot) drawRightTag(c, d, y, Models.fmtPrice(dr.points.get(0).price), dr.color, Color.WHITE);
            }
        }
        Models.Bar last = bars.get(bars.size() - 1);
        float ly = priceToY(last.close);
        if (ly >= mainPadTop && ly <= mainH - mainPadBot) drawRightTag(c, d, ly, Models.fmtPrice(last.close), last.close >= last.open ? T.upColor : T.downColor, Color.WHITE);

        // Diluted cost badge: negative cost (green), out-of-range arrow hints, or in-range gold!
        if (costPrice != null && !Double.isNaN(costPrice) && !Double.isInfinite(costPrice)) {
            if (costPrice <= 0) {
                drawRightTag(c, d, mainH - mainPadBot - 9f * d, "负" + Models.fmtPrice(Math.abs(costPrice)), Color.parseColor("#1cc25d"), Color.BLACK);
            } else {
                float cy = priceToY(costPrice);
                if (cy < mainPadTop) drawRightTag(c, d, mainPadTop + 8f * d, "↑" + Models.fmtPrice(costPrice), Color.parseColor("#f0b90b"), Color.BLACK);
                else if (cy > mainH - mainPadBot) drawRightTag(c, d, mainH - mainPadBot - 9f * d, "↓" + Models.fmtPrice(costPrice), Color.parseColor("#f0b90b"), Color.BLACK);
                else drawRightTag(c, d, cy, Models.fmtPrice(costPrice), Color.parseColor("#f0b90b"), Color.BLACK);
            }
        }

        // Crosshair + OHLCV Tooltip (including 至今涨幅)
        if (crossActive && crossBarIdx >= visStart && crossBarIdx < visEnd) {
            float cx = barIdxToX(crossBarIdx);
            pDash.setColor(T.crosshair); pDash.setStrokeWidth(0.9f * d); pDash.setPathEffect(dotDash);
            c.drawLine(cx, mainPadTop, cx, mainH - mainPadBot, pDash);
            c.drawLine(0, crossY, plotW, crossY, pDash);
            drawRightTag(c, d, crossY, Models.fmtPrice(yToPrice(crossY)), T.crossTagBg, Color.WHITE);

            Models.Bar hb = bars.get(crossBarIdx);
            String xLbl = hb.date != null ? hb.date
                    : (revealedDates != null && crossBarIdx < revealedDates.size() ? revealedDates.get(crossBarIdx)
                    : (isIntra ? ("D" + (hb.dayIdx + 1) + " " + hb.clock) : ("第" + (crossBarIdx + 1) + "根")));
            pText.setTextSize(9.5f * d);
            float tw = pText.measureText(xLbl) + 8f * d;
            float bx = Math.max(2f * d, Math.min(plotW - tw - 2f * d, cx - tw * 0.5f));
            pFill.setColor(T.crossTagBg); c.drawRect(bx, mainH - mainPadBot + 1f * d, bx + tw, mainH - 1f * d, pFill);
            pText.setColor(Color.WHITE); pText.setTextAlign(Paint.Align.CENTER);
            c.drawText(xLbl, bx + tw * 0.5f, mainH - 5f * d, pText);

            if (T.showTooltip) drawOhlcTooltip(c, d, hb, xLbl, last.close);
        }
    }

    private void drawOhlcTooltip(Canvas c, float d, Models.Bar hb, String headLbl, double latestClose) {
        float boxW = 126f * d, rowH = 13.5f * d, padX = 6f * d, padY = 5f * d;
        float boxH = padY * 2f + 11f * rowH;
        float boxX = crossX > plotW * 0.5f ? 6f * d : (plotW - boxW - 6f * d);
        float boxY = 6f * d;

        pFill.setColor(T.tooltipBg); c.drawRect(boxX, boxY, boxX + boxW, boxY + boxH, pFill);
        pStroke.setColor(T.tooltipBorder); pStroke.setStrokeWidth(1f * d); c.drawRect(boxX, boxY, boxX + boxW, boxY + boxH, pStroke);

        double prevC = crossBarIdx > 0 ? bars.get(crossBarIdx - 1).close : hb.open;
        int pctCol = hb.pctChg > 0 ? T.upColor : hb.pctChg < 0 ? T.downColor : T.flatColor;
        double amp = prevC > 0 ? ((hb.high - hb.low) / prevC) * 100.0 : 0;
        double sincePct = hb.close > 0 ? ((latestClose - hb.close) / hb.close) * 100.0 : 0;
        int sinceCol = sincePct > 0 ? T.upColor : sincePct < 0 ? T.downColor : T.flatColor;

        String[][] rows = {
            {headLbl, ""}, {"开盘", Models.fmtPrice(hb.open)}, {"收盘", Models.fmtPrice(hb.close)},
            {"最高", Models.fmtPrice(hb.high)}, {"最低", Models.fmtPrice(hb.low)},
            {"涨幅", String.format(Locale.US, "%s%.2f%%", hb.pctChg >= 0 ? "+" : "", hb.pctChg)},
            {"振幅", String.format(Locale.US, "%.2f%%", amp)},
            {"量", Models.fmtQty(hb.vol)}, {"额", Models.fmtQty(hb.amount)},
            {"换手", hb.turnover > 0 ? String.format(Locale.US, "%.2f%%", hb.turnover) : "--"},
            {"至今", String.format(Locale.US, "%s%.2f%%", sincePct >= 0 ? "+" : "", sincePct)}
        };
        int[] cols = {
            T.textMain,
            hb.open > prevC ? T.upColor : hb.open < prevC ? T.downColor : T.flatColor,
            hb.close > prevC ? T.upColor : hb.close < prevC ? T.downColor : T.flatColor,
            hb.high > prevC ? T.upColor : hb.high < prevC ? T.downColor : T.flatColor,
            hb.low > prevC ? T.upColor : hb.low < prevC ? T.downColor : T.flatColor,
            pctCol, T.thsCyan, T.thsCyan, T.thsCyan, T.thsCyan, sinceCol
        };
        pText.setTextSize(9.2f * d);
        for (int i = 0; i < rows.length; i++) {
            float ry = boxY + padY + (i + 0.78f) * rowH;
            pText.setTextAlign(Paint.Align.LEFT); pText.setColor(i == 0 ? T.textMain : T.axisText);
            c.drawText(rows[i][0], boxX + padX, ry, pText);
            if (!rows[i][1].isEmpty()) {
                pText.setTextAlign(Paint.Align.RIGHT); pText.setColor(cols[i]);
                c.drawText(rows[i][1], boxX + boxW - padX, ry, pText);
            }
        }
    }

    private void drawSubCharts(Canvas c, float d, float candleW) {
        float halfH = subH * 0.5f;
        pStroke.setColor(T.axisLine); pStroke.setStrokeWidth(1f * d);
        c.drawLine(0, subTop + halfH, getWidth(), subTop + halfH, pStroke);
        drawSubSlot(c, d, sub1, subTop, halfH, candleW);
        drawSubSlot(c, d, sub2, subTop + halfH, subH - halfH, candleW);
        if (crossActive && crossBarIdx >= visStart && crossBarIdx < visEnd) {
            float cx = barIdxToX(crossBarIdx);
            pDash.setColor(T.crosshair); pDash.setStrokeWidth(0.9f * d); pDash.setPathEffect(dotDash);
            c.drawLine(cx, subTop, cx, subTop + subH, pDash);
        }
    }

    private void drawSubSlot(Canvas c, float d, String type, float topY, float slotH, float candleW) {
        float padT = 14f * d, padB = 4f * d;
        float innerH = Math.max(12f * d, slotH - padT - padB);
        int hIdx = (crossActive && crossBarIdx >= visStart && crossBarIdx < visEnd) ? crossBarIdx : (visEnd - 1);
        pText.setTextSize(9f * d); pText.setTextAlign(Paint.Align.LEFT);

        if ("VOL".equals(type)) {
            double maxV = 1;
            for (int i = visStart; i < visEnd; i++) if (bars.get(i).vol > maxV) maxV = bars.get(i).vol;
            maxV *= 1.12;
            for (int i = visStart; i < visEnd; i++) {
                Models.Bar b = bars.get(i);
                float x = barIdxToX(i), y = mapY(b.vol, 0, maxV, topY + padT, innerH);
                pFill.setColor(b.close >= b.open ? T.upColor : T.downColor);
                c.drawRect(x - candleW * 0.5f, y, x + candleW * 0.5f, topY + padT + innerH, pFill);
            }
            pText.setColor(T.thsCyan); c.drawText("VOL:" + Models.fmtQty(bars.get(hIdx).vol), 4f * d, topY + 10.5f * d, pText);
            pText.setColor(T.axisText); c.drawText(Models.fmtQty(maxV), plotW + 3.5f * d, topY + padT + 6f * d, pText);
            return;
        }
        if ("MACD".equals(type)) {
            double maxAbs = 0.01;
            for (int i = visStart; i < visEnd; i++) {
                maxAbs = Math.max(maxAbs, Math.max(Math.abs(ind.macdDif[i]), Math.max(Math.abs(ind.macdDea[i]), Math.abs(ind.macdHist[i]))));
            }
            maxAbs *= 1.15;
            float zy = mapY(0, -maxAbs, maxAbs, topY + padT, innerH);
            pStroke.setColor(T.grid); pStroke.setStrokeWidth(0.8f * d); c.drawLine(0, zy, plotW, zy, pStroke);
            for (int i = visStart; i < visEnd; i++) {
                double h = ind.macdHist[i]; float x = barIdxToX(i), y = mapY(h, -maxAbs, maxAbs, topY + padT, innerH);
                pFill.setColor(h >= 0 ? T.upColor : T.downColor);
                c.drawRect(x - Math.max(1f, candleW * 0.35f), Math.min(y, zy), x + Math.max(1f, candleW * 0.35f), Math.max(y, zy), pFill);
            }
            drawSubSeries(c, ind.macdDif, -maxAbs, maxAbs, topY + padT, innerH, T.ma5, 1f * d);
            drawSubSeries(c, ind.macdDea, -maxAbs, maxAbs, topY + padT, innerH, T.ma10, 1f * d);
            pText.setColor(T.ma5); c.drawText(String.format(Locale.US, "MACD DIF:%.2f DEA:%.2f", ind.macdDif[hIdx], ind.macdDea[hIdx]), 4f * d, topY + 10.5f * d, pText);
            return;
        }
        if ("KDJ".equals(type)) {
            double minV = 0, maxV = 100;
            for (int i = visStart; i < visEnd; i++) { minV = Math.min(minV, ind.kdjJ[i]); maxV = Math.max(maxV, ind.kdjJ[i]); }
            drawSubSeries(c, ind.kdjK, minV, maxV, topY + padT, innerH, T.ma5, 1f * d);
            drawSubSeries(c, ind.kdjD, minV, maxV, topY + padT, innerH, T.ma10, 1f * d);
            drawSubSeries(c, ind.kdjJ, minV, maxV, topY + padT, innerH, T.ma20, 1f * d);
            pText.setColor(T.ma10); c.drawText(String.format(Locale.US, "KDJ K:%.1f D:%.1f J:%.1f", ind.kdjK[hIdx], ind.kdjD[hIdx], ind.kdjJ[hIdx]), 4f * d, topY + 10.5f * d, pText);
            return;
        }
        if ("RSI".equals(type)) {
            drawSubSeries(c, ind.rsi6, 0, 100, topY + padT, innerH, T.ma5, 1f * d);
            drawSubSeries(c, ind.rsi12, 0, 100, topY + padT, innerH, T.ma10, 1f * d);
            drawSubSeries(c, ind.rsi24, 0, 100, topY + padT, innerH, T.ma20, 1f * d);
            Double r6 = ind.rsi6[hIdx], r12 = ind.rsi12[hIdx];
            pText.setColor(T.ma5); c.drawText(String.format(Locale.US, "RSI 6:%.1f 12:%.1f", r6 != null ? r6 : 0, r12 != null ? r12 : 0), 4f * d, topY + 10.5f * d, pText);
            return;
        }
        if ("OBV".equals(type)) {
            double minV = 1e18, maxV = -1e18;
            for (int i = visStart; i < visEnd; i++) { minV = Math.min(minV, ind.obv[i]); maxV = Math.max(maxV, ind.obv[i]); }
            if (maxV <= minV) { minV -= 1; maxV += 1; }
            drawSubSeries(c, ind.obv, minV, maxV, topY + padT, innerH, T.thsCyan, 1.1f * d);
            drawSubSeries(c, ind.obvMa, minV, maxV, topY + padT, innerH, T.ma10, 1f * d);
            pText.setColor(T.thsCyan); c.drawText("OBV:" + Models.fmtQty(ind.obv[hIdx]), 4f * d, topY + 10.5f * d, pText);
            return;
        }
        if ("VR".equals(type)) {
            double minV = 30, maxV = 220;
            for (int i = visStart; i < visEnd; i++) { minV = Math.min(minV, ind.vr[i]); maxV = Math.max(maxV, ind.vr[i]); }
            drawSubSeries(c, ind.vr, minV, maxV, topY + padT, innerH, T.thsCyan, 1.1f * d);
            drawSubSeries(c, ind.vrMa, minV, maxV, topY + padT, innerH, T.ma10, 1f * d);
            pText.setColor(T.thsCyan); c.drawText(String.format(Locale.US, "VR(26):%.1f", ind.vr[hIdx]), 4f * d, topY + 10.5f * d, pText);
        }
    }

    private float mapY(double v, double minV, double maxV, float top, float innerH) {
        return maxV <= minV ? (top + innerH * 0.5f) : (float) (top + ((maxV - v) / (maxV - minV)) * innerH);
    }

    private void drawSeries(Canvas c, Double[] arr, int col, float width, DashPathEffect dash) {
        if (arr == null) return;
        linePath.reset(); boolean started = false;
        for (int i = visStart; i < visEnd && i < arr.length; i++) {
            Double v = arr[i]; if (v == null) { started = false; continue; }
            float x = barIdxToX(i), y = priceToY(v);
            if (!started) { linePath.moveTo(x, y); started = true; } else linePath.lineTo(x, y);
        }
        Paint p = dash != null ? pDash : pStroke;
        p.setColor(col); p.setStrokeWidth(width);
        if (dash != null) p.setPathEffect(dash);
        c.drawPath(linePath, p);
    }

    private void drawSubSeries(Canvas c, Double[] arr, double minV, double maxV, float top, float innerH, int col, float width) {
        if (arr == null) return;
        linePath.reset(); boolean started = false;
        for (int i = visStart; i < visEnd && i < arr.length; i++) {
            Double v = arr[i]; if (v == null) { started = false; continue; }
            float x = barIdxToX(i), y = mapY(v, minV, maxV, top, innerH);
            if (!started) { linePath.moveTo(x, y); started = true; } else linePath.lineTo(x, y);
        }
        pStroke.setColor(col); pStroke.setStrokeWidth(width); c.drawPath(linePath, pStroke);
    }

    private void drawBadge(Canvas c, float d, float x, float y, String txt, int bg) {
        float w = 13f * d, h = 13f * d;
        pFill.setColor(bg); c.drawRect(x - w * 0.5f, y - h * 0.5f, x + w * 0.5f, y + h * 0.5f, pFill);
        pText.setColor(Color.WHITE); pText.setTextSize(9f * d); pText.setTextAlign(Paint.Align.CENTER);
        c.drawText(txt, x, y + 3.2f * d, pText);
    }

    private void drawRightTag(Canvas c, float d, float y, String txt, int bg, int fg) {
        float h = 15f * d, cy = Math.max(h * 0.5f, y);
        pFill.setColor(bg); c.drawRect(plotW + 1f, cy - h * 0.5f, plotW + axisW - 1f, cy + h * 0.5f, pFill);
        pText.setColor(fg); pText.setTextSize(9f * d); pText.setTextAlign(Paint.Align.LEFT);
        c.drawText(txt, plotW + 3f * d, cy + 3.2f * d, pText);
    }

    private void drawHandle(Canvas c, float d, float x, float y, int col, boolean locked) {
        pFill.setColor(locked ? Color.parseColor("#6e7075") : Color.parseColor("#161719")); c.drawCircle(x, y, 4.5f * d, pFill);
        pStroke.setColor(locked ? Color.parseColor("#b8bac0") : col); pStroke.setStrokeWidth(1.8f * d); c.drawCircle(x, y, 4.5f * d, pStroke);
    }

    private void renderDrawing(Canvas c, float d, Models.Drawing dr, boolean isSel) {
        int col = dr.color != 0 ? dr.color : Color.parseColor("#3ca8dc");
        float lw = (dr.lineWidth + (isSel ? 0.6f : 0f)) * d;
        Paint p = dr.dashed ? pDash : pStroke;
        p.setColor(col); p.setStrokeWidth(lw);
        if (dr.dashed) p.setPathEffect(lineDash);

        if ("hline".equals(dr.type) && !dr.points.isEmpty()) {
            float y = priceToY(dr.points.get(0).price);
            c.drawLine(0, y, plotW, y, p);
            if (isSel) { drawHandle(c, d, plotW * 0.25f, y, col, dr.locked); drawHandle(c, d, plotW * 0.75f, y, col, dr.locked); }
        } else if ("tline".equals(dr.type) && dr.points.size() >= 2) {
            float x1 = tToX(dr.points.get(0).t), y1 = priceToY(dr.points.get(0).price);
            float x2 = tToX(dr.points.get(1).t), y2 = priceToY(dr.points.get(1).price);
            c.drawLine(x1, y1, x2, y2, p);
            if (isSel) { drawHandle(c, d, x1, y1, col, dr.locked); drawHandle(c, d, x2, y2, col, dr.locked); }
        } else if ("ray".equals(dr.type) && dr.points.size() >= 2) {
            float x1 = tToX(dr.points.get(0).t), y1 = priceToY(dr.points.get(0).price);
            float x2 = tToX(dr.points.get(1).t), y2 = priceToY(dr.points.get(1).price);
            float[] re = rayEnd(x1, y1, x2, y2);
            c.drawLine(x1, y1, re[0], re[1], p);
            if (isSel) { drawHandle(c, d, x1, y1, col, dr.locked); drawHandle(c, d, x2, y2, col, dr.locked); }
        } else if ("measure".equals(dr.type) && dr.points.size() >= 2) {
            Models.DrawPoint p1 = dr.points.get(0), p2 = dr.points.get(1);
            float x1 = tToX(p1.t), y1 = priceToY(p1.price), x2 = tToX(p2.t), y2 = priceToY(p2.price);
            float lx = Math.min(x1, x2), rx = Math.max(Math.max(x1, x2), lx + 24f * d);
            double lo = Math.min(p1.price, p2.price), hi = Math.max(p1.price, p2.price);
            double delta = Math.max(0.0001, hi - lo), p100 = hi + delta, p200 = hi + 2 * delta;
            float yLo = priceToY(lo), yHi = priceToY(hi), y100 = priceToY(p100), y200 = priceToY(p200);

            pFill.setColor(Color.argb(66, 148, 86, 40)); c.drawRect(lx, yHi, rx, Math.max(yHi + 1, yLo), pFill);
            pFill.setColor(Color.argb(56, 30, 130, 68)); c.drawRect(lx, y100, rx, Math.max(y100 + 1, yHi), pFill);
            pFill.setColor(Color.argb(62, 28, 122, 142)); c.drawRect(lx, y200, rx, Math.max(y200 + 1, y100), pFill);

            c.drawLine(lx, yHi, rx, yHi, p); c.drawLine(lx, yLo, rx, yLo, p);
            pDash.setColor(col); pDash.setStrokeWidth(Math.max(1.6f * d, lw)); pDash.setPathEffect(dotDash);
            c.drawLine(lx, y100, rx, y100, pDash); c.drawLine(lx, y200, rx, y200, pDash);

            pText.setTextSize(9.5f * d); pText.setColor(col); pText.setTextAlign(Paint.Align.LEFT);
            c.drawText(Models.fmtPrice(hi), lx + 3f * d, yHi + 10f * d, pText);
            c.drawText(Models.fmtPrice(lo), lx + 3f * d, yLo + 10f * d, pText);
            c.drawText("100% " + Models.fmtPrice(p100), lx + 3f * d, y100 + 10f * d, pText);
            c.drawText("200% " + Models.fmtPrice(p200), lx + 3f * d, y200 + 10f * d, pText);
            drawHandle(c, d, x1, y1, col, dr.locked); drawHandle(c, d, x2, y2, col, dr.locked);
        }
    }
}
