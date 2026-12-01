package com.tiancai.klinetrainer;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.TextUtils;
import android.text.style.ForegroundColorSpan;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity implements KlineChartView.Listener {
    private static final double MARGIN_ANNUAL_RATE = 0.065;
    private static final double MARGIN_WARN_RATIO = 150.0;
    private static final double MARGIN_CALL_RATIO = 130.0;
    private static final double MARGIN_LIQ_RATIO = 115.0;
    private static final String[] PERIODS = {"day", "week", "month", "min60", "min30", "min15", "min5"};
    private static final String[] SUB_INDS = {"VOL", "MACD", "KDJ", "RSI", "OBV", "VR"};
    private static final int[] DRAW_COLORS = {
        Color.parseColor("#e6b422"), Color.parseColor("#3ca8dc"), Color.parseColor("#df3c3c"),
        Color.parseColor("#1cc25d"), Color.parseColor("#c458d6"), Color.parseColor("#e6e7ea")
    };

    private Theme T;
    private LocalStore store;
    private LocalStore.Profile profile;
    private MarketEngine engine;
    private final ExecutorService bgExec = Executors.newSingleThreadExecutor();

    // Setup config
    private String cfgMarket = "a", cfgDuration = "6m", cfgFq = "qfq", cfgMode = "random", cfgDiff = "full";
    private double cfgLeverage = 1.0;

    // Active round state
    private Models.LevelSession session = null;
    private boolean active = false, settled = false;
    private int step = 0, sub5 = Models.SUB5_PER_DAY;
    private String clock = "15:00", period = "day";
    private List<Models.Bar> dailyBars = new ArrayList<>();
    private List<Models.Bar> currentBars = new ArrayList<>();
    private List<String> revealedDates = null;
    private Models.RevealData revealedMeta = null;
    private Models.ReviewData lastReview = null;
    private Map<String, Boolean> nakedMaOverride = null;

    // Account, Diluted Cost & Margin state
    private double cash = 500000;
    private int shares = 0, lockedShares = 0, lockedOnStep = -1;
    private double positionCostBasis = 0, costPrice = 0, totalFee = 0, startRefPrice = 1;
    private double marginDebt = 0, accruedInterest = 0, totalInterestPaid = 0;
    private boolean liquidated = false;
    private String marginAlertLevel = "safe";
    private Models.InitialPosition initialPosition = null;
    private final List<Models.TradeRecord> trades = new ArrayList<>();

    // UI state
    private String activeTab = "trade";
    private boolean isLandscape = false;
    private long lastBackMs = 0;

    // Views
    private LinearLayout rootShell, topBar, quoteHeader, periodStrip, drawDrawer, indDrawer, maStrip, tradeDock, bottomNav, landSideDock;
    private FrameLayout pageContainer;
    private LinearLayout pageTrade, pageSetup, pageStats;
    private KlineChartView chartView;
    private LinearLayout emptyOverlay, drawFloatBar, mainIndInner;

    private TextView tvTitle, tvSub, tvMarketBadge, tvLandPrice, tvLandPct, tvLandPos, btnLand, btnTheme;
    private LinearLayout landQuoteRow;
    private TextView tvQhPrice, tvQhChg, tvQhPct, tvQhStep;
    private TextView tvQhHigh, tvQhOpen, tvQhVol, tvQhLow, tvQhTurn, tvQhAmt;
    private TextView tvMaStrip, tvFqTag;
    private final TextView[] periodBtns = new TextView[PERIODS.length];
    private TextView btnToggleDraw, btnToggleInd;
    private TextView btnDrawHline, btnDrawTline, btnDrawRay, btnDrawMeasure, btnDrawMagnet;
    private final TextView[] sub1Btns = new TextView[SUB_INDS.length];
    private final TextView[] sub2Btns = new TextView[SUB_INDS.length];
    private TextView dfbColor, dfbWidth, dfbDash, dfbLock, dfbDel;

    private LinearLayout acctMiniBar;
    private TextView tvAmbEqLbl, tvAmbEq, tvAmbPos, tvAmbPnl, tvAmbTag;
    private TextView btnBuy, btnSell, btnNext, btnSettle;
    private TextView lBtnNext, lBtnBuy, lBtnSell, lBtnSettle;
    private final TextView[] navBtns = new TextView[3];

    private EditText etSetupCash;
    private TextView btnStartLevel, btnQuickStart;
    private final List<Runnable> setupRefreshes = new ArrayList<>();
    private TextView tvStEquity, tvStCumPnl, tvStCount, tvStWin, tvStAvg, tvStTotal, tvStDiag, tvStTag, btnArchivePill;
    private MiniChartViews.EquityCurveView equityCurve;
    private LinearLayout historyList;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        store = new LocalStore(this);
        profile = store.loadProfile();
        T = new Theme(profile.dark);
        store.applyPrefsToTheme(profile, T);
        engine = new MarketEngine(this);

        buildRootUI();
        applySystemBarTheme();
        restoreActiveSession();
        engine.startAutoSyncIfOnline(null);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (engine != null) engine.shutdown();
        bgExec.shutdownNow();
    }

    // ==================== UI BUILDER ====================
    private void buildRootUI() {
        rootShell = new LinearLayout(this);
        rootShell.setOrientation(LinearLayout.VERTICAL);
        rootShell.setBackgroundColor(T.bgApp);

        buildTopBar();
        rootShell.addView(topBar);

        pageContainer = new FrameLayout(this);
        pageContainer.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        buildTradePage();
        buildSetupPage();
        buildStatsPage();
        pageContainer.addView(pageTrade);
        pageContainer.addView(pageSetup);
        pageContainer.addView(pageStats);
        rootShell.addView(pageContainer);

        buildBottomNav();
        rootShell.addView(bottomNav);

        // Android 15+ edge-to-edge & cutout insets handling
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            rootShell.setOnApplyWindowInsetsListener((v, insets) -> {
                if (isLandscape) {
                    android.graphics.Insets cut = insets.getInsets(WindowInsets.Type.displayCutout());
                    v.setPadding(cut.left, 0, cut.right, 0);
                } else {
                    android.graphics.Insets sb = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    v.setPadding(sb.left, sb.top, sb.right, sb.bottom);
                }
                return insets;
            });
        } else {
            rootShell.setFitsSystemWindows(true);
        }

        setContentView(rootShell);
        switchTab(activeTab);
        applyLandscapeUI();
        rebuildMainIndChips();
        refreshAllUI();
    }

    private void rebuildThemeUI() {
        List<Models.Drawing> savedDrawings = chartView != null ? chartView.exportDrawings() : null;
        boolean bl = chartView != null && chartView.optBoll;
        boolean gp = chartView == null || chartView.optGap;
        boolean lm = chartView == null || chartView.optLimit;
        String s1 = chartView != null ? chartView.sub1 : "VOL";
        String s2 = chartView != null ? chartView.sub2 : "MACD";

        setupRefreshes.clear();
        buildRootUI();
        applySystemBarTheme();

        chartView.nakedMaOverride = nakedMaOverride;
        chartView.optBoll = bl; chartView.optGap = gp; chartView.optLimit = lm;
        chartView.sub1 = s1; chartView.sub2 = s2;
        if (savedDrawings != null) chartView.importDrawings(savedDrawings);
        if (active && session != null) {
            chartView.setData(currentBars, session.stock.limitPct, period, mapTrades(currentBars), shares > 0 ? costPrice : null, "day".equals(period) ? revealedDates : null);
        }
        rebuildMainIndChips();
        refreshAllUI();
    }

    private void buildTopBar() {
        topBar = new LinearLayout(this);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(T.bgTopbar);
        int hPad = Theme.dp(this, 10);
        topBar.setPadding(hPad, 0, hPad, 0);
        topBar.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 44)));

        TextView logo = new TextView(this);
        logo.setText("K"); logo.setTextColor(Color.parseColor("#ffd700")); logo.setTextSize(12f);
        logo.setTypeface(Typeface.MONOSPACE, Typeface.BOLD); logo.setGravity(Gravity.CENTER);
        logo.setBackground(Theme.box(T.thsBuy, 0, 0, Theme.dpF(this, 2.5f)));
        LinearLayout.LayoutParams lgp = new LinearLayout.LayoutParams(Theme.dp(this, 22), Theme.dp(this, 22));
        lgp.rightMargin = Theme.dp(this, 8);
        logo.setLayoutParams(lgp);
        topBar.addView(logo);

        LinearLayout titleCol = new LinearLayout(this);
        titleCol.setOrientation(LinearLayout.VERTICAL);
        titleCol.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout titleRow = new LinearLayout(this);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);

        tvTitle = new TextView(this);
        tvTitle.setText("天才证明器"); tvTitle.setTextColor(T.textMain); tvTitle.setTextSize(14f);
        tvTitle.setTypeface(Typeface.DEFAULT_BOLD); tvTitle.setSingleLine(true); tvTitle.setEllipsize(TextUtils.TruncateAt.END);

        tvMarketBadge = new TextView(this);
        tvMarketBadge.setText("未开局"); tvMarketBadge.setTextSize(9.5f);
        tvMarketBadge.setPadding(Theme.dp(this, 5), Theme.dp(this, 1), Theme.dp(this, 5), Theme.dp(this, 1));
        LinearLayout.LayoutParams mbp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mbp.leftMargin = Theme.dp(this, 5);
        tvMarketBadge.setLayoutParams(mbp);
        titleRow.addView(tvTitle); titleRow.addView(tvMarketBadge);

        tvSub = new TextView(this);
        tvSub.setText("原生盲测训练 · 真实历史K线"); tvSub.setTextColor(T.textDim); tvSub.setTextSize(10f);
        tvSub.setSingleLine(true); tvSub.setEllipsize(TextUtils.TruncateAt.END);
        titleCol.addView(titleRow); titleCol.addView(tvSub);
        topBar.addView(titleCol);

        landQuoteRow = new LinearLayout(this);
        landQuoteRow.setGravity(Gravity.CENTER_VERTICAL);
        landQuoteRow.setVisibility(View.GONE);
        tvLandPrice = makeMonoTv("--", 12.5f, T.flatColor, true);
        tvLandPct = makeMonoTv("--", 11.5f, T.flatColor, true);
        tvLandPos = makeMonoTv("0/0日", 10.5f, T.textDim, false);
        tvLandPct.setPadding(Theme.dp(this, 6), 0, Theme.dp(this, 8), 0);
        tvLandPos.setPadding(0, 0, Theme.dp(this, 8), 0);
        landQuoteRow.addView(tvLandPrice); landQuoteRow.addView(tvLandPct); landQuoteRow.addView(tvLandPos);
        topBar.addView(landQuoteRow);

        btnLand = makeTopBtn("横屏");
        TextView btnSet = makeTopBtn("设置");
        btnTheme = makeTopBtn(T.dark ? "浅色" : "暗黑");
        btnLand.setOnClickListener(v -> toggleLandscape(!isLandscape));
        btnSet.setOnClickListener(v -> UiDialogs.showSettingsSheet(this, T, () -> {
            store.saveProfile(profile, T);
            rebuildMainIndChips();
            chartView.recomputeIndicators();
        }));
        btnTheme.setOnClickListener(v -> {
            profile.dark = !T.dark;
            T.apply(profile.dark);
            store.saveProfile(profile, T);
            rebuildThemeUI();
        });
        topBar.addView(btnLand); topBar.addView(btnSet); topBar.addView(btnTheme);
    }

    private TextView makeTopBtn(String label) {
        TextView tv = new TextView(this);
        tv.setText(label); tv.setTextColor(T.textDim); tv.setTextSize(11f); tv.setGravity(Gravity.CENTER);
        tv.setBackground(Theme.box(T.bgBtn, T.border, 1, Theme.dpF(this, 2)));
        int p = Theme.dp(this, 7); tv.setPadding(p, 0, p, 0);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, Theme.dp(this, 27));
        lp.leftMargin = Theme.dp(this, 5);
        tv.setLayoutParams(lp);
        return tv;
    }

    private void buildTradePage() {
        pageTrade = new LinearLayout(this);
        pageTrade.setOrientation(LinearLayout.VERTICAL);
        pageTrade.setLayoutParams(new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 1. Quote Header
        quoteHeader = new LinearLayout(this);
        quoteHeader.setGravity(Gravity.CENTER_VERTICAL);
        quoteHeader.setBackgroundColor(T.bgPanel);
        quoteHeader.setPadding(Theme.dp(this, 10), Theme.dp(this, 6), Theme.dp(this, 10), Theme.dp(this, 6));

        LinearLayout qhLeft = new LinearLayout(this);
        qhLeft.setOrientation(LinearLayout.VERTICAL);
        qhLeft.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(this, 126), ViewGroup.LayoutParams.WRAP_CONTENT));

        tvQhPrice = makeMonoTv("--.--", 23f, T.flatColor, true);
        LinearLayout qhSub = new LinearLayout(this);
        qhSub.setGravity(Gravity.CENTER_VERTICAL);
        tvQhChg = makeMonoTv("0.00", 10.5f, T.flatColor, true);
        tvQhPct = makeMonoTv("0.00%", 10.5f, T.flatColor, true);
        tvQhPct.setPadding(Theme.dp(this, 5), 0, 0, 0);
        qhSub.addView(tvQhChg); qhSub.addView(tvQhPct);

        tvQhStep = makeMonoTv("第0/0日 · 15:00", 9.5f, T.textDim, false);
        tvQhStep.setBackground(Theme.box(T.bgBtn, T.border, 1, Theme.dpF(this, 2)));
        tvQhStep.setPadding(Theme.dp(this, 4), Theme.dp(this, 1), Theme.dp(this, 4), Theme.dp(this, 1));
        LinearLayout.LayoutParams stp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stp.topMargin = Theme.dp(this, 3);
        tvQhStep.setLayoutParams(stp);
        qhLeft.addView(tvQhPrice); qhLeft.addView(qhSub); qhLeft.addView(tvQhStep);
        quoteHeader.addView(qhLeft);

        LinearLayout qhRight = new LinearLayout(this);
        qhRight.setOrientation(LinearLayout.VERTICAL);
        qhRight.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout row1 = new LinearLayout(this);
        tvQhHigh = addQhCell(row1, "高", 0.92f); tvQhOpen = addQhCell(row1, "开", 0.92f); tvQhVol = addQhCell(row1, "量", 1.16f);
        LinearLayout row2 = new LinearLayout(this);
        LinearLayout.LayoutParams r2p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        r2p.topMargin = Theme.dp(this, 4); row2.setLayoutParams(r2p);
        tvQhLow = addQhCell(row2, "低", 0.92f); tvQhTurn = addQhCell(row2, "换", 0.92f); tvQhAmt = addQhCell(row2, "额", 1.16f);
        qhRight.addView(row1); qhRight.addView(row2);
        quoteHeader.addView(qhRight);
        pageTrade.addView(quoteHeader);
        pageTrade.addView(divider());

        // 2. Period Strip
        periodStrip = new LinearLayout(this);
        periodStrip.setGravity(Gravity.CENTER_VERTICAL);
        periodStrip.setBackgroundColor(T.bgTopbar);
        periodStrip.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 34)));

        HorizontalScrollView pScroll = new HorizontalScrollView(this);
        pScroll.setHorizontalScrollBarEnabled(false);
        pScroll.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
        LinearLayout pRow = new LinearLayout(this);
        pRow.setGravity(Gravity.CENTER_VERTICAL);
        for (int i = 0; i < PERIODS.length; i++) {
            final String pCode = PERIODS[i];
            TextView tv = new TextView(this);
            tv.setText(Models.periodLabel(pCode)); tv.setTextSize(12f); tv.setGravity(Gravity.CENTER);
            int pad = Theme.dp(this, 9); tv.setPadding(pad, 0, pad, 0);
            tv.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT));
            tv.setOnClickListener(v -> switchPeriod(pCode));
            periodBtns[i] = tv; pRow.addView(tv);
        }
        pScroll.addView(pRow);
        periodStrip.addView(pScroll);

        btnToggleDraw = makeChipBtn("画线");
        btnToggleInd = makeChipBtn("指标");
        btnToggleDraw.setOnClickListener(v -> toggleDrawer(true));
        btnToggleInd.setOnClickListener(v -> toggleDrawer(false));
        periodStrip.addView(btnToggleDraw); periodStrip.addView(btnToggleInd);
        pageTrade.addView(periodStrip);
        pageTrade.addView(divider());

        // 3a. Draw Drawer
        drawDrawer = new LinearLayout(this);
        drawDrawer.setBackgroundColor(T.bgPanelAlt);
        drawDrawer.setPadding(Theme.dp(this, 6), Theme.dp(this, 4), Theme.dp(this, 6), Theme.dp(this, 4));
        drawDrawer.setVisibility(View.GONE);
        HorizontalScrollView dScroll = new HorizontalScrollView(this);
        dScroll.setHorizontalScrollBarEnabled(false);
        LinearLayout dRow = new LinearLayout(this);
        btnDrawHline = makeChipBtn("水平"); btnDrawTline = makeChipBtn("趋势");
        btnDrawRay = makeChipBtn("射线"); btnDrawMeasure = makeChipBtn("度量");
        btnDrawMagnet = makeChipBtn("吸附"); TextView btnDrawClear = makeChipBtn("清线"); TextView btnZoomReset = makeChipBtn("复位");
        btnDrawHline.setOnClickListener(v -> activateDraw("hline", "水平线：滑屏磁吸定位，松手放置"));
        btnDrawTline.setOnClickListener(v -> activateDraw("tline", "趋势线：依次点放起点与终点"));
        btnDrawRay.setOnClickListener(v -> activateDraw("ray", "射线：依次点放起点与方向点"));
        btnDrawMeasure.setOnClickListener(v -> activateDraw("measure", "度量目标线：点放两点生成100%/200%目标位"));
        btnDrawMagnet.setOnClickListener(v -> { boolean on = chartView.toggleMagnet(); styleChip(btnDrawMagnet, on); toast(on ? "已开启自动吸附" : "已关闭自动吸附"); });
        btnDrawClear.setOnClickListener(v -> { chartView.clearDrawings(); toast("已清除全部画线"); });
        btnZoomReset.setOnClickListener(v -> chartView.zoomReset());
        for (View b : new View[]{btnDrawHline, btnDrawTline, btnDrawRay, btnDrawMeasure, btnDrawMagnet, btnDrawClear, btnZoomReset}) dRow.addView(b);
        dScroll.addView(dRow); drawDrawer.addView(dScroll);
        pageTrade.addView(drawDrawer);

        // 3b. Indicator Drawer (Dynamic custom MA chips!)
        indDrawer = new LinearLayout(this);
        indDrawer.setOrientation(LinearLayout.VERTICAL);
        indDrawer.setBackgroundColor(T.bgPanelAlt);
        indDrawer.setPadding(Theme.dp(this, 6), Theme.dp(this, 4), Theme.dp(this, 6), Theme.dp(this, 4));
        indDrawer.setVisibility(View.GONE);

        LinearLayout mRow = new LinearLayout(this);
        mRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView lM = makeMonoTv("主图", 10.5f, T.textMuted, false);
        lM.setPadding(0, 0, Theme.dp(this, 6), 0);
        mRow.addView(lM);
        HorizontalScrollView mScroll = new HorizontalScrollView(this);
        mScroll.setHorizontalScrollBarEnabled(false);
        mainIndInner = new LinearLayout(this);
        mScroll.addView(mainIndInner);
        mRow.addView(mScroll);
        indDrawer.addView(mRow);
        indDrawer.addView(buildSubIndRow("副1", 1, sub1Btns));
        indDrawer.addView(buildSubIndRow("副2", 2, sub2Btns));
        pageTrade.addView(indDrawer);

        // 4. MA Strip
        maStrip = new LinearLayout(this);
        maStrip.setGravity(Gravity.CENTER_VERTICAL);
        maStrip.setBackgroundColor(T.bgCanvas);
        maStrip.setPadding(Theme.dp(this, 8), 0, Theme.dp(this, 8), 0);
        maStrip.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 21)));
        tvMaStrip = makeMonoTv("点击下方「立即开始盲测」进入真实K线训练", 10f, T.textDim, false);
        tvMaStrip.setSingleLine(true); tvMaStrip.setEllipsize(TextUtils.TruncateAt.END);
        tvMaStrip.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        tvFqTag = makeMonoTv("前复权", 9.5f, T.textMuted, false);
        maStrip.addView(tvMaStrip); maStrip.addView(tvFqTag);
        pageTrade.addView(maStrip);
        pageTrade.addView(divider());

        // 5. Chart Stage
        LinearLayout stage = new LinearLayout(this);
        stage.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        FrameLayout chartWrap = new FrameLayout(this);
        chartWrap.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
        chartView = new KlineChartView(this, T);
        chartView.setListener(this);
        chartWrap.addView(chartView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Floating drawing bar
        drawFloatBar = new LinearLayout(this);
        drawFloatBar.setGravity(Gravity.CENTER_VERTICAL);
        drawFloatBar.setBackground(Theme.box(Color.argb(242, 28, 28, 30), T.borderStrong, 1, Theme.dpF(this, 3)));
        drawFloatBar.setPadding(Theme.dp(this, 5), Theme.dp(this, 4), Theme.dp(this, 5), Theme.dp(this, 4));
        FrameLayout.LayoutParams dfp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dfp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL; dfp.topMargin = Theme.dp(this, 6);
        drawFloatBar.setLayoutParams(dfp); drawFloatBar.setVisibility(View.GONE);
        dfbColor = makeChipBtn("换色"); dfbWidth = makeChipBtn("粗细");
        dfbDash = makeChipBtn("虚线"); dfbLock = makeChipBtn("锁定"); dfbDel = makeChipBtn("删除");
        dfbDel.setTextColor(T.upColor);
        dfbColor.setOnClickListener(v -> {
            Models.Drawing d = chartView.getSelectedDrawing(); if (d == null) return;
            int idx = 0; for (int i = 0; i < DRAW_COLORS.length; i++) if (DRAW_COLORS[i] == d.color) idx = (i + 1) % DRAW_COLORS.length;
            chartView.updateSelectedDrawing(DRAW_COLORS[idx], null, null, null);
        });
        dfbWidth.setOnClickListener(v -> {
            Models.Drawing d = chartView.getSelectedDrawing(); if (d == null) return;
            chartView.updateSelectedDrawing(null, d.lineWidth < 1.2f ? 1.5f : d.lineWidth < 2.0f ? 2.5f : 1.0f, null, null);
        });
        dfbDash.setOnClickListener(v -> { Models.Drawing d = chartView.getSelectedDrawing(); if (d != null) chartView.updateSelectedDrawing(null, null, !d.dashed, null); });
        dfbLock.setOnClickListener(v -> { Models.Drawing d = chartView.getSelectedDrawing(); if (d != null) { chartView.updateSelectedDrawing(null, null, null, !d.locked); toast(d.locked ? "已锁定画线" : "已解锁画线"); } });
        dfbDel.setOnClickListener(v -> { chartView.deleteSelectedDrawing(); toast("已删除选中画线"); });
        for (View v : new View[]{dfbColor, dfbWidth, dfbDash, dfbLock, dfbDel}) drawFloatBar.addView(v);
        chartWrap.addView(drawFloatBar);

        // Empty overlay
        emptyOverlay = new LinearLayout(this);
        emptyOverlay.setOrientation(LinearLayout.VERTICAL); emptyOverlay.setGravity(Gravity.CENTER);
        emptyOverlay.setBackgroundColor(T.dark ? Color.argb(232, 17, 17, 17) : Color.argb(238, 245, 245, 247));
        emptyOverlay.setPadding(Theme.dp(this, 24), Theme.dp(this, 20), Theme.dp(this, 24), Theme.dp(this, 20));
        LinearLayout emptyBox = new LinearLayout(this);
        emptyBox.setOrientation(LinearLayout.VERTICAL); emptyBox.setGravity(Gravity.CENTER_HORIZONTAL);
        emptyBox.setBackground(Theme.box(T.bgPanel, T.borderStrong, 1, Theme.dpF(this, 3)));
        emptyBox.setPadding(Theme.dp(this, 16), Theme.dp(this, 16), Theme.dp(this, 16), Theme.dp(this, 16));
        TextView et1 = new TextView(this);
        et1.setText("天才证明器 · 原生K线盲测终端"); et1.setTextColor(T.textMain); et1.setTextSize(15f); et1.setTypeface(Typeface.DEFAULT_BOLD);
        TextView et2 = new TextView(this);
        et2.setText("纯原生 Canvas · 内置 " + engine.getBundledCount() + " 只真实历史行情\n自定义均线 · 按比例/手数/金额下单 · 逐笔交割单归档");
        et2.setTextColor(T.textDim); et2.setTextSize(11.5f); et2.setGravity(Gravity.CENTER);
        et2.setPadding(0, Theme.dp(this, 8), 0, Theme.dp(this, 14));

        btnQuickStart = new TextView(this);
        btnQuickStart.setText("立即开始盲测"); btnQuickStart.setTextColor(Color.WHITE); btnQuickStart.setTextSize(14f);
        btnQuickStart.setTypeface(Typeface.DEFAULT_BOLD); btnQuickStart.setGravity(Gravity.CENTER);
        btnQuickStart.setBackground(Theme.box(T.thsBuy, 0, 0, Theme.dpF(this, 3)));
        btnQuickStart.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 40)));
        btnQuickStart.setOnClickListener(v -> startNewLevel());

        TextView btnGoSetup = new TextView(this);
        btnGoSetup.setText("自定义开局参数"); btnGoSetup.setTextColor(T.textMain); btnGoSetup.setTextSize(13f); btnGoSetup.setGravity(Gravity.CENTER);
        btnGoSetup.setBackground(Theme.box(T.bgBtn, T.borderStrong, 1, Theme.dpF(this, 3)));
        LinearLayout.LayoutParams gsp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 36));
        gsp.topMargin = Theme.dp(this, 8); btnGoSetup.setLayoutParams(gsp);
        btnGoSetup.setOnClickListener(v -> switchTab("setup"));
        emptyBox.addView(et1); emptyBox.addView(et2); emptyBox.addView(btnQuickStart); emptyBox.addView(btnGoSetup);
        emptyOverlay.addView(emptyBox, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        chartWrap.addView(emptyOverlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        stage.addView(chartWrap);

        // Landscape right vertical dock
        landSideDock = new LinearLayout(this);
        landSideDock.setOrientation(LinearLayout.VERTICAL); landSideDock.setBackgroundColor(T.bgTopbar);
        landSideDock.setPadding(Theme.dp(this, 4), Theme.dp(this, 4), Theme.dp(this, 4), Theme.dp(this, 4));
        landSideDock.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(this, 58), ViewGroup.LayoutParams.MATCH_PARENT));
        landSideDock.setVisibility(View.GONE);
        lBtnNext = makeLandBtn("下一根", T.thsGoldBtn, Color.WHITE, 1.5f);
        lBtnBuy = makeLandBtn("买入", T.thsBuy, Color.WHITE, 1f);
        lBtnSell = makeLandBtn("卖出", T.thsSell, Color.WHITE, 1f);
        TextView lBtnAcct = makeLandBtn("账户", T.bgBtn, T.textMain, 0.9f);
        lBtnSettle = makeLandBtn("结算", T.bgBtn, T.textMain, 0.9f);
        TextView lBtnExit = makeLandBtn("竖屏", T.bgBtn, T.textDim, 0.9f);
        lBtnNext.setOnClickListener(v -> stepNextBar());
        lBtnBuy.setOnClickListener(v -> openOrderSheet("buy"));
        lBtnSell.setOnClickListener(v -> openOrderSheet("sell"));
        lBtnAcct.setOnClickListener(v -> openAccountSheet());
        lBtnSettle.setOnClickListener(v -> settleOrShowReview());
        lBtnExit.setOnClickListener(v -> toggleLandscape(false));
        for (View v : new View[]{lBtnNext, lBtnBuy, lBtnSell, lBtnAcct, lBtnSettle, lBtnExit}) landSideDock.addView(v);
        stage.addView(landSideDock);
        pageTrade.addView(stage);

        // 6. Bottom Trade Dock
        tradeDock = new LinearLayout(this);
        tradeDock.setOrientation(LinearLayout.VERTICAL); tradeDock.setBackgroundColor(T.bgTopbar);
        tradeDock.addView(divider());

        acctMiniBar = new LinearLayout(this);
        acctMiniBar.setGravity(Gravity.CENTER_VERTICAL); acctMiniBar.setBackgroundColor(T.bgPanel);
        acctMiniBar.setPadding(Theme.dp(this, 10), 0, Theme.dp(this, 10), 0);
        acctMiniBar.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 31)));
        acctMiniBar.setOnClickListener(v -> openAccountSheet());
        tvAmbEqLbl = makeMonoTv("净资产", 10f, T.textMuted, false);
        tvAmbEq = makeMonoTv("500,000", 11f, T.textMain, true); tvAmbEq.setPadding(Theme.dp(this, 3), 0, Theme.dp(this, 10), 0);
        TextView lPos = makeMonoTv("持仓", 10f, T.textMuted, false);
        tvAmbPos = makeMonoTv("空仓", 11f, T.textMain, true); tvAmbPos.setPadding(Theme.dp(this, 3), 0, Theme.dp(this, 10), 0);
        TextView lPnl = makeMonoTv("浮盈", 10f, T.textMuted, false);
        tvAmbPnl = makeMonoTv("+0 (0.0%)", 11f, T.flatColor, true); tvAmbPnl.setPadding(Theme.dp(this, 3), 0, 0, 0);
        tvAmbPnl.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        tvAmbTag = makeMonoTv("详情 ▴", 10f, T.thsGold, false);
        for (View v : new View[]{tvAmbEqLbl, tvAmbEq, lPos, tvAmbPos, lPnl, tvAmbPnl, tvAmbTag}) acctMiniBar.addView(v);
        tradeDock.addView(acctMiniBar);
        tradeDock.addView(divider());

        LinearLayout dockRow = new LinearLayout(this);
        dockRow.setPadding(Theme.dp(this, 8), Theme.dp(this, 6), Theme.dp(this, 8), Theme.dp(this, 6));
        btnBuy = makeDockBtn("买入", T.thsBuy, Color.WHITE, 0, 0.95f, true);
        btnSell = makeDockBtn("卖出", T.thsSell, Color.WHITE, 0, 0.95f, true);
        btnNext = makeDockBtn("下一根 ▶", T.thsGoldBtn, Color.WHITE, T.thsGold, 1.55f, true);
        btnSettle = makeDockBtn("结算", T.bgBtn, T.textMain, T.borderStrong, 0.72f, false);
        btnBuy.setOnClickListener(v -> openOrderSheet("buy"));
        btnSell.setOnClickListener(v -> openOrderSheet("sell"));
        btnNext.setOnClickListener(v -> stepNextBar());
        btnSettle.setOnClickListener(v -> settleOrShowReview());
        for (View v : new View[]{btnBuy, btnSell, btnNext, btnSettle}) dockRow.addView(v);
        tradeDock.addView(dockRow);
        pageTrade.addView(tradeDock);
    }

    private void rebuildMainIndChips() {
        if (mainIndInner == null || chartView == null) return;
        mainIndInner.removeAllViews();
        for (Theme.MaConfig mc : T.maList) {
            final Theme.MaConfig item = mc;
            TextView cb = makeChipBtn("MA" + mc.period);
            boolean en = chartView.isMaEnabled(item);
            styleChip(cb, en);
            cb.setOnClickListener(v -> {
                if (nakedMaOverride != null) {
                    boolean cur = chartView.isMaEnabled(item);
                    nakedMaOverride.put(item.id, !cur);
                } else {
                    item.enabled = !item.enabled;
                    store.saveProfile(profile, T);
                }
                rebuildMainIndChips();
                chartView.invalidate();
                chartView.emitLatestFocus();
            });
            mainIndInner.addView(cb);
        }
        String[] extras = {"BOLL", "缺口", "涨跌停"};
        boolean[] flags = {chartView.optBoll, chartView.optGap, chartView.optLimit};
        for (int i = 0; i < 3; i++) {
            final int idx = i;
            TextView cb = makeChipBtn(extras[i]);
            styleChip(cb, flags[i]);
            cb.setOnClickListener(v -> {
                if (idx == 0) chartView.optBoll = !chartView.optBoll;
                else if (idx == 1) chartView.optGap = !chartView.optGap;
                else chartView.optLimit = !chartView.optLimit;
                rebuildMainIndChips();
                chartView.invalidate();
            });
            mainIndInner.addView(cb);
        }
        for (int i = 0; i < SUB_INDS.length; i++) {
            styleChip(sub1Btns[i], SUB_INDS[i].equals(chartView.sub1));
            styleChip(sub2Btns[i], SUB_INDS[i].equals(chartView.sub2));
        }
        styleChip(btnDrawMagnet, chartView.isMagnetEnabled());
    }

    private LinearLayout buildSubIndRow(String label, int slot, TextView[] btns) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rp.topMargin = Theme.dp(this, 4); row.setLayoutParams(rp);
        TextView lbl = makeMonoTv(label, 10.5f, T.textMuted, false);
        lbl.setPadding(0, 0, Theme.dp(this, 6), 0); row.addView(lbl);
        HorizontalScrollView sv = new HorizontalScrollView(this);
        sv.setHorizontalScrollBarEnabled(false);
        LinearLayout inner = new LinearLayout(this);
        for (int i = 0; i < SUB_INDS.length; i++) {
            final String indName = SUB_INDS[i];
            TextView b = makeChipBtn(indName);
            b.setOnClickListener(v -> {
                if (slot == 1) chartView.sub1 = indName; else chartView.sub2 = indName;
                rebuildMainIndChips();
                chartView.invalidate();
            });
            btns[i] = b; inner.addView(b);
        }
        sv.addView(inner); row.addView(sv);
        return row;
    }

    // ==================== PAGE 2: 开局设置页 ====================
    private void buildSetupPage() {
        pageSetup = new LinearLayout(this);
        pageSetup.setOrientation(LinearLayout.VERTICAL);
        pageSetup.setLayoutParams(new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ScrollView sv = new ScrollView(this);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int p = Theme.dp(this, 10);
        content.setPadding(p, p, p, Theme.dp(this, 18));

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(Theme.box(T.bgPanel, T.border, 1, Theme.dpF(this, 2.5f)));

        LinearLayout cHead = new LinearLayout(this);
        cHead.setGravity(Gravity.CENTER_VERTICAL); cHead.setBackgroundColor(T.bgTopbar);
        cHead.setPadding(Theme.dp(this, 11), Theme.dp(this, 8), Theme.dp(this, 11), Theme.dp(this, 8));
        TextView ct = new TextView(this);
        ct.setText("盲测开局设置"); ct.setTextColor(T.textMain); ct.setTextSize(13.5f); ct.setTypeface(Typeface.DEFAULT_BOLD);
        ct.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView pb = makeMonoTv("在线全市场 + " + engine.getBundledCount() + "只离线包", 10f, T.thsGold, false);
        pb.setBackground(Theme.box(T.bgBtn, T.borderStrong, 1, Theme.dpF(this, 2)));
        pb.setPadding(Theme.dp(this, 6), Theme.dp(this, 2), Theme.dp(this, 6), Theme.dp(this, 2));
        cHead.addView(ct); cHead.addView(pb);
        card.addView(cHead); card.addView(divider());

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(Theme.dp(this, 11), Theme.dp(this, 10), Theme.dp(this, 11), Theme.dp(this, 12));

        body.addView(setupLbl("交易市场"));
        body.addView(makeChoiceGrid(2, new String[]{"A股（T+1·涨跌停）", "港股（T+0·无限制）"}, new String[]{"a", "hk"}, () -> cfgMarket, v -> cfgMarket = v));

        body.addView(setupLbl("起始资金（元）"));
        etSetupCash = new EditText(this);
        etSetupCash.setInputType(InputType.TYPE_CLASS_NUMBER);
        etSetupCash.setTextColor(T.textMain); etSetupCash.setTextSize(13.5f); etSetupCash.setTypeface(Typeface.MONOSPACE);
        etSetupCash.setBackground(Theme.box(T.bgInput, T.borderStrong, 1, Theme.dpF(this, 2)));
        etSetupCash.setPadding(Theme.dp(this, 10), 0, Theme.dp(this, 10), 0);
        etSetupCash.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 36)));
        etSetupCash.setText(String.valueOf(Math.round(profile.accountEquity)));
        body.addView(etSetupCash);

        LinearLayout cashPills = new LinearLayout(this);
        LinearLayout.LayoutParams cpp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cpp.topMargin = Theme.dp(this, 5); cashPills.setLayoutParams(cpp);
        String[] cLabs = {"10万", "50万", "100万", "200万"}, cVals = {"100000", "500000", "1000000", "2000000"};
        for (int i = 0; i < 4; i++) {
            final String cv = cVals[i];
            TextView b = new TextView(this);
            b.setText(cLabs[i]); b.setTextColor(T.textDim); b.setTextSize(11.5f); b.setGravity(Gravity.CENTER);
            b.setBackground(Theme.box(T.bgBtn, T.border, 1, Theme.dpF(this, 2)));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, Theme.dp(this, 28), 1f);
            if (i < 3) lp.rightMargin = Theme.dp(this, 5); b.setLayoutParams(lp);
            b.setOnClickListener(v -> etSetupCash.setText(cv));
            cashPills.addView(b);
        }
        body.addView(cashPills);

        body.addView(setupLbl("交易时长"));
        body.addView(makeChoiceGrid(3, new String[]{"1个月·20日", "3个月·60日", "半年·120日", "1年·240日", "2年·480日", "3年·720日"},
                new String[]{"1m", "3m", "6m", "1y", "2y", "3y"}, () -> cfgDuration, v -> cfgDuration = v));

        body.addView(setupLbl("行情训练模式"));
        body.addView(makeChoiceGrid(2, new String[]{"随机混合\n全形态切片", "趋势拿单\n单边主趋势", "箱体震荡\n高抛低吸", "陷阱止损\n假突破回落", "主升浪全程\n满仓可买卖", "K线形态专项\n双底/突破/V反"},
                new String[]{"random", "trend", "range", "trap", "sellwave", "pattern"}, () -> cfgMode, v -> cfgMode = v));

        body.addView(setupLbl("训练难度"));
        body.addView(makeChoiceGrid(3, new String[]{"初级·全辅助", "中级·仅均线", "高级·纯裸K"},
                new String[]{"full", "basic", "off"}, () -> cfgDiff, v -> cfgDiff = v));

        body.addView(setupLbl("复权方式"));
        body.addView(makeChoiceGrid(2, new String[]{"前复权（推荐）", "后复权"}, new String[]{"qfq", "hfq"}, () -> cfgFq, v -> cfgFq = v));

        body.addView(setupLbl("A股两融杠杆"));
        body.addView(makeChoiceGrid(4, new String[]{"1x", "1.5x", "2.0x", "2.25x"}, new String[]{"1", "1.5", "2", "2.25"},
                () -> Math.abs(cfgLeverage - 1.5) < 0.01 ? "1.5" : Math.abs(cfgLeverage - 2.0) < 0.01 ? "2" : Math.abs(cfgLeverage - 2.25) < 0.01 ? "2.25" : "1",
                v -> cfgLeverage = Double.parseDouble(v)));

        btnStartLevel = new TextView(this);
        btnStartLevel.setText("开始本关盲测训练"); btnStartLevel.setTextColor(Color.WHITE); btnStartLevel.setTextSize(14.5f);
        btnStartLevel.setTypeface(Typeface.DEFAULT_BOLD); btnStartLevel.setGravity(Gravity.CENTER);
        btnStartLevel.setBackground(Theme.box(T.thsBuy, 0, 0, Theme.dpF(this, 3)));
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 44));
        sp.topMargin = Theme.dp(this, 14); btnStartLevel.setLayoutParams(sp);
        btnStartLevel.setOnClickListener(v -> startNewLevel());
        body.addView(btnStartLevel);

        card.addView(body); content.addView(card); sv.addView(content); pageSetup.addView(sv);
        for (Runnable r : setupRefreshes) r.run();
    }

    // ==================== PAGE 3: 战绩与逐笔交割单归档页 ====================
    private void buildStatsPage() {
        pageStats = new LinearLayout(this);
        pageStats.setOrientation(LinearLayout.VERTICAL);
        pageStats.setLayoutParams(new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ScrollView sv = new ScrollView(this);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int p = Theme.dp(this, 10); content.setPadding(p, p, p, Theme.dp(this, 18));

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(Theme.box(T.bgPanel, T.border, 1, Theme.dpF(this, 2.5f)));

        LinearLayout head = new LinearLayout(this);
        head.setGravity(Gravity.CENTER_VERTICAL); head.setBackgroundColor(T.bgTopbar);
        head.setPadding(Theme.dp(this, 11), Theme.dp(this, 8), Theme.dp(this, 11), Theme.dp(this, 8));
        TextView ht = new TextView(this);
        ht.setText("实盘模拟账户"); ht.setTextColor(T.textMain); ht.setTextSize(13.5f); ht.setTypeface(Typeface.DEFAULT_BOLD);
        ht.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        tvStTag = makeMonoTv("本地记录", 10.5f, T.textDim, false);
        head.addView(ht); head.addView(tvStTag);
        card.addView(head); card.addView(divider());

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(Theme.dp(this, 11), Theme.dp(this, 10), Theme.dp(this, 11), Theme.dp(this, 11));

        LinearLayout hero = new LinearLayout(this);
        hero.setGravity(Gravity.BOTTOM);
        hero.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(this, 2)));
        hero.setPadding(Theme.dp(this, 10), Theme.dp(this, 9), Theme.dp(this, 10), Theme.dp(this, 9));
        LinearLayout hLeft = new LinearLayout(this); hLeft.setOrientation(LinearLayout.VERTICAL);
        hLeft.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        hLeft.addView(makeMonoTv("累计账户净值（元）", 10.5f, T.textDim, false));
        tvStEquity = makeMonoTv("500,000.00", 19f, T.textMain, true); hLeft.addView(tvStEquity);
        LinearLayout hRight = new LinearLayout(this); hRight.setOrientation(LinearLayout.VERTICAL); hRight.setGravity(Gravity.END);
        hRight.addView(makeMonoTv("累计总盈亏", 10.5f, T.textDim, false));
        tvStCumPnl = makeMonoTv("+0.00 (0.00%)", 13f, T.flatColor, true); hRight.addView(tvStCumPnl);
        hero.addView(hLeft); hero.addView(hRight);
        body.addView(hero);

        LinearLayout grid = new LinearLayout(this);
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        gp.topMargin = Theme.dp(this, 8); grid.setLayoutParams(gp);
        tvStCount = addStatCell(grid, "累计关卡", true); tvStWin = addStatCell(grid, "胜率", true);
        tvStAvg = addStatCell(grid, "平均收益", true); tvStTotal = addStatCell(grid, "累计收益", false);
        body.addView(grid);

        equityCurve = new MiniChartViews.EquityCurveView(this, T);
        equityCurve.setBackground(Theme.box(T.bgCanvas, T.border, 1, 0));
        LinearLayout.LayoutParams ecp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 96));
        ecp.topMargin = Theme.dp(this, 8); equityCurve.setLayoutParams(ecp);
        body.addView(equityCurve);

        tvStDiag = new TextView(this);
        tvStDiag.setTextColor(T.textDim); tvStDiag.setTextSize(11.5f);
        tvStDiag.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(this, 2)));
        tvStDiag.setPadding(Theme.dp(this, 8), Theme.dp(this, 7), Theme.dp(this, 8), Theme.dp(this, 7));
        LinearLayout.LayoutParams dp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        dp.topMargin = Theme.dp(this, 8); tvStDiag.setLayoutParams(dp);
        body.addView(tvStDiag);

        // Delivery orders archive row (synced with web!)
        LinearLayout arcRow = new LinearLayout(this);
        LinearLayout.LayoutParams arp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        arp.topMargin = Theme.dp(this, 8); arcRow.setLayoutParams(arp);
        btnArchivePill = new TextView(this);
        btnArchivePill.setText("逐笔交割单归档 · 0 关");
        btnArchivePill.setTextColor(T.thsCyan); btnArchivePill.setTextSize(12f); btnArchivePill.setTypeface(Typeface.DEFAULT_BOLD);
        btnArchivePill.setGravity(Gravity.CENTER);
        btnArchivePill.setBackground(Theme.box(Color.argb(26, 60, 168, 220), T.thsCyan, 1, Theme.dpF(this, 2.5f)));
        LinearLayout.LayoutParams bap = new LinearLayout.LayoutParams(0, Theme.dp(this, 36), 1.5f);
        bap.rightMargin = Theme.dp(this, 6); btnArchivePill.setLayoutParams(bap);
        btnArchivePill.setOnClickListener(v -> UiDialogs.showArchiveSheet(this, T, store));

        TextView btnExpCsv = new TextView(this);
        btnExpCsv.setText("导出 CSV"); btnExpCsv.setTextColor(T.textMain); btnExpCsv.setTextSize(12f); btnExpCsv.setGravity(Gravity.CENTER);
        btnExpCsv.setBackground(Theme.box(T.bgBtn, T.borderStrong, 1, Theme.dpF(this, 2.5f)));
        btnExpCsv.setLayoutParams(new LinearLayout.LayoutParams(0, Theme.dp(this, 36), 0.8f));
        btnExpCsv.setOnClickListener(v -> {
            String path = store.exportArchiveToDownloads(true);
            toast(path != null ? ("已导出 CSV 至 " + path) : "暂无可导出的归档记录");
        });
        arcRow.addView(btnArchivePill); arcRow.addView(btnExpCsv);
        body.addView(arcRow);

        card.addView(body); content.addView(card);

        // History Card
        LinearLayout hCard = new LinearLayout(this);
        hCard.setOrientation(LinearLayout.VERTICAL);
        hCard.setBackground(Theme.box(T.bgPanel, T.border, 1, Theme.dpF(this, 2.5f)));
        LinearLayout.LayoutParams hcp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hcp.topMargin = Theme.dp(this, 9); hCard.setLayoutParams(hcp);

        LinearLayout hHead = new LinearLayout(this);
        hHead.setGravity(Gravity.CENTER_VERTICAL); hHead.setBackgroundColor(T.bgTopbar);
        hHead.setPadding(Theme.dp(this, 11), Theme.dp(this, 7), Theme.dp(this, 11), Theme.dp(this, 7));
        TextView hTitle = new TextView(this);
        hTitle.setText("历史训练记录"); hTitle.setTextColor(T.textMain); hTitle.setTextSize(13f); hTitle.setTypeface(Typeface.DEFAULT_BOLD);
        hTitle.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView btnClear = new TextView(this);
        btnClear.setText("清空战绩"); btnClear.setTextColor(T.upColor); btnClear.setTextSize(11f);
        btnClear.setBackground(Theme.box(Color.TRANSPARENT, T.upColor, 1, Theme.dpF(this, 2)));
        btnClear.setPadding(Theme.dp(this, 7), Theme.dp(this, 3), Theme.dp(this, 7), Theme.dp(this, 3));
        btnClear.setOnClickListener(v -> {
            profile.stats.clear(); profile.baseCapital = 500000; profile.accountEquity = 500000;
            etSetupCash.setText("500000"); store.saveProfile(profile, T);
            refreshAllUI(); toast("已清空本地训练战绩");
        });
        hHead.addView(hTitle); hHead.addView(btnClear);
        hCard.addView(hHead); hCard.addView(divider());

        historyList = new LinearLayout(this);
        historyList.setOrientation(LinearLayout.VERTICAL);
        historyList.setPadding(Theme.dp(this, 10), Theme.dp(this, 8), Theme.dp(this, 10), Theme.dp(this, 10));
        hCard.addView(historyList);
        content.addView(hCard);
        sv.addView(content); pageStats.addView(sv);
    }

    private void buildBottomNav() {
        bottomNav = new LinearLayout(this);
        bottomNav.setBackgroundColor(T.bgTopbar);
        bottomNav.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(this, 48)));
        String[] labels = {"操盘", "开局", "战绩"}, keys = {"trade", "setup", "stats"};
        for (int i = 0; i < 3; i++) {
            final String k = keys[i];
            TextView tv = new TextView(this);
            tv.setText(labels[i]); tv.setTextSize(13f); tv.setGravity(Gravity.CENTER);
            tv.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
            tv.setOnClickListener(v -> switchTab(k));
            navBtns[i] = tv; bottomNav.addView(tv);
        }
    }

    // ==================== TRADING & LEVEL LIFECYCLE ====================
    private void startNewLevel() {
        double initCash = 500000;
        try { initCash = Math.max(10000, Double.parseDouble(etSetupCash.getText().toString().trim())); } catch (Exception ignored) {}
        final double fCash = initCash;
        final String exCode = session != null && session.stock != null ? session.stock.code : null;

        btnStartLevel.setEnabled(false); btnStartLevel.setText("正在抽取真实行情切片…");
        btnQuickStart.setEnabled(false); btnQuickStart.setText("正在抽取真实行情切片…");

        bgExec.execute(() -> {
            Models.LevelSession ns = engine.createLevel(cfgMarket, cfgDuration, cfgFq, cfgMode, cfgDiff, cfgLeverage, fCash, exCode);
            Models.PeriodSnap snap = engine.getSnapshot(ns, "day", 0, Models.SUB5_PER_DAY);
            runOnUiThread(() -> {
                btnStartLevel.setEnabled(true); btnStartLevel.setText("开始本关盲测训练");
                btnQuickStart.setEnabled(true); btnQuickStart.setText("立即开始盲测");

                session = ns; active = true; settled = false;
                step = 0; sub5 = snap.sub5; clock = snap.clock; period = "day";
                dailyBars = snap.dailyBars; currentBars = snap.bars;
                revealedDates = null; revealedMeta = null; lastReview = null;

                cash = fCash; shares = 0; lockedShares = 0; lockedOnStep = -1;
                positionCostBasis = 0; costPrice = 0; totalFee = 0;
                marginDebt = 0; accruedInterest = 0; totalInterestPaid = 0;
                liquidated = false; marginAlertLevel = "safe"; initialPosition = null;
                trades.clear();
                startRefPrice = currentBars.isEmpty() ? 1 : currentBars.get(currentBars.size() - 1).close;

                // Preserve user custom MA list! Only temporarily hide MAs during 'off' (纯裸K) rounds
                if ("full".equals(session.difficulty)) {
                    nakedMaOverride = null; chartView.optGap = true; chartView.optLimit = true;
                } else if ("basic".equals(session.difficulty)) {
                    nakedMaOverride = null; chartView.optGap = false; chartView.optLimit = false;
                } else {
                    nakedMaOverride = new HashMap<>();
                    for (Theme.MaConfig m : T.maList) nakedMaOverride.put(m.id, false);
                    chartView.optBoll = false; chartView.optGap = false; chartView.optLimit = false;
                }
                chartView.nakedMaOverride = nakedMaOverride;

                if ("sellwave".equals(session.mode) && startRefPrice > 0) {
                    double feeRate = getFeeRate("buy");
                    int lots = (int) Math.floor((fCash * session.leverage) / (startRefPrice * (1.0 + feeRate)) / 100.0) * 100;
                    if (lots >= 100) {
                        double amt = lots * startRefPrice, fee = amt * feeRate, totalCost = amt + fee;
                        shares = lots; positionCostBasis = totalCost; costPrice = totalCost / lots;
                        if (totalCost <= cash) cash -= totalCost; else { marginDebt += totalCost - cash; cash = 0; }
                        totalFee += fee;
                        initialPosition = new Models.InitialPosition();
                        initialPosition.shares = lots; initialPosition.price = startRefPrice; initialPosition.fee = fee;
                        toast("已在主升浪启动前满仓，全程可自由买卖");
                    }
                } else {
                    toast(session.synthetic ? "开局成功（离线模拟切片）" : "开局成功！可立即下单或点击「下一根 ▶」");
                }

                switchTab("trade");
                chartView.clearDrawings(); chartView.zoomReset();
                chartView.setData(currentBars, session.stock.limitPct, "day", mapTrades(currentBars), shares > 0 ? costPrice : null, null);
                rebuildMainIndChips();
                refreshAllUI();
                persistSession();
                haptic(true);
            });
        });
    }

    private void switchPeriod(String p) {
        if (!active || session == null || p.equals(period)) return;
        Models.PeriodSnap snap = engine.getSnapshot(session, p, step, sub5);
        period = p; currentBars = snap.bars; dailyBars = snap.dailyBars; clock = snap.clock;
        chartView.setData(currentBars, session.stock.limitPct, period, mapTrades(currentBars), shares > 0 ? costPrice : null, "day".equals(period) ? revealedDates : null);
        refreshAllUI(); persistSession(); haptic(false);
    }

    private void stepNextBar() {
        if (!active || settled || session == null) return;
        if (step >= session.durationBars && sub5 >= Models.SUB5_PER_DAY) { settleOrShowReview(); return; }
        Models.PeriodSnap snap = engine.advance(session, period, step, sub5);
        int prevStep = step;
        step = snap.step; sub5 = snap.sub5; clock = snap.clock;
        dailyBars = snap.dailyBars; currentBars = snap.bars;

        int dayDelta = Math.max(0, step - prevStep);
        if (dayDelta > 0 && marginDebt > 0.01) accruedInterest += marginDebt * (MARGIN_ANNUAL_RATE / 360.0) * dayDelta;
        if (lockedOnStep < step) { lockedShares = 0; lockedOnStep = -1; }

        double price = currentPrice();
        if (session.leverage > 1 && (marginDebt + accruedInterest) > 0.01 && price > 0) {
            double mv = shares * price, debt = marginDebt + accruedInterest, assets = cash + mv, eq = assets - debt;
            double ratio = (assets / debt) * 100.0;
            if (ratio <= MARGIN_LIQ_RATIO || eq <= 0) {
                double feeRate = getFeeRate("sell");
                if (shares > 0) {
                    double amt = shares * price, fee = amt * feeRate, proc = amt - fee;
                    double pInt = Math.min(proc, accruedInterest); accruedInterest -= pInt; totalInterestPaid += pInt; proc -= pInt;
                    double pDebt = Math.min(proc, marginDebt); marginDebt -= pDebt; proc -= pDebt;
                    cash = Math.max(0, cash + proc);
                    Models.TradeRecord tr = new Models.TradeRecord();
                    tr.step = step; tr.sub5 = sub5; tr.clock = clock; tr.period = period; tr.barIdx = dailyBars.size() - 1;
                    tr.side = "sell"; tr.orderType = "forced"; tr.forced = true;
                    tr.shares = shares; tr.price = price; tr.amount = amt; tr.fee = fee;
                    tr.sharesAfter = 0; tr.costAfter = 0; tr.cashAfter = cash; tr.equityAfter = cash;
                    trades.add(tr);
                    shares = 0; lockedShares = 0; positionCostBasis = 0; costPrice = 0; totalFee += fee;
                }
                liquidated = true; marginAlertLevel = "liquidated";
                chartView.setData(currentBars, session.stock.limitPct, period, mapTrades(currentBars), null, "day".equals(period) ? revealedDates : null);
                refreshAllUI(); toast("⚠️ 维持担保比例跌破 115%，触发 A股两融强平！");
                settleOrShowReview();
                return;
            } else if (ratio <= MARGIN_CALL_RATIO && !"call".equals(marginAlertLevel)) {
                marginAlertLevel = "call"; toast(String.format(Locale.US, "⚠️ 维保比例 %.1f%% 跌破 130%% 追保线！", ratio));
            } else if (ratio <= MARGIN_WARN_RATIO && "safe".equals(marginAlertLevel)) {
                marginAlertLevel = "warn"; toast(String.format(Locale.US, "⚠️ 维保比例 %.1f%% 低于 150%% 警戒线", ratio));
            } else if (ratio > MARGIN_WARN_RATIO) marginAlertLevel = "safe";
        }

        chartView.setData(currentBars, session.stock.limitPct, period, mapTrades(currentBars), shares > 0 ? costPrice : null, "day".equals(period) ? revealedDates : null);
        refreshAllUI(); persistSession(); haptic(false);
        if (snap.atEnd) toast("已到达本关最后一根K线，可最后操作或点击「结算」");
    }

    private void openOrderSheet(String side) {
        if (!active || settled || session == null) return;
        UiDialogs.showOrderSheet(this, T, side, new UiDialogs.OrderHost() {
            @Override public double getCurrentPrice() { return currentPrice(); }
            @Override public double getBuyingPower() { return buyingPower(); }
            @Override public double getCash() { return cash; }
            @Override public double getDebtTotal() { return marginDebt + accruedInterest; }
            @Override public double getLeverage() { return session.leverage; }
            @Override public int getSellableShares() { return sellableShares(); }
            @Override public int getLockedShares() { return lockedOnStep == step ? lockedShares : 0; }
            @Override public String getMarket() { return session.market; }
            @Override public double getFeeRate(String s) { return MainActivity.this.getFeeRate(s); }
            @Override public boolean submitOrder(String s, boolean isLimit, double limP, int exactShares) {
                return executeOrder(s, isLimit, limP, exactShares);
            }
        });
    }

    private boolean executeOrder(String side, boolean isLimit, double limPrice, int qty) {
        if (!active || settled || session == null) return false;
        double mktP = currentPrice(); if (mktP <= 0) return false;
        if (isLimit) {
            if (limPrice <= 0) { toast("请输入有效委托价格"); return false; }
            if ("buy".equals(side) && limPrice < mktP) { toast("限价低于现价，未能成交"); return false; }
            if ("sell".equals(side) && limPrice > mktP) { toast("限价高于现价，未能成交"); return false; }
        }

        double feeRate = getFeeRate(side);
        Indicators.Result dInd = Indicators.computeAll(dailyBars, session.stock.limitPct, null);
        int curIdx = Math.max(0, dailyBars.size() - 1);
        double ma20 = (dInd.ma20 != null && curIdx < dInd.ma20.length && dInd.ma20[curIdx] != null) ? dInd.ma20[curIdx] : mktP;
        double distMa20 = ma20 > 0 ? ((mktP - ma20) / ma20) * 100.0 : 0;

        if ("buy".equals(side)) {
            if (qty < 100) { toast("可用资金/输入不足买入 1 手（100股）"); return false; }
            double amt = qty * mktP, fee = amt * feeRate, totalCost = amt + fee;
            double prevBasis = shares > 0 ? positionCostBasis : 0;
            int newTotal = shares + qty;
            double newBasis = prevBasis + totalCost;
            double newCost = newBasis / newTotal;
            double borrowed = 0;
            if (totalCost <= cash) cash -= totalCost; else { borrowed = totalCost - cash; cash = 0; marginDebt += borrowed; }
            shares = newTotal; positionCostBasis = newBasis; costPrice = newCost; totalFee += fee;
            if ("a".equals(session.market)) {
                lockedShares = (lockedOnStep == step ? lockedShares : 0) + qty;
                lockedOnStep = step;
            }
            double eqAfter = currentEquity();
            Models.TradeRecord tr = new Models.TradeRecord();
            tr.step = step; tr.sub5 = sub5; tr.clock = clock; tr.period = period; tr.barIdx = curIdx;
            tr.side = "buy"; tr.orderType = isLimit ? "limit" : "market";
            tr.shares = qty; tr.price = mktP; tr.amount = amt; tr.fee = fee; tr.borrowed = borrowed;
            tr.sharesAfter = shares; tr.costAfter = costPrice; tr.cashAfter = cash; tr.equityAfter = eqAfter;
            tr.positionRatioPct = eqAfter > 0 ? ((shares * mktP) / eqAfter) * 100.0 : 0;
            tr.ma20 = ma20; tr.distMa20Pct = distMa20;
            trades.add(tr);
            toast("买入成交 " + (qty / 100) + "手 @ " + Models.fmtPrice(mktP) + " · 摊薄成本 " + Models.fmtPrice(costPrice));
        } else {
            int sellable = sellableShares();
            if (sellable <= 0) { toast(shares > 0 && "a".equals(session.market) ? "A股 T+1：当日买入次日方可卖出" : "当前无可卖持仓"); return false; }
            if (qty > sellable) qty = sellable;
            if (qty < 100 && qty < sellable) { toast("输入不足卖出 1 手"); return false; }
            double amt = qty * mktP, fee = amt * feeRate, netProceeds = amt - fee, proc = netProceeds;
            double repaid = 0;
            if (accruedInterest > 0.001) { double pInt = Math.min(proc, accruedInterest); accruedInterest -= pInt; totalInterestPaid += pInt; proc -= pInt; repaid += pInt; }
            if (marginDebt > 0.001 && proc > 0) { double pDebt = Math.min(proc, marginDebt); marginDebt -= pDebt; proc -= pDebt; repaid += pDebt; }
            cash += proc; shares -= qty; totalFee += fee;

            // 同花顺摊薄成本：卖出净回款扣减持仓总成本（盈利减仓降低成本线，甚至负成本！）
            if (shares <= 0) { shares = 0; positionCostBasis = 0; costPrice = 0; }
            else { positionCostBasis -= netProceeds; costPrice = positionCostBasis / shares; }

            double eqAfter = currentEquity();
            Models.TradeRecord tr = new Models.TradeRecord();
            tr.step = step; tr.sub5 = sub5; tr.clock = clock; tr.period = period; tr.barIdx = curIdx;
            tr.side = "sell"; tr.orderType = isLimit ? "limit" : "market";
            tr.shares = qty; tr.price = mktP; tr.amount = amt; tr.fee = fee; tr.repaid = repaid;
            tr.sharesAfter = shares; tr.costAfter = shares > 0 ? costPrice : 0; tr.cashAfter = cash; tr.equityAfter = eqAfter;
            tr.positionRatioPct = eqAfter > 0 ? ((shares * mktP) / eqAfter) * 100.0 : 0;
            tr.ma20 = ma20; tr.distMa20Pct = distMa20;
            trades.add(tr);
            toast("卖出成交 " + (qty / 100) + "手 @ " + Models.fmtPrice(mktP) + (shares > 0 ? (" · 新成本 " + Models.fmtPrice(costPrice)) : " · 已清仓"));
        }

        haptic(true);
        chartView.setData(currentBars, session.stock.limitPct, period, mapTrades(currentBars), shares > 0 ? costPrice : null, "day".equals(period) ? revealedDates : null);
        refreshAllUI(); persistSession();
        return true;
    }

    private void settleOrShowReview() {
        if (!active || session == null) return;
        double endP = currentPrice() > 0 ? currentPrice() : startRefPrice;
        double finalTotal = currentEquity();
        double pnl = finalTotal - session.initialCash;
        double retPct = session.initialCash > 0 ? (pnl / session.initialCash) * 100.0 : 0;
        double holdRet = startRefPrice > 0 ? ((endP - startRefPrice) / startRefPrice) * 100.0 : 0;
        double totalInt = totalInterestPaid + accruedInterest;

        if (!settled) {
            settled = true;
            lastReview = engine.buildReview(session, step, sub5);

            int buys = 0, viols = 0;
            for (Models.TradeRecord tr : trades) { if ("buy".equals(tr.side)) { buys++; if (tr.distMa20Pct < -1.5) viols++; } }
            profile.accountEquity = Math.max(10000, Math.round(finalTotal * 100.0) / 100.0);
            etSetupCash.setText(String.valueOf(Math.round(profile.accountEquity)));
            Models.RoundStat rs = new Models.RoundStat();
            rs.retPct = retPct; rs.pnl = pnl; rs.initialCash = session.initialCash;
            rs.finalTotal = profile.accountEquity; rs.trades = trades.size();
            rs.buys = buys; rs.violations = viols; rs.market = session.market;
            rs.mode = session.mode; rs.ts = System.currentTimeMillis();
            profile.stats.add(rs);
            store.saveProfile(profile, T);

            // Auto-archive complete trade-by-trade delivery order locally!
            store.buildAndArchiveDeliveryOrder(session, step, sub5, lastReview.shape,
                    finalTotal, cash, shares, costPrice, pnl, retPct, holdRet,
                    totalFee, totalInt, liquidated, initialPosition, trades);

            persistSession();
            refreshAllUI();
            haptic(true);
        }

        UiDialogs.showReviewSheet(this, T, session, finalTotal, pnl, retPct, holdRet,
                totalFee, totalInt, shares, liquidated, lastReview, trades, revealedMeta,
                new UiDialogs.ReviewHost() {
                    @Override public Models.RevealData revealStock() {
                        revealedMeta = engine.reveal(session, step);
                        revealedDates = revealedMeta.dates;
                        Models.PeriodSnap snap = engine.getSnapshot(session, period, step, sub5);
                        currentBars = snap.bars; dailyBars = snap.dailyBars;
                        chartView.setData(currentBars, session.stock.limitPct, period, mapTrades(currentBars), shares > 0 ? costPrice : null, "day".equals(period) ? revealedDates : null);
                        refreshAllUI();
                        return revealedMeta;
                    }
                    @Override public void onOpenArchive() { UiDialogs.showArchiveSheet(MainActivity.this, T, store); }
                    @Override public void onGotoSetup() { switchTab("setup"); }
                    @Override public void onNextRound() { startNewLevel(); }
                });
    }

    private void openAccountSheet() {
        double p = currentPrice();
        if (!active || session == null) {
            double eq = profile.accountEquity, base = profile.baseCapital, pnl = eq - base;
            double pct = base > 0 ? (pnl / base) * 100.0 : 0; String s = pnl > 0 ? "+" : "";
            UiDialogs.showAccountSheet(this, T, "未开局", "账户总资产", Models.fmtMoney(eq),
                    "可用资金", Models.fmtMoney(eq), "0.00", "累计盈亏",
                    s + Models.fmtMoney(pnl) + " (" + s + String.format(Locale.US, "%.2f%%", pct) + ")",
                    pnl > 0.005 ? T.upColor : pnl < -0.005 ? T.downColor : T.flatColor,
                    "未持仓（开局将自动延续当前账户净值）", null, T.textDim, null);
            return;
        }
        double mv = shares * p, eq = currentEquity(), pnl = eq - session.initialCash;
        double pct = session.initialCash > 0 ? (pnl / session.initialCash) * 100.0 : 0; String s = pnl > 0 ? "+" : "";
        String costStr = costPrice <= 0 ? (Models.fmtPrice(costPrice) + "（已回本）") : Models.fmtPrice(costPrice);
        String posText = shares > 0
                ? ("持仓 " + shares + " 股 · 可卖 " + sellableShares() + " 股 · 摊薄成本 " + costStr + " · 现价 " + Models.fmtPrice(p))
                : "当前空仓";
        String mText = null; int mCol = T.textDim;
        if (session.leverage > 1) {
            double debt = marginDebt + accruedInterest, totInt = totalInterestPaid + accruedInterest;
            if (debt > 0.01) {
                double r = ((cash + mv) / debt) * 100.0;
                String st = liquidated || r <= MARGIN_LIQ_RATIO ? "强平" : r <= MARGIN_CALL_RATIO ? "追保" : r <= MARGIN_WARN_RATIO ? "警戒" : "安全";
                mCol = r <= MARGIN_CALL_RATIO ? T.upColor : r <= MARGIN_WARN_RATIO ? T.thsGold : T.textMain;
                mText = String.format(Locale.US, "融资负债 %s · 维保 %.1f%%（%s）· 利息 %s", Models.fmtMoney(marginDebt), r, st, Models.fmtMoney(totInt));
            } else {
                mText = String.format(Locale.US, "%sx两融 · 现金 %s · 可融 %s · 年化6.5%%", session.leverage, Models.fmtMoney(cash), Models.fmtMoney(Math.max(0, buyingPower() - cash)));
            }
        }
        String rule = ("hk".equals(session.market) ? "港股 T+0 · 无涨跌停" : "A股 T+1 · " + (session.stock.limitPct != null ? session.stock.limitPct : 10) + "%涨跌停")
                + (session.leverage > 1 ? (" · " + session.leverage + "x两融") : "");
        UiDialogs.showAccountSheet(this, T, rule,
                session.leverage > 1 ? "自有净资产" : "总资产", Models.fmtMoney(eq),
                session.leverage > 1 ? "可用额度" : "可用资金", Models.fmtMoney(session.leverage > 1 ? buyingPower() : cash),
                Models.fmtMoney(mv), "浮动盈亏",
                s + Models.fmtMoney(pnl) + " (" + s + String.format(Locale.US, "%.2f%%", pct) + ")",
                pnl > 0.005 ? T.upColor : pnl < -0.005 ? T.downColor : T.flatColor,
                posText, mText, mCol, trades);
    }

    // ==================== CHART CALLBACKS ====================
    @Override
    public void onFocusBar(int barIdx, Models.Bar bar, Indicators.Result ind) {
        if (bar == null) return;
        double prevC = (barIdx > 0 && barIdx - 1 < currentBars.size()) ? currentBars.get(barIdx - 1).close : bar.open;
        double chg = bar.close - prevC, pct = bar.pctChg;
        int col = pct > 0.001 ? T.upColor : pct < -0.001 ? T.downColor : T.flatColor;
        String sign = pct > 0.001 ? "+" : "";

        tvQhPrice.setText(Models.fmtPrice(bar.close)); tvQhPrice.setTextColor(col);
        tvQhChg.setText((chg > 0 ? "+" : "") + String.format(Locale.US, "%.2f", chg)); tvQhChg.setTextColor(col);
        tvQhPct.setText(sign + String.format(Locale.US, "%.2f%%", pct)); tvQhPct.setTextColor(col);
        tvQhStep.setText("第" + step + "/" + (session != null ? session.durationBars : 0) + "日 · " + clock);

        tvQhHigh.setText(Models.fmtPrice(bar.high)); tvQhHigh.setTextColor(bar.high > prevC ? T.upColor : bar.high < prevC ? T.downColor : T.flatColor);
        tvQhLow.setText(Models.fmtPrice(bar.low)); tvQhLow.setTextColor(bar.low > prevC ? T.upColor : bar.low < prevC ? T.downColor : T.flatColor);
        tvQhOpen.setText(Models.fmtPrice(bar.open)); tvQhOpen.setTextColor(bar.open > prevC ? T.upColor : bar.open < prevC ? T.downColor : T.flatColor);
        tvQhVol.setText(Models.fmtQty(bar.vol)); tvQhAmt.setText(Models.fmtQty(bar.amount));
        tvQhTurn.setText(bar.turnover > 0 ? String.format(Locale.US, "%.2f%%", bar.turnover) : "--");

        tvLandPrice.setText(Models.fmtPrice(bar.close)); tvLandPrice.setTextColor(col);
        tvLandPct.setText(sign + String.format(Locale.US, "%.2f%%", pct)); tvLandPct.setTextColor(col);
        tvLandPos.setText(step + "/" + (session != null ? session.durationBars : 0) + "日 " + clock);

        // Dynamic Custom MA values in top strip!
        SpannableStringBuilder sb = new SpannableStringBuilder();
        if (ind != null) {
            for (Theme.MaConfig m : T.maList) {
                if (!chartView.isMaEnabled(m)) continue;
                Double[] arr = ind.customMa.get(m.period);
                if (arr != null && barIdx < arr.length && arr[barIdx] != null) {
                    appendColored(sb, "M" + m.period + ":" + Models.fmtPrice(arr[barIdx]) + " ", T.resolveMaColor(m.color));
                }
            }
        }
        if (sb.length() == 0) tvMaStrip.setText(Models.periodLabel(period) + " · 裸K视图");
        else tvMaStrip.setText(sb);
        tvFqTag.setText(session != null && "hfq".equals(session.fq) ? "后复权" : "前复权");
    }

    @Override
    public void onSubTap(int slot) {
        String cur = slot == 1 ? chartView.sub1 : chartView.sub2;
        int idx = 0; for (int i = 0; i < SUB_INDS.length; i++) if (SUB_INDS[i].equals(cur)) { idx = (i + 1) % SUB_INDS.length; break; }
        if (slot == 1) chartView.sub1 = SUB_INDS[idx]; else chartView.sub2 = SUB_INDS[idx];
        rebuildMainIndChips(); chartView.invalidate();
        toast("副图" + slot + " 已切换至 " + SUB_INDS[idx]); haptic(false);
    }

    @Override
    public void onDrawingSelectionChanged(Models.Drawing sel) {
        drawFloatBar.setVisibility(sel != null ? View.VISIBLE : View.GONE);
        if (sel != null) { dfbDash.setText(sel.dashed ? "实线" : "虚线"); dfbLock.setText(sel.locked ? "解锁" : "锁定"); }
    }

    @Override
    public void onDrawModeChanged(String mode) {
        styleChip(btnDrawHline, "hline".equals(mode)); styleChip(btnDrawTline, "tline".equals(mode));
        styleChip(btnDrawRay, "ray".equals(mode)); styleChip(btnDrawMeasure, "measure".equals(mode));
    }

    @Override public void onDrawStep(String mode, int s) { if (s == 1) toast("已定起点，请点放第二个点"); }
    @Override public void onDrawingsChanged() { persistSession(); }

    // ==================== REFRESH & HELPERS ====================
    private void refreshAllUI() {
        emptyOverlay.setVisibility(active ? View.GONE : View.VISIBLE);

        if (!active || session == null) {
            tvTitle.setText("天才证明器"); tvSub.setText("原生盲测训练 · 真实历史K线");
            tvMarketBadge.setText("未开局"); tvMarketBadge.setTextColor(T.textDim);
            tvMarketBadge.setBackground(Theme.box(T.bgBtn, T.borderStrong, 1, Theme.dpF(this, 2)));
        } else {
            boolean hk = "hk".equals(session.market);
            tvMarketBadge.setText(hk ? "港股" : "A股"); tvMarketBadge.setTextColor(hk ? T.thsBlue : T.upColor);
            tvMarketBadge.setBackground(Theme.box(hk ? Color.argb(36, 59, 140, 226) : Color.argb(36, 223, 60, 60),
                    hk ? T.thsBlue : T.upColor, 1, Theme.dpF(this, 2)));
            String lev = session.leverage > 1 ? (" · " + session.leverage + "x两融") : "";
            if (revealedMeta != null) {
                tvTitle.setText(revealedMeta.name); tvSub.setText(revealedMeta.code + " · " + revealedMeta.startDate + "~" + revealedMeta.endDate);
            } else {
                tvTitle.setText("盲测标的"); tvSub.setText("****** · " + Models.diffLabel(session.difficulty) + " · " + Models.modeLabel(session.mode) + lev);
            }
        }

        for (int i = 0; i < PERIODS.length; i++) {
            boolean sel = active && PERIODS[i].equals(period);
            periodBtns[i].setEnabled(active); periodBtns[i].setTextColor(sel ? T.thsRed : T.textDim);
            periodBtns[i].setTypeface(sel ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            periodBtns[i].setAlpha(active ? 1f : 0.45f);
        }

        if (!active || session == null) {
            double eq = profile.accountEquity, base = profile.baseCapital, pnl = eq - base;
            double pct = base > 0 ? (pnl / base) * 100.0 : 0;
            tvAmbEqLbl.setText("净值"); tvAmbEq.setText(Models.fmtShortMoney(eq));
            tvAmbPos.setText("未开局");
            tvAmbPnl.setText((pnl > 0 ? "+" : "") + String.format(Locale.US, "%.1f%%", pct));
            tvAmbPnl.setTextColor(pnl > 0.005 ? T.upColor : pnl < -0.005 ? T.downColor : T.flatColor);
            tvAmbTag.setText("详情 ▴");
        } else {
            double eq = currentEquity(), pnl = eq - session.initialCash;
            double pct = session.initialCash > 0 ? (pnl / session.initialCash) * 100.0 : 0;
            tvAmbEqLbl.setText(session.leverage > 1 ? "净资产" : "总资产");
            tvAmbEq.setText(Models.fmtShortMoney(eq));
            tvAmbPos.setText(shares > 0 ? (shares + "股") : "空仓");
            String s = pnl > 0 ? "+" : "";
            tvAmbPnl.setText(s + Models.fmtShortMoney(pnl) + " (" + s + String.format(Locale.US, "%.1f%%", pct) + ")");
            tvAmbPnl.setTextColor(pnl > 0.005 ? T.upColor : pnl < -0.005 ? T.downColor : T.flatColor);
            double debt = marginDebt + accruedInterest;
            if (session.leverage > 1 && debt > 0.01) tvAmbTag.setText(String.format(Locale.US, "维保%.0f%% ▴", ((cash + shares * currentPrice()) / debt) * 100.0));
            else tvAmbTag.setText(trades.isEmpty() ? "详情 ▴" : ("记录(" + trades.size() + ") ▴"));
        }

        boolean canTrade = active && !settled;
        boolean atEnd = session != null && step >= session.durationBars && sub5 >= Models.SUB5_PER_DAY;
        setBtnEnabled(btnBuy, canTrade); setBtnEnabled(btnSell, canTrade);
        setBtnEnabled(lBtnBuy, canTrade); setBtnEnabled(lBtnSell, canTrade);
        setBtnEnabled(btnNext, canTrade && !atEnd); setBtnEnabled(lBtnNext, canTrade && !atEnd);
        btnNext.setText(active ? ("下一根 ▶ (" + Models.nextStepHint(period) + ")") : "下一根 ▶");
        setBtnEnabled(btnSettle, active); setBtnEnabled(lBtnSettle, active);
        btnSettle.setText(settled ? "复盘" : "结算"); lBtnSettle.setText(settled ? "复盘" : "结算");

        refreshStatsUI();
    }

    private void refreshStatsUI() {
        List<Models.RoundStat> hist = profile.stats;
        int n = hist.size();
        double eq = profile.accountEquity, base = profile.baseCapital, cum = eq - base;
        double cumPct = base > 0 ? (cum / base) * 100.0 : 0; String cs = cum > 0 ? "+" : "";
        tvStEquity.setText(Models.fmtMoney(eq));
        tvStCumPnl.setText(cs + Models.fmtMoney(cum) + " (" + cs + String.format(Locale.US, "%.2f%%", cumPct) + ")");
        tvStCumPnl.setTextColor(cum > 0.005 ? T.upColor : cum < -0.005 ? T.downColor : T.flatColor);
        tvStCount.setText(String.valueOf(n));
        tvStTag.setText(n > 0 ? ("累计 " + n + " 关") : "本地记录");
        int arcCount = store.loadDeliveryOrders().size();
        if (btnArchivePill != null) btnArchivePill.setText("逐笔交割单归档 · " + arcCount + " 关");

        if (n == 0) {
            tvStWin.setText("0%"); tvStAvg.setText("0.0%"); tvStAvg.setTextColor(T.flatColor);
            tvStTotal.setText("0.0%"); tvStTotal.setTextColor(T.flatColor);
            tvStDiag.setText("完成首关后将生成纪律诊断与净值曲线。");
        } else {
            int wins = 0, buys = 0, viols = 0; double tot = 0;
            for (Models.RoundStat r : hist) { if (r.retPct > 0) wins++; tot += r.retPct; buys += r.buys; viols += r.violations; }
            double winRate = (wins * 100.0) / n, avg = tot / n, vr = buys > 0 ? (viols * 100.0) / buys : 0;
            tvStWin.setText(String.format(Locale.US, "%.0f%%", winRate));
            tvStAvg.setText((avg >= 0 ? "+" : "") + String.format(Locale.US, "%.1f%%", avg));
            tvStAvg.setTextColor(avg > 0 ? T.upColor : avg < 0 ? T.downColor : T.flatColor);
            tvStTotal.setText((tot >= 0 ? "+" : "") + String.format(Locale.US, "%.1f%%", tot));
            tvStTotal.setTextColor(tot > 0 ? T.upColor : tot < 0 ? T.downColor : T.flatColor);
            String adv = (winRate >= 50 && vr <= 15) ? "胜率稳定且顺势执行度高，正在形成正向复利。"
                    : vr > 30 ? "逆势左侧买入偏多，建议等待均线企稳后再进场。"
                    : avg < 0 ? "整体收益偏弱，重点复盘止损纪律与拿单耐心。"
                    : "保持顺势纪律，结合量价形态耐心等待高胜率买点。";
            tvStDiag.setText(String.format(Locale.US, "顺势买点率 %.0f%% · %s", 100.0 - vr, adv));
        }
        equityCurve.setHistory(hist);

        historyList.removeAllViews();
        if (n == 0) {
            TextView em = new TextView(this);
            em.setText("暂无已完成关卡记录"); em.setTextColor(T.textMuted); em.setTextSize(12f); em.setGravity(Gravity.CENTER);
            em.setPadding(0, Theme.dp(this, 12), 0, Theme.dp(this, 12));
            historyList.addView(em);
        } else {
            SimpleDateFormat sdf = new SimpleDateFormat("MM-dd HH:mm", Locale.CHINA);
            for (int i = n - 1; i >= Math.max(0, n - 30); i--) {
                Models.RoundStat r = hist.get(i);
                LinearLayout row = new LinearLayout(this);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(this, 2)));
                row.setPadding(Theme.dp(this, 9), Theme.dp(this, 7), Theme.dp(this, 9), Theme.dp(this, 7));
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.bottomMargin = Theme.dp(this, 5); row.setLayoutParams(rlp);
                LinearLayout left = new LinearLayout(this); left.setOrientation(LinearLayout.VERTICAL);
                left.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                TextView t1 = new TextView(this);
                t1.setText("第 " + (i + 1) + " 关 · " + ("hk".equals(r.market) ? "港股" : "A股") + " · " + Models.modeLabel(r.mode));
                t1.setTextColor(T.textMain); t1.setTextSize(12f);
                TextView t2 = makeMonoTv((r.ts > 0 ? sdf.format(new Date(r.ts)) + " · " : "") + r.trades + "笔 · 期末 " + Models.fmtShortMoney(r.finalTotal), 10f, T.textMuted, false);
                left.addView(t1); left.addView(t2);
                int rc = r.retPct > 0 ? T.upColor : r.retPct < 0 ? T.downColor : T.flatColor;
                String s = r.retPct > 0 ? "+" : "";
                TextView right = makeMonoTv(s + String.format(Locale.US, "%.2f%%\n", r.retPct) + s + Models.fmtShortMoney(r.pnl), 11.5f, rc, true);
                right.setGravity(Gravity.END);
                row.addView(left); row.addView(right); historyList.addView(row);
            }
        }
    }

    private void toggleDrawer(boolean isDraw) {
        if (isDraw) {
            boolean show = drawDrawer.getVisibility() != View.VISIBLE;
            indDrawer.setVisibility(View.GONE); drawDrawer.setVisibility(show ? View.VISIBLE : View.GONE);
            styleChip(btnToggleInd, false); styleChip(btnToggleDraw, show);
        } else {
            boolean show = indDrawer.getVisibility() != View.VISIBLE;
            drawDrawer.setVisibility(View.GONE); indDrawer.setVisibility(show ? View.VISIBLE : View.GONE);
            styleChip(btnToggleDraw, false); styleChip(btnToggleInd, show);
            rebuildMainIndChips();
        }
    }

    private void activateDraw(String mode, String tip) { if (chartView.setDrawMode(mode) != null) toast(tip); }

    private void switchTab(String tab) {
        activeTab = tab;
        pageTrade.setVisibility("trade".equals(tab) ? View.VISIBLE : View.GONE);
        pageSetup.setVisibility("setup".equals(tab) ? View.VISIBLE : View.GONE);
        pageStats.setVisibility("stats".equals(tab) ? View.VISIBLE : View.GONE);
        String[] keys = {"trade", "setup", "stats"};
        for (int i = 0; i < 3; i++) {
            boolean act = keys[i].equals(tab);
            navBtns[i].setTextColor(act ? T.thsRed : T.textMuted);
            navBtns[i].setTypeface(act ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        }
        if ("stats".equals(tab)) refreshStatsUI();
    }

    private void toggleLandscape(boolean on) {
        isLandscape = on;
        if (isLandscape && !"trade".equals(activeTab)) switchTab("trade");
        setRequestedOrientation(isLandscape ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        applyImmersiveMode(isLandscape);
        applyLandscapeUI();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) rootShell.requestApplyInsets();
    }

    private void applyLandscapeUI() {
        btnLand.setText(isLandscape ? "竖屏" : "横屏");
        tvSub.setVisibility(isLandscape ? View.GONE : View.VISIBLE);
        landQuoteRow.setVisibility(isLandscape ? View.VISIBLE : View.GONE);
        quoteHeader.setVisibility(isLandscape ? View.GONE : View.VISIBLE);
        tradeDock.setVisibility(isLandscape ? View.GONE : View.VISIBLE);
        bottomNav.setVisibility(isLandscape ? View.GONE : View.VISIBLE);
        landSideDock.setVisibility(isLandscape ? View.VISIBLE : View.GONE);
        topBar.getLayoutParams().height = Theme.dp(this, isLandscape ? 34 : 44);
        topBar.requestLayout();
    }

    private void restoreActiveSession() {
        LocalStore.SavedSession ss = store.loadActiveSession();
        if (ss == null || ss.session == null) return;
        session = ss.session; active = true; settled = false;
        step = ss.step; sub5 = ss.sub5; period = ss.period;
        cash = ss.cash; shares = ss.shares; lockedShares = ss.lockedShares; lockedOnStep = ss.lockedOnStep;
        positionCostBasis = ss.positionCostBasis; costPrice = ss.costPrice;
        totalFee = ss.totalFee; startRefPrice = ss.startRefPrice;
        marginDebt = ss.marginDebt; accruedInterest = ss.accruedInterest;
        totalInterestPaid = ss.totalInterestPaid; liquidated = ss.liquidated;
        initialPosition = ss.initialPosition;
        trades.clear(); trades.addAll(ss.trades);

        if ("off".equals(session.difficulty)) {
            nakedMaOverride = new HashMap<>();
            for (Theme.MaConfig m : T.maList) nakedMaOverride.put(m.id, false);
        } else nakedMaOverride = null;
        chartView.nakedMaOverride = nakedMaOverride;

        Models.PeriodSnap snap = engine.getSnapshot(session, period, step, sub5);
        dailyBars = snap.dailyBars; currentBars = snap.bars; clock = snap.clock;
        chartView.setData(currentBars, session.stock.limitPct, period, mapTrades(currentBars), shares > 0 ? costPrice : null, null);
        chartView.importDrawings(ss.drawings);
        rebuildMainIndChips(); refreshAllUI();
        toast("已恢复进行中关卡（第 " + step + "/" + session.durationBars + " 日）");
    }

    private void persistSession() {
        if (!active || session == null) return;
        LocalStore.SavedSession ss = new LocalStore.SavedSession();
        ss.session = session; ss.step = step; ss.sub5 = sub5; ss.period = period;
        ss.cash = cash; ss.shares = shares; ss.lockedShares = lockedShares; ss.lockedOnStep = lockedOnStep;
        ss.positionCostBasis = positionCostBasis; ss.costPrice = costPrice;
        ss.totalFee = totalFee; ss.startRefPrice = startRefPrice;
        ss.marginDebt = marginDebt; ss.accruedInterest = accruedInterest;
        ss.totalInterestPaid = totalInterestPaid; ss.liquidated = liquidated; ss.settled = settled;
        ss.initialPosition = initialPosition;
        ss.trades.addAll(trades); ss.drawings.addAll(chartView.exportDrawings());
        store.saveActiveSession(ss);
    }

    // ==================== MATH & FACTORIES ====================
    private double currentPrice() { return dailyBars.isEmpty() ? 0 : dailyBars.get(dailyBars.size() - 1).close; }
    private int sellableShares() { return (session != null && "hk".equals(session.market)) ? shares : Math.max(0, shares - (lockedOnStep == step ? lockedShares : 0)); }
    private double currentEquity() { return cash + shares * currentPrice() - (marginDebt + accruedInterest); }
    private double buyingPower() {
        double eq = currentEquity();
        double maxDebt = (session != null && session.leverage > 1) ? Math.max(0, eq * (session.leverage - 1.0)) : 0;
        return Math.max(0, cash + Math.max(0, maxDebt - marginDebt));
    }
    private double getFeeRate(String side) { return (session != null && "hk".equals(session.market)) ? 0.00125 : ("buy".equals(side) ? 0.00026 : 0.00076); }

    private List<Models.TradeMarker> mapTrades(List<Models.Bar> bars) {
        List<Models.TradeMarker> out = new ArrayList<>();
        if (session == null || trades.isEmpty() || bars == null || bars.isEmpty()) return out;
        boolean intra = period.startsWith("min");
        for (Models.TradeRecord t : trades) {
            int dIdx = session.startIdx + t.step, found = -1;
            for (int i = 0; i < bars.size(); i++) {
                Models.Bar b = bars.get(i);
                if (intra) { if (b.dayIdx == dIdx && b.sub5Start <= t.sub5 && t.sub5 <= b.sub5End) { found = i; break; } }
                else { if (b.dayStartIdx <= dIdx && dIdx <= b.dayEndIdx) { found = i; break; } }
            }
            if (found >= 0) out.add(new Models.TradeMarker(found, t.side, t.price));
        }
        return out;
    }

    private TextView makeMonoTv(String text, float sp, int col, boolean bold) {
        TextView tv = new TextView(this);
        tv.setText(text); tv.setTextSize(sp); tv.setTextColor(col);
        tv.setTypeface(Typeface.MONOSPACE, bold ? Typeface.BOLD : Typeface.NORMAL);
        return tv;
    }

    private TextView addQhCell(LinearLayout row, String key, float weight) {
        LinearLayout cell = new LinearLayout(this);
        cell.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, weight));
        cell.setPadding(Theme.dp(this, 3), 0, Theme.dp(this, 3), 0);
        TextView k = makeMonoTv(key, 10f, T.textMuted, false);
        TextView v = makeMonoTv("--", 10.5f, T.textMain, true);
        v.setGravity(Gravity.END); v.setSingleLine(true);
        v.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        cell.addView(k); cell.addView(v); row.addView(cell);
        return v;
    }

    private TextView addStatCell(LinearLayout row, String key, boolean rightGap) {
        LinearLayout cell = new LinearLayout(this);
        cell.setOrientation(LinearLayout.VERTICAL); cell.setGravity(Gravity.CENTER);
        cell.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(this, 2)));
        cell.setPadding(Theme.dp(this, 4), Theme.dp(this, 6), Theme.dp(this, 4), Theme.dp(this, 6));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        if (rightGap) lp.rightMargin = Theme.dp(this, 5); cell.setLayoutParams(lp);
        cell.addView(makeMonoTv(key, 10f, T.textDim, false));
        TextView v = makeMonoTv("0", 13f, T.textMain, true); cell.addView(v); row.addView(cell);
        return v;
    }

    private TextView makeChipBtn(String label) {
        TextView tv = new TextView(this);
        tv.setText(label); tv.setTextSize(11f); tv.setTextColor(T.textDim); tv.setGravity(Gravity.CENTER);
        tv.setBackground(Theme.box(T.bgBtn, T.border, 1, Theme.dpF(this, 2)));
        int p = Theme.dp(this, 8); tv.setPadding(p, 0, p, 0);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, Theme.dp(this, 24));
        lp.rightMargin = Theme.dp(this, 4); tv.setLayoutParams(lp);
        return tv;
    }

    private void styleChip(TextView tv, boolean act) {
        if (tv == null) return;
        tv.setBackground(Theme.box(act ? Color.argb(54, 59, 140, 226) : T.bgBtn, act ? T.thsBlue : T.border, 1, Theme.dpF(this, 2)));
        tv.setTextColor(act ? T.textMain : T.textDim);
        tv.setTypeface(act ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
    }

    private TextView makeDockBtn(String text, int bg, int fg, int stroke, float weight, boolean rightGap) {
        TextView tv = new TextView(this);
        tv.setText(text); tv.setTextColor(fg); tv.setTextSize(12.5f); tv.setTypeface(Typeface.DEFAULT_BOLD); tv.setGravity(Gravity.CENTER);
        tv.setBackground(Theme.box(bg, stroke, stroke != 0 ? 1 : 0, Theme.dpF(this, 2.5f)));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, Theme.dp(this, 38), weight);
        if (rightGap) lp.rightMargin = Theme.dp(this, 6); tv.setLayoutParams(lp);
        return tv;
    }

    private TextView makeLandBtn(String text, int bg, int fg, float weight) {
        TextView tv = new TextView(this);
        tv.setText(text); tv.setTextColor(fg); tv.setTextSize(11.5f); tv.setTypeface(Typeface.DEFAULT_BOLD); tv.setGravity(Gravity.CENTER);
        tv.setBackground(Theme.box(bg, T.border, 1, Theme.dpF(this, 2)));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, weight);
        lp.bottomMargin = Theme.dp(this, 4); tv.setLayoutParams(lp);
        return tv;
    }

    private View divider() {
        View v = new View(this); v.setBackgroundColor(T.border);
        v.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1));
        return v;
    }

    private TextView setupLbl(String text) {
        TextView tv = new TextView(this);
        tv.setText(text); tv.setTextColor(T.textDim); tv.setTextSize(12f); tv.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Theme.dp(this, 10); lp.bottomMargin = Theme.dp(this, 5); tv.setLayoutParams(lp);
        return tv;
    }

    private interface Getter { String get(); }
    private interface Setter { void set(String v); }

    private LinearLayout makeChoiceGrid(int cols, String[] labels, String[] vals, Getter getter, Setter setter) {
        LinearLayout grid = new LinearLayout(this);
        grid.setOrientation(LinearLayout.VERTICAL);
        TextView[] btns = new TextView[labels.length];
        int rows = (labels.length + cols - 1) / cols;
        for (int r = 0; r < rows; r++) {
            LinearLayout row = new LinearLayout(this);
            if (r > 0) {
                LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rp.topMargin = Theme.dp(this, 5); row.setLayoutParams(rp);
            }
            for (int c = 0; c < cols; c++) {
                int idx = r * cols + c;
                if (idx >= labels.length) { View sp = new View(this); sp.setLayoutParams(new LinearLayout.LayoutParams(0, 1, 1f)); row.addView(sp); continue; }
                TextView b = new TextView(this);
                b.setText(labels[idx]); b.setTextSize(labels[idx].contains("\n") ? 11.5f : 12f); b.setGravity(Gravity.CENTER);
                b.setPadding(Theme.dp(this, 5), Theme.dp(this, 7), Theme.dp(this, 5), Theme.dp(this, 7));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (c < cols - 1) lp.rightMargin = Theme.dp(this, 5); b.setLayoutParams(lp);
                btns[idx] = b; row.addView(b);
            }
            grid.addView(row);
        }
        Runnable refresh = () -> {
            String cur = getter.get();
            for (int i = 0; i < vals.length; i++) {
                boolean act = vals[i].equals(cur);
                btns[i].setBackground(Theme.box(act ? Color.argb(38, 223, 60, 60) : T.bgBtn, act ? T.thsRed : T.border, 1, Theme.dpF(this, 2.5f)));
                btns[i].setTextColor(act ? T.textMain : T.textDim);
                btns[i].setTypeface(act ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            }
        };
        for (int i = 0; i < vals.length; i++) {
            final String v = vals[i];
            btns[i].setOnClickListener(view -> { setter.set(v); refresh.run(); });
        }
        setupRefreshes.add(refresh);
        return grid;
    }

    private void appendColored(SpannableStringBuilder sb, String txt, int col) {
        int s = sb.length(); sb.append(txt);
        sb.setSpan(new ForegroundColorSpan(col), s, sb.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
    }

    private void setBtnEnabled(View v, boolean en) { if (v != null) { v.setEnabled(en); v.setAlpha(en ? 1f : 0.4f); } }
    private void toast(String msg) { Toast.makeText(this, msg, Toast.LENGTH_SHORT).show(); }
    private void haptic(boolean med) { if (rootShell != null) rootShell.performHapticFeedback(med ? HapticFeedbackConstants.LONG_PRESS : HapticFeedbackConstants.CLOCK_TICK, HapticFeedbackConstants.FLAG_IGNORE_GLOBAL_SETTING); }

    private void applySystemBarTheme() {
        Window w = getWindow();
        w.setStatusBarColor(T.bgTopbar); w.setNavigationBarColor(T.bgTopbar);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController ctrl = w.getInsetsController();
            if (ctrl != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ctrl.setSystemBarsAppearance(T.dark ? 0 : mask, mask);
            }
        } else {
            View decor = w.getDecorView(); int f = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(T.dark ? (f & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR) : (f | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR));
        }
    }

    private void applyImmersiveMode(boolean immersive) {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController ctrl = w.getInsetsController();
            if (ctrl != null) {
                if (immersive) { ctrl.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars()); ctrl.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE); }
                else ctrl.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
            }
        } else {
            View decor = w.getDecorView();
            if (immersive) decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
            else { decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE); applySystemBarTheme(); }
        }
    }

    @Override
    public void onBackPressed() {
        if (isLandscape) { toggleLandscape(false); return; }
        if (drawDrawer.getVisibility() == View.VISIBLE || indDrawer.getVisibility() == View.VISIBLE) {
            drawDrawer.setVisibility(View.GONE); indDrawer.setVisibility(View.GONE);
            styleChip(btnToggleDraw, false); styleChip(btnToggleInd, false); return;
        }
        if (!"trade".equals(activeTab)) { switchTab("trade"); return; }
        long now = System.currentTimeMillis();
        if (now - lastBackMs < 1800) finish();
        else { lastBackMs = now; toast("再按一次退出天才证明器"); }
    }
}
