"""User accounts, watchlist and portfolio.

Everything here sits behind a login. Public pages (dashboard, stock pages,
backtest) never touch the database, so they keep working even if
the database is unreachable.

Auth: email + password (hashed with werkzeug) and optional Google sign-in
(enabled only when GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are set). Every
state-changing request needs a CSRF token (form field or X-CSRF-Token header).
"""
import logging
import random
import re
import secrets
import threading
import time
from datetime import datetime
from functools import wraps
from urllib.parse import urlparse

from flask import (Blueprint, current_app, flash, g, jsonify, redirect,
                   render_template, request, session, url_for)
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from werkzeug.security import check_password_hash, generate_password_hash

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from . import mailer
from .database import AlertRule, Holding, SearchHistory, User, WatchlistItem, db
from . import insights
from . import portfolio_utils as pu

logger = logging.getLogger(__name__)
acct = Blueprint("acct", __name__)

# Sign-up is limited to Gmail addresses (so they can also use Google sign-in).
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]+@gmail\.com$", re.IGNORECASE)
TICKER_RE = re.compile(r"^[A-Z0-9]{1,15}$")
MAX_WATCHLIST = 100
MAX_HOLDINGS = 500
MAX_QTY = 10_000_000
DELETE_CONFIRM_WORD = "CONFIRM"  # typed in the profile page to delete an account
SEARCH_HISTORY_SHOWN = 5
SEARCH_HISTORY_KEPT = 20  # older rows are pruned; extra ones feed the stock ideas
MIN_PASSWORD = 8


def password_problem(pw):
    """Return a message if `pw` breaks the password rules, else None."""
    if len(pw) < MIN_PASSWORD or len(pw) > 128:
        return f"Use a password of {MIN_PASSWORD}-128 characters."
    if not any(c.isupper() for c in pw):
        return "Password needs at least one capital letter."
    if not any(c.isdigit() for c in pw):
        return "Password needs at least one number."
    if not any(not c.isalnum() and not c.isspace() for c in pw):
        return "Password needs at least one special character (e.g. ! @ # $ %)."
    return None

# --- login throttle (per process; enough to slow down password guessing) ------
# Two limits: per (address, email) and per email from anywhere, so rotating addresses
# does not give unlimited guesses at one account. The address is request.remote_addr,
# which ProxyFix sets from Render's proxy; the raw X-Forwarded-For header is not used
# because a client can put anything in it.
_FAILS = {}
_FAILS_LOCK = threading.Lock()
_FAIL_LIMIT = 5             # per address and email
_FAIL_LIMIT_EMAIL = 20      # per email, all addresses together
_FAIL_WINDOW = 600
_FAILS_MAX_KEYS = 10_000    # prune old entries beyond this so the table cannot grow forever


def _throttle_keys(email):
    e = (email or "").strip().lower()
    return (("ip", request.remote_addr or "?", e), ("email", e))


def _recent(key, now):
    hits = [t for t in _FAILS.get(key, []) if now - t < _FAIL_WINDOW]
    if hits:
        _FAILS[key] = hits
    else:
        _FAILS.pop(key, None)
    return hits


def _too_many_attempts(email):
    now = time.time()
    ip_key, email_key = _throttle_keys(email)
    with _FAILS_LOCK:
        return (len(_recent(ip_key, now)) >= _FAIL_LIMIT
                or len(_recent(email_key, now)) >= _FAIL_LIMIT_EMAIL)


def _record_failure(email):
    now = time.time()
    with _FAILS_LOCK:
        for key in _throttle_keys(email):
            _FAILS.setdefault(key, []).append(now)
        if len(_FAILS) > _FAILS_MAX_KEYS:
            for key in list(_FAILS):
                _recent(key, now)


def _clear_failures(email):
    with _FAILS_LOCK:
        for key in _throttle_keys(email):
            _FAILS.pop(key, None)


# --- session, CSRF, current user ------------------------------------------------
def csrf_token():
    if "csrf" not in session:
        session["csrf"] = secrets.token_hex(16)
    return session["csrf"]


SESSION_MAX_AGE = 24 * 60 * 60       # seconds a sign-in lasts, counted from login


def _session_fresh():
    started = session.get("login_at")
    return isinstance(started, (int, float)) and 0 <= time.time() - started <= SESSION_MAX_AGE


