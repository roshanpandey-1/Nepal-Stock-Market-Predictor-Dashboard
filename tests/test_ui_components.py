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
    assert "IBM+Plex+Sans" in html
    for n in ("tokens", "base", "components", "legacy"):
        assert (CSS / f"{n}.css").is_file()


def test_tokens_cover_both_themes():
    t = (CSS / "tokens.css").read_text(encoding="utf-8")
    assert ':root[data-theme="dark"]' in t and "prefers-color-scheme: dark" in t
    for legacy_name in ("--accent", "--green", "--red", "--amber", "--border", "--card-bg", "--text-dim"):
        assert f"{legacy_name}:" in t, legacy_name
