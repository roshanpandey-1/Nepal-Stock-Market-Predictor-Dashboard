"""Foundation UI: shared Jinja macros and the stylesheet order in base.html."""
from pathlib import Path

import pytest
from jinja2 import Environment, FileSystemLoader

TEMPLATES = Path(__file__).resolve().parents[1] / "app" / "frontend" / "templates"
CSS = TEMPLATES.parent / "static" / "css"


@pytest.fixture(scope="module")
def ui():
    env = Environment(loader=FileSystemLoader(str(TEMPLATES)), autoescape=True)
    return env.get_template("_ui.html").module


def test_change_up_down_flat_and_missing(ui):
    up = str(ui.change(1.234))
    assert "chg-up" in up and "▲" in up and "+1.23%" in up
    down = str(ui.change(-0.5))
    assert "chg-down" in down and "▼" in down and "−0.50%" in down and "-0.50" not in down
    flat = str(ui.change(0))
    assert "chg-flat" in flat and "0.00%" in flat and "▲" not in flat and "▼" not in flat
    assert "—" in str(ui.change(None))


def test_change_with_points(ui):
    out = str(ui.change(-1.5, value=-31.456))
    assert "−31.46 (−1.50%)" in out


def test_provenance_labels_and_unknown_kind(ui):
    assert "Reported" in str(ui.provenance("data"))
    assert "basis-model" in str(ui.provenance("model")) and "Model" in str(ui.provenance("model"))
    assert str(ui.provenance("made-up")).strip() == ""


def test_reliability_escapes_and_handles_missing(ui):
    out = str(ui.reliability({"level": "no_edge", "label": "No edge", "caveat": "<b>x</b>"}))
    assert "lvl-no_edge" in out and "&lt;b&gt;" in out
    assert "—" in str(ui.reliability(None))


def test_figure_never_invents_a_value(ui):
    assert "—" in str(ui.figure("Close", None))
    out = str(ui.figure("Close", "1,234.50", prov="data", small=True))
    assert "1,234.50" in out and "prov-data" in out and "stat-tile sm" in out


def test_as_of_marks_stale(ui):
    assert "As of 2026-10-30" in str(ui.as_of("2026-10-30"))
    assert "stale" in str(ui.as_of("2026-10-01", stale=True))
    assert str(ui.as_of(None)).strip() == ""


def test_base_links_stylesheets_in_order():
    html = (TEMPLATES / "base.html").read_text(encoding="utf-8")
    order = [html.index(f"css/{n}.css") for n in ("tokens", "base", "components", "legacy")]
    assert order == sorted(order)
    assert html.index("bootstrap.min.css") < order[0]
    assert "css/main.css" not in html
    assert "fonts/fonts.css" in html and "fonts.googleapis" not in html   # self-hosted font (QA BUG-14)
    for n in ("tokens", "base", "components", "legacy"):
        assert (CSS / f"{n}.css").is_file()


def test_tokens_cover_both_themes():
    t = (CSS / "tokens.css").read_text(encoding="utf-8")
    assert ':root[data-theme="dark"]' in t and "prefers-color-scheme: dark" in t
    for legacy_name in ("--accent", "--green", "--red", "--amber", "--border", "--card-bg", "--text-dim"):
        assert f"{legacy_name}:" in t, legacy_name


# ---------------- the dashboard page itself ----------------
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


def test_dashboard_keeps_every_section_and_hook(client):
    html = client.get("/").get_data(as_text=True)
    # hooks charts.js and dashboard.js fill from /api/live, /api/news and /api/me/portfolio
    for hook in ('id="live-panel"', 'id="indices-strip"', 'id="live-status"', 'id="live-body"',
                 'id="index-chart"', 'id="index-mode"', 'data-mode="candle"', 'lightweight-charts@5.2.1', 'id="gainers-body"', 'id="losers-body"', 'id="subindex-panel"',
                 'id="turnover-panel"', 'id="active-tabs"', 'id="breadth-modal"', 'id="dash-news"',
                 'id="pf-card"', 'id="quick-search"', "js/dashboard.js", "css/dashboard.css"):
        assert hook in html, hook
    # model reliability and limitations are still on the home page
    assert "Sector models" in html and "Treat every signal as an experiment" in html
    # nothing on the page claims figures the site doesn't have
    for absent in ("Market Cap", "Transactions", "1W", "Good Morning, Investor"):
        assert absent not in html, absent


