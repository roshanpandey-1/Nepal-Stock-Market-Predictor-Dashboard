"""The live NEPSE snapshot cache: one refresh at a time, and no page waits once data exists."""
import threading
import time

import pytest

from ml.scraper import live_market as L


@pytest.fixture
def fake_fetch(monkeypatch):
    calls = []

    def fetch():
        calls.append(time.time())
        time.sleep(0.5)                      # NEPSE is slow
        return {"available": True, "reason": None, "n": len(calls)}

    monkeypatch.setattr(L, "fetch_live_snapshot", fetch)
    monkeypatch.setattr(L, "_cache", {"data": None, "ts": 0.0})
    return calls


def _run_concurrently(n, fn):
    out = []
    threads = [threading.Thread(target=lambda: out.append(fn())) for _ in range(n)]
    t0 = time.time()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return out, time.time() - t0


def test_first_requests_share_one_fetch(fake_fetch):
    out, _ = _run_concurrently(6, L.get_live_snapshot)
    assert len(fake_fetch) == 1 and all(o["n"] == 1 for o in out)


def test_expired_cache_is_served_at_once_and_refreshed_once_in_the_background(fake_fetch):
    L.get_live_snapshot()                                     # first fill (waits once)
    L._cache["ts"] -= L.CACHE_TTL_SECONDS + 1                 # now expired
    out, took = _run_concurrently(6, L.get_live_snapshot)
    assert took < 0.3                                         # nobody waited for NEPSE
    assert all(o["n"] == 1 for o in out)                      # everyone got the existing snapshot
    time.sleep(0.8)
    assert len(fake_fetch) == 2                               # exactly one background refresh
    assert L.get_live_snapshot()["n"] == 2


def test_very_old_data_is_marked_stale_while_refreshing(fake_fetch, monkeypatch):
    L.get_live_snapshot()
    monkeypatch.setattr(L, "fetch_live_snapshot", lambda: {"available": False, "reason": "blocked"})
    L._cache["ts"] -= 10 * L.CACHE_TTL_SECONDS
    assert L.get_live_snapshot()["stale"] is True
    time.sleep(0.2)
