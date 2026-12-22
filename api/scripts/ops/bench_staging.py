#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Staging queue → SQLite writer load / benchmark harness.

Injects synthetic claim batches into Cloudflare Queue **claims-dev** only
(bypasses claim-worker rate limits). Scales rate, volume, batching, name
cardinality, and geo locality so you can A/B hot-cache vs cold-key soaks.

Safety
------
- Requires ``APP_LOAD_CONFIRM=staging``
- Resolves queue id → name and refuses anything other than ``claims-dev``
- Auth from env: ``CLOUDFLARE_API_TOKEN``, ``CLOUDFLARE_ACCOUNT_ID``,
  ``CLOUDFLARE_QUEUE_ID`` (source ``/etc/api/staging.env`` on Dallas)

Examples
--------
::

    # smoke (geo cycle, small)
    APP_LOAD_CONFIRM=staging uv run api/scripts/ops/bench_staging.py run \\
      --claims 2000 --rate 50 --geo cycle --watch-seconds 60

    # cold-ish keys: many names + cycling locs
    APP_LOAD_CONFIRM=staging uv run api/scripts/ops/bench_staging.py push \\
      --claims 20000 --rate 150 --geo cycle --names 500

    # viral hot colo (same US-TX/DFW)
    APP_LOAD_CONFIRM=staging uv run api/scripts/ops/bench_staging.py push \\
      --claims 20000 --rate 150 --geo fixed --colo DFW

    # pace for a wall-clock duration instead of a claim count
    APP_LOAD_CONFIRM=staging uv run api/scripts/ops/bench_staging.py push \\
      --duration 120 --rate 100 --geo cycle

    # watch only
    APP_LOAD_CONFIRM=staging uv run api/scripts/ops/bench_staging.py watch --seconds 120

Compat wrapper: ``staging-load.sh`` forwards to this script.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any, Iterator, Literal, Sequence

ALLOWED_QUEUE = "claims-dev"
CONFIRM_ENV = "APP_LOAD_CONFIRM"
CONFIRM_VALUE = "staging"

DEFAULT_SNAPSHOT = "https://s.dev.acklas.com/unified-state.json"
DEFAULT_HEALTHZ = "https://api-dev.acklas.com/healthz"

# Documentation / TEST-NET — never real user space.
TEST_NETS: list[tuple[int, int, int]] = [
    (198, 51, 100),
    (203, 0, 113),
    (192, 0, 2),
]

# CF-shaped geo (claim-worker: f"{country}-{regionCode}"). Bare "TX" will not paint.
LOCS: list[dict[str, str]] = [
    {"colo": "DFW", "country": "US", "region": "US-TX", "metro": "Dallas", "city": "Dallas"},
    {"colo": "IAH", "country": "US", "region": "US-TX", "metro": "Houston", "city": "Houston"},
    {"colo": "DEN", "country": "US", "region": "US-CO", "metro": "Denver", "city": "Denver"},
    {"colo": "PHX", "country": "US", "region": "US-AZ", "metro": "Phoenix", "city": "Phoenix"},
    {"colo": "SJC", "country": "US", "region": "US-CA", "metro": "San Jose", "city": "San Jose"},
    {"colo": "LAX", "country": "US", "region": "US-CA", "metro": "Los Angeles", "city": "Los Angeles"},
    {"colo": "ORD", "country": "US", "region": "US-IL", "metro": "Chicago", "city": "Chicago"},
    {"colo": "IAD", "country": "US", "region": "US-VA", "metro": "Ashburn", "city": "Ashburn"},
    {"colo": "ATL", "country": "US", "region": "US-GA", "metro": "Atlanta", "city": "Atlanta"},
    {"colo": "SEA", "country": "US", "region": "US-WA", "metro": "Seattle", "city": "Seattle"},
    {"colo": "MIA", "country": "US", "region": "US-FL", "metro": "Miami", "city": "Miami"},
    {"colo": "EWR", "country": "US", "region": "US-NJ", "metro": "Newark", "city": "Newark"},
    {"colo": "YYZ", "country": "CA", "region": "CA-ON", "metro": "Toronto", "city": "Toronto"},
    {"colo": "YVR", "country": "CA", "region": "CA-BC", "metro": "Vancouver", "city": "Vancouver"},
    {"colo": "YUL", "country": "CA", "region": "CA-QC", "metro": "Montreal", "city": "Montreal"},
    {"colo": "MEX", "country": "MX", "region": "MX-CMX", "metro": "Mexico City", "city": "Mexico City"},
]