def _section_labels(html, start_marker, end_marker):
    import re
    part = html[html.index(start_marker):]
    part = part[:part.index(end_marker)]
    return re.findall(r'<span(?: class="side-text")?>(Market|Stocks|News|Signals|My NEPSE)</span>', part)


@pytest.mark.parametrize("path", ["/", "/news", "/screener", "/backtest", "/login"])
def test_rail_and_bottom_bar_list_the_same_five_sections(client, path):
    html = client.get(path).get_data(as_text=True)
    five = ["Market", "Stocks", "News", "Signals", "My NEPSE"]
    assert _section_labels(html, 'class="sidebar"', "</aside>") == five
    assert _section_labels(html, 'class="bottom-nav"', "</nav>") == five
    # the session line is on every page, and the scrolling ticker is gone
    assert 'id="nav-index-status"' in html and "ticker-strip" not in html
    # the search palette knows the pages
    assert 'id="nav-pages"' in html and "Signals and testing" in html


def test_current_section_is_marked(client):
    html = client.get("/screener").get_data(as_text=True)
    rail = html[html.index('class="sidebar"'):html.index("</aside>")]
    assert 'class="side-sublink active" href="/screener" aria-current="page"' in rail
    bar = html[html.index('class="bottom-nav"'):]
    assert 'class="active" href="/screener"' in bar


def test_shell_stylesheets_load_after_legacy(client):
    html = client.get("/").get_data(as_text=True)
    assert "css/layout.css" in html and html.index("css/legacy.css") < html.index("css/layout.css")


# ---------------- news page: 25 per page ----------------
def _fake_news(n):
    return {"source": "ShareSansar", "updated_at": "2026-11-26T09:00:00", "count": n,
            "items": [{"title": f"Item {i}", "url": f"https://www.sharesansar.com/x/{i}", "date": "2026-11-26",
                       "kind": "announcement", "category": "other", "category_label": "Other",
                       "ticker": None, "source": "ShareSansar", "note": None} for i in range(1, n + 1)]}


def test_news_shows_25_per_page_with_working_pages(client, monkeypatch):
    from ml.analysis import external
    monkeypatch.setattr(external, "announcements", lambda *a, **k: _fake_news(60))
    first = client.get("/news").get_data(as_text=True)
    assert first.count('rel="noopener">Item ') == 25 and ">Item 1<" in first and ">Item 26<" not in first
    assert "Showing 1–25 of 60" in first and 'aria-current="page">1<' in first
    third = client.get("/news?page=3").get_data(as_text=True)
    assert third.count('rel="noopener">Item ') == 10 and ">Item 51<" in third and "Showing 51–60 of 60" in third
    # out-of-range and junk page numbers fall back to a real page
    assert ">Item 51<" in client.get("/news?page=99").get_data(as_text=True)
    assert ">Item 1<" in client.get("/news?page=abc").get_data(as_text=True)


def test_news_page_links_keep_the_filters(client, monkeypatch):
    from ml.analysis import external
    monkeypatch.setattr(external, "announcements", lambda *a, **k: _fake_news(60))
    html = client.get("/news?kind=announcement&category=other&q=bank").get_data(as_text=True)
    assert "/news?kind=announcement&amp;category=other&amp;q=bank&amp;page=2#news-list" in html


def test_news_single_page_has_no_pager(client, monkeypatch):
    from ml.analysis import external
    monkeypatch.setattr(external, "announcements", lambda *a, **k: _fake_news(7))
    html = client.get("/news").get_data(as_text=True)
    assert 'class="pager news-pager"' not in html and "Showing 1–7 of 7" in html


