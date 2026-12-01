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


# --- After hours NEPSE can answer with only part of its data (QA BUG-15) ---------------
FULL_CLOSED = {"available": True, "reason": None, "market_open": False, "index": {"value": 2622.0},
               "breadth": {"advancing": 1}, "losers": [{"ticker": "NICEF"}], "n": "full"}
FULL_OPEN = dict(FULL_CLOSED, market_open=True)
PARTIAL = {"available": True, "reason": None, "market_open": None, "index": None, "breadth": None,
           "losers": [], "gainers": [{"ticker": "CREST"}], "n": "partial"}


@pytest.mark.parametrize("cached, stale", [(FULL_CLOSED, False), (FULL_OPEN, True)])
def test_partial_answer_never_replaces_a_complete_snapshot(monkeypatch, cached, stale):
    monkeypatch.setattr(L, "_cache", {"data": dict(cached, stale=False), "ts": time.time()})
    monkeypatch.setattr(L, "fetch_live_snapshot", lambda: dict(PARTIAL))
    out = L.get_live_snapshot(force=True)
    assert out["n"] == "full" and out["losers"] == [{"ticker": "NICEF"}]
    assert bool(out.get("stale")) is stale
    assert L._cache["data"]["n"] == "full"


def test_partial_answer_is_used_when_nothing_complete_is_cached(monkeypatch):
    monkeypatch.setattr(L, "_cache", {"data": None, "ts": 0.0})
    monkeypatch.setattr(L, "fetch_live_snapshot", lambda: dict(PARTIAL))
    assert L.get_live_snapshot()["n"] == "partial"


def test_complete_answer_replaces_the_cache(monkeypatch):
    monkeypatch.setattr(L, "_cache", {"data": dict(FULL_CLOSED), "ts": 0.0})
    monkeypatch.setattr(L, "fetch_live_snapshot", lambda: dict(FULL_OPEN, n="new"))
    assert L.get_live_snapshot(force=True)["n"] == "new"


# --- Cold start: pages that only add live prices never wait for NEPSE (QA BUG-02) ------
def test_quote_lookup_does_not_wait_for_the_first_fetch(fake_fetch):
    t0 = time.time()
    assert L.get_live_quote("NABIL") is None            # nothing cached yet: no live price
    assert time.time() - t0 < 0.2                       # ...and no 0.5 s wait for "NEPSE"
    time.sleep(0.8)
    assert len(fake_fetch) == 1                         # the fetch it started has finished
    assert L._cache["data"]["n"] == 1


def test_warm_up_fills_the_cache_in_the_background(fake_fetch):
    L.warm_in_background()
    assert L._cache["data"] is None                     # returned at once
    time.sleep(0.8)
    assert L._cache["data"]["n"] == 1
    L.warm_in_background()                              # already warm: no second fetch
    time.sleep(0.1)
    assert len(fake_fetch) == 1


# --- A refresh that never finishes must not hold live data back forever ------------------
def test_first_request_stops_waiting_for_a_stuck_refresh(monkeypatch):
    release = threading.Event()
    monkeypatch.setattr(L, "fetch_live_snapshot", lambda: release.wait(5) and {"available": True, "n": "late"})
    monkeypatch.setattr(L, "_cache", {"data": None, "ts": 0.0})
    monkeypatch.setattr(L, "FIRST_FETCH_WAIT_SECONDS", 0.3)
    L.warm_in_background()                                 # this refresh hangs
    t0 = time.time()
    out = L.get_live_snapshot()
    assert time.time() - t0 < 1 and out.get("loading")     # answered "still loading", didn't hang
    release.set()


def test_stuck_refresh_is_reported_and_replaced(monkeypatch, caplog):
    release = threading.Event()
    calls = []
    def fetch():
        calls.append(1)
        if len(calls) == 1:
            release.wait(5)                                # the first refresh is stuck
        return {"available": True, "reason": None, "n": len(calls)}
    monkeypatch.setattr(L, "fetch_live_snapshot", fetch)
    monkeypatch.setattr(L, "_cache", {"data": None, "ts": 0.0})
    monkeypatch.setattr(L, "STUCK_AFTER_SECONDS", 0.2)
    monkeypatch.setitem(L._refresh_state, "reported", 0.0)
    L.warm_in_background()
    time.sleep(0.4)
    with caplog.at_level("ERROR"):
        L.warm_in_background()                             # sees the stuck one, replaces the lock
    assert "refresh stuck" in caplog.text
    L.warm_in_background()                                 # a fresh refresh can now run
    time.sleep(0.3)
    assert L._cache["data"]["n"] == 2
    release.set()
