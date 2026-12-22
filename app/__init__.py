import logging
import os
import secrets
from datetime import timedelta
from pathlib import Path

from flask import Flask

logger = logging.getLogger(__name__)


def _database_uri():
    """DATABASE_URL (Postgres on Render) or a local SQLite file for development.

    Render/Heroku-style `postgres://` URLs are rewritten for SQLAlchemy. Returns
    (uri, ephemeral): `ephemeral` is True when we fell back to SQLite on a host
    whose disk is wiped on every deploy, so the UI can warn about it.
    """
    url = os.environ.get("DATABASE_URL", "").strip()
    if url:
        if url.startswith("postgres://"):
            url = "postgresql://" + url[len("postgres://"):]
        if url.startswith("postgresql://"):
            url = "postgresql+psycopg2://" + url[len("postgresql://"):]
        return url, False
    path = Path(os.environ.get("SQLITE_PATH", "instance/accounts.db"))
    path.parent.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{path.resolve()}", bool(os.environ.get("RENDER"))


def create_app(test_config=None):
    # Pages and assets live in app/frontend so the browser side is one folder.
    # static_url_path stays "/static", so every URL on the site is unchanged.
    app = Flask(__name__, template_folder="frontend/templates",
                static_folder="frontend/static", static_url_path="/static")
    # "/stock/NABIL/" and "/stock/NABIL" are the same page (QA BUG-05). Set before any
    # route is registered: rules take this default when they are added.
    app.url_map.strict_slashes = False

    secret = os.environ.get("SECRET_KEY")
    if not secret:
        # A random per-process key is safe but logs everyone out on every restart.
        # Never fall back to a fixed, public string.
        secret = secrets.token_hex(32)
        logger.warning("SECRET_KEY is not set; using a temporary key (sessions reset on restart).")
    app.secret_key = secret

    uri, ephemeral = _database_uri()
    on_render = bool(os.environ.get("RENDER"))
    app.config.update(
        SQLALCHEMY_DATABASE_URI=uri,
        SQLALCHEMY_ENGINE_OPTIONS={"pool_pre_ping": True, "pool_recycle": 280},
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        DB_EPHEMERAL=ephemeral,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=on_render,
        # Signed-in sessions last one day from login (also enforced in accounts.current_user,
        # because Flask would otherwise extend the cookie on every request).
        PERMANENT_SESSION_LIFETIME=timedelta(days=1),
        GOOGLE_ENABLED=bool(os.environ.get("GOOGLE_CLIENT_ID") and os.environ.get("GOOGLE_CLIENT_SECRET")),
    )
    if test_config:
        app.config.update(test_config)

    if on_render:
        # Render terminates TLS in front of gunicorn; trust its forwarded headers so
        # url_for(_external=True) (the Google callback URL) is https.
        from werkzeug.middleware.proxy_fix import ProxyFix
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

    from app.backend.routes import main
    from app.backend.api import api
    app.register_blueprint(main)
    app.register_blueprint(api, url_prefix="/api")

    @app.route("/healthz")
    def healthz():
        # Tiny, database-free page for uptime pingers (keeps Render's free
        # plan from sleeping) and Render's own health check.
        return "ok", 200, {"Cache-Control": "no-store", "Content-Type": "text/plain"}

    _site_files(app)
    _init_accounts(app)
    _log_slow_requests(app)
    _security_headers(app, https=on_render)
    if on_render or os.environ.get("WARM_CACHE") == "1":
        _warm_market_table()
        # the live-data warm-up starts from gunicorn's post_worker_init hook instead
        # (gunicorn.conf.py), once the app has finished loading
    return app


# Content Security Policy, sent in report-only mode first: browsers log what it would block
# without blocking it, so a missed source can't break a page. Switch the header name to
# "Content-Security-Policy" once the browser console stays clean.
CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
    "font-src 'self' data:",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self' https://accounts.google.com",
])
# Pages that show one person's data. Responses to signed-in visitors are also kept out of
# caches, since every page shows the account name in the top bar.
PRIVATE_PREFIXES = ("/api/me", "/portfolio", "/watchlist", "/alerts", "/profile",
                    "/login", "/register", "/logout", "/forgot", "/reset", "/auth")


ROBOTS_TXT = """User-agent: *
Disallow: /api/
Disallow: /portfolio
Disallow: /watchlist
Disallow: /alerts
Disallow: /profile
"""