def test_every_home_block_carries_a_date(client):
    html = client.get("/").get_data(as_text=True)
    for hook in ('id="idx-note"', 'id="movers-source"', 'id="losers-source"', 'id="sector-source"',
                 'id="active-source"', 'id="news-asof"', 'id="breadth-asof"', 'id="chart-figure"'):
        assert hook in html, hook
    # phones switch between gainers and losers instead of stacking both
    assert 'class="seg-tabs movers-switch"' in html and 'data-show="gainers"' in html


# ---------------- research pages ----------------
def test_screener_has_side_filters_sheet_controls_and_sticky_results(client):
    html = client.get("/screener").get_data(as_text=True)
    for hook in ('id="scr-filters"', 'id="scr-form"', 'id="scr-open-filters"', 'id="scr-backdrop"', 'id="scr-sheet-done"',
                 'id="scr-reset"', 'id="scr-presets"', 'id="scr-table"', 'class="scr-scroll"', "css/research.css"):
        assert hook in html, hook


def test_news_groups_by_day_with_category_and_company_chips(client, monkeypatch):
    from ml.analysis import external
    data = _fake_news(3)
    data["items"][0]["date"] = "2026-11-27"
    data["items"][0]["ticker"] = "NABIL"
    monkeypatch.setattr(external, "announcements", lambda *a, **k: data)
    monkeypatch.setattr(external, "categories", lambda *a, **k: [("other", "Other", 3)])
    html = client.get("/news").get_data(as_text=True)
    assert html.index(">2026-11-27<") < html.index(">2026-11-26<")
    assert 'class="news-ticker" href="/stock/NABIL"' in html
    assert 'class="chip-link active" href="/news"' in html and "/news?category=other" in html


def test_news_empty_state_offers_to_clear_filters(client, monkeypatch):
    from ml.analysis import external
    empty = _fake_news(0)
    monkeypatch.setattr(external, "announcements", lambda *a, **k: empty)
    html = client.get("/news?q=zzz").get_data(as_text=True)
    assert "No headlines match these filters." in html and "Clear filters" in html


def test_daily_report_reads_as_a_bulletin(client):
    r = client.get("/market-report")
    html = r.get_data(as_text=True)
    assert r.status_code == 200
    if "No report yet" in html:
        return
    for hook in ("The session in brief", 'class="breadth-bar"', "Sectors on the day", 'class="sector-bars"'):
        assert hook in html, hook


# ---------------- My NEPSE and account pages ----------------
def _sign_in(c):
    c.get("/register")
    with c.session_transaction() as s:
        tok = s["csrf"]
    c.post("/register", data={"email": "ui.check@gmail.com", "password": "Correct-horse1",
                              "confirm": "Correct-horse1", "csrf_token": tok})


@pytest.mark.parametrize("path,active", [("/watchlist", "Watchlist"), ("/portfolio", "Portfolio"), ("/alerts", "Alerts")])
def test_my_nepse_pages_share_one_header(client, path, active):
    _sign_in(client)
    html = client.get(path).get_data(as_text=True)
    assert 'class="mn-head"' in html and 'id="pf-tiles"' in html
    for hook in ('id="pf-value"', 'id="pf-day"', 'id="pf-pl"', 'id="pf-count"'):
        assert hook in html, hook
    assert f'aria-current="page">{active}</a>' in html
    if path != "/portfolio":
        assert "js/my_nepse.js" in html


def test_portfolio_uses_a_sector_bar_not_a_doughnut(client):
    _sign_in(client)
    html = client.get("/portfolio").get_data(as_text=True)
    assert 'id="sector-bar"' in html and 'id="sector-chart"' not in html and 'id="holdings-wrap"' in html


def test_account_styles_load_on_every_page(client):
    for path in ("/login", "/register", "/"):
        assert "css/account.css" in client.get(path).get_data(as_text=True)
