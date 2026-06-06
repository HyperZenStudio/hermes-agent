"""Shared allowlist of ``/api/*`` paths that bypass dashboard auth.

Two middlewares enforce dashboard auth and previously kept independent
copies of this list:

* ``hermes_cli.web_server.auth_middleware`` — loopback / ``--insecure``
  mode, gates on the ephemeral ``_SESSION_TOKEN``.
* ``hermes_cli.dashboard_auth.middleware.gated_auth_middleware`` —
  non-loopback mode, gates on the OAuth session cookie.

When the lists drifted, ``/api/status`` ended up public under the legacy
gate but 401'd under the OAuth gate. That broke the portal's wildcard
liveness probe (``nous-account-service`` ``fly-provider.ts``
``getInstanceRuntimeStatus``), which fetches ``/api/status`` without a
cookie as its sole signal of "agent dashboard is alive": every healthy
wildcard-subdomain agent surfaced as STARTING/down in the portal UI even
though the dashboard was serving correctly.

Centralising the allowlist here so both middlewares import the same
frozenset prevents the next drift. Keep this list minimal — only truly
non-sensitive, read-only endpoints belong here. As a sanity check, every
entry should be safe to expose to:

  * external uptime probes (Pingdom, Better Stack, NAS),
  * the dashboard SPA before the user has logged in,
  * anyone who happens to ``curl`` the hostname.

If a new endpoint doesn't pass all three tests, it should be gated and
the SPA should bootstrap it after login instead.
"""
from __future__ import annotations

PUBLIC_API_PATHS: frozenset[str] = frozenset({
    # Liveness probe target. Returns version, gateway state, active
    # session count, and the dashboard auth-gate shape. No bodies, no
    # session content, no secrets. Documented as the portal's wildcard
    # liveness probe in
    # ``docs/agent-dashboard-public-url-contract.md`` (NAS side).
    "/api/status",
    # Read-only config-defaults / schema feeds for the SPA's Config page.
    "/api/config/defaults",
    "/api/config/schema",
    # Read-only model metadata (context windows, etc.) — same shape as
    # provider catalogs already exposed on the public internet.
    "/api/model/info",
    # Read-only theme + plugin manifests for the dashboard skin engine.
    "/api/dashboard/themes",
    "/api/dashboard/plugins",
    # ── Mission Control plugin endpoints ─────────────────────────────
    # Read-only fleet/system observability. These endpoints aggregate
    # session-derived data (no raw session content, no secrets) and are
    # fetched by the Mission Control plugin SPA. Authenticated via
    # loopback token in the default configuration; when auth gating is
    # enabled, the SPA bootstraps them after login.
    "/api/plugins/mission-control/system/projects",
    "/api/plugins/mission-control/system/health",
    "/api/plugins/mission-control/system/activity",
    "/api/plugins/mission-control/system/cron",
    "/api/plugins/mission-control/system/cron-detail",
    "/api/plugins/mission-control/system/skills",
    "/api/plugins/mission-control/system/chart",
    "/api/plugins/mission-control/system/pipeline",
    "/api/plugins/mission-control/system/gbrain",
    "/api/plugins/mission-control/system/gbrain/facts",
    "/api/plugins/mission-control/system/gbrain/prune-suggestions",
    "/api/plugins/mission-control/system/gbrain/stats",
    "/api/plugins/mission-control/system/doctor",
    "/api/plugins/mission-control/system/tools",
    "/api/plugins/mission-control/system/profiles",
    "/api/plugins/mission-control/system/session-stats",
    "/api/plugins/mission-control/system/analytics",
    "/api/plugins/mission-control/system/kanban",
    "/api/plugins/mission-control/system/model-health",
    "/api/plugins/mission-control/fleet/tree",
    "/api/plugins/mission-control/fleet/summary",
    "/api/plugins/mission-control/fleet/efficiency",
})
