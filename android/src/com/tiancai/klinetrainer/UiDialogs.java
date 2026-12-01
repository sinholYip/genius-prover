package com.tiancai.klinetrainer;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public final class UiDialogs {

    public interface OrderHost {
        double getCurrentPrice();
        double getBuyingPower();
        double getCash();
        double getDebtTotal();
        double getLeverage();
        int getSellableShares();
        int getLockedShares();
        String getMarket();
        double getFeeRate(String side);
        boolean submitOrder(String side, boolean isLimit, double limitPrice, int exactShares);
    }

    public interface ReviewHost {
        Models.RevealData revealStock();
        void onOpenArchive();
        void onGotoSetup();
        void onNextRound();
    }

    public interface SettingsHost {
        void onPrefsChanged();
    }

    private static Dialog createBottomSheet(Context ctx, Theme T, View content, boolean tall) {
        Dialog dlg = new Dialog(ctx);
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE);

        LinearLayout wrap = new LinearLayout(ctx);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setBackground(Theme.sheetBg(T.bgPanel, T.borderStrong, Theme.dpF(ctx, 10)));
        int p = Theme.dp(ctx, 12);
        wrap.setPadding(p, Theme.dp(ctx, 8), p, Theme.dp(ctx, 14));

        View handle = new View(ctx);
        LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(Theme.dp(ctx, 36), Theme.dp(ctx, 4));
        hp.gravity = Gravity.CENTER_HORIZONTAL;
        hp.bottomMargin = Theme.dp(ctx, 8);
        handle.setLayoutParams(hp);
        handle.setBackground(Theme.box(T.borderStrong, 0, 0, Theme.dpF(ctx, 2)));
        wrap.addView(handle);
        wrap.addView(content);

        dlg.setContentView(wrap);
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            w.setGravity(Gravity.BOTTOM);
            int maxH = tall ? (int) (ctx.getResources().getDisplayMetrics().heightPixels * 0.90f)
                    : ViewGroup.LayoutParams.WRAP_CONTENT;
            w.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, maxH);
            w.setDimAmount(0.62f);
        }
        return dlg;
    }

    private static TextView makeBtn(Context ctx, String text, int bg, int fg, int stroke, int heightDp) {
        TextView tv = new TextView(ctx);
        tv.setText(text); tv.setTextColor(fg); tv.setTextSize(12.5f); tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setGravity(Gravity.CENTER);
        tv.setBackground(Theme.box(bg, stroke, stroke != 0 ? 1 : 0, Theme.dpF(ctx, 2.5f)));
        tv.setLayoutParams(new LinearLayout.LayoutParams(0, Theme.dp(ctx, heightDp), 1f));
        return tv;
    }

    // ==================== 1. 三模式委托下单底部抽屉（按比例/按手数/按金额） ====================
    public static void showOrderSheet(Context ctx, Theme T, String initSide, OrderHost host) {
        final String[] side = {initSide};
        final boolean[] isLimit = {false};
        final String[] qtyMode = {"ratio"}; // ratio | lots | amount
        final double[] ratio = {0.5};
        final int[] computedShares = {0};

        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);

        // Header: Buy / Sell + Close
        LinearLayout head = new LinearLayout(ctx);
        head.setGravity(Gravity.CENTER_VERTICAL);
        TextView tabBuy = makeBtn(ctx, "买入", T.thsBuy, Color.WHITE, 0, 36);
        TextView tabSell = makeBtn(ctx, "卖出", T.bgBtn, T.textDim, T.border, 36);
        ((LinearLayout.LayoutParams) tabBuy.getLayoutParams()).rightMargin = Theme.dp(ctx, 6);
        TextView btnClose = new TextView(ctx);
        btnClose.setText("✕"); btnClose.setTextColor(T.textDim); btnClose.setTextSize(16f); btnClose.setGravity(Gravity.CENTER);
        btnClose.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 34), Theme.dp(ctx, 36)));
        head.addView(tabBuy); head.addView(tabSell); head.addView(btnClose);
        root.addView(head);

        // Price + Available bar
        LinearLayout meta = new LinearLayout(ctx);
        meta.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(ctx, 2)));
        int mp = Theme.dp(ctx, 8);
        meta.setPadding(mp, Theme.dp(ctx, 6), mp, Theme.dp(ctx, 6));
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mlp.topMargin = Theme.dp(ctx, 8);
        meta.setLayoutParams(mlp);
        TextView tvPrice = new TextView(ctx);
        tvPrice.setTextColor(T.textMain); tvPrice.setTextSize(12f); tvPrice.setTypeface(Typeface.MONOSPACE);
        tvPrice.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView tvAvail = new TextView(ctx);
        tvAvail.setTextColor(T.textDim); tvAvail.setTextSize(12f); tvAvail.setTypeface(Typeface.MONOSPACE);
        meta.addView(tvPrice); meta.addView(tvAvail);
        root.addView(meta);

        // Market / Limit toggle
        LinearLayout typeRow = new LinearLayout(ctx);
        typeRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams trp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        trp.topMargin = Theme.dp(ctx, 8);
        typeRow.setLayoutParams(trp);
        TextView lblType = new TextView(ctx);
        lblType.setText("委托方式"); lblType.setTextColor(T.textDim); lblType.setTextSize(12f);
        lblType.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView btnMkt = makeBtn(ctx, "市价委托", T.bgBtnActive, T.textMain, T.thsRed, 31);
        TextView btnLim = makeBtn(ctx, "限价委托", T.bgBtn, T.textDim, T.border, 31);
        ((LinearLayout.LayoutParams) btnMkt.getLayoutParams()).rightMargin = Theme.dp(ctx, 5);
        typeRow.addView(lblType); typeRow.addView(btnMkt); typeRow.addView(btnLim);
        root.addView(typeRow);

        // Limit price stepper
        LinearLayout stepRow = new LinearLayout(ctx);
        stepRow.setVisibility(View.GONE);
        LinearLayout.LayoutParams srp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        srp.topMargin = Theme.dp(ctx, 7);
        stepRow.setLayoutParams(srp);
        TextView btnDec = makeBtn(ctx, "－", T.bgBtn, T.textMain, T.borderStrong, 35);
        btnDec.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 42), Theme.dp(ctx, 35)));
        EditText etPrice = new EditText(ctx);
        etPrice.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        etPrice.setTextColor(T.textMain); etPrice.setTextSize(14f); etPrice.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        etPrice.setGravity(Gravity.CENTER);
        etPrice.setBackground(Theme.box(T.bgInput, T.borderStrong, 1, Theme.dpF(ctx, 2)));
        etPrice.setText(Models.fmtPrice(host.getCurrentPrice()));
        LinearLayout.LayoutParams epp = new LinearLayout.LayoutParams(0, Theme.dp(ctx, 35), 1f);
        epp.leftMargin = Theme.dp(ctx, 6); epp.rightMargin = Theme.dp(ctx, 6);
        etPrice.setLayoutParams(epp);
        TextView btnInc = makeBtn(ctx, "＋", T.bgBtn, T.textMain, T.borderStrong, 35);
        btnInc.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 42), Theme.dp(ctx, 35)));
        stepRow.addView(btnDec); stepRow.addView(etPrice); stepRow.addView(btnInc);
        root.addView(stepRow);

        // Qty mode selector row: 按比例 / 按手数 / 按金额 + 可买/可卖手数
        LinearLayout qHead = new LinearLayout(ctx);
        qHead.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams qhp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        qhp.topMargin = Theme.dp(ctx, 9);
        qHead.setLayoutParams(qhp);
        TextView qmRatio = makeBtn(ctx, "按比例", T.bgBtnActive, T.textMain, T.thsBlue, 29);
        TextView qmLots = makeBtn(ctx, "按手数", T.bgBtn, T.textDim, T.border, 29);
        TextView qmAmt = makeBtn(ctx, "按金额", T.bgBtn, T.textDim, T.border, 29);
        ((LinearLayout.LayoutParams) qmRatio.getLayoutParams()).rightMargin = Theme.dp(ctx, 4);
        ((LinearLayout.LayoutParams) qmLots.getLayoutParams()).rightMargin = Theme.dp(ctx, 4);
        TextView tvMaxHint = new TextView(ctx);
        tvMaxHint.setTextColor(T.thsGold); tvMaxHint.setTextSize(11f); tvMaxHint.setTypeface(Typeface.MONOSPACE);
        tvMaxHint.setPadding(Theme.dp(ctx, 8), 0, 0, 0);
        qHead.addView(qmRatio); qHead.addView(qmLots); qHead.addView(qmAmt); qHead.addView(tvMaxHint);
        root.addView(qHead);

        // Panel 1: Ratio
        LinearLayout panelRatio = new LinearLayout(ctx);
        LinearLayout.LayoutParams prp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        prp.topMargin = Theme.dp(ctx, 7);
        panelRatio.setLayoutParams(prp);
        String[] rLabels = {"1/5", "1/4", "1/3", "1/2", "全仓"};
        double[] rVals = {0.2, 0.25, 0.333333, 0.5, 1.0};
        TextView[] rBtns = new TextView[5];
        for (int i = 0; i < 5; i++) {
            TextView b = makeBtn(ctx, rLabels[i], T.bgBtn, T.textDim, T.border, 34);
            if (i < 4) ((LinearLayout.LayoutParams) b.getLayoutParams()).rightMargin = Theme.dp(ctx, 5);
            rBtns[i] = b; panelRatio.addView(b);
        }
        root.addView(panelRatio);

        // Panel 2: Lots (1手=100股)
        LinearLayout panelLots = new LinearLayout(ctx);
        panelLots.setOrientation(LinearLayout.VERTICAL);
        panelLots.setVisibility(View.GONE);
        panelLots.setLayoutParams(prp);
        LinearLayout lInpRow = new LinearLayout(ctx);
        lInpRow.setGravity(Gravity.CENTER_VERTICAL);
        EditText etLots = new EditText(ctx);
        etLots.setInputType(InputType.TYPE_CLASS_NUMBER);
        etLots.setTextColor(T.textMain); etLots.setTextSize(13.5f); etLots.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        etLots.setBackground(Theme.box(T.bgInput, T.borderStrong, 1, Theme.dpF(ctx, 2)));
        etLots.setPadding(Theme.dp(ctx, 9), 0, Theme.dp(ctx, 9), 0);
        etLots.setText("10");
        etLots.setLayoutParams(new LinearLayout.LayoutParams(0, Theme.dp(ctx, 34), 1f));
        TextView lUnit = new TextView(ctx);
        lUnit.setText(" 手 (×100股)"); lUnit.setTextColor(T.textDim); lUnit.setTextSize(11.5f);
        lInpRow.addView(etLots); lInpRow.addView(lUnit);
        panelLots.addView(lInpRow);

        LinearLayout lQuick = new LinearLayout(ctx);
        LinearLayout.LayoutParams lqp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lqp.topMargin = Theme.dp(ctx, 6);
        lQuick.setLayoutParams(lqp);
        String[] lqLbls = {"1手", "5手", "10手", "50手", "最大"};
        int[] lqVals = {1, 5, 10, 50, -1};
        TextView[] lqBtns = new TextView[5];
        for (int i = 0; i < 5; i++) {
            TextView b = makeBtn(ctx, lqLbls[i], T.bgBtn, T.textDim, T.border, 30);
            if (i < 4) ((LinearLayout.LayoutParams) b.getLayoutParams()).rightMargin = Theme.dp(ctx, 4);
            lqBtns[i] = b; lQuick.addView(b);
        }
        panelLots.addView(lQuick);
        root.addView(panelLots);

        // Panel 3: Amount (元)
        LinearLayout panelAmt = new LinearLayout(ctx);
        panelAmt.setOrientation(LinearLayout.VERTICAL);
        panelAmt.setVisibility(View.GONE);
        panelAmt.setLayoutParams(prp);
        LinearLayout aInpRow = new LinearLayout(ctx);
        aInpRow.setGravity(Gravity.CENTER_VERTICAL);
        EditText etAmt = new EditText(ctx);
        etAmt.setInputType(InputType.TYPE_CLASS_NUMBER);
        etAmt.setTextColor(T.textMain); etAmt.setTextSize(13.5f); etAmt.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        etAmt.setBackground(Theme.box(T.bgInput, T.borderStrong, 1, Theme.dpF(ctx, 2)));
        etAmt.setPadding(Theme.dp(ctx, 9), 0, Theme.dp(ctx, 9), 0);
        etAmt.setText("100000");
        etAmt.setLayoutParams(new LinearLayout.LayoutParams(0, Theme.dp(ctx, 34), 1f));
        TextView aUnit = new TextView(ctx);
        aUnit.setText(" 元"); aUnit.setTextColor(T.textDim); aUnit.setTextSize(11.5f);
        aInpRow.addView(etAmt); aInpRow.addView(aUnit);
        panelAmt.addView(aInpRow);

        LinearLayout aQuick = new LinearLayout(ctx);
        aQuick.setLayoutParams(lqp);
        String[] aqLbls = {"1万", "5万", "10万", "20万", "全部"};
        int[] aqVals = {10000, 50000, 100000, 200000, -1};
        TextView[] aqBtns = new TextView[5];
        for (int i = 0; i < 5; i++) {
            TextView b = makeBtn(ctx, aqLbls[i], T.bgBtn, T.textDim, T.border, 30);
            if (i < 4) ((LinearLayout.LayoutParams) b.getLayoutParams()).rightMargin = Theme.dp(ctx, 4);
            aqBtns[i] = b; aQuick.addView(b);
        }
        panelAmt.addView(aQuick);
        root.addView(panelAmt);

        // Estimate & T+1 box
        TextView tvEst = new TextView(ctx);
        tvEst.setTextColor(T.textDim); tvEst.setTextSize(11.5f); tvEst.setTypeface(Typeface.MONOSPACE);
        tvEst.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(ctx, 2)));
        tvEst.setPadding(mp, Theme.dp(ctx, 7), mp, Theme.dp(ctx, 7));
        LinearLayout.LayoutParams estP = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        estP.topMargin = Theme.dp(ctx, 8);
        tvEst.setLayoutParams(estP);
        root.addView(tvEst);

        TextView tvT1 = new TextView(ctx);
        tvT1.setTextColor(T.thsGold); tvT1.setTextSize(11.5f);
        tvT1.setBackground(Theme.box(Color.argb(30, 217, 167, 38), T.thsGold, 1, Theme.dpF(ctx, 2)));
        tvT1.setPadding(mp, Theme.dp(ctx, 6), mp, Theme.dp(ctx, 6));
        LinearLayout.LayoutParams t1p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        t1p.topMargin = Theme.dp(ctx, 6);
        tvT1.setLayoutParams(t1p); tvT1.setVisibility(View.GONE);
        root.addView(tvT1);

        TextView btnSubmit = new TextView(ctx);
        btnSubmit.setTextColor(Color.WHITE); btnSubmit.setTextSize(14.5f); btnSubmit.setTypeface(Typeface.DEFAULT_BOLD);
        btnSubmit.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams sbp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(ctx, 42));
        sbp.topMargin = Theme.dp(ctx, 10);
        btnSubmit.setLayoutParams(sbp);
        root.addView(btnSubmit);

        Dialog dlg = createBottomSheet(ctx, T, root, false);
        final int[] curMaxLots = {0};
        final double[] curMaxAmt = {0};

        Runnable refresh = () -> {
            boolean isBuy = "buy".equals(side[0]);
            tabBuy.setBackground(Theme.box(isBuy ? T.thsBuy : T.bgBtn, isBuy ? 0 : T.border, isBuy ? 0 : 1, Theme.dpF(ctx, 2.5f)));
            tabBuy.setTextColor(isBuy ? Color.WHITE : T.textDim);
            tabSell.setBackground(Theme.box(!isBuy ? T.thsSell : T.bgBtn, !isBuy ? 0 : T.border, !isBuy ? 0 : 1, Theme.dpF(ctx, 2.5f)));
            tabSell.setTextColor(!isBuy ? Color.WHITE : T.textDim);

            btnMkt.setBackground(Theme.box(!isLimit[0] ? T.bgBtnActive : T.bgBtn, !isLimit[0] ? T.thsRed : T.border, 1, Theme.dpF(ctx, 2.5f)));
            btnMkt.setTextColor(!isLimit[0] ? T.textMain : T.textDim);
            btnLim.setBackground(Theme.box(isLimit[0] ? T.bgBtnActive : T.bgBtn, isLimit[0] ? T.thsRed : T.border, 1, Theme.dpF(ctx, 2.5f)));
            btnLim.setTextColor(isLimit[0] ? T.textMain : T.textDim);
            stepRow.setVisibility(isLimit[0] ? View.VISIBLE : View.GONE);

            styleModeBtn(ctx, T, qmRatio, "ratio".equals(qtyMode[0]));
            styleModeBtn(ctx, T, qmLots, "lots".equals(qtyMode[0]));
            styleModeBtn(ctx, T, qmAmt, "amount".equals(qtyMode[0]));
            panelRatio.setVisibility("ratio".equals(qtyMode[0]) ? View.VISIBLE : View.GONE);
            panelLots.setVisibility("lots".equals(qtyMode[0]) ? View.VISIBLE : View.GONE);
            panelAmt.setVisibility("amount".equals(qtyMode[0]) ? View.VISIBLE : View.GONE);

            for (int i = 0; i < 5; i++) {
                boolean act = Math.abs(rVals[i] - ratio[0]) < 0.01;
                rBtns[i].setBackground(Theme.box(act ? Color.argb(52, 59, 140, 226) : T.bgBtn, act ? T.thsBlue : T.border, 1, Theme.dpF(ctx, 2.5f)));
                rBtns[i].setTextColor(act ? T.textMain : T.textDim);
            }

            double mktP = host.getCurrentPrice();
            double execP = mktP;
            if (isLimit[0]) {
                try { double v = Double.parseDouble(etPrice.getText().toString().trim()); if (v > 0) execP = v; } catch (Exception ignored) {}
            }
            double feeRate = host.getFeeRate(side[0]);
            double unitBuy = execP * (1.0 + feeRate);
            tvPrice.setText("现价 " + Models.fmtPrice(mktP));
            tvAvail.setText(isBuy ? ("可用 " + Models.fmtMoney(host.getLeverage() > 1 ? host.getBuyingPower() : host.getCash())) : ("可卖 " + host.getSellableShares() + " 股"));

            int sh = 0; double borrow = 0, repay = 0; boolean exceeded = false;
            if (execP > 0) {
                if (isBuy) {
                    int maxSh = Math.max(0, (int) Math.floor(host.getBuyingPower() / unitBuy / 100.0) * 100);
                    curMaxLots[0] = maxSh / 100;
                    curMaxAmt[0] = host.getBuyingPower();
                    if ("lots".equals(qtyMode[0])) {
                        int rl = 0; try { rl = Integer.parseInt(etLots.getText().toString().trim()); } catch (Exception ignored) {}
                        if (rl > 0) { exceeded = rl > curMaxLots[0]; sh = Math.min(rl, curMaxLots[0]) * 100; }
                    } else if ("amount".equals(qtyMode[0])) {
                        double ra = 0; try { ra = Double.parseDouble(etAmt.getText().toString().trim()); } catch (Exception ignored) {}
                        if (ra > 0) { exceeded = ra > curMaxAmt[0] + 0.01; sh = Math.max(0, (int) Math.floor(Math.min(ra, curMaxAmt[0]) / unitBuy / 100.0) * 100); }
                    } else {
                        sh = Math.max(0, (int) Math.floor((host.getBuyingPower() * ratio[0]) / unitBuy / 100.0) * 100);
                    }
                    borrow = Math.max(0, sh * unitBuy - host.getCash());
                } else {
                    int sellable = host.getSellableShares();
                    curMaxLots[0] = sellable / 100;
                    curMaxAmt[0] = sellable * execP;
                    if ("lots".equals(qtyMode[0])) {
                        int rl = 0; try { rl = Integer.parseInt(etLots.getText().toString().trim()); } catch (Exception ignored) {}
                        if (rl > 0) { exceeded = rl > curMaxLots[0]; sh = (rl >= curMaxLots[0] && sellable > curMaxLots[0] * 100) ? sellable : Math.min(rl, curMaxLots[0]) * 100; }
                    } else if ("amount".equals(qtyMode[0])) {
                        double ra = 0; try { ra = Double.parseDouble(etAmt.getText().toString().trim()); } catch (Exception ignored) {}
                        if (ra > 0) { exceeded = ra > curMaxAmt[0] + 0.01; sh = ra >= curMaxAmt[0] - 0.01 ? sellable : Math.min(sellable, (int) Math.floor(ra / execP / 100.0) * 100); }
                    } else {
                        if (ratio[0] >= 0.999) sh = sellable;
                        else { sh = (int) Math.floor((sellable * ratio[0]) / 100.0) * 100; if (sh == 0 && sellable >= 100) sh = 100; }
                    }
                    repay = Math.min(sh * execP * (1.0 - feeRate), host.getDebtTotal());
                }
            }
            computedShares[0] = sh;
            tvMaxHint.setText((isBuy ? "可买 " : "可卖 ") + curMaxLots[0] + " 手");

            double amt = sh * execP, fee = amt * feeRate;
            String extra = isBuy && borrow > 0.01 ? ("（融资 " + Models.fmtMoney(borrow) + "）")
                    : (!isBuy && repay > 0.01 ? ("（还融 " + Models.fmtMoney(repay) + "）") : "");
            String cap = exceeded ? "（已按上限折算）" : "";
            tvEst.setText("预计 " + (sh / 100) + " 手（" + sh + " 股）· 金额 " + Models.fmtMoney(amt) + extra + " · 手续费 " + Models.fmtMoney(fee) + cap);

            if (!isBuy && "a".equals(host.getMarket()) && host.getLockedShares() > 0) {
                tvT1.setVisibility(View.VISIBLE);
                tvT1.setText("A股 T+1：当日买入锁定 " + host.getLockedShares() + " 股，下一交易日自动解锁");
            } else tvT1.setVisibility(View.GONE);

            btnSubmit.setText(isBuy ? "确认买入" : "确认卖出");
            btnSubmit.setBackground(Theme.box(isBuy ? T.thsBuy : T.thsSell, 0, 0, Theme.dpF(ctx, 3)));
        };

        TextWatcher watcher = new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) { refresh.run(); }
            @Override public void afterTextChanged(Editable s) {}
        };
        etPrice.addTextChangedListener(watcher);
        etLots.addTextChangedListener(watcher);
        etAmt.addTextChangedListener(watcher);

        btnClose.setOnClickListener(v -> dlg.dismiss());
        tabBuy.setOnClickListener(v -> { side[0] = "buy"; refresh.run(); });
        tabSell.setOnClickListener(v -> { side[0] = "sell"; refresh.run(); });
        btnMkt.setOnClickListener(v -> { isLimit[0] = false; refresh.run(); });
        btnLim.setOnClickListener(v -> { isLimit[0] = true; refresh.run(); });
        qmRatio.setOnClickListener(v -> { qtyMode[0] = "ratio"; refresh.run(); });
        qmLots.setOnClickListener(v -> { qtyMode[0] = "lots"; refresh.run(); });
        qmAmt.setOnClickListener(v -> { qtyMode[0] = "amount"; refresh.run(); });
        btnDec.setOnClickListener(v -> {
            double cur = host.getCurrentPrice(); try { cur = Double.parseDouble(etPrice.getText().toString().trim()); } catch (Exception ignored) {}
            etPrice.setText(Models.fmtPrice(Math.max(0.01, cur - (cur >= 10 ? 0.05 : 0.01))));
        });
        btnInc.setOnClickListener(v -> {
            double cur = host.getCurrentPrice(); try { cur = Double.parseDouble(etPrice.getText().toString().trim()); } catch (Exception ignored) {}
            etPrice.setText(Models.fmtPrice(cur + (cur >= 10 ? 0.05 : 0.01)));
        });
        for (int i = 0; i < 5; i++) {
            final double rv = rVals[i];
            rBtns[i].setOnClickListener(v -> { ratio[0] = rv; refresh.run(); });
            final int lv = lqVals[i];
            lqBtns[i].setOnClickListener(v -> etLots.setText(String.valueOf(lv < 0 ? Math.max(1, curMaxLots[0]) : lv)));
            final int av = aqVals[i];
            aqBtns[i].setOnClickListener(v -> etAmt.setText(String.valueOf(av < 0 ? Math.round(curMaxAmt[0]) : av)));
        }
        btnSubmit.setOnClickListener(v -> {
            double limP = host.getCurrentPrice();
            if (isLimit[0]) {
                try { limP = Double.parseDouble(etPrice.getText().toString().trim()); } catch (Exception e) { limP = -1; }
            }
            if (host.submitOrder(side[0], isLimit[0], limP, computedShares[0])) dlg.dismiss();
        });
        refresh.run();
        dlg.show();
    }

    private static void styleModeBtn(Context ctx, Theme T, TextView b, boolean act) {
        b.setBackground(Theme.box(act ? Color.argb(52, 59, 140, 226) : T.bgBtn, act ? T.thsBlue : T.border, 1, Theme.dpF(ctx, 2)));
        b.setTextColor(act ? T.textMain : T.textDim);
    }

    // ==================== 2. 账户资金与操作记录抽屉 ====================
    public static void showAccountSheet(Context ctx, Theme T, String ruleTag,
                                        String lblTotal, String valTotal, String lblCash, String valCash,
                                        String valMv, String lblPnl, String valPnl, int pnlColor,
                                        String posText, String marginText, int marginColor,
                                        List<Models.TradeRecord> trades) {
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);

        LinearLayout head = new LinearLayout(ctx);
        head.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(ctx);
        title.setText("账户资金与操作记录"); title.setTextColor(T.textMain); title.setTextSize(14f); title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView tag = new TextView(ctx);
        tag.setText(ruleTag); tag.setTextColor(T.textDim); tag.setTextSize(10f);
        tag.setPadding(Theme.dp(ctx, 6), Theme.dp(ctx, 2), Theme.dp(ctx, 6), Theme.dp(ctx, 2));
        tag.setBackground(Theme.box(T.bgBtn, T.borderStrong, 1, Theme.dpF(ctx, 2)));
        TextView close = new TextView(ctx);
        close.setText("✕"); close.setTextColor(T.textDim); close.setTextSize(16f); close.setGravity(Gravity.CENTER);
        close.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 32), Theme.dp(ctx, 32)));
        head.addView(title); head.addView(tag); head.addView(close);
        root.addView(head);

        root.addView(makeMetricRow(ctx, T, lblTotal, valTotal, T.textMain, lblCash, valCash, T.textMain));
        root.addView(makeMetricRow(ctx, T, "持仓市值", valMv, T.textMain, lblPnl, valPnl, pnlColor));
        root.addView(makeBoxText(ctx, T, posText, T.textMain, T.border));
        if (marginText != null && !marginText.isEmpty()) root.addView(makeBoxText(ctx, T, marginText, marginColor, marginColor));

        int trCount = trades != null ? trades.size() : 0;
        root.addView(makeSectionLabel(ctx, T, "本关操作记录（共 " + trCount + " 笔）"));

        ScrollView sv = new ScrollView(ctx);
        sv.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(ctx, 170)));
        LinearLayout list = new LinearLayout(ctx);
        list.setOrientation(LinearLayout.VERTICAL);
        if (trCount == 0) {
            TextView empty = new TextView(ctx);
            empty.setText("暂无成交记录，买入或卖出后将实时显示"); empty.setTextColor(T.textMuted); empty.setTextSize(12f);
            list.addView(empty);
        } else {
            for (int i = trades.size() - 1; i >= Math.max(0, trades.size() - 40); i--) {
                Models.TradeRecord tr = trades.get(i);
                LinearLayout row = new LinearLayout(ctx);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(ctx, 2)));
                int rp = Theme.dp(ctx, 7);
                row.setPadding(rp, Theme.dp(ctx, 5), rp, Theme.dp(ctx, 5));
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.bottomMargin = Theme.dp(ctx, 4);
                row.setLayoutParams(rlp);

                boolean isBuy = "buy".equals(tr.side);
                TextView badge = new TextView(ctx);
                badge.setText(tr.forced ? "强平" : isBuy ? "买" : "卖");
                badge.setTextColor(Color.WHITE); badge.setTextSize(10.5f); badge.setTypeface(Typeface.DEFAULT_BOLD);
                badge.setGravity(Gravity.CENTER);
                badge.setBackground(Theme.box(tr.forced ? T.thsGoldBtn : isBuy ? T.thsBuy : T.thsSell, 0, 0, Theme.dpF(ctx, 2)));
                LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(Theme.dp(ctx, 26), Theme.dp(ctx, 22));
                bp.rightMargin = Theme.dp(ctx, 7);
                badge.setLayoutParams(bp);

                LinearLayout mid = new LinearLayout(ctx);
                mid.setOrientation(LinearLayout.VERTICAL);
                mid.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                TextView m1 = new TextView(ctx);
                m1.setText(Models.fmtPrice(tr.price) + " × " + Math.round(tr.shares / 100.0) + "手");
                m1.setTextColor(T.textMain); m1.setTextSize(12f); m1.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
                TextView m2 = new TextView(ctx);
                String costMeta = tr.sharesAfter <= 0 ? "已清仓" : ("摊薄成本 " + Models.fmtPrice(tr.costAfter));
                m2.setText("第" + tr.step + "日 · " + costMeta);
                m2.setTextColor(T.textDim); m2.setTextSize(10.5f); m2.setTypeface(Typeface.MONOSPACE);
                mid.addView(m1); mid.addView(m2);

                TextView right = new TextView(ctx);
                right.setText(Models.fmtMoney(tr.amount) + "\n" + tr.shares + "股");
                right.setTextColor(T.textDim); right.setTextSize(10.5f); right.setTypeface(Typeface.MONOSPACE);
                right.setGravity(Gravity.END);

                row.addView(badge); row.addView(mid); row.addView(right);
                list.addView(row);
            }
        }
        sv.addView(list);
        root.addView(sv);

        Dialog dlg = createBottomSheet(ctx, T, root, false);
        close.setOnClickListener(v -> dlg.dismiss());
        dlg.show();
    }

    // ==================== 3. 结算复盘报告抽屉（含交割单归档入口） ====================
    public static void showReviewSheet(Context ctx, Theme T, Models.LevelSession s,
                                       double finalTotal, double pnl, double retPct, double holdRetPct,
                                       double totalFee, double totalInterest, int remShares, boolean liquidated,
                                       Models.ReviewData rd, List<Models.TradeRecord> trades,
                                       Models.RevealData alreadyRevealed, ReviewHost host) {
        LinearLayout outer = new LinearLayout(ctx);
        outer.setOrientation(LinearLayout.VERTICAL);

        LinearLayout head = new LinearLayout(ctx);
        head.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(ctx);
        title.setText("本关结束 · 复盘报告"); title.setTextColor(T.textMain); title.setTextSize(14.5f); title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView close = new TextView(ctx);
        close.setText("✕"); close.setTextColor(T.textDim); close.setTextSize(16f); close.setGravity(Gravity.CENTER);
        close.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 32), Theme.dp(ctx, 32)));
        head.addView(title); head.addView(close);
        outer.addView(head);

        ScrollView sv = new ScrollView(ctx);
        sv.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        LinearLayout body = new LinearLayout(ctx);
        body.setOrientation(LinearLayout.VERTICAL);

        int pnlCol = pnl > 0.005 ? T.upColor : pnl < -0.005 ? T.downColor : T.flatColor;
        String sign = pnl > 0 ? "+" : "";
        body.addView(makeMetricRow(ctx, T, "起始资金", Models.fmtMoney(s.initialCash), T.textMain,
                s.leverage > 1 ? "最终自有净资产" : "最终总资产", Models.fmtMoney(finalTotal), T.textMain));
        body.addView(makeMetricRow(ctx, T, "剩余持仓", remShares + " 股", T.textMain, "累计手续费", Models.fmtMoney(totalFee), T.textMain));
        if (s.leverage > 1) {
            body.addView(makeMetricRow(ctx, T, "两融杠杆", s.leverage + "x" + (liquidated ? "（已强平）" : ""), T.thsGold,
                    "累计融资利息", Models.fmtMoney(totalInterest), T.textMain));
        }
        body.addView(makeBoxText(ctx, T, "本关盈亏：" + sign + Models.fmtMoney(pnl) + "（" + sign + String.format(Locale.US, "%.2f%%", retPct) + "）", pnlCol, T.borderStrong));
        body.addView(makeBoxText(ctx, T, "本段行情形态：" + rd.shape, T.thsGold, T.thsGold));

        boolean beat = retPct >= holdRetPct;
        body.addView(makeBoxText(ctx, T, String.format(Locale.US,
                "你的操作收益：%s%.2f%%\n起点买入持有不动：%s%.2f%%\n%s",
                retPct >= 0 ? "+" : "", retPct, holdRetPct >= 0 ? "+" : "", holdRetPct,
                beat ? "✅ 跑赢「躺平持有」基准" : "⚠️ 跑输「躺平持有」，可复盘仓位与卖点节奏"),
                beat ? T.downColor : T.thsGold, T.border));

        body.addView(makeSectionLabel(ctx, T, "完整走势复盘（虚线后为未来行情）"));
        MiniChartViews.ReviewChartView rvChart = new MiniChartViews.ReviewChartView(ctx, T);
        rvChart.setBackground(Theme.box(T.bgCanvas, T.border, 1, 0));
        rvChart.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(ctx, 132)));
        rvChart.setReview(rd, trades);
        body.addView(rvChart);

        body.addView(makeSectionLabel(ctx, T, "交易执行与均线趋势复盘"));
        List<Models.TradeRecord> buys = new ArrayList<>();
        for (Models.TradeRecord tr : trades) if ("buy".equals(tr.side)) buys.add(tr);
        int okBuys = 0, violBuys = 0;
        if (buys.isEmpty()) {
            body.addView(makeBoxText(ctx, T, "sellwave".equals(s.mode) ? "主升浪开局满仓，本关未新增买入。" : "本关全程空仓观望。", T.textDim, T.border));
        } else {
            StringBuilder sb = new StringBuilder();
            for (Models.TradeRecord b : buys) {
                boolean ok = b.distMa20Pct >= -1.5;
                if (ok) okBuys++; else violBuys++;
                sb.append(String.format(Locale.US, "买入 %s · MA20%s %s%.1f%% · %s\n",
                        Models.fmtPrice(b.price), b.distMa20Pct >= 0 ? "上方" : "下方",
                        b.distMa20Pct >= 0 ? "+" : "", b.distMa20Pct, ok ? "顺势右侧" : "逆势左侧"));
            }
            sb.append("共 ").append(buys.size()).append(" 笔买入，").append(okBuys).append(" 笔顺势右侧入场");
            body.addView(makeBoxText(ctx, T, sb.toString().trim(), T.textMain, T.border));
        }

        body.addView(makeSectionLabel(ctx, T, "技术复盘点评"));
        StringBuilder cm = new StringBuilder();
        if (liquidated) cm.append("• 🚨 维持担保比例跌破 115% 触发强平，高杠杆务必前置止损。\n");
        if (retPct > 5) cm.append(String.format(Locale.US, "• 本关盈利 %.2f%%，%s\n", retPct, beat ? "跑赢基准，执行力出色。" : "弱于持有不动，趋势段可放宽止盈。"));
        else if (retPct < -5) cm.append(String.format(Locale.US, "• 本关回撤 %.2f%%，建议复盘止损纪律。\n", Math.abs(retPct)));
        else cm.append(String.format(Locale.US, "• 本关接近盈亏平衡（%s%.2f%%），有效控制了大回撤。\n", retPct >= 0 ? "+" : "", retPct));
        if (!buys.isEmpty() && violBuys == 0) cm.append("• ✅ 所有买入均位于 MA20 右侧，未盲目逆势抄底。");
        else if (violBuys > 0) cm.append("• ⚠️ 存在 " + violBuys + " 笔 MA20 下方逆势左侧抄底，企稳前建议控仓。");
        body.addView(makeBoxText(ctx, T, cm.toString().trim(), T.textMain, T.border));

        // Delivery archive saved bar
        LinearLayout arcBar = new LinearLayout(ctx);
        arcBar.setGravity(Gravity.CENTER_VERTICAL);
        arcBar.setBackground(Theme.box(Color.argb(26, 60, 168, 220), T.thsCyan, 1, Theme.dpF(ctx, 2)));
        arcBar.setPadding(Theme.dp(ctx, 9), Theme.dp(ctx, 6), Theme.dp(ctx, 9), Theme.dp(ctx, 6));
        LinearLayout.LayoutParams abp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        abp.topMargin = Theme.dp(ctx, 8);
        arcBar.setLayoutParams(abp);
        TextView arcTip = new TextView(ctx);
        arcTip.setText("已自动归档本地逐笔交割单"); arcTip.setTextColor(T.thsCyan); arcTip.setTextSize(11.5f);
        arcTip.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView btnViewArc = new TextView(ctx);
        btnViewArc.setText("查看交割单"); btnViewArc.setTextColor(Color.WHITE); btnViewArc.setTextSize(11f); btnViewArc.setTypeface(Typeface.DEFAULT_BOLD);
        btnViewArc.setBackground(Theme.box(T.thsSell, 0, 0, Theme.dpF(ctx, 2)));
        btnViewArc.setPadding(Theme.dp(ctx, 9), Theme.dp(ctx, 4), Theme.dp(ctx, 9), Theme.dp(ctx, 4));
        arcBar.addView(arcTip); arcBar.addView(btnViewArc);
        body.addView(arcBar);

        TextView tvReveal = makeBoxText(ctx, T, "", T.textMain, T.thsBlue);
        tvReveal.setVisibility(View.GONE);
        body.addView(tvReveal);

        LinearLayout actRow = new LinearLayout(ctx);
        LinearLayout.LayoutParams arp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        arp.topMargin = Theme.dp(ctx, 9);
        actRow.setLayoutParams(arp);
        TextView btnReveal = makeBtn(ctx, "揭晓真实名称", T.thsSell, Color.WHITE, 0, 38);
        TextView btnSetup = makeBtn(ctx, "修改设置", T.bgBtn, T.textMain, T.borderStrong, 38);
        ((LinearLayout.LayoutParams) btnReveal.getLayoutParams()).rightMargin = Theme.dp(ctx, 7);
        actRow.addView(btnReveal); actRow.addView(btnSetup);
        body.addView(actRow);

        TextView btnAgain = new TextView(ctx);
        btnAgain.setText("下一关 ▶"); btnAgain.setTextColor(Color.WHITE); btnAgain.setTextSize(14f); btnAgain.setTypeface(Typeface.DEFAULT_BOLD);
        btnAgain.setGravity(Gravity.CENTER);
        btnAgain.setBackground(Theme.box(T.thsBuy, 0, 0, Theme.dpF(ctx, 3)));
        LinearLayout.LayoutParams agp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Theme.dp(ctx, 42));
        agp.topMargin = Theme.dp(ctx, 8);
        btnAgain.setLayoutParams(agp);
        body.addView(btnAgain);

        sv.addView(body);
        outer.addView(sv);

        Dialog dlg = createBottomSheet(ctx, T, outer, true);
        Runnable showReveal = () -> {
            Models.RevealData rev = alreadyRevealed != null ? alreadyRevealed : host.revealStock();
            if (rev != null) {
                tvReveal.setVisibility(View.VISIBLE);
                tvReveal.setText("真实标的：" + rev.name + "（" + rev.code + " · " + ("hk".equals(rev.market) ? "港股" : "A股") + "）\n"
                        + "训练区间：" + rev.startDate + " 至 " + rev.endDate + (rev.synthetic ? "（模拟样本）" : ""));
                btnReveal.setText("已揭晓"); btnReveal.setEnabled(false); btnReveal.setAlpha(0.5f);
            }
        };
        if (alreadyRevealed != null) showReveal.run();
        close.setOnClickListener(v -> dlg.dismiss());
        btnReveal.setOnClickListener(v -> showReveal.run());
        btnViewArc.setOnClickListener(v -> { dlg.dismiss(); host.onOpenArchive(); });
        btnSetup.setOnClickListener(v -> { dlg.dismiss(); host.onGotoSetup(); });
        btnAgain.setOnClickListener(v -> { dlg.dismiss(); host.onNextRound(); });
        dlg.show();
    }

    // ==================== 4. 图表与自定义均线设置抽屉（1~500日增删改 + 预设） ====================
    public static void showSettingsSheet(Context ctx, Theme T, SettingsHost host) {
        LinearLayout outer = new LinearLayout(ctx);
        outer.setOrientation(LinearLayout.VERTICAL);

        LinearLayout head = new LinearLayout(ctx);
        head.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(ctx);
        title.setText("图表与均线设置"); title.setTextColor(T.textMain); title.setTextSize(14f); title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView close = new TextView(ctx);
        close.setText("✕"); close.setTextColor(T.textDim); close.setTextSize(16f); close.setGravity(Gravity.CENTER);
        close.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 32), Theme.dp(ctx, 32)));
        head.addView(title); head.addView(close);
        outer.addView(head);

        ScrollView sv = new ScrollView(ctx);
        sv.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        LinearLayout root = new LinearLayout(ctx);
        root.setOrientation(LinearLayout.VERTICAL);

        CheckBox cbTip = makeCheck(ctx, T, "长按十字线显示行情信息浮窗", T.showTooltip);
        root.addView(cbTip);

        // Custom MA section
        root.addView(makeSectionLabel(ctx, T, "自定义均线日数（1~500日 · 最多10条 · 点击色块换色）"));
        LinearLayout presetRow = new LinearLayout(ctx);
        TextView pDef = makeBtn(ctx, "默认", T.bgBtn, T.textDim, T.border, 29);
        TextView pCls = makeBtn(ctx, "经典6线", T.bgBtn, T.textDim, T.border, 29);
        TextView pFib = makeBtn(ctx, "斐波那契", T.bgBtn, T.textDim, T.border, 29);
        TextView pAdd = makeBtn(ctx, "＋ 新增", T.thsSell, Color.WHITE, 0, 29);
        ((LinearLayout.LayoutParams) pDef.getLayoutParams()).rightMargin = Theme.dp(ctx, 4);
        ((LinearLayout.LayoutParams) pCls.getLayoutParams()).rightMargin = Theme.dp(ctx, 4);
        ((LinearLayout.LayoutParams) pFib.getLayoutParams()).rightMargin = Theme.dp(ctx, 4);
        presetRow.addView(pDef); presetRow.addView(pCls); presetRow.addView(pFib); presetRow.addView(pAdd);
        root.addView(presetRow);

        LinearLayout maListContainer = new LinearLayout(ctx);
        maListContainer.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mlp.topMargin = Theme.dp(ctx, 6);
        maListContainer.setLayoutParams(mlp);
        root.addView(maListContainer);

        // Render editable MA list helper
        final Runnable[] renderMaRows = new Runnable[1];
        renderMaRows[0] = () -> {
            maListContainer.removeAllViews();
            for (int i = 0; i < T.maList.size(); i++) {
                final int idx = i;
                final Theme.MaConfig mc = T.maList.get(i);
                LinearLayout row = new LinearLayout(ctx);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(ctx, 2)));
                row.setPadding(Theme.dp(ctx, 6), Theme.dp(ctx, 3), Theme.dp(ctx, 6), Theme.dp(ctx, 3));
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                rlp.bottomMargin = Theme.dp(ctx, 4);
                row.setLayoutParams(rlp);

                CheckBox cb = new CheckBox(ctx);
                cb.setChecked(mc.enabled);
                cb.setOnCheckedChangeListener((b, ch) -> { mc.enabled = ch; host.onPrefsChanged(); });

                TextView swatch = new TextView(ctx);
                swatch.setBackground(Theme.box(mc.color, T.borderStrong, 1, Theme.dpF(ctx, 2)));
                LinearLayout.LayoutParams swp = new LinearLayout.LayoutParams(Theme.dp(ctx, 22), Theme.dp(ctx, 22));
                swp.rightMargin = Theme.dp(ctx, 7);
                swatch.setLayoutParams(swp);
                swatch.setOnClickListener(v -> {
                    int ci = 0;
                    for (int k = 0; k < Theme.MA_PALETTE.length; k++) if (Theme.MA_PALETTE[k] == mc.color) ci = (k + 1) % Theme.MA_PALETTE.length;
                    mc.color = Theme.MA_PALETTE[ci];
                    swatch.setBackground(Theme.box(mc.color, T.borderStrong, 1, Theme.dpF(ctx, 2)));
                    host.onPrefsChanged();
                });

                TextView lblMa = new TextView(ctx);
                lblMa.setText("MA "); lblMa.setTextColor(T.textDim); lblMa.setTextSize(12f);

                EditText etP = new EditText(ctx);
                etP.setInputType(InputType.TYPE_CLASS_NUMBER);
                etP.setText(String.valueOf(mc.period));
                etP.setTextColor(T.textMain); etP.setTextSize(12.5f); etP.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
                etP.setGravity(Gravity.CENTER);
                etP.setBackground(Theme.box(T.bgInput, T.borderStrong, 1, Theme.dpF(ctx, 2)));
                etP.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 56), Theme.dp(ctx, 28)));
                etP.addTextChangedListener(new TextWatcher() {
                    @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
                    @Override public void onTextChanged(CharSequence s, int a, int b, int c) {
                        try {
                            int pv = Integer.parseInt(s.toString().trim());
                            if (pv >= 1 && pv <= 500) { mc.period = pv; host.onPrefsChanged(); }
                        } catch (Exception ignored) {}
                    }
                    @Override public void afterTextChanged(Editable s) {}
                });

                TextView unit = new TextView(ctx);
                unit.setText(" 日"); unit.setTextColor(T.textDim); unit.setTextSize(12f);
                unit.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

                TextView btnDel = new TextView(ctx);
                btnDel.setText("删除"); btnDel.setTextColor(T.upColor); btnDel.setTextSize(11f);
                btnDel.setPadding(Theme.dp(ctx, 8), Theme.dp(ctx, 4), Theme.dp(ctx, 4), Theme.dp(ctx, 4));
                btnDel.setOnClickListener(v -> {
                    if (T.maList.size() <= 1) { Toast.makeText(ctx, "至少保留 1 条均线", Toast.LENGTH_SHORT).show(); return; }
                    T.maList.remove(idx);
                    renderMaRows[0].run();
                    host.onPrefsChanged();
                });

                row.addView(cb); row.addView(swatch); row.addView(lblMa); row.addView(etP); row.addView(unit); row.addView(btnDel);
                maListContainer.addView(row);
            }
        };
        renderMaRows[0].run();

        pDef.setOnClickListener(v -> { T.maList = Theme.presetMaList("default"); renderMaRows[0].run(); host.onPrefsChanged(); });
        pCls.setOnClickListener(v -> { T.maList = Theme.presetMaList("classic6"); renderMaRows[0].run(); host.onPrefsChanged(); });
        pFib.setOnClickListener(v -> { T.maList = Theme.presetMaList("fib"); renderMaRows[0].run(); host.onPrefsChanged(); });
        pAdd.setOnClickListener(v -> {
            if (T.maList.size() >= Theme.MAX_MA_COUNT) { Toast.makeText(ctx, "最多支持 10 条自定义均线", Toast.LENGTH_SHORT).show(); return; }
            int nextP = 30;
            for (int cand : Theme.MA_SUGGEST) {
                boolean used = false;
                for (Theme.MaConfig m : T.maList) if (m.period == cand) { used = true; break; }
                if (!used) { nextP = cand; break; }
            }
            int col = Theme.MA_PALETTE[T.maList.size() % Theme.MA_PALETTE.length];
            T.maList.add(new Theme.MaConfig("ma_" + System.currentTimeMillis(), nextP, col, true));
            renderMaRows[0].run();
            host.onPrefsChanged();
        });

        // Day K limit colors
        root.addView(makeSectionLabel(ctx, T, "日K 整根变色"));
        CheckBox cbLu = makeCheck(ctx, T, "涨停变色（金黄 #FFD000）", T.limitUpColorOn);
        CheckBox cbLd = makeCheck(ctx, T, "跌停变色（亮紫 #9B4DFF）", T.limitDownColorOn);
        CheckBox cbBu = makeCheck(ctx, T, "炸板变色（粉红 #F272BC）", T.brokenUpColorOn);
        CheckBox cbPd = makeCheck(ctx, T, "翘板变色（淡紫 #A8B4F8）", T.priedDownColorOn);
        root.addView(cbLu); root.addView(cbLd); root.addView(cbBu); root.addView(cbPd);

        sv.addView(root);
        outer.addView(sv);

        LinearLayout foot = new LinearLayout(ctx);
        LinearLayout.LayoutParams fp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        fp.topMargin = Theme.dp(ctx, 10);
        foot.setLayoutParams(fp);
        TextView btnReset = makeBtn(ctx, "恢复默认", T.bgBtn, T.textMain, T.borderStrong, 38);
        TextView btnOk = makeBtn(ctx, "确定", T.thsBuy, Color.WHITE, 0, 38);
        ((LinearLayout.LayoutParams) btnReset.getLayoutParams()).rightMargin = Theme.dp(ctx, 8);
        foot.addView(btnReset); foot.addView(btnOk);
        outer.addView(foot);

        Dialog dlg = createBottomSheet(ctx, T, outer, true);
        close.setOnClickListener(v -> dlg.dismiss());
        btnReset.setOnClickListener(v -> {
            T.resetPrefs();
            cbTip.setChecked(T.showTooltip);
            cbLu.setChecked(T.limitUpColorOn); cbLd.setChecked(T.limitDownColorOn);
            cbBu.setChecked(T.brokenUpColorOn); cbPd.setChecked(T.priedDownColorOn);
            renderMaRows[0].run();
            host.onPrefsChanged();
        });
        btnOk.setOnClickListener(v -> {
            T.showTooltip = cbTip.isChecked();
            T.limitUpColorOn = cbLu.isChecked(); T.limitDownColorOn = cbLd.isChecked();
            T.brokenUpColorOn = cbBu.isChecked(); T.priedDownColorOn = cbPd.isChecked();
            host.onPrefsChanged();
            dlg.dismiss();
        });
        dlg.show();
    }

    // ==================== 5. 本地逐笔交割单归档抽屉（支持 CSV / JSON 导出） ====================
    public static void showArchiveSheet(Context ctx, Theme T, LocalStore store) {
        List<Models.DeliveryRound> records = store.loadDeliveryOrders();
        Models.ArchiveSummary sum = store.summarizeArchive(records);

        LinearLayout outer = new LinearLayout(ctx);
        outer.setOrientation(LinearLayout.VERTICAL);

        LinearLayout head = new LinearLayout(ctx);
        head.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(ctx);
        title.setText("本地逐笔交割单归档（" + records.size() + "关）");
        title.setTextColor(T.textMain); title.setTextSize(14f); title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView close = new TextView(ctx);
        close.setText("✕"); close.setTextColor(T.textDim); close.setTextSize(16f); close.setGravity(Gravity.CENTER);
        close.setLayoutParams(new LinearLayout.LayoutParams(Theme.dp(ctx, 32), Theme.dp(ctx, 32)));
        head.addView(title); head.addView(close);
        outer.addView(head);

        // Export action row
        LinearLayout expRow = new LinearLayout(ctx);
        LinearLayout.LayoutParams erp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        erp.topMargin = Theme.dp(ctx, 6);
        expRow.setLayoutParams(erp);
        TextView btnCsv = makeBtn(ctx, "导出 CSV (Excel/WPS)", T.thsSell, Color.WHITE, 0, 32);
        TextView btnJson = makeBtn(ctx, "导出 JSON", T.bgBtn, T.textMain, T.borderStrong, 32);
        ((LinearLayout.LayoutParams) btnCsv.getLayoutParams()).rightMargin = Theme.dp(ctx, 6);
        expRow.addView(btnCsv); expRow.addView(btnJson);
        outer.addView(expRow);

        // Summary bar
        String sumTxt = String.format(Locale.US,
                "归档 %d 关（有效 %d 关） · 胜率 %.1f%% · 平均Alpha %s%.2f%%\n累计净盈亏 %s%s · 总成交 %d 笔 · 顺势买点率 %.1f%%",
                sum.totalRounds, sum.activeRounds, sum.winRatePct,
                sum.avgAlphaPct >= 0 ? "+" : "", sum.avgAlphaPct,
                sum.netPnl >= 0 ? "+" : "", Models.fmtMoney(sum.netPnl),
                sum.totalTrades, sum.rightSideBuyRatePct);
        outer.addView(makeBoxText(ctx, T, sumTxt, T.textMain, T.borderStrong));

        ScrollView sv = new ScrollView(ctx);
        LinearLayout.LayoutParams svp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        svp.topMargin = Theme.dp(ctx, 8);
        sv.setLayoutParams(svp);
        LinearLayout list = new LinearLayout(ctx);
        list.setOrientation(LinearLayout.VERTICAL);

        if (records.isEmpty()) {
            TextView em = new TextView(ctx);
            em.setText("暂无归档交割单，结算任意一关后将自动记录每笔成交明细。");
            em.setTextColor(T.textMuted); em.setTextSize(12f); em.setGravity(Gravity.CENTER);
            em.setPadding(0, Theme.dp(ctx, 24), 0, Theme.dp(ctx, 24));
            list.addView(em);
        } else {
            for (int i = 0; i < Math.min(records.size(), 60); i++) {
                Models.DeliveryRound r = records.get(i);
                LinearLayout card = new LinearLayout(ctx);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(ctx, 2.5f)));
                int cp = Theme.dp(ctx, 8);
                card.setPadding(cp, Theme.dp(ctx, 7), cp, Theme.dp(ctx, 7));
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                clp.bottomMargin = Theme.dp(ctx, 6);
                card.setLayoutParams(clp);

                int rc = r.retPct > 0 ? T.upColor : r.retPct < 0 ? T.downColor : T.flatColor;
                String rs = r.retPct > 0 ? "+" : "";
                LinearLayout top = new LinearLayout(ctx);
                top.setGravity(Gravity.CENTER_VERTICAL);
                TextView tLeft = new TextView(ctx);
                tLeft.setText(r.stockName + " (" + r.stockCode + ") · " + Models.modeLabel(r.mode) + (r.leverage > 1 ? (" " + r.leverage + "x") : ""));
                tLeft.setTextColor(T.textMain); tLeft.setTextSize(12.5f); tLeft.setTypeface(Typeface.DEFAULT_BOLD);
                tLeft.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                TextView tRight = new TextView(ctx);
                tRight.setText(rs + String.format(Locale.US, "%.2f%%", r.retPct));
                tRight.setTextColor(rc); tRight.setTextSize(13f); tRight.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
                top.addView(tLeft); top.addView(tRight);
                card.addView(top);

                TextView sub = new TextView(ctx);
                sub.setText(String.format(Locale.US, "%s~%s · 躺平%s%.1f%% · Alpha %s%.1f%% · %d笔（点击展开）",
                        r.startDate, r.endDate, r.holdRetPct >= 0 ? "+" : "", r.holdRetPct,
                        r.alphaPct >= 0 ? "+" : "", r.alphaPct, r.tradeCount));
                sub.setTextColor(T.textDim); sub.setTextSize(10.5f); sub.setTypeface(Typeface.MONOSPACE);
                sub.setPadding(0, Theme.dp(ctx, 2), 0, 0);
                card.addView(sub);

                LinearLayout detailBox = new LinearLayout(ctx);
                detailBox.setOrientation(LinearLayout.VERTICAL);
                detailBox.setVisibility(i == 0 ? View.VISIBLE : View.GONE);
                detailBox.setPadding(0, Theme.dp(ctx, 5), 0, 0);
                if (r.trades.isEmpty()) {
                    TextView nt = new TextView(ctx);
                    nt.setText("本关空仓观望，无成交记录"); nt.setTextColor(T.textMuted); nt.setTextSize(11f);
                    detailBox.addView(nt);
                } else {
                    for (Models.TradeRecord t : r.trades) {
                        boolean isBuy = "buy".equals(t.side);
                        String rpStr = t.realizedPnl != null
                                ? String.format(Locale.US, " · 盈亏%s%s(%s%.1f%%) · 持%d日",
                                t.realizedPnl >= 0 ? "+" : "", Models.fmtShortMoney(t.realizedPnl),
                                t.realizedPnlPct >= 0 ? "+" : "", t.realizedPnlPct, t.holdingDays != null ? t.holdingDays : 0)
                                : "";
                        String line = String.format(Locale.US, "#%d %s %s %s×%d手 · 摊薄%s · %s%s",
                                t.seq, t.date, t.forced ? "强平" : (isBuy ? "买" : "卖"),
                                Models.fmtPrice(t.price), Math.round(t.shares / 100.0),
                                Models.fmtPrice(t.costAfter), Models.trendTagZh(t.trendTag), rpStr);
                        TextView tv = new TextView(ctx);
                        tv.setText(line);
                        tv.setTextColor(isBuy ? T.upColor : T.thsCyan);
                        tv.setTextSize(10.5f); tv.setTypeface(Typeface.MONOSPACE);
                        tv.setPadding(0, Theme.dp(ctx, 2), 0, Theme.dp(ctx, 2));
                        detailBox.addView(tv);
                    }
                }
                card.addView(detailBox);
                card.setOnClickListener(v -> detailBox.setVisibility(detailBox.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE));
                list.addView(card);
            }
        }
        sv.addView(list);
        outer.addView(sv);

        Dialog dlg = createBottomSheet(ctx, T, outer, true);
        close.setOnClickListener(v -> dlg.dismiss());
        btnCsv.setOnClickListener(v -> {
            String path = store.exportArchiveToDownloads(true);
            Toast.makeText(ctx, path != null ? ("已导出 CSV 至 " + path) : "导出失败", Toast.LENGTH_LONG).show();
        });
        btnJson.setOnClickListener(v -> {
            String path = store.exportArchiveToDownloads(false);
            Toast.makeText(ctx, path != null ? ("已导出 JSON 至 " + path) : "导出失败", Toast.LENGTH_LONG).show();
        });
        dlg.show();
    }

    private static CheckBox makeCheck(Context ctx, Theme T, String label, boolean checked) {
        CheckBox cb = new CheckBox(ctx);
        cb.setText(label); cb.setTextColor(T.textMain); cb.setTextSize(12.5f); cb.setChecked(checked);
        return cb;
    }

    private static LinearLayout makeMetricRow(Context ctx, Theme T, String k1, String v1, int c1, String k2, String v2, int c2) {
        LinearLayout row = new LinearLayout(ctx);
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rp.topMargin = Theme.dp(ctx, 6);
        row.setLayoutParams(rp);
        row.addView(makeCell(ctx, T, k1, v1, c1, true));
        row.addView(makeCell(ctx, T, k2, v2, c2, false));
        return row;
    }

    private static LinearLayout makeCell(Context ctx, Theme T, String k, String v, int vc, boolean rightGap) {
        LinearLayout cell = new LinearLayout(ctx);
        cell.setOrientation(LinearLayout.VERTICAL);
        cell.setBackground(Theme.box(T.bgPanelAlt, T.border, 1, Theme.dpF(ctx, 2)));
        int p = Theme.dp(ctx, 8);
        cell.setPadding(p, Theme.dp(ctx, 6), p, Theme.dp(ctx, 6));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        if (rightGap) lp.rightMargin = Theme.dp(ctx, 6);
        cell.setLayoutParams(lp);
        TextView tk = new TextView(ctx); tk.setText(k); tk.setTextColor(T.textDim); tk.setTextSize(10.5f);
        TextView tv = new TextView(ctx); tv.setText(v); tv.setTextColor(vc); tv.setTextSize(13.5f); tv.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        cell.addView(tk); cell.addView(tv);
        return cell;
    }

    private static TextView makeBoxText(Context ctx, Theme T, String text, int fg, int borderCol) {
        TextView tv = new TextView(ctx);
        tv.setText(text); tv.setTextColor(fg); tv.setTextSize(11.5f); tv.setLineSpacing(Theme.dpF(ctx, 2), 1f);
        tv.setBackground(Theme.box(T.bgPanelAlt, borderCol, 1, Theme.dpF(ctx, 2)));
        int p = Theme.dp(ctx, 8);
        tv.setPadding(p, Theme.dp(ctx, 6), p, Theme.dp(ctx, 6));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Theme.dp(ctx, 6);
        tv.setLayoutParams(lp);
        return tv;
    }

    private static TextView makeSectionLabel(Context ctx, Theme T, String text) {
        TextView tv = new TextView(ctx);
        tv.setText(text); tv.setTextColor(T.textDim); tv.setTextSize(11.5f); tv.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = Theme.dp(ctx, 10); lp.bottomMargin = Theme.dp(ctx, 4);
        tv.setLayoutParams(lp);
        return tv;
    }
}
