"""Fixes from the QA audit of 2026-12-01 (bug numbers refer to that report)."""
from ml.analysis.alerts import _nep_number, validate
from tests.test_accounts import _j, _signup, client  # noqa: F401  (pytest fixture)


def test_security_headers_on_every_response(client):  # BUG-01
    r = client.get("/robots.txt")
    h = r.headers
    assert h["X-Content-Type-Options"] == "nosniff" and h["X-Frame-Options"] == "DENY"
    assert h["Referrer-Policy"] and h["Permissions-Policy"]
    assert "frame-ancestors 'none'" in h["Content-Security-Policy-Report-Only"]


def test_private_responses_are_not_cached(client):  # BUG-18
    assert "Cache-Control" not in client.get("/robots.txt").headers
    _signup(client)
    for url in ("/portfolio", "/api/me/portfolio", "/"):
        assert "no-store" in client.get(url).headers["Cache-Control"], url


def test_robots_favicon_and_styled_404(client):  # BUG-04, 05, 06
    assert "Disallow: /api/" in client.get("/robots.txt").get_data(as_text=True)
    assert client.get("/favicon.ico").headers["Location"].endswith("/static/favicon.svg")
    page = client.get("/no-such-page")
    assert page.status_code == 404 and b"Page not found" in page.data
    api = client.get("/api/no-such-thing")
    assert api.status_code == 404 and api.get_json()["ok"] is False


def test_trailing_slash_reaches_the_same_page(client):  # BUG-05
    assert client.get("/news/").status_code == 200


def test_duplicate_watchlist_add_says_so(client):  # BUG-27
    _signup(client)
    assert _j(client, "post", "/api/me/watchlist", {"ticker": "NABIL"}).get_json()["already"] is False
    assert _j(client, "post", "/api/me/watchlist", {"ticker": "NABIL"}).get_json()["already"] is True


def test_quantity_above_the_limit_gets_its_own_message(client):  # BUG-22
    _signup(client)
    r = _j(client, "post", "/api/me/holdings", {"ticker": "NABIL", "quantity": 10 ** 12})
    assert r.status_code == 400 and "at most" in r.get_json()["error"]


def test_alert_limits_use_nepali_grouping_not_scientific_notation():  # BUG-23
    assert _nep_number(1e6) == "10,00,000" and _nep_number(0.01) == "0.01"
    import pytest
    with pytest.raises(ValueError) as e:
        validate("price_above", 5e6)
    assert str(e.value) == "The level must be between 0.01 and 10,00,000."


def test_batch_signals_match_the_single_endpoint(client):  # BUG-11
    one = client.get("/api/signal/NABIL")
    many = client.get("/api/signals?t=NABIL,nabil,../x,ZZZZZ").get_json()["signals"]
    assert set(many) == {"NABIL", "ZZZZZ"}
    assert many["NABIL"] == one.get_json() and many["ZZZZZ"]["signal"] is None