def current_user():
    if "user" in g:
        return g.user
    g.user = None
    uid = session.get("uid")
    if uid and not _session_fresh():
        session.clear()             # older than a day: sign in again
        uid = None
    if uid:
        try:
            g.user = db.session.get(User, uid)
        except SQLAlchemyError:
            logger.warning("Could not load the signed-in user (database unreachable?)")
            db.session.rollback()
        if g.user is None:
            session.pop("uid", None)
    return g.user


@acct.app_context_processor
def inject_account_context():
    return {
        "current_user": current_user(),
        "csrf_token": csrf_token,
        "google_enabled": bool(current_app.config.get("GOOGLE_ENABLED")),
        "db_ephemeral": bool(current_app.config.get("DB_EPHEMERAL")),
    }


def _wants_json():
    return request.path.startswith("/api/")


@acct.before_request
def _check_csrf():
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        sent = request.form.get("csrf_token") or request.headers.get("X-CSRF-Token") or ""
        if not sent or not secrets.compare_digest(sent, session.get("csrf", "")):
            if _wants_json():
                return jsonify({"ok": False, "error": "Invalid or missing CSRF token. Reload the page."}), 400
            return render_template("account_message.html", title="Session expired",
                                   message="Your form expired. Go back, reload the page and try again."), 400


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if current_user() is None:
            if _wants_json():
                return jsonify({"ok": False, "error": "Please log in first."}), 401
            return redirect(url_for("acct.login", next=request.full_path.rstrip("?")))
        return view(*args, **kwargs)
    return wrapped


@acct.errorhandler(SQLAlchemyError)
def _db_down(exc):
    db.session.rollback()
    logger.exception("Database error")
    if _wants_json():
        return jsonify({"ok": False, "error": "Accounts are temporarily unavailable. Try again shortly."}), 503
    return render_template("account_message.html", title="Accounts unavailable",
                           message="Accounts are temporarily unavailable. The rest of the site still works."), 503


def _safe_next(target):
    """Only allow same-site relative redirects after login."""
    if not target:
        return url_for("main.dashboard")
    parts = urlparse(target)
    if parts.scheme or parts.netloc or not target.startswith("/") or target.startswith("//"):
        return url_for("main.dashboard")
    return target


def _start_session(user):
    session.clear()
    session["uid"] = user.id
    session["csrf"] = secrets.token_hex(16)
    session["login_at"] = int(time.time())
    session.permanent = True
    g.user = user


# --- register / login / logout ------------------------------------------------
def _suggest_emails(email, limit=3):
    """Up to `limit` free Gmail addresses close to a taken one."""
    local = email.split("@", 1)[0]
    base = re.sub(r"[^a-z0-9._]", "", local.lower())[:40] or "user"
    year = datetime.now().year
    pool = {f"{base}{random.randint(10, 99)}", f"{base}{random.randint(100, 999)}",
            f"{base}.{year}", f"{base}_{random.randint(10, 99)}",
            f"{base}{year % 100}", f"{base}.nepse", f"{base}.{random.randint(1, 9)}"}
    cands = [f"{c}@gmail.com" for c in sorted(pool)]
    taken = {u.email for u in User.query.filter(User.email.in_(cands)).all()}
    free = [c for c in cands if c not in taken]
    random.shuffle(free)
    return free[:limit]


@acct.route("/register", methods=["GET", "POST"])
def register():
    if current_user():
        return redirect(url_for("acct.portfolio"))
    nxt = request.values.get("next", "")
    errors, suggestions = {}, []
    if request.method == "POST":
        email = (request.form.get("email") or "").strip().lower()
        name = (request.form.get("name") or "").strip()[:80] or None
        password = request.form.get("password") or ""
        confirm = request.form.get("confirm") or ""
        if not EMAIL_RE.match(email) or len(email) > 254:
            errors["email"] = "Use a Gmail address, like name@gmail.com."
        elif User.query.filter_by(email=email).first():
            errors["email"] = "That email is already registered."
            suggestions = _suggest_emails(email)
        if password_problem(password):
            errors["password"] = password_problem(password)
        elif password.lower() == email:
            errors["password"] = "The password can't be the same as your email."
        if "password" not in errors and confirm != password:
            errors["confirm"] = "Passwords don't match."
        if not errors:
            user = User(email=email, name=name, password_hash=generate_password_hash(password))
            db.session.add(user)
            try:
                db.session.commit()
            except IntegrityError:  # lost a race with another sign-up
                db.session.rollback()
                errors["email"] = "That email is already registered."
                suggestions = _suggest_emails(email)
            else:
                _start_session(user)
                return redirect(_safe_next(nxt))
    return render_template("register.html", next=nxt, errors=errors, suggestions=suggestions)


