package com.tiancai.klinetrainer;

import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;

import java.util.ArrayList;
import java.util.List;

public final class Theme {
    public static final int MAX_MA_COUNT = 10;
    public static final int[] MA_PALETTE = {
        Color.parseColor("#d8d8d8"), Color.parseColor("#d9a726"), Color.parseColor("#c458d6"),
        Color.parseColor("#24b562"), Color.parseColor("#3ca8dc"), Color.parseColor("#ff6b6b"),
        Color.parseColor("#ff9f43"), Color.parseColor("#2ec4b6"), Color.parseColor("#a29bfe"),
        Color.parseColor("#f368e0")
    };
    public static final int[] MA_SUGGEST = {5, 10, 20, 60, 120, 250, 30, 13, 3, 99, 144, 15};

    public static class MaConfig {
        public String id;
        public int period;
        public int color;
        public boolean enabled;

        public MaConfig(String id, int period, int color, boolean enabled) {
            this.id = id;
            this.period = Math.max(1, Math.min(500, period));
            this.color = color;
            this.enabled = enabled;
        }

        public MaConfig copy() {
            return new MaConfig(id, period, color, enabled);
        }
    }

    public boolean dark = true;

    public int thsRed, thsBuy, thsSell, thsBlue, thsCyan, thsGold, thsGoldBtn;
    public int bgApp, bgTopbar, bgPanel, bgPanelAlt, bgCanvas, bgInput, bgBtn, bgBtnActive;
    public int border, borderStrong, textMain, textDim, textMuted;
    public int grid, axisLine, axisText, axisUp, crosshair, crossTagBg, tooltipBg, tooltipBorder;
    public int upColor, downColor, flatColor;
    public int ma5, ma10, ma20, ma60, boll, gapFill, gapText;

    // Customizable chart prefs (synced with web app)
    public boolean showTooltip = true;
    public int customUpColor = 0;
    public int customDownColor = 0;
    public boolean limitUpColorOn = true;
    public boolean limitDownColorOn = true;
    public boolean brokenUpColorOn = true;
    public boolean priedDownColorOn = false;
    public int limitUpColor = Color.parseColor("#ffd000");
    public int limitDownColor = Color.parseColor("#9b4dff");
    public int brokenUpColor = Color.parseColor("#f272bc");
    public int priedDownColor = Color.parseColor("#a8b4f8");
    public List<MaConfig> maList = defaultMaList();

    public Theme(boolean dark) {
        apply(dark);
    }

    public static List<MaConfig> defaultMaList() {
        List<MaConfig> list = new ArrayList<>();
        list.add(new MaConfig("ma_1", 5, Color.parseColor("#d8d8d8"), true));
        list.add(new MaConfig("ma_2", 10, Color.parseColor("#d9a726"), true));
        list.add(new MaConfig("ma_3", 20, Color.parseColor("#c458d6"), true));
        list.add(new MaConfig("ma_4", 60, Color.parseColor("#24b562"), false));
        return list;
    }

    public static List<MaConfig> presetMaList(String preset) {
        List<MaConfig> list = new ArrayList<>();
        if ("classic6".equals(preset)) {
            int[] ps = {5, 10, 20, 60, 120, 250};
            for (int i = 0; i < ps.length; i++) list.add(new MaConfig("ma_" + (i + 1), ps[i], MA_PALETTE[i], true));
            return list;
        }
        if ("fib".equals(preset)) {
            int[] ps = {5, 13, 21, 55, 144};
            for (int i = 0; i < ps.length; i++) list.add(new MaConfig("ma_" + (i + 1), ps[i], MA_PALETTE[i], true));
            return list;
        }
        return defaultMaList();
    }

    public int resolveMaColor(int rawColor) {
        if (!dark && (rawColor == Color.parseColor("#d8d8d8") || rawColor == Color.WHITE)) {
            return Color.parseColor("#222222");
        }
        return rawColor;
    }

    public List<Integer> getMaPeriods() {
        List<Integer> out = new ArrayList<>();
        for (MaConfig m : maList) out.add(m.period);
        return out;
    }

