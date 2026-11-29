"""The stock page chart's price history: daily OHLCV, as stored, one trading year."""
import pytest


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("SQLITE_PATH", str(tmp_path / "t.db"))
    monkeypatch.setenv("SECRET_KEY", "test-secret")
    monkeypatch.delenv("DATABASE_URL", raising=False)
    from app import create_app
    app = create_app()
    app.config["TESTING"] = True
    with app.test_client() as c:
        yield c


def _rows(n):
    return [{"Date": f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}", "Open": str(100 + i), "High": str(105 + i),
             "Low": str(95 + i), "Close": str(101 + i), "Volume": str(1000 * (i + 1))} for i in range(n)]


def test_history_has_ohlcv_as_stored(client, monkeypatch):
    from app.backend import api
    monkeypatch.setattr(api, "_read_feature_rows", lambda t: _rows(3))
    d = client.get("/api/forecast/nabil").get_json()
    assert d["ticker"] == "NABIL" and d["status"] == "historical_only"
    assert d["history"][0] == {"date": "2026-01-01", "open": 100.0, "high": 105.0, "low": 95.0,
                               "close": 101.0, "volume": 1000.0}


def test_history_is_one_trading_year_and_keeps_order(client, monkeypatch):
    from app.backend import api
    monkeypatch.setattr(api, "_read_feature_rows", lambda t: _rows(300))
    h = client.get("/api/forecast/NABIL").get_json()["history"]
    assert len(h) == api.PRICE_HISTORY_DAYS == 260
    assert h[-1]["close"] == 101.0 + 299 and h[0]["close"] == 101.0 + 40


def test_missing_values_stay_missing_and_rows_without_close_are_skipped(client, monkeypatch):
    from app.backend import api
    rows = _rows(2)
    rows[0]["Open"] = ""
    rows[1]["Close"] = ""
    monkeypatch.setattr(api, "_read_feature_rows", lambda t: rows)
    h = client.get("/api/forecast/NABIL").get_json()["history"]
    assert len(h) == 1 and h[0]["open"] is None and h[0]["high"] == 105.0


def test_unknown_ticker_is_404(client, monkeypatch):
    from app.backend import api
    monkeypatch.setattr(api, "_read_feature_rows", lambda t: None)
    r = client.get("/api/forecast/NOPE")
    assert r.status_code == 404 and r.get_json()["history"] == []


def test_stock_page_puts_the_chart_first_with_attribution(client):
    from app.backend import routes
    tickers = routes._ticker_list()
    if "NABIL" not in tickers:
        pytest.skip("deployed data not present")
    html = client.get("/stock/NABIL").get_data(as_text=True)
    assert html.index('id="sec-chart"') < html.index('id="sec-day"') < html.index('id="sec-signal"')
    assert "lightweight-charts@5.2.1/dist/lightweight-charts.standalone.production.js" in html
    assert "TradingView Lightweight Charts™" in html and "© 2025 TradingView, Inc." in html
    assert 'href="https://www.tradingview.com/"' in html
    # every block declares where its figures come from
    for chip in ("basis-data", "basis-model", "basis-rules"):
        assert chip in html, chip
    for hook in ('id="q-ltp"', 'id="q-change"', 'id="q-open"', 'id="signal-badge"', 'id="explain-details"',
                 'id="analysis-body"', 'id="forecast-panel"', 'id="watch-btn"', 'id="stock-tabs"'):
        assert hook in html, hook
