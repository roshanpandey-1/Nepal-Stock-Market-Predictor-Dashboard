"""Live data must not be imported from request threads.

Importing ml.scraper.live_market (and the NEPSE library) lazily inside request handlers
let several gunicorn threads import at once; on Python 3.11 that produced a
_DeadlockError on every /api/live request until the server restarted (Render, 2026-12-01).
"""
import ast
import inspect
import threading

import pytest

from app.backend import api, routes
from ml.scraper import live_market


def _function_level_imports(module, name):
    tree = ast.parse(inspect.getsource(module))
    found = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for inner in ast.walk(node):
                if isinstance(inner, ast.ImportFrom) and inner.module and name in inner.module:
                    found.append((node.name, inner.module))
                if isinstance(inner, ast.Import) and any(name in a.name for a in inner.names):
                    found.append((node.name, name))
    return found


def test_live_module_loaded_with_the_api():
    assert api._live_market() is live_market


@pytest.mark.parametrize("module", [api, routes])
def test_handlers_do_not_import_live_market(module):
    assert _function_level_imports(module, "live_market") == []


def test_nepse_library_not_imported_inside_functions():
    assert _function_level_imports(live_market, "nepse") == []


def test_missing_library_is_an_import_error(monkeypatch):
    monkeypatch.setattr(live_market, "_client", None)
    monkeypatch.setattr(live_market, "_Nepse", None)
    monkeypatch.setattr(live_market, "_NEPSE_IMPORT_ERROR", "ModuleNotFoundError: No module named 'nepse'")
    with pytest.raises(ImportError):
        live_market._get_client()


def test_concurrent_live_requests_never_report_a_deadlock(monkeypatch):
    from app import create_app
    monkeypatch.setattr(live_market, "get_live_snapshot",
                        lambda *a, **k: {"available": True, "index": None, "gainers": [], "losers": []})
    app = create_app()
    app.config.update(TESTING=True)
    results, start = [], threading.Barrier(8)

    def hit():
        client = app.test_client()
        start.wait()
        results.append(client.get("/api/live").get_json())

    threads = [threading.Thread(target=hit) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert len(results) == 8
    assert all(r["available"] for r in results), results
