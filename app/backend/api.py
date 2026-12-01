"""
JSON API for the dashboard's charts and live signal lookups.

All model inference here mirrors scripts/run_backtests_oos.py: it loads the
same *_oos LSTM/XGBoost models trained on a chronological 2-year window with
the last 3 months held out, and applies them to a ticker's latest feature
row(s). See README.md "Known limitation" section -- many sector models
default heavily to Hold on unseen data, so every /signal response carries a
"reliability" verdict (see model_evidence.py) built from that sector's latest
holdout test, and a Buy/Sell/Hold here is not a confident trading recommendation.
"""
import csv
import pickle
from pathlib import Path

from flask import Blueprint, jsonify

from . import explain, model_evidence

api = Blueprint("api", __name__)

import os
DATA_DIR = Path(os.environ.get("DATA_DIR", "data"))
MODELS_DIR = DATA_DIR / "models"
PROCESSED_DIR = DATA_DIR / "processed"

# Model inputs (feature columns, LSTM sectors, window length) are defined once in
# explain.py, which must stay free of Flask so scripts/build_explanations.py can run
# in GitHub Actions without the web dependencies.
SEQ_LEN, DROP_COLS, LSTM_SECTORS = explain.SEQ_LEN, explain.DROP_COLS, explain.LSTM_SECTORS
LABELS = {0: "Sell", 1: "Hold", 2: "Buy"}


def explain_ticker_ok(ticker):
    import re
    return bool(re.fullmatch(r"[A-Z0-9]{1,15}", ticker or ""))


def _read_feature_rows(ticker):
    path = PROCESSED_DIR / f"{ticker}_features.csv"
    if not path.exists():
        return None
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


# One trading year of daily candles for the stock page chart (NEPSE trades ~5 days a week).
PRICE_HISTORY_DAYS = 260