    public void apply(boolean isDark) {
        this.dark = isDark;
        if (isDark) {
            thsRed = Color.parseColor("#df3c3c");
            thsBuy = Color.parseColor("#cc3535");
            thsSell = Color.parseColor("#1e6ec4");
            thsBlue = Color.parseColor("#3b8ce2");
            thsCyan = Color.parseColor("#3ca8dc");
            thsGold = Color.parseColor("#d9a726");
            thsGoldBtn = Color.parseColor("#8f6b1e");

            bgApp = Color.parseColor("#111111");
            bgTopbar = Color.parseColor("#1e1e1e");
            bgPanel = Color.parseColor("#181818");
            bgPanelAlt = Color.parseColor("#202020");
            bgCanvas = Color.parseColor("#151515");
            bgInput = Color.parseColor("#141414");
            bgBtn = Color.parseColor("#252525");
            bgBtnActive = Color.parseColor("#323232");

            border = Color.parseColor("#2a2a2a");
            borderStrong = Color.parseColor("#3a3a3a");
            textMain = Color.parseColor("#d8d8d8");
            textDim = Color.parseColor("#9a9a9a");
            textMuted = Color.parseColor("#6e6e6e");

            grid = Color.parseColor("#232323");
            axisLine = Color.parseColor("#2b2b2b");
            axisText = Color.parseColor("#969696");
            axisUp = Color.parseColor("#b84242");
            crosshair = Color.parseColor("#6e6e6e");
            crossTagBg = Color.parseColor("#1f70c6");
            tooltipBg = Color.argb(235, 26, 26, 26);
            tooltipBorder = Color.parseColor("#363636");

            upColor = customUpColor != 0 ? customUpColor : Color.parseColor("#df3c3c");
            downColor = customDownColor != 0 ? customDownColor : Color.parseColor("#1cc25d");
            flatColor = Color.parseColor("#b8b8b8");
            ma5 = Color.parseColor("#d8d8d8");
            ma10 = Color.parseColor("#d9a726");
            ma20 = Color.parseColor("#c458d6");
            ma60 = Color.parseColor("#24b562");
            boll = Color.parseColor("#a88424");
            gapFill = Color.argb(42, 155, 155, 155);
            gapText = Color.parseColor("#9e9e9e");
        } else {
            thsRed = Color.parseColor("#dc3535");
            thsBuy = Color.parseColor("#dc3535");
            thsSell = Color.parseColor("#1e6ec4");
            thsBlue = Color.parseColor("#1e6ec4");
            thsCyan = Color.parseColor("#0b7bb5");
            thsGold = Color.parseColor("#b88212");
            thsGoldBtn = Color.parseColor("#b88212");

            bgApp = Color.parseColor("#efefef");
            bgTopbar = Color.parseColor("#f8f8f8");
            bgPanel = Color.parseColor("#ffffff");
            bgPanelAlt = Color.parseColor("#f4f5f7");
            bgCanvas = Color.parseColor("#ffffff");
            bgInput = Color.parseColor("#ffffff");
            bgBtn = Color.parseColor("#f0f0f2");
            bgBtnActive = Color.parseColor("#e2e4e9");

            border = Color.parseColor("#dcdde0");
            borderStrong = Color.parseColor("#c4c6cc");
            textMain = Color.parseColor("#1f2024");
            textDim = Color.parseColor("#5c5e66");
            textMuted = Color.parseColor("#8a8d96");

            grid = Color.parseColor("#ebedf0");
            axisLine = Color.parseColor("#d0d2d6");
            axisText = Color.parseColor("#666870");
            axisUp = Color.parseColor("#c53030");
            crosshair = Color.parseColor("#7a808c");
            crossTagBg = Color.parseColor("#1f70c6");
            tooltipBg = Color.argb(242, 255, 255, 255);
            tooltipBorder = Color.parseColor("#c8cad0");

            upColor = customUpColor != 0 ? customUpColor : Color.parseColor("#dc3535");
            downColor = customDownColor != 0 ? customDownColor : Color.parseColor("#13a14b");
            flatColor = Color.parseColor("#4c4e56");
            ma5 = Color.parseColor("#222222");
            ma10 = Color.parseColor("#b88212");
            ma20 = Color.parseColor("#b53bc9");
            ma60 = Color.parseColor("#13a14b");
            boll = Color.parseColor("#a88424");
            gapFill = Color.argb(40, 130, 130, 130);
            gapText = Color.parseColor("#666666");
        }
    }

    public void resetPrefs() {
        showTooltip = true;
        customUpColor = 0;
        customDownColor = 0;
        limitUpColorOn = true;
        limitDownColorOn = true;
        brokenUpColorOn = true;
        priedDownColorOn = false;
        limitUpColor = Color.parseColor("#ffd000");
        limitDownColor = Color.parseColor("#9b4dff");
        brokenUpColor = Color.parseColor("#f272bc");
        priedDownColor = Color.parseColor("#a8b4f8");
        maList = defaultMaList();
        apply(dark);
    }

    public static int dp(Context ctx, float v) {
        return Math.round(v * ctx.getResources().getDisplayMetrics().density);
    }

    public static float dpF(Context ctx, float v) {
        return v * ctx.getResources().getDisplayMetrics().density;
    }

    public static Drawable box(int fillColor, int strokeColor, int strokePx, float radiusPx) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fillColor);
        if (strokePx > 0) d.setStroke(strokePx, strokeColor);
        d.setCornerRadius(radiusPx);
        return d;
    }

    public static Drawable sheetBg(int fillColor, int strokeColor, float topRadiusPx) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fillColor);
        d.setStroke(1, strokeColor);
        d.setCornerRadii(new float[]{topRadiusPx, topRadiusPx, topRadiusPx, topRadiusPx, 0, 0, 0, 0});
        return d;
    }
}