@acct.route("/login", methods=["GET", "POST"])
def login():
    if current_user():
        return redirect(_safe_next(request.args.get("next")))
    nxt = request.values.get("next", "")
    if request.method == "POST":
        email = (request.form.get("email") or "").strip().lower()
        password = request.form.get("password") or ""
        if _too_many_attempts(email):
            flash("Too many failed attempts. Wait a few minutes and try again.", "error")
        else:
            user = User.query.filter_by(email=email).first()
            # compare against a dummy hash when the user doesn't exist, so timing doesn't leak it
            ok = check_password_hash(user.password_hash, password) if user and user.password_hash \
                else (check_password_hash(_DUMMY_HASH, password) and False)
            if ok:
                _clear_failures(email)
                _start_session(user)
                return redirect(_safe_next(nxt))
            _record_failure(email)
            if user and not user.password_hash and user.google_sub:
                flash("This account uses Google sign-in. Use the Google button below.", "error")
            else:
                flash("Wrong email or password.", "error")
    return render_template("login.html", next=nxt)


_DUMMY_HASH = generate_password_hash("not-a-real-password")


# --- forgotten password -------------------------------------------------------------
RESET_MAX_AGE = 3600          # reset links last one hour
_RESET_REQS = {}
_RESET_LIMIT = 3              # reset emails per email address per hour


def _reset_serializer():
    return URLSafeTimedSerializer(current_app.secret_key, salt="password-reset")


def _reset_token(user):
    # Includes a fingerprint of the current password hash, so the link stops
    # working as soon as the password is changed (single use).
    return _reset_serializer().dumps({"uid": user.id, "fp": (user.password_hash or "")[-12:]})