def _num(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


@api.route("/forecast/<ticker>")
def forecast(ticker):
    """Recent daily price history for the stock page chart: date, open, high,
    low, close and volume, exactly as stored in the processed data (nothing is
    adjusted or filled in). The name is historical -- this returns past prices,
    not a prediction."""
    ticker = ticker.upper()
    rows = _read_feature_rows(ticker)
    if rows is None:
        return jsonify({"ticker": ticker, "history": [], "status": "ticker not found"}), 404

    history = []
    for r in rows[-PRICE_HISTORY_DAYS:]:
        close = _num(r.get("Close"))
        if close is None:
            continue
        history.append({"date": r["Date"], "open": _num(r.get("Open")), "high": _num(r.get("High")),
                        "low": _num(r.get("Low")), "close": close, "volume": _num(r.get("Volume"))})
    return jsonify({"ticker": ticker, "history": history, "status": "historical_only"})


@api.route("/price-forecast/<ticker>")
def price_forecast(ticker):
    """Precomputed Prophet forecast (fit on daily closes, data/models/forecast_*.csv,
    built by scripts/build_forecasts.py) for one ticker.

    This is a SEPARATE, independent signal from both /live/quote (today's
    actual traded price) and /signal (the sector LSTM/XGBoost Buy-Sell-Hold
    classifier) -- it never overrides either. The stock page renders it in
    its own container precisely so a stale forecast snapshot is never
    confused with today's live price.

    Deliberately NOT fit live here: Prophet takes a few seconds per ticker,
    far too slow for a request. 404s for any ticker the batch script skipped
    (not enough price history) or hasn't covered yet.
    """
    ticker = ticker.upper()

    summary_path = MODELS_DIR / "forecast_summary.csv"
    daily_path = MODELS_DIR / "forecast_daily.csv"
    if not summary_path.exists() or not daily_path.exists():
        return jsonify({"ticker": ticker, "status": "not_available",
                         "error": "forecast data has not been generated yet"}), 404

    summary_row = None
    with open(summary_path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row["ticker"].strip().upper() == ticker:
                summary_row = row
                break
    if summary_row is None:
        return jsonify({"ticker": ticker, "status": "not_available",
                         "error": "no forecast for this ticker (too little price "
                                  "history, or not yet covered by the forecast batch)"}), 404

    days = []
    with open(daily_path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row["ticker"].strip().upper() != ticker:
                continue
            days.append({
                "day_offset": int(row["day_offset"]),
                "date": row["date"],
                "forecast_price": float(row["forecast_price"]),
                "lower_bound": float(row["lower_bound"]),
                "upper_bound": float(row["upper_bound"]),
                "change_pct": float(row["change_pct"]) if row["change_pct"] not in (None, "") else None,
            })
    days.sort(key=lambda d: d["day_offset"])

    return jsonify({
        "ticker": ticker,
        "status": "ok",
        "current_price": float(summary_row["current_price"]),
        "horizon_days": int(summary_row["horizon_days"]),
        "rows_used": int(summary_row["rows_used"]),
        "generated_at": summary_row["generated_at"],
        "days": days,
    })


def _live_scoring_allowed():
    """Whether a web request may load a model itself. Off on Render: loading PyTorch and a
    model per request (the watchlist asks for many at once) exceeded the free plan's 512 MB.
    There the signal comes from models/explanations.json, which the daily workflow builds by
    running the same models on the same latest rows. Locally it stays on as a fallback."""
    default = "0" if os.environ.get("RENDER") else "1"
    return os.environ.get("LIVE_MODEL_SCORING", default) == "1"


def _precomputed_signal(ticker):
    item = explain.load_explanations(MODELS_DIR).get("stocks", {}).get(ticker)
    if not item or "error" in item or item.get("signal") not in LABELS.values():
        return None
    probs = item.get("probabilities") or None
    reliability = model_evidence.assess(model_evidence.for_sector(item.get("sector")))
    return {
        "ticker": ticker,
        "sector": item.get("sector"),
        "signal": item["signal"],
        "confidence": round(max(probs.values()), 4) if probs else None,
        "probabilities": probs,
        "reliability": reliability,
        "note": reliability["headline"],
        "as_of": item.get("as_of"),
        "source": "precomputed",
    }


@api.route("/signals")
def signals_batch():
    """Signals for several stocks in one request: /api/signals?t=NABIL,NICA (up to 100).
    The portfolio and watchlist used to send one request per holding (QA BUG-11)."""
    import re
    from flask import request
    wanted = [t.strip().upper() for t in (request.args.get("t") or "").split(",") if t.strip()]
    out = {}
    for t in list(dict.fromkeys(wanted))[:100]:
        if not re.fullmatch(r"[A-Z0-9]{1,15}", t):
            continue
        try:
            resp = signal(t)
            resp = resp[0] if isinstance(resp, tuple) else resp
            out[t] = resp.get_json()
        except Exception:  # one bad row never fails the whole list
            out[t] = {"ticker": t, "signal": None}
    return jsonify({"signals": out})


@api.route("/signal/<ticker>")
def signal(ticker):
    ticker = ticker.upper()
    if not explain_ticker_ok(ticker):
        return jsonify({"ticker": ticker, "signal": None, "error": "ticker not found"}), 404
    rows = _read_feature_rows(ticker)
    if not rows:
        return jsonify({"ticker": ticker, "signal": None, "error": "ticker not found"}), 404

    live = _live_scoring_allowed()
    pre = _precomputed_signal(ticker)
    if pre is not None and (not live or pre["as_of"] == (rows[-1].get("Date") or "")[:10]):
        return jsonify(pre)
    if not live:
        return jsonify({"ticker": ticker, "signal": None,
                        "error": "The signal for this stock has not been computed yet."}), 200

    sector = rows[0].get("Sector")
    sector_name = sector.replace(" ", "_").replace("/", "_") if sector else None
    feature_cols = [c for c in rows[0].keys() if c not in DROP_COLS]

    def clean_row(r):
        try:
            return [float(r[c]) for c in feature_cols]
        except (ValueError, TypeError):
            return None

    try:
        if sector in LSTM_SECTORS:
            import torch
            import torch.nn as nn

            class StockLSTM(nn.Module):
                def __init__(self, input_dim, hidden_dim=128, num_layers=2, dropout=0.3):
                    super().__init__()
                    self.lstm = nn.LSTM(input_size=input_dim, hidden_size=hidden_dim,
                                         num_layers=num_layers, batch_first=True, dropout=dropout)
                    self.classifier = nn.Sequential(
                        nn.Linear(hidden_dim, 64), nn.ReLU(), nn.Dropout(0.2), nn.Linear(64, 3)
                    )

                def forward(self, x):
                    lstm_out, _ = self.lstm(x)
                    return self.classifier(lstm_out[:, -1, :])

            model_path = MODELS_DIR / f"{sector_name}_lstm_model_oos.pth"
            scaler_path = MODELS_DIR / f"{sector_name}_scaler_oos.pkl"
            if not model_path.exists() or not scaler_path.exists():
                return jsonify({"ticker": ticker, "sector": sector, "signal": None,
                                 "error": "model not found for this sector"}), 404

            usable = [r for r in rows[-(SEQ_LEN + 5):] if clean_row(r) is not None]
            if len(usable) < SEQ_LEN:
                return jsonify({"ticker": ticker, "sector": sector, "signal": None,
                                 "error": "not enough recent clean data to build a sequence"}), 200

            seq_raw = [clean_row(r) for r in usable[-SEQ_LEN:]]
            with open(scaler_path, "rb") as f:
                scaler = pickle.load(f)
            seq_scaled = scaler.transform(seq_raw)

            model = StockLSTM(input_dim=len(feature_cols))
            model.load_state_dict(torch.load(model_path, map_location="cpu"))
            model.eval()
            with torch.no_grad():
                x = torch.FloatTensor(seq_scaled).unsqueeze(0)
                probs = torch.softmax(model(x), dim=1).squeeze(0).tolist()
                pred = int(torch.argmax(model(x), dim=1).item())

        else:  # XGBoost sector (Manufacturing And Processing)
            model_path = MODELS_DIR / f"{sector_name}_xgb_model_oos.pkl"
            if not model_path.exists():
                return jsonify({"ticker": ticker, "sector": sector, "signal": None,
                                 "error": "model not found for this sector"}), 404
            latest = None
            for r in reversed(rows):
                cr = clean_row(r)
                if cr is not None:
                    latest = cr
                    break
            if latest is None:
                return jsonify({"ticker": ticker, "sector": sector, "signal": None,
                                 "error": "no clean recent row to score"}), 200

            with open(model_path, "rb") as f:
                model = pickle.load(f)
            pred = int(model.predict([latest])[0])
            probs = [float(p) for p in model.predict_proba([latest])[0]]

        reliability = model_evidence.assess(model_evidence.for_sector(sector))
        return jsonify({
            "ticker": ticker,
            "sector": sector,
            "signal": LABELS[pred],
            "confidence": round(max(probs), 4),
            "probabilities": {LABELS[i]: round(p, 4) for i, p in enumerate(probs)},
            "reliability": reliability,
            "note": reliability["headline"],
        })
    except Exception as e:
        return jsonify({"ticker": ticker, "sector": sector, "signal": None, "error": str(e)}), 500


def _signal_evidence_headline():
    """The site-wide honest summary of the signal tests (models/signal_evidence.json)."""
    try:
        import json
        ev = json.loads((MODELS_DIR / "signal_evidence.json").read_text(encoding="utf-8"))
        return {"headline": ev.get("headline"), "generated": ev.get("generated"), "costs": ev.get("costs")}
    except (OSError, ValueError):
        return None


@api.route("/analysis/<ticker>")
def stock_analysis(ticker):
    """Technical analysis report for one stock, built by ml/analysis from the
    processed daily data (no model inference and no language model here). The
    Buy/Sell/Hold signal stays at /api/signal; the page combines the two and
    labels which is which."""
    from ml.analysis import market, report, stock

    ticker = ticker.upper()
    try:
        market_date, rows = market.stock_table(DATA_DIR)
        sectors = market.sector_performance(rows, market_date)
        snap = stock.snapshot(ticker, path=DATA_DIR, sector_returns=market.sector_medians(sectors),
                              market_date=market_date)
    except Exception as exc:  # never 500 the stock page over the report
        return jsonify({"ticker": ticker, "error": f"Analysis unavailable ({type(exc).__name__})"}), 200
    if snap is None:
        return jsonify({"ticker": ticker, "error": "No price history for this ticker."}), 404
    rep = report.build(snap, rows)
    rep["model"] = {
        "type": None if not snap["sector"] else ("LSTM" if snap["sector"] in LSTM_SECTORS else "XGBoost"),
        "data_up_to": snap["as_of"],
        "evidence": _signal_evidence_headline(),
    }
    return jsonify({"snapshot": snap, "report": rep})


@api.route("/compare")
def compare_stocks():
    """Side-by-side comparison: /api/compare?t=NABIL,NICA&period=6M (2-5 tickers)."""
    from flask import request
    from ml.analysis import compare

    tickers = compare.parse_tickers(request.args.get("t", ""))
    if len(tickers) < 2:
        return jsonify({"error": "Give 2 to 5 tickers, e.g. ?t=NABIL,NICA"}), 400
    try:
        return jsonify(compare.compare(tickers, path=DATA_DIR, period=request.args.get("period", "6M")))
    except Exception as exc:
        return jsonify({"error": f"Comparison unavailable ({type(exc).__name__})"}), 200


@api.route("/screener")
def stock_screener():
    """Research filters: /api/screener?preset=unusual_volume&sector=Hydro%20Power&min_avg_turnover=1000000"""
    from flask import request
    from ml.analysis import screener

    a = request.args
    if "presets" in a:
        return jsonify({"presets": screener.presets()})
    try:
        result = screener.run(
            path=DATA_DIR, preset=a.get("preset") or None, sector=a.get("sector") or None,
            min_price=a.get("min_price"), max_price=a.get("max_price"),
            min_avg_turnover=a.get("min_avg_turnover"), max_pe=a.get("max_pe"), max_pbv=a.get("max_pbv"), min_rsi=a.get("min_rsi"), max_rsi=a.get("max_rsi"),
            min_ret_1m=a.get("min_ret_1m"), max_ret_1m=a.get("max_ret_1m"), trend=a.get("trend") or None,
            include_not_traded=a.get("include_not_traded") == "1", sort=a.get("sort") or None,
            descending=None if a.get("order") not in ("asc", "desc") else a.get("order") == "desc",
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Screener unavailable ({type(exc).__name__})"}), 200
    return jsonify(result)


@api.route("/fundamentals/<ticker>")
def fundamentals(ticker):
    """Company figures as reported on Merolagani (collected weekly), with provenance."""
    from ml.analysis import data as D, external
    h = D.load_history(ticker.upper(), DATA_DIR)
    price = float(h["Close"][-1]) if h is not None and len(h) else None
    f = external.company_fundamentals(ticker.upper(), DATA_DIR, price=price)
    if f is None:
        return jsonify({"ticker": ticker.upper(), "error": "No reported fundamentals collected for this company yet."}), 404
    return jsonify(dict(f, ticker=ticker.upper()))


@api.route("/news")
def news():
    """Announcement and news headlines (ShareSansar): /api/news?ticker=NABIL&category=dividend&kind=announcement"""
    from flask import request
    from ml.analysis import external
    a = request.args
    try:
        limit = max(1, min(int(a.get("limit", 50)), 300))
    except ValueError:
        limit = 50
    return jsonify(external.announcements(DATA_DIR, ticker=a.get("ticker"), kind=a.get("kind"),
                                          category=a.get("category"), since=a.get("since"),
                                          query=(a.get("q") or "")[:100] or None, limit=limit))


@api.route("/explain/<ticker>")
def explain_signal(ticker):
    """Which inputs pushed the sector model toward Buy or Sell for this stock.

    Read from models/explanations.json, which scripts/build_explanations.py builds
    after every price refresh and retrain (see explain.py). Nothing heavy runs here:
    computing the LSTM attributions per request could exhaust the free host's memory.
    It explains what the model reacted to, not whether the signal is right -- the
    reliability verdict says that.
    """
    ticker = ticker.upper()
    data = explain.load_explanations(MODELS_DIR)
    if not data:
        return jsonify({"ticker": ticker, "error": "Explanations have not been built yet."}), 200
    item = data.get("stocks", {}).get(ticker)
    if item is None:
        return jsonify({"ticker": ticker, "error": "No explanation for this stock."}), 404
    if "error" in item:
        return jsonify({"ticker": ticker, "error": item["error"]}), 200
    out = dict(item, ticker=ticker, generated=data.get("generated"))
    out["reliability"] = model_evidence.assess(model_evidence.for_sector(item.get("sector")))
    return jsonify(out)


@api.route("/market/overview")
def market_overview():
    ticker_list_path = PROCESSED_DIR / "ticker_list.txt"
    tickers = []
    if ticker_list_path.exists():
        tickers = [t.strip() for t in ticker_list_path.read_text().splitlines() if t.strip()]

    backtest_path = MODELS_DIR / "backtest_summary_oos.csv"
    sectors = []
    if backtest_path.exists():
        with open(backtest_path, newline="", encoding="utf-8") as f:
            sectors = list(csv.DictReader(f))

    return jsonify({
        "num_tickers": len(tickers),
        "num_sectors": len(sectors),
        "sectors": [s["sector"] for s in sectors],
    })


# Imported at startup, not inside the request handlers: importing it from several
# request threads at once caused a repeating _DeadlockError (see ml/scraper/live_market.py).
try:
    from ml.scraper import live_market as _live_market_module
    _LIVE_IMPORT_ERROR = None
except Exception as _exc:  # never stop the app booting over live data
    _live_market_module = None
    _LIVE_IMPORT_ERROR = _exc


def _live_market():
    if _live_market_module is None:
        raise ImportError(f"live market module unavailable: {_LIVE_IMPORT_ERROR}")
    return _live_market_module


@api.route("/live")
def live_market():
    """Live NEPSE market snapshot (index, market status, top movers).

    Served from a short TTL cache in ml/scraper/live_market.py -- NEPSE is
    never called per page load. Always returns HTTP 200 with an `available`
    flag rather than an error status, so the dashboard can degrade quietly
    when NEPSE is unreachable (a real possibility from hosts outside Nepal).

    Note: these are intraday values for display only. They are deliberately
    NOT fed into the Buy/Sell/Hold models, which were trained on completed
    daily candles -- see README "Known limitation".
    """
    try:
        snapshot = dict(_live_market().get_live_snapshot())
        # per-ticker lookup is server-side only; all ~333 rows would bloat
        # every 60s poll for data the dashboard doesn't display
        snapshot.pop("_quotes", None)
        snapshot.pop("_breadth_quotes", None)
        return jsonify(snapshot)
    except Exception as exc:  # import error, unexpected bug -- never 500 the page
        return jsonify({
            "available": False,
            "reason": f"Live data unavailable ({type(exc).__name__})",
            "market_open": None,
            "index": None,
            "gainers": [],
            "losers": [],
            "stale": False,
        })


@api.route("/live/breadth/<bucket>")
def live_breadth_list(bucket):
    """Every scrip behind the Advancing / Declining / Unchanged pills, with its
    full quote, for the dashboard's pop-up table. Same cached snapshot as
    /api/live, so no extra NEPSE call. Always 200 with an `available` flag."""
    bucket = (bucket or "").strip().lower()
    try:
        result = _live_market().get_breadth_list(bucket)
        if result is None:
            return jsonify({"available": False, "bucket": bucket,
                            "reason": "unknown bucket", "rows": [], "count": 0}), 404
        return jsonify(result)
    except Exception as exc:
        return jsonify({"available": False, "bucket": bucket, "rows": [], "count": 0,
                        "reason": f"Live data unavailable ({type(exc).__name__})"})


@api.route("/live/quote/<ticker>")
def live_quote(ticker):
    """Live quote for a single ticker.

    Served from the same cached getLiveMarket payload the dashboard uses, so
    this costs no extra NEPSE calls. Returns available=false (not an error)
    when live data is unavailable or the ticker isn't trading today, letting
    the stock page fall back to its end-of-day figures.
    """
    ticker = (ticker or "").strip().upper()
    try:
        quote = _live_market().get_live_quote(ticker)
        if not quote:
            return jsonify({"available": False, "ticker": ticker})
        quote["available"] = True
        return jsonify(quote)
    except Exception as exc:
        return jsonify({
            "available": False,
            "ticker": ticker,
            "reason": f"{type(exc).__name__}",
        })


@api.route("/tickers")
def tickers():
    """Ticker + company name list, for the navbar search autocomplete.

    Fetched once per page rather than inlined into every page's HTML.
    """
    try:
        from app.backend.routes import search_options
        return jsonify(search_options())
    except Exception:
        return jsonify([])
