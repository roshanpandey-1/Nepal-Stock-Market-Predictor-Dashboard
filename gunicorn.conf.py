"""Gunicorn settings, read automatically when gunicorn starts in this folder (Render runs
`gunicorn run:app --bind 0.0.0.0:$PORT --timeout 120`; command-line flags still win).

Threads let one worker serve several requests at once. Without them a single slow request,
for example a live NEPSE call waiting up to ~30 s on a server outside Nepal, blocked every
other request, including Render's health checks, and Render restarted the app.
Threads share one process, so memory stays the same as a single worker.
"""
worker_class = "gthread"
workers = 1
threads = 8
timeout = 120
graceful_timeout = 30
keepalive = 5


def post_worker_init(worker):
    """Once this worker has finished loading the app, start the live-data keeper: the first
    NEPSE fetch now, then regular refreshes, so a visitor never finds days-old data."""
    try:
        from app import _warm_live_data
        _warm_live_data()
    except Exception:  # never stop the worker over live data
        worker.log.exception("could not start the live data warm-up")