def _user_from_reset_token(token):
    try:
        data = _reset_serializer().loads(token, max_age=RESET_MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None
    user = db.session.get(User, data.get("uid"))
    if user is None or data.get("fp") != (user.password_hash or "")[-12:]:
        return None
    return user


def _reset_rate_limited(email):
    """At most _RESET_LIMIT reset emails per address per hour, whoever asks for them
    (keyed by the address being emailed, so changing IP or headers does not help)."""
    key = (email or "").strip().lower()
    now = time.time()
    with _FAILS_LOCK:
        hits = [t for t in _RESET_REQS.get(key, []) if now - t < 3600]
        limited = len(hits) >= _RESET_LIMIT
        if not limited:
            hits.append(now)
        _RESET_REQS[key] = hits
        if len(_RESET_REQS) > _FAILS_MAX_KEYS:
            for k in [k for k, v in _RESET_REQS.items() if not v or now - v[-1] >= 3600]:
                _RESET_REQS.pop(k, None)
    return limited


@acct.route("/forgot", methods=["GET", "POST"])
def forgot_password():
    if current_user():
        return redirect(url_for("acct.profile"))
    sent = False
    if request.method == "POST":
        email = (request.form.get("email") or "").strip().lower()
        if not EMAIL_RE.match(email):
            flash("Enter the Gmail address you signed up with.", "error")
        else:
            sent = True   # same answer whether or not the account exists
            user = User.query.filter_by(email=email).first()
            if user and not _reset_rate_limited(email):
                link = url_for("acct.reset_password", token=_reset_token(user), _external=True)
                mailer.send_email(
                    user.email, "Reset your NEPSE Intelligence password",
                    f"Hi {user.display_name},\n\nUse this link to choose a new password (valid for 1 hour):\n{link}\n\n"
                    "If you didn't ask for this, you can ignore this email; your password stays the same.",
                    f'<p>Hi {user.display_name},</p><p><a href="{link}">Choose a new password</a> '
                    "(the link is valid for 1 hour).</p><p>If you didn't ask for this, ignore this email; "
                    "your password stays the same.</p>")
    return render_template("forgot.html", sent=sent, mail_ready=mailer.mail_configured())


@acct.route("/reset/<token>", methods=["GET", "POST"])
def reset_password(token):
    user = _user_from_reset_token(token)
    if user is None:
        return render_template("account_message.html", title="Link expired",
                               message="This password reset link is invalid or has expired. "
                                       "Request a new one from the login page."), 400
    errors = {}
    if request.method == "POST":
        pw = request.form.get("password") or ""
        confirm = request.form.get("confirm") or ""
        if password_problem(pw):
            errors["password"] = password_problem(pw)
        elif pw.lower() == user.email:
            errors["password"] = "The password can't be the same as your email."
        elif confirm != pw:
            errors["confirm"] = "Passwords don't match."
        if not errors:
            user.password_hash = generate_password_hash(pw)
            db.session.commit()
            _clear_failures(user.email)
            flash("Password updated. Log in with your new password.", "ok")
            return redirect(url_for("acct.login"))
    return render_template("reset.html", token=token, errors=errors)


@acct.route("/logout", methods=["POST"])
def logout():
    session.clear()
    return redirect(url_for("main.dashboard"))


# --- Google sign-in -------------------------------------------------------------
@acct.route("/auth/google")
def google_login():
    oauth = current_app.extensions.get("oauth_client")
    if not current_app.config.get("GOOGLE_ENABLED") or oauth is None:
        flash("Google sign-in isn't set up on this site.", "error")
        return redirect(url_for("acct.login"))
    session["oauth_next"] = _safe_next(request.args.get("next"))
    return oauth.google.authorize_redirect(url_for("acct.google_callback", _external=True))


@acct.route("/auth/google/callback")
def google_callback():
    oauth = current_app.extensions.get("oauth_client")
    if not current_app.config.get("GOOGLE_ENABLED") or oauth is None:
        return redirect(url_for("acct.login"))
    try:
        token = oauth.google.authorize_access_token()
        info = token.get("userinfo") or {}
    except Exception:  # state mismatch, user cancelled, network
        logger.warning("Google sign-in failed", exc_info=True)
        flash("Google sign-in didn't complete. Please try again.", "error")
        return redirect(url_for("acct.login"))
    email = (info.get("email") or "").strip().lower()
    sub = info.get("sub")
    if not email or not sub or not info.get("email_verified"):
        flash("Google didn't return a verified email address.", "error")
        return redirect(url_for("acct.login"))

    user = User.query.filter_by(google_sub=sub).first() or User.query.filter_by(email=email).first()
    if user is None:
        user = User(email=email, name=(info.get("name") or "")[:80] or None, google_sub=sub)
        db.session.add(user)
    elif not user.google_sub:
        user.google_sub = sub  # link an existing email account (Google verified the address)
    db.session.commit()
    nxt = session.get("oauth_next") or url_for("main.dashboard")
    _start_session(user)
    return redirect(_safe_next(nxt))


# --- profile ------------------------------------------------------------------
@acct.route("/profile", methods=["GET", "POST"])
@login_required
def profile():
    user = current_user()
    if request.method == "POST":
        action = request.form.get("action")
        if action == "name":
            user.name = (request.form.get("name") or "").strip()[:80] or None
            db.session.commit()
            flash("Name updated.", "ok")
        elif action == "password":
            new = request.form.get("new_password") or ""
            if user.password_hash and not check_password_hash(user.password_hash, request.form.get("current_password") or ""):
                flash("Current password is wrong.", "error")
            elif password_problem(new):
                flash(password_problem(new), "error")
            elif request.form.get("confirm") != new:
                flash("The two new passwords don't match.", "error")
            else:
                user.password_hash = generate_password_hash(new)
                db.session.commit()
                flash("Password updated.", "ok")
        elif action == "delete":
            if (request.form.get("confirm_word") or "").strip() != DELETE_CONFIRM_WORD:
                flash(f"Type {DELETE_CONFIRM_WORD} in capital letters to confirm deleting the account.", "error")
            else:
                db.session.delete(user)
                db.session.commit()
                session.clear()
                return render_template("account_message.html", title="Account deleted",
                                       message="Your account, watchlist and portfolio were deleted."), 200
        return redirect(url_for("acct.profile"))
    return render_template("profile.html", user=user)


# --- price helpers ----------------------------------------------------------------
def _price_for(ticker):
    """Last closing price (lcp) and last traded price (ltp) for one ticker.

    Market open:   LTP is the live trade price, LCP is the previous close.
    Market closed: both equal the latest close (that is what Meroshare shows).
    No live feed:  fall back to the last processed daily close.
    """
    from . import routes as r
    processed = r._latest_quote(ticker)
    live = r._live_quote_safe(ticker)
    name = (live or {}).get("name") if live else None
    name = r._company_names().get(ticker) or name or ticker
    out = {"name": name, "sector": r._ticker_sector(ticker), "lcp": None, "ltp": None,
           "prev_close": None, "change": None, "change_pct": None, "source": None, "market_open": None}
    if live and live.get("ltp") is not None:
        out["ltp"] = live["ltp"]
        out["market_open"] = live.get("market_open")
        out["change"] = live.get("change")
        out["change_pct"] = live.get("change_pct")
        if live.get("market_open"):
            out["lcp"] = live.get("prev_close") or (processed or {}).get("close") or live["ltp"]
        else:
            out["lcp"] = live["ltp"]
        out["prev_close"] = live.get("prev_close") or (processed or {}).get("prev_close")
        if out["change"] is None and out["prev_close"]:
            out["change"] = round(out["ltp"] - out["prev_close"], 2)
            out["change_pct"] = round((out["ltp"] / out["prev_close"] - 1) * 100, 2)
        out["source"] = "live"
    elif processed:
        out["ltp"] = out["lcp"] = processed["close"]
        out["prev_close"] = processed.get("prev_close")
        out["change"] = processed.get("change")
        out["change_pct"] = processed.get("change_pct")
        out["source"] = f"close {processed['date']}"
    return out


def _known_ticker(ticker):
    from . import routes as r
    if ticker in set(r._ticker_list()):
        return True
    return bool(r._live_quote_safe(ticker))


# --- pages ---------------------------------------------------------------------
@acct.route("/watchlist")
@login_required
def watchlist_page():
    return render_template("watchlist.html")


@acct.route("/portfolio")
@login_required
def portfolio():
    return render_template("portfolio.html", forecast_evidence=insights.load_forecast_evidence())


# --- JSON API: watchlist ------------------------------------------------------------
@acct.route("/api/me/watchlist", methods=["GET"])
@login_required
def api_watchlist():
    user = current_user()
    items = WatchlistItem.query.filter_by(user_id=user.id).order_by(WatchlistItem.added_at.desc()).all()
    rows = []
    for it in items:
        p = _price_for(it.ticker)
        rows.append({"ticker": it.ticker, "name": p["name"], "sector": p["sector"], "ltp": p["ltp"],
                     "change": p["change"], "change_pct": p["change_pct"], "source": p["source"]})
    return jsonify({"ok": True, "items": rows})


@acct.route("/api/me/watchlist/status/<ticker>")
@login_required
def api_watch_status(ticker):
    user = current_user()
    on = WatchlistItem.query.filter_by(user_id=user.id, ticker=ticker.upper()).first() is not None
    return jsonify({"ok": True, "watching": on})


@acct.route("/api/me/watchlist", methods=["POST"])
@login_required
def api_watch_add():
    user = current_user()
    data = request.get_json(silent=True) or {}
    ticker = str(data.get("ticker") or "").strip().upper()
    if not TICKER_RE.match(ticker) or not _known_ticker(ticker):
        return jsonify({"ok": False, "error": f"'{ticker or '?'}' isn't a NEPSE symbol we track."}), 400
    if WatchlistItem.query.filter_by(user_id=user.id).count() >= MAX_WATCHLIST:
        return jsonify({"ok": False, "error": f"Watchlist is full ({MAX_WATCHLIST} stocks)."}), 400
    db.session.add(WatchlistItem(user_id=user.id, ticker=ticker))
    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()  # already on the list -- treat as success
    return jsonify({"ok": True, "ticker": ticker, "watching": True})


@acct.route("/api/me/watchlist/<ticker>", methods=["DELETE"])
@login_required
def api_watch_remove(ticker):
    user = current_user()
    WatchlistItem.query.filter_by(user_id=user.id, ticker=ticker.upper()).delete()
    db.session.commit()
    return jsonify({"ok": True, "ticker": ticker.upper(), "watching": False})


@acct.route("/alerts")
@login_required
def alerts_page():
    from ml.analysis import alerts as al
    return render_template("alerts.html", kinds=al.kinds_for_ui(), categories=list(al.CATEGORIES))


# --- JSON API: alerts ----------------------------------------------------------------
def _alert_json(a):
    from ml.analysis import alerts as al
    return {"id": a.id, "ticker": a.ticker, "kind": a.kind, "threshold": a.threshold, "category": a.category,
            "description": al.describe(a.kind, a.threshold, a.category), "active": a.active,
            "met_now": bool(a.state) if a.kind != "announcement" else None,
            "created": a.created_at.date().isoformat() if a.created_at else None,
            "last_checked": a.last_checked, "last_fired": a.last_fired, "last_message": a.last_message}


def _current_state(ticker, kind, threshold):
    """Whether the condition already holds on the latest data, so a new rule does not fire
    straight away for something that is already true. False when the data is unavailable."""
    if kind == "announcement":
        return False, None
    from ml.analysis import alerts as al, market
    try:
        session, table = market.stock_table(_data_dir())
        row = next((r for r in table if r["ticker"] == ticker), None)
        if row is None or row["date"] != session:
            return False, None          # unknown: the daily run records it without emailing
        return bool(al.condition(kind, threshold, row)[0]), session
    except Exception:
        current_app.logger.exception("could not evaluate alert state")
        return False, None


@acct.route("/api/me/alerts", methods=["GET"])
@login_required
def api_alerts():
    from ml.analysis import alerts as al
    user = current_user()
    rows = AlertRule.query.filter_by(user_id=user.id).order_by(AlertRule.created_at.desc()).all()
    return jsonify({"ok": True, "alerts": [_alert_json(a) for a in rows], "kinds": al.kinds_for_ui(),
                    "categories": list(al.CATEGORIES), "max": al.MAX_RULES_PER_USER, "email": user.email})


@acct.route("/api/me/alerts", methods=["POST"])
@login_required
def api_alert_add():
    from ml.analysis import alerts as al
    user = current_user()
    data = request.get_json(silent=True) or {}
    ticker = str(data.get("ticker") or "").strip().upper()
    kind = str(data.get("kind") or "")
    try:
        if not TICKER_RE.match(ticker) or not _known_ticker(ticker):
            raise ValueError(f"'{ticker or '?'}' isn't a NEPSE symbol we track.")
        threshold, category = al.validate(kind, data.get("threshold"), data.get("category"))
        if AlertRule.query.filter_by(user_id=user.id).count() >= al.MAX_RULES_PER_USER:
            raise ValueError(f"You can have up to {al.MAX_RULES_PER_USER} alerts. Delete one to add another.")
        if AlertRule.query.filter_by(user_id=user.id, ticker=ticker, kind=kind, threshold=threshold,
                                     category=category).first():
            raise ValueError("You already have that alert.")
    except ValueError as e:
        return jsonify({"ok": False, "error": str(e)}), 400
    state, session = _current_state(ticker, kind, threshold)
    rule = AlertRule(user_id=user.id, ticker=ticker, kind=kind, threshold=threshold, category=category,
                     state=state, last_checked=session)
    db.session.add(rule)
    db.session.commit()
    return jsonify({"ok": True, "alert": _alert_json(rule)}), 201


@acct.route("/api/me/alerts/<int:alert_id>", methods=["PATCH"])
@login_required
def api_alert_update(alert_id):
    user = current_user()
    rule = AlertRule.query.filter_by(id=alert_id, user_id=user.id).first()
    if rule is None:
        return jsonify({"ok": False, "error": "Alert not found."}), 404
    data = request.get_json(silent=True) or {}
    if "active" in data:
        rule.active = bool(data["active"])
        if rule.active:       # resuming: don't fire at once for a condition that is already true
            # If the state cannot be worked out now, last_checked becomes None and the next daily
            # run records the state without emailing (see alert_runner).
            rule.state, rule.last_checked = _current_state(rule.ticker, rule.kind, rule.threshold)
    db.session.commit()
    return jsonify({"ok": True, "alert": _alert_json(rule)})


@acct.route("/api/me/alerts/<int:alert_id>", methods=["DELETE"])
@login_required
def api_alert_delete(alert_id):
    user = current_user()
    rule = AlertRule.query.filter_by(id=alert_id, user_id=user.id).first()
    if rule is None:
        return jsonify({"ok": False, "error": "Alert not found."}), 404
    db.session.delete(rule)
    db.session.commit()
    return jsonify({"ok": True})


# --- JSON API: portfolio ------------------------------------------------------------
@acct.route("/api/me/portfolio")
@login_required
def api_portfolio():
    user = current_user()
    held = Holding.query.filter_by(user_id=user.id).all()
    quantities = {h.ticker: h.quantity for h in held}
    costs = {h.ticker: h.avg_cost for h in held if h.avg_cost}
    prices = {t: _price_for(t) for t in quantities}
    rows, totals = pu.value_holdings(quantities, prices, costs)
    for r in rows:
        r["source"] = (prices.get(r["ticker"]) or {}).get("source")
    market_open = next((p["market_open"] for p in prices.values() if p.get("market_open") is not None), None)
    return jsonify({
        "ok": True,
        "holdings": rows,
        "totals": totals,
        "sectors": pu.sector_breakdown(rows),
        "market_open": market_open,
        "as_of": datetime.now().strftime("%Y-%m-%d %H:%M"),
    })


def _data_dir():
    from . import routes as r
    return r.DATA_DIR


@acct.route("/api/me/portfolio/insights")
@login_required
def api_portfolio_insights():
    """Rule-based checks on the user's own holdings (concentration, risk, per-stock flags)."""
    from ml.analysis import portfolio as pi

    user = current_user()
    held = Holding.query.filter_by(user_id=user.id).all()
    if not held:
        return jsonify({"ok": True, "empty": True})
    quantities = {h.ticker: h.quantity for h in held}
    costs = {h.ticker: h.avg_cost for h in held if h.avg_cost}
    rows, _ = pu.value_holdings(quantities, {t: _price_for(t) for t in quantities}, costs)
    try:
        return jsonify({"ok": True, **pi.intelligence(rows, quantities, _data_dir())})
    except Exception:
        current_app.logger.exception("portfolio insights failed")
        return jsonify({"ok": False, "error": "Portfolio checks are unavailable right now."}), 500


@acct.route("/api/me/watchlist/insights")
@login_required
def api_watchlist_insights():
    from ml.analysis import portfolio as pi

    user = current_user()
    items = WatchlistItem.query.filter_by(user_id=user.id).order_by(WatchlistItem.added_at.desc()).all()
    if not items:
        return jsonify({"ok": True, "empty": True})
    try:
        return jsonify({"ok": True, **pi.watchlist_view([i.ticker for i in items], _data_dir())})
    except Exception:
        current_app.logger.exception("watchlist insights failed")
        return jsonify({"ok": False, "error": "Watchlist checks are unavailable right now."}), 500


@acct.route("/api/me/holdings", methods=["POST"])
@login_required
def api_holding_save():
    """Add a scrip, or replace the quantity if the user already holds it."""
    user = current_user()
    data = request.get_json(silent=True) or {}
    ticker = str(data.get("ticker") or "").strip().upper()
    try:
        if not TICKER_RE.match(ticker):
            raise pu.PortfolioError("Enter a valid NEPSE symbol.")
        try:
            qty = int(str(data.get("quantity")).replace(",", "").strip())
        except (TypeError, ValueError):
            raise pu.PortfolioError("Quantity must be a whole number of shares.")
        if not 1 <= qty <= MAX_QTY:
            raise pu.PortfolioError("Quantity must be at least 1.")
        has_cost_field = "avg_cost" in data
        avg_cost = None
        raw_cost = str(data.get("avg_cost") if has_cost_field else "").replace(",", "").strip()
        if raw_cost:
            try:
                avg_cost = float(raw_cost)
            except ValueError:
                raise pu.PortfolioError("Average buy price must be a number, e.g. 645.50.")
            if not 0 < avg_cost <= 1_000_000:
                raise pu.PortfolioError("Average buy price must be more than 0.")
            avg_cost = round(avg_cost, 2)
        existing = Holding.query.filter_by(user_id=user.id, ticker=ticker).first()
        if existing is None:
            if not _known_ticker(ticker):
                raise pu.PortfolioError(f"'{ticker}' isn't a NEPSE symbol we track.")
            if Holding.query.filter_by(user_id=user.id).count() >= MAX_HOLDINGS:
                raise pu.PortfolioError(f"Holdings limit reached ({MAX_HOLDINGS}).")
    except pu.PortfolioError as e:
        return jsonify({"ok": False, "error": str(e)}), 400
    if existing is None:
        db.session.add(Holding(user_id=user.id, ticker=ticker, quantity=qty, avg_cost=avg_cost))
    else:
        existing.quantity = qty
        if has_cost_field:           # leave the stored cost alone when the field isn't sent
            existing.avg_cost = avg_cost
    db.session.commit()
    return jsonify({"ok": True, "ticker": ticker, "quantity": qty, "avg_cost": avg_cost,
                    "updated": existing is not None}), 201


@acct.route("/api/me/holdings/<ticker>", methods=["DELETE"])
@login_required
def api_holding_delete(ticker):
    user = current_user()
    h = Holding.query.filter_by(user_id=user.id, ticker=ticker.upper()).first()
    if h is None:
        return jsonify({"ok": False, "error": "Holding not found."}), 404
    db.session.delete(h)
    db.session.commit()
    return jsonify({"ok": True})


# --- JSON API: search history ----------------------------------------------------
def _history_rows(user, limit):
    return (SearchHistory.query.filter_by(user_id=user.id)
            .order_by(SearchHistory.searched_at.desc(), SearchHistory.id.desc()).limit(limit).all())


@acct.route("/api/me/search-history", methods=["GET"])
@login_required
def api_search_history():
    from . import routes as r
    names = r._company_names()
    rows = _history_rows(current_user(), SEARCH_HISTORY_SHOWN)
    return jsonify({"ok": True, "items": [{"t": h.ticker, "n": names.get(h.ticker, h.ticker)} for h in rows]})


@acct.route("/api/me/search-history", methods=["POST"])
@login_required
def api_search_history_add():
    user = current_user()
    data = request.get_json(silent=True) or {}
    ticker = str(data.get("ticker") or "").strip().upper()
    if not TICKER_RE.match(ticker) or not _known_ticker(ticker):
        return jsonify({"ok": False, "error": "Unknown symbol."}), 400
    row = SearchHistory.query.filter_by(user_id=user.id, ticker=ticker).first()
    if row is None:
        db.session.add(SearchHistory(user_id=user.id, ticker=ticker))
    else:
        row.searched_at = datetime.now().astimezone()
    db.session.commit()
    stale = _history_rows(user, 1000)[SEARCH_HISTORY_KEPT:]
    for old in stale:
        db.session.delete(old)
    if stale:
        db.session.commit()
    return jsonify({"ok": True})


@acct.route("/api/me/search-history", methods=["DELETE"])
@login_required
def api_search_history_clear():
    SearchHistory.query.filter_by(user_id=current_user().id).delete()
    db.session.commit()
    return jsonify({"ok": True})


# --- JSON API: stock ideas and holdings forecast ------------------------------------
@acct.route("/api/me/recommendations")
@login_required
def api_recommendations():
    from . import routes as r
    user = current_user()
    held = [h.ticker for h in Holding.query.filter_by(user_id=user.id).all()]
    searched = [h.ticker for h in _history_rows(user, SEARCH_HISTORY_KEPT)]
    watching = [w.ticker for w in WatchlistItem.query.filter_by(user_id=user.id).all()]
    try:
        limit = max(1, min(10, int(request.args.get("limit", 5))))
    except ValueError:
        limit = 5
    stats = insights.market_stats(r._ticker_list())
    ideas = insights.recommend(held, searched, stats, names=r._company_names(),
                               limit=limit, exclude=watching)
    return jsonify({"ok": True, "items": ideas,
                    "basis": ideas[0]["basis"] if ideas else ("personal" if held or searched else "market")})


@acct.route("/api/me/portfolio/forecast")
@login_required
def api_portfolio_forecast():
    user = current_user()
    quantities = {h.ticker: h.quantity for h in Holding.query.filter_by(user_id=user.id).all()}
    prices = {t: _price_for(t) for t in quantities}
    rows, _ = pu.value_holdings(quantities, prices)
    summary, daily = insights.load_forecasts()
    out = insights.holdings_forecast(rows, summary, daily)
    return jsonify({"ok": True, **out})