def _site_files(app):
    """favicon, robots.txt and a styled 404 page (QA BUG-04, 06, 05)."""
    from flask import jsonify, redirect, render_template, request, url_for

    @app.route("/favicon.ico")
    def favicon():
        return redirect(url_for("static", filename="favicon.svg"), code=301)

    @app.route("/robots.txt")
    def robots():
        return ROBOTS_TXT, 200, {"Content-Type": "text/plain; charset=utf-8"}

    @app.errorhandler(404)
    def not_found(_exc):
        if request.path.startswith("/api/"):
            return jsonify({"ok": False, "error": "Not found."}), 404
        return render_template("404.html"), 404


def _security_headers(app, https=False):
    """Security headers on every response (QA BUG-01) and no caching of private data (BUG-18)."""
    from flask import request, session

    @app.after_request
    def _add_headers(response):
        h = response.headers
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("X-Frame-Options", "DENY")
        h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
        h.setdefault("Content-Security-Policy-Report-Only", CSP)
        if https:
            h.setdefault("Strict-Transport-Security", "max-age=31536000")
        if not request.path.startswith("/static/") and (
                request.path.startswith(PRIVATE_PREFIXES) or session.get("uid")):
            h["Cache-Control"] = "no-store, private"
            h["Pragma"] = "no-cache"
        return response


SLOW_REQUEST_SECONDS = float(os.environ.get("SLOW_REQUEST_SECONDS", "3"))


def _log_slow_requests(app):
    """One log line for any request slower than SLOW_REQUEST_SECONDS, e.g.
    `slow_request method=GET path=/api/me/portfolio status=200 seconds=7.41`.
    The access log only shows requests that finish; this names the slow ones by path and time,
    which is what was missing when a stuck NEPSE call froze the site."""
    import time as _time

    from flask import g, request

    @app.before_request
    def _start_timer():
        g._t0 = _time.perf_counter()

    @app.after_request
    def _report_slow(response):
        t0 = g.pop("_t0", None)
        if t0 is not None and not request.path.startswith("/static/"):
            secs = _time.perf_counter() - t0
            if secs >= SLOW_REQUEST_SECONDS:
                logger.warning("slow_request method=%s path=%s status=%s seconds=%.2f",
                               request.method, request.path, response.status_code, secs)
        return response


def _warm_live_data():
    """Sign in to NEPSE, fetch the first live snapshot, and keep it fresh in the background
    (every minute in trading hours, every 30 minutes otherwise) even with no visitors.

    Called by gunicorn's post_worker_init hook, after the app has finished importing.
    Starting it inside create_app (while the worker was still importing the app) left
    /api/live waiting indefinitely after the 2026-12-01 deploy."""
    try:
        from app.backend.api import _live_market
        _live_market().start_keeper()   # first fetch now, then on a schedule
    except Exception:
        logger.exception("could not start the live data warm-up")


def _warm_market_table():
    """Read every stock file once in the background right after start-up, so the first
    visitor to a stock page or the screener does not wait for it (several seconds on a
    small instance). Failures are only logged; the pages build the table on demand anyway."""
    import threading

    def work():
        try:
            from app.backend.routes import DATA_DIR
            from ml.analysis import market
            market.stock_table(DATA_DIR)
            logger.info("market table warmed")
        except Exception:
            logger.exception("could not warm the market table")

    threading.Thread(target=work, name="warm-market-table", daemon=True).start()


def _init_accounts(app):
    """Accounts are optional infrastructure: if anything here fails the public
    dashboard still starts and serves."""
    from app.backend.database import db, ensure_schema
    from app.backend.accounts import acct
    db.init_app(app)
    app.register_blueprint(acct)

    if app.config["GOOGLE_ENABLED"]:
        from authlib.integrations.flask_client import OAuth
        oauth = OAuth(app)
        oauth.register(
            name="google",
            client_id=os.environ["GOOGLE_CLIENT_ID"],
            client_secret=os.environ["GOOGLE_CLIENT_SECRET"],
            server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
            client_kwargs={"scope": "openid email profile"},
        )
        app.extensions["oauth_client"] = oauth

    with app.app_context():
        try:
            db.create_all()
            ensure_schema(db.engine)
        except Exception:
            logger.exception("Could not create/connect to the accounts database; "
                             "login pages will show an 'unavailable' message.")
    if app.config["DB_EPHEMERAL"]:
        logger.warning("DATABASE_URL is not set on Render: accounts use a local SQLite file "
                       "that is wiped on every deploy.")