GeoMode = Literal["fixed", "cycle", "hot"]


@dataclass(frozen=True)
class PushConfig:
    claims: int
    rate: float
    batch: int
    http_batch: int
    name_prefix: str
    names: int
    asns: int
    geo: GeoMode
    colo: str
    unique_ips: bool
    seed: int
    dry_run: bool


@dataclass
class PushResult:
    claims: int
    messages: int
    wall_s: float
    push_cps: float
    last_backlog: Any
    config: dict[str, Any]


def die(msg: str, code: int = 2) -> None:
    print(msg, file=sys.stderr)
    raise SystemExit(code)


def ts_utc() -> str:
    """UTC timestamp for log lines (millisecond precision)."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def log(msg: str) -> None:
    print(f"{ts_utc()} {msg}", flush=True)


def require_staging_confirm() -> None:
    confirm = os.environ.get(CONFIRM_ENV)
    if confirm != CONFIRM_VALUE:
        die(f"refusing: set {CONFIRM_ENV}={CONFIRM_VALUE}")


def env_creds() -> tuple[str, str, str]:
    try:
        token = os.environ["CLOUDFLARE_API_TOKEN"]
        account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
        queue = os.environ["CLOUDFLARE_QUEUE_ID"]
    except KeyError as e:
        die(f"missing env {e.args[0]} (source staging.env)")
    return token, account, queue


# Cloudflare Bot Fight / WAF 1010 blocks the default Python-urllib UA from some edges.
_USER_AGENT = "acklas-bench/1.0 (+https://acklas.com; curl-compatible)"


def http_json(
    method: str,
    url: str,
    *,
    token: str | None = None,
    body: dict[str, Any] | None = None,
    timeout: float = 60,
    fatal: bool = True,
) -> dict[str, Any]:
    data = None if body is None else json.dumps(body).encode()
    headers = {
        "Content-Type": "application/json",
        "User-Agent": _USER_AGENT,
        "Accept": "application/json,text/plain,*/*",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")[:500]
        msg = f"HTTP {e.code} {url}: {detail}"
        if fatal:
            die(msg, code=1)
        raise RuntimeError(msg) from e
    except urllib.error.URLError as e:
        msg = f"request failed {url}: {e}"
        if fatal:
            die(msg, code=1)
        raise RuntimeError(msg) from e


def assert_claims_dev(token: str, account: str, queue_id: str) -> str:
    url = f"https://api.cloudflare.com/client/v4/accounts/{account}/queues/{queue_id}"
    data = http_json("GET", url, token=token)
    if not data.get("success"):
        die(f"queue lookup failed: {data}")
    q = data.get("result") or {}
    name = q.get("queue_name") or q.get("name") or ""
    if name != ALLOWED_QUEUE:
        die(f"refusing: queue id resolves to {name!r} (want {ALLOWED_QUEUE})")
    return name


def queue_metrics(token: str, account: str, queue_id: str) -> dict[str, Any]:
    """Best-effort realtime backlog from GET …/queues/{id}/metrics."""
    url = f"https://api.cloudflare.com/client/v4/accounts/{account}/queues/{queue_id}/metrics"
    data = http_json("GET", url, token=token, timeout=15, fatal=False)
    if not data.get("success"):
        raise RuntimeError(f"queue metrics failed: {data}")
    result = data.get("result") or {}
    # Some responses nest under metadata.metrics; tolerate both shapes.
    metrics = result.get("metrics") if isinstance(result.get("metrics"), dict) else result
    backlog = metrics.get("backlog_count")
    backlog_bytes = metrics.get("backlog_bytes")
    oldest_ms = metrics.get("oldest_message_timestamp_ms") or 0
    oldest_age = None
    if oldest_ms and int(oldest_ms) > 0:
        oldest_age = max(0, int(time.time() * 1000) - int(oldest_ms))
    return {
        "backlog_count": backlog,
        "backlog_bytes": backlog_bytes,
        "oldest_message_age_ms": oldest_age,
    }


def loc_by_colo(colo: str) -> dict[str, str]:
    for loc in LOCS:
        if loc["colo"].upper() == colo.upper():
            return loc
    die(f"unknown --colo {colo!r}; known: {', '.join(l['colo'] for l in LOCS)}")


def pick_loc(idx: int, mode: GeoMode, fixed: dict[str, str], *, hot_frac: float = 0.85) -> dict[str, str]:
    if mode == "fixed":
        return fixed
    if mode == "cycle":
        return LOCS[idx % len(LOCS)]
    # hot: mostly fixed, occasional cold key
    if (idx % 100) < int(hot_frac * 100):
        return fixed
    return LOCS[idx % len(LOCS)]


def ip_for(i: int, *, unique: bool, names_mod: int) -> str:
    if not unique:
        # reuse a small pool so apply updates existing IPs more often
        i = i % max(names_mod * 4, 1)
    a, b, c0 = TEST_NETS[i % len(TEST_NETS)]
    host = (i // len(TEST_NETS)) % 254 + 1
    third = c0 + ((i // len(TEST_NETS)) // 254) % 200
    return f"{a}.{b}.{third % 256}.{host}"


def claim_at(
    idx: int,
    *,
    now_ms: int,
    cfg: PushConfig,
    fixed_loc: dict[str, str],
) -> dict[str, Any]:
    loc = pick_loc(idx, cfg.geo, fixed_loc)
    return {
        "ip": ip_for(idx, unique=cfg.unique_ips, names_mod=cfg.names),
        "name": f"{cfg.name_prefix}-{idx % cfg.names}",
        "asn": 64500 + (idx % cfg.asns),
        "colo": loc["colo"],
        "country": loc["country"],
        "region": loc["region"],
        "metro": loc["metro"],
        "city": loc["city"],
        "time_ms": float(now_ms + idx),
    }


def iter_envelopes(cfg: PushConfig, fixed_loc: dict[str, str]) -> Iterator[dict[str, Any]]:
    now_ms = int(time.time() * 1000) + (cfg.seed % 1000)
    sent = 0
    while sent < cfg.claims:
        n = min(cfg.batch, cfg.claims - sent)
        batch = [claim_at(sent + j, now_ms=now_ms, cfg=cfg, fixed_loc=fixed_loc) for j in range(n)]
        yield {
            "batch": batch,
            "workerTimestamp": now_ms,
            "workerId": f"bench-staging-{cfg.seed}",
        }
        sent += n


def push_queue(cfg: PushConfig, token: str, account: str, queue_id: str) -> PushResult:
    fixed = loc_by_colo(cfg.colo)
    api = f"https://api.cloudflare.com/client/v4/accounts/{account}/queues/{queue_id}"
    msgs = (cfg.claims + cfg.batch - 1) // cfg.batch
    distinct_locs = 1 if cfg.geo == "fixed" else (2 if cfg.geo == "hot" else len(LOCS))
    log(
        "plan:"
        f" queue={ALLOWED_QUEUE}"
        f" claims={cfg.claims}"
        f" batch={cfg.batch}"
        f" messages={msgs}"
        f" rate={cfg.rate:g}/s"
        f" names={cfg.names}"
        f" asns={cfg.asns}"
        f" geo={cfg.geo}"
        f" colo={cfg.colo}"
        f" locs≈{distinct_locs}"
        f" unique_ips={cfg.unique_ips}"
        f" http_batch={cfg.http_batch}"
    )
    if cfg.dry_run:
        return PushResult(cfg.claims, msgs, 0.0, 0.0, None, asdict(cfg))

    sent = 0
    msg_i = 0
    last_backlog: Any = None
    pending: list[dict[str, Any]] = []
    t0 = time.monotonic()

    def flush() -> None:
        nonlocal pending, last_backlog
        if not pending:
            return
        data = http_json(
            "POST",
            f"{api}/messages/batch",
            token=token,
            body={"messages": pending},
        )
        if not data.get("success"):
            die(f"bulk push failed: {data}", code=1)
        meta = (data.get("result") or {}).get("metadata") or {}
        last_backlog = (meta.get("metrics") or {}).get("backlog_count")
        pending = []

    for envelope in iter_envelopes(cfg, fixed):
        pending.append({"body": envelope, "content_type": "json"})
        n = len(envelope["batch"])
        sent += n
        msg_i += 1

        elapsed = time.monotonic() - t0
        target = sent / cfg.rate
        if target > elapsed:
            time.sleep(target - elapsed)

        if len(pending) >= cfg.http_batch or sent >= cfg.claims:
            flush()
            log(f"pushed claims={sent}/{cfg.claims} msgs={msg_i} backlog≈{last_backlog}")

    flush()
    wall = time.monotonic() - t0
    cps = sent / wall if wall > 0 else 0.0
    log(f"done: claims={sent} messages={msg_i} wall_s={wall:.1f} push_cps={cps:.1f}")
    return PushResult(sent, msg_i, wall, cps, last_backlog, asdict(cfg))


def snapshot_age_ms(url: str) -> int:
    data = http_json("GET", url, timeout=15, fatal=False)
    gen = int(data.get("generated_at_ms") or 0)
    if not gen:
        return -1
    return int(time.time() * 1000) - gen


def healthz(url: str) -> dict[str, Any]:
    try:
        return http_json("GET", url, timeout=10, fatal=False)
    except RuntimeError:
        return {"status": "unreachable"}


def watch(
    *,
    seconds: float,
    interval: float,
    snapshot_url: str,
    health_url: str,
    token: str,
    account: str,
    queue_id: str,
) -> list[dict[str, Any]]:
    log(
        f"watching queue+snapshot+healthz for {seconds:g}s "
        f"(every {interval:g}s) queue={ALLOWED_QUEUE}"
    )
    rows: list[dict[str, Any]] = []
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            age = snapshot_age_ms(snapshot_url)
        except RuntimeError:
            age = -1
        hz = healthz(health_url)
        try:
            qm = queue_metrics(token, account, queue_id)
        except RuntimeError:
            qm = {
                "backlog_count": None,
                "backlog_bytes": None,
                "oldest_message_age_ms": None,
            }
        row = {
            "ts": ts_utc(),
            "snapshot_age_ms": age,
            "health": hz.get("status"),
            "refresh_age_ms": hz.get("refresh_age_ms"),
            "poll_age_ms": hz.get("poll_age_ms"),
            "backlog_count": qm.get("backlog_count"),
            "backlog_bytes": qm.get("backlog_bytes"),
            "oldest_message_age_ms": qm.get("oldest_message_age_ms"),
        }
        rows.append(row)
        log(
            f"backlog≈{row['backlog_count']} "
            f"backlog_bytes≈{row['backlog_bytes']} "
            f"oldest_msg_age_ms={row['oldest_message_age_ms']} "
            f"snapshot_age_ms={age} "
            f"health={row['health']} refresh_age_ms={row['refresh_age_ms']} "
            f"poll_age_ms={row['poll_age_ms']}"
        )
        remaining = end - time.monotonic()
        if remaining <= 0:
            break
        time.sleep(min(interval, remaining))
    return rows


def _numeric_series(rows: Sequence[dict[str, Any]], key: str) -> list[float]:
    out: list[float] = []
    for r in rows:
        v = r.get(key)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            out.append(float(v))
    return out


def summarize_watch(rows: Sequence[dict[str, Any]]) -> dict[str, Any]:
    ages = [int(x) for x in _numeric_series(rows, "snapshot_age_ms") if x >= 0]
    refresh = _numeric_series(rows, "refresh_age_ms")
    backlogs = _numeric_series(rows, "backlog_count")
    bad = sum(1 for r in rows if r.get("health") not in (None, "ok"))
    out: dict[str, Any] = {
        "samples": len(rows),
        "health_not_ok": bad,
    }
    if ages:
        out["snapshot_age_ms"] = {"min": min(ages), "max": max(ages), "last": ages[-1]}
    if refresh:
        out["refresh_age_ms"] = {
            "min": min(refresh),
            "max": max(refresh),
            "last": refresh[-1],
        }
    if backlogs:
        out["backlog_count"] = {
            "min": min(backlogs),
            "max": max(backlogs),
            "last": backlogs[-1],
        }
        if len(backlogs) >= 6:
            n = len(backlogs) // 3
            first = sorted(backlogs[:n])[n // 2]
            last = sorted(backlogs[-n:])[n // 2]
            out["backlog_trend"] = (
                "climbing" if last > first * 1.5 and last >= 20 else "stable"
            )
    # crude: ages climbing if last third median > first third median * 1.5 and last > 30s
    if len(ages) >= 6:
        n = len(ages) // 3
        first = sorted(ages[:n])[n // 2]
        last = sorted(ages[-n:])[n // 2]
        out["snapshot_trend"] = "climbing" if last > first * 1.5 and last > 30_000 else "stable"
    return out


def add_push_args(p: argparse.ArgumentParser) -> None:
    g = p.add_mutually_exclusive_group()
    g.add_argument("--claims", type=int, default=None, help="total claims to enqueue")
    g.add_argument(
        "--duration",
        type=float,
        default=None,
        help="run for N seconds at --rate (claims ≈ rate * duration)",
    )
    p.add_argument("--rate", type=float, default=50.0, help="target claims/sec while pushing")
    p.add_argument("--batch", type=int, default=50, help="claims per queue message (1..200)")
    p.add_argument("--http-batch", type=int, default=20, help="queue messages per CF bulk API call")
    p.add_argument("--name-prefix", default="loadtest", help="claim name prefix")
    p.add_argument("--names", type=int, default=50, help="unique name cardinality (prefix-0..N-1)")
    p.add_argument("--asns", type=int, default=10, help="ASN cardinality")
    p.add_argument(
        "--geo",
        choices=("fixed", "cycle", "hot"),
        default="cycle",
        help="fixed=one loc; cycle=round-robin LOCS; hot=mostly --colo with occasional cold keys",
    )
    p.add_argument("--colo", default="DFW", help="anchor colo for fixed/hot (must be in LOCS table)")
    p.add_argument(
        "--unique-ips",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="unique TEST-NET IP per claim (default) vs small reuse pool",
    )
    p.add_argument("--seed", type=int, default=1, help="deterministic salt for workerId / time base")
    p.add_argument("--dry-run", action="store_true", help="print plan only")


def resolve_claims(args: argparse.Namespace) -> int:
    if args.claims is not None and args.claims < 1:
        die("--claims must be >= 1")
    if args.duration is not None:
        if args.duration <= 0:
            die("--duration must be > 0")
        return max(1, int(args.rate * args.duration))
    if args.claims is None:
        return 2000
    return args.claims


def push_config_from_args(args: argparse.Namespace) -> PushConfig:
    claims = resolve_claims(args)
    if not (1 <= args.batch <= 200):
        die("--batch must be 1..200")
    if args.http_batch < 1:
        die("--http-batch must be >= 1")
    if args.rate <= 0:
        die("--rate must be > 0")
    if args.names < 1:
        die("--names must be >= 1")
    if args.asns < 1:
        die("--asns must be >= 1")
    loc_by_colo(args.colo)  # validate early
    return PushConfig(
        claims=claims,
        rate=args.rate,
        batch=args.batch,
        http_batch=args.http_batch,
        name_prefix=args.name_prefix,
        names=args.names,
        asns=args.asns,
        geo=args.geo,
        colo=args.colo,
        unique_ips=args.unique_ips,
        seed=args.seed,
        dry_run=args.dry_run,
    )


def cmd_push(args: argparse.Namespace) -> int:
    require_staging_confirm()
    cfg = push_config_from_args(args)
    if cfg.dry_run:
        result = push_queue(cfg, token="", account="", queue_id="")
        if args.json:
            print(json.dumps({"push": asdict(result)}, indent=2, default=str))
        return 0
    token, account, queue_id = env_creds()
    assert_claims_dev(token, account, queue_id)
    result = push_queue(cfg, token, account, queue_id)
    if args.json:
        print(json.dumps({"push": asdict(result)}, indent=2, default=str))
    return 0


def cmd_watch(args: argparse.Namespace) -> int:
    require_staging_confirm()
    token, account, queue_id = env_creds()
    assert_claims_dev(token, account, queue_id)
    rows = watch(
        seconds=args.seconds,
        interval=args.interval,
        snapshot_url=args.snapshot_url,
        health_url=args.health_url,
        token=token,
        account=account,
        queue_id=queue_id,
    )
    summary = summarize_watch(rows)
    log(f"watch_summary {json.dumps(summary)}")
    if args.json:
        print(json.dumps({"watch": summary, "samples": rows}, indent=2))
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    require_staging_confirm()
    cfg = push_config_from_args(args)
    if cfg.dry_run:
        result = push_queue(cfg, token="", account="", queue_id="")
        if args.json:
            print(json.dumps({"push": asdict(result)}, indent=2, default=str))
        return 0
    token, account, queue_id = env_creds()
    assert_claims_dev(token, account, queue_id)
    result = push_queue(cfg, token, account, queue_id)
    rows: list[dict[str, Any]] = []
    summary: dict[str, Any] = {}
    if args.watch_seconds > 0:
        rows = watch(
            seconds=args.watch_seconds,
            interval=args.interval,
            snapshot_url=args.snapshot_url,
            health_url=args.health_url,
            token=token,
            account=account,
            queue_id=queue_id,
        )
        summary = summarize_watch(rows)
        log(f"watch_summary {json.dumps(summary)}")
    if args.json:
        print(
            json.dumps(
                {"push": asdict(result), "watch": summary, "samples": rows},
                indent=2,
                default=str,
            )
        )
    return 0


def cmd_locs(_: argparse.Namespace) -> int:
    for loc in LOCS:
        print(f"{loc['colo']:4}  {loc['region']:8}  {loc['country']}  {loc['city']}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="bench_staging.py",
        description="Staging-only claim inject + health watch for SQLite writer benchmarks.",
    )
    p.add_argument("--json", action="store_true", help="emit machine-readable summary JSON")
    sub = p.add_subparsers(dest="cmd", required=True)

    push = sub.add_parser("push", help="enqueue synthetic claims")
    add_push_args(push)
    push.set_defaults(func=cmd_push)

    w = sub.add_parser("watch", help="poll snapshot age + /healthz")
    w.add_argument("--seconds", type=float, default=60.0)
    w.add_argument("--interval", type=float, default=5.0)
    w.add_argument("--snapshot-url", default=os.environ.get("APP_SNAPSHOT_URL") or DEFAULT_SNAPSHOT)
    w.add_argument("--health-url", default=os.environ.get("APP_HEALTH_URL") or DEFAULT_HEALTHZ)
    w.set_defaults(func=cmd_watch)

    run = sub.add_parser("run", help="push then watch (full harness)")
    add_push_args(run)
    run.add_argument("--watch-seconds", type=float, default=120.0, help="0 to skip watch")
    run.add_argument("--interval", type=float, default=5.0)
    run.add_argument("--snapshot-url", default=os.environ.get("APP_SNAPSHOT_URL") or DEFAULT_SNAPSHOT)
    run.add_argument("--health-url", default=os.environ.get("APP_HEALTH_URL") or DEFAULT_HEALTHZ)
    run.set_defaults(func=cmd_run)

    locs = sub.add_parser("locs", help="list built-in CF-shaped locations")
    locs.set_defaults(func=cmd_locs)

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
