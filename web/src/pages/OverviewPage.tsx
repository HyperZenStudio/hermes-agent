import { useEffect, useState, useCallback } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Heart,
  Network,
  Server,
  Shield,
  Terminal,
  Wrench,
  Zap,
  CheckCircle2,
  XCircle,
  Activity,
  Eye,
  RotateCw,
} from "lucide-react";
import { Button } from "@nous-research/ui/ui/components/button";
import { Card, CardContent } from "@nous-research/ui/ui/components/card";
import { Spinner } from "@nous-research/ui/ui/components/spinner";
import { cn } from "@/lib/utils";
import { api, fetchJSON } from "@/lib/api";
import type { StatusResponse, CronJob, SessionInfo } from "@/lib/api";
import { timeAgo } from "@/lib/utils";

/* ── Types ─────────────────────────────────────────────────────── */

interface PulseTile {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  sub?: string;
  tone: "success" | "warning" | "destructive" | "neutral";
  link?: string;
}

interface AttentionItem {
  id: string;
  kind: "gateway_down" | "cron_error" | "stale_agent" | "abandoned_workflow";
  title: string;
  detail: string;
  severity: "critical" | "warning";
  link?: string;
  timestamp?: number;
}

interface ChartPoint {
  date: string;
  label: string;
  sessions: number;
  cost: number;
}

/* ── Helpers ───────────────────────────────────────────────────── */

function fmtCost(c: number | undefined | null): string {
  if (c == null || c === 0) return "$0.00";
  if (c < 0.01) return "<$0.01";
  return `$${c.toFixed(2)}`;
}

function fmtTokens(t: number | undefined | null): string {
  if (t == null || t === 0) return "0";
  if (t >= 1_000_000) return `${(t / 1_000_000).toFixed(1)}M`;
  if (t >= 1_000) return `${(t / 1_000).toFixed(1)}K`;
  return String(t);
}

/* ── Components ────────────────────────────────────────────────── */

function PulseTileCard({ tile }: { tile: PulseTile }) {
  const Icon = tile.icon;
  const toneMap: Record<string, string> = {
    success: "border-emerald-500/30 bg-emerald-500/5",
    warning: "border-amber-500/30 bg-amber-500/5",
    destructive: "border-red-500/30 bg-red-500/5",
    neutral: "border-midground/20 bg-midground/5",
  };

  const inner = (
    <Card className={cn("min-w-0 overflow-hidden border transition-colors hover:bg-midground/10", toneMap[tile.tone], tile.link && "cursor-pointer")}>
      <CardContent className="flex items-center gap-3 p-4">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-midground/20 bg-background-base/60">
          <Icon className="h-4 w-4 text-foreground" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[0.6rem] font-mondwest uppercase tracking-[0.12em] text-text-tertiary">
            {tile.label}
          </p>
          <p className="mt-0.5 font-mono-ui text-lg font-semibold tabular-nums text-foreground">
            {tile.value}
          </p>
          {tile.sub && (
            <p className="text-[0.65rem] text-text-tertiary">{tile.sub}</p>
          )}
        </div>
      </CardContent>
    </Card>
  );

  if (tile.link) {
    return <Link to={tile.link} className="contents">{inner}</Link>;
  }
  return inner;
}

function OperatorQueue({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) {
    return (
      <div className="flex items-center gap-2 py-2 text-xs text-text-tertiary">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
        No operator attention needed
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {items.slice(0, 5).map((item) => {
        const isCritical = item.severity === "critical";
        return (
          <div
            key={item.id}
            className={cn(
              "flex items-start gap-3 px-3 py-2 border-l-2",
              isCritical ? "border-red-500 bg-red-500/5" : "border-amber-500 bg-amber-500/5",
            )}
          >
            {isCritical ? (
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-foreground">{item.title}</p>
              <p className="text-[0.65rem] text-text-secondary">{item.detail}</p>
            </div>
            {item.link && (
              <Link
                to={item.link}
                className="shrink-0 self-center text-[0.6rem] text-midground hover:text-foreground transition-colors"
              >
                inspect →
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ActivityChart({ data }: { data: ChartPoint[] }) {
  if (!data || data.length === 0) {
    return (
      <div className="flex items-center justify-center py-8 text-xs text-text-tertiary">
        No activity data yet
      </div>
    );
  }

  const maxVal = Math.max(1, ...data.map((d) => d.sessions));

  return (
    <div className="flex items-end gap-1.5 h-16 px-1">
      {data.map((point, i) => {
        const heightPct = (point.sessions / maxVal) * 100;
        const hasActivity = point.sessions > 0;
        return (
          <div
            key={i}
            className="relative flex-1 group"
            title={`${point.label}: ${point.sessions} sessions, ${fmtCost(point.cost)}`}
          >
            <div
              className={cn(
                "w-full rounded-sm transition-all",
                hasActivity ? "bg-midground/60 group-hover:bg-midground" : "bg-midground/10",
              )}
              style={{ height: `${Math.max(4, heightPct)}%` }}
            />
            {/* label every 3rd bar */}
            {i % 3 === 0 && (
              <span className="absolute -bottom-4 left-1/2 -translate-x-1/2 text-[0.5rem] text-text-tertiary whitespace-nowrap">
                {point.label}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SectionHeader({
  title,
  subtitle,
  right,
  onRefresh,
  refreshing,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <h2 className="font-mondwest text-display text-xs uppercase tracking-[0.15em] text-text-secondary">
          {title}
        </h2>
        {subtitle && (
          <p className="mt-1 text-[0.65rem] text-text-tertiary">{subtitle}</p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {right}
        {onRefresh && (
          <Button
            ghost
            size="icon"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="Refresh"
            className="h-7 w-7"
          >
            <RotateCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
          </Button>
        )}
      </div>
    </div>
  );
}

function SessionRow({ session }: { session: SessionInfo }) {
  const title = session.title || session.id.slice(0, 8);

  return (
    <Link
      to={`/sessions?id=${session.id}`}
      className="flex items-center gap-3 px-3 py-2 hover:bg-midground/5 transition-colors group"
    >
      <div className={cn(
        "h-2 w-2 shrink-0 rounded-full",
        session.is_active ? "bg-emerald-400" : "bg-text-tertiary",
      )} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-foreground">{title}</p>
        <p className="text-[0.6rem] text-text-tertiary">
          {session.message_count} msgs · {fmtTokens(session.input_tokens + session.output_tokens)} tokens
          {session.last_active ? ` · ${timeAgo(session.last_active)}` : ""}
        </p>
      </div>
      <span className="text-[0.6rem] text-midground/60 opacity-0 group-hover:opacity-100 transition-opacity">
        view →
      </span>
    </Link>
  );
}

/* ── Main Page ────────────────────────────────────────────────── */

export default function OverviewPage() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [cronJobs, setCronJobs] = useState<CronJob[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [chartData, setChartData] = useState<ChartPoint[]>([]);
  const [analytics, setAnalytics] = useState<{ today: { cost: number; sessions: number; tokens: number }; total_api_calls: number } | null>(null);
  const [efficiency, setEfficiency] = useState<{ cache_ratio: number; total_cache_read_tokens: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const loadAll = useCallback(async () => {
    const errs: string[] = [];

    const results = await Promise.allSettled([
      api.getStatus().catch((e) => { errs.push(`status: ${e}`); return null; }),
      api.getCronJobs("all").catch((e) => { errs.push(`cron: ${e}`); return []; }),
      api.getSessions(8).then((r) => (r as { sessions?: SessionInfo[] }).sessions || []).catch((e) => { errs.push(`sessions: ${e}`); return []; }),
      fetchJSON<{ points: ChartPoint[] }>("/api/plugins/mission-control/system/chart").then((r) => r?.points || []).catch(() => []),
      fetchJSON<{ today: { cost: number; sessions: number; tokens: number }; total_api_calls: number }>("/api/plugins/mission-control/system/analytics?days=1").catch(() => null),
      fetchJSON<{ cache_ratio: number; total_cache_read_tokens: number }>("/api/plugins/mission-control/fleet/efficiency").catch(() => null),
    ]);

    const [statusR, cronR, sessionsR, chartR, analyticsR, efficiencyR] = results;

    setStatus(statusR.status === "fulfilled" ? statusR.value : null);
    setCronJobs(cronR.status === "fulfilled" ? cronR.value : []);
    setSessions(sessionsR.status === "fulfilled" ? sessionsR.value : []);
    setChartData(chartR.status === "fulfilled" ? chartR.value : []);
    setAnalytics(analyticsR.status === "fulfilled" ? analyticsR.value : null);
    setEfficiency(efficiencyR.status === "fulfilled" ? efficiencyR.value : null);
    setErrors(errs);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void loadAll();
    const interval = setInterval(() => void loadAll(), 30_000);
    return () => clearInterval(interval);
  }, [loadAll]);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void loadAll();
  }, [loadAll]);

  /* ── Derived state ────────────────────────────────────── */

  const attentionItems: AttentionItem[] = [];

  // Gateway down
  if (status && !status.gateway_running) {
    attentionItems.push({
      id: "gateway-down",
      kind: "gateway_down",
      title: "Gateway is down",
      detail: status.gateway_state || "Not running",
      severity: "critical",
      link: "/system",
    });
  }

  // Cron errors
  const erroredCron = cronJobs.filter((j) => j.last_error && j.enabled);
  for (const job of erroredCron.slice(0, 3)) {
    const name = job.name || job.id.slice(0, 8);
    attentionItems.push({
      id: `cron-${job.id}`,
      kind: "cron_error",
      title: `Cron job "${name}" has errors`,
      detail: (job.last_error || "").slice(0, 100),
      severity: "warning",
      link: "/cron",
    });
  }

  // Paused cron jobs
  const pausedCron = cronJobs.filter((j) => !j.enabled);
  for (const job of pausedCron.slice(0, 2)) {
    const name = job.name || job.id.slice(0, 8);
    attentionItems.push({
      id: `cron-paused-${job.id}`,
      kind: "cron_error",
      title: `Cron job "${name}" is paused`,
      detail: "Job is currently disabled",
      severity: "warning",
      link: "/cron",
    });
  }

  /* ── Pulse tiles ──────────────────────────────────────── */

  const pulseTiles: PulseTile[] = [];

  // Fleet
  const activeSessions = status?.active_sessions ?? 0;
  pulseTiles.push({
    icon: Network,
    label: "Fleet",
    value: String(activeSessions),
    sub: activeSessions > 0 ? `${activeSessions} active` : "idle",
    tone: activeSessions > 0 ? "success" : "neutral",
    link: "/control#fleet",
  });

  // Spend
  const todayCost = analytics?.today?.cost ?? 0;
  pulseTiles.push({
    icon: BarChart3,
    label: "Spend Today",
    value: fmtCost(todayCost),
    sub: analytics ? `${analytics.today.sessions} sessions` : undefined,
    tone: todayCost > 5 ? "warning" : "neutral",
    link: "/analytics",
  });

  // Cron
  const erroredCount = erroredCron.length;
  const pausedCount = pausedCron.length;
  const cronValue = erroredCount > 0 ? `${erroredCount} err` : pausedCount > 0 ? `${pausedCount} paused` : "OK";
  pulseTiles.push({
    icon: Clock,
    label: "Cron",
    value: cronValue,
    sub: `${cronJobs.length} jobs`,
    tone: erroredCount > 0 ? "destructive" : pausedCount > 0 ? "warning" : "success",
    link: "/cron",
  });

  // Gateway
  const gwRunning = status?.gateway_running ?? false;
  const platformCount = status ? Object.keys(status.gateway_platforms || {}).length : 0;
  pulseTiles.push({
    icon: Server,
    label: "Gateway",
    value: gwRunning ? "Running" : "DOWN",
    sub: `${platformCount} platforms`,
    tone: gwRunning ? "success" : "destructive",
    link: "/system",
  });

  // Cache efficiency
  const cacheRatio = efficiency?.cache_ratio ?? 0;
  pulseTiles.push({
    icon: Zap,
    label: "Cache",
    value: cacheRatio > 0 ? `${cacheRatio.toFixed(1)}x` : "—",
    sub: efficiency ? fmtTokens(efficiency.total_cache_read_tokens) + " cached" : undefined,
    tone: cacheRatio > 1.5 ? "success" : "neutral",
  });

  // Tools
  pulseTiles.push({
    icon: Wrench,
    label: "Tools",
    value: "—",
    sub: "Loading…",
    tone: "neutral",
    link: "/skills",
  });

  // System
  const version = status?.version ?? "—";
  pulseTiles.push({
    icon: Shield,
    label: "System",
    value: version,
    sub: status ? `config v${status.config_version}` : undefined,
    tone: "neutral",
    link: "/system",
  });

  /* ── Render ───────────────────────────────────────────── */

  if (loading) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center py-24">
        <div className="flex flex-col items-center gap-3">
          <Spinner className="h-8 w-8" />
          <p className="text-xs text-text-tertiary">Loading overview…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 w-full max-w-6xl flex-col gap-6 pb-12">
      {/* ── Page Header ─────────────────────────────────── */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-mondwest text-display text-[0.75rem] uppercase tracking-[0.18em] text-foreground">
            Overview
          </h1>
          <p className="mt-1 text-[0.65rem] text-text-tertiary">
            Agent fleet operations at a glance
          </p>
        </div>
        <Button
          ghost
          size="icon"
          onClick={handleRefresh}
          disabled={refreshing}
          aria-label="Refresh overview"
          className="h-7 w-7"
        >
          <RotateCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
        </Button>
      </div>

      {/* ── Operator Queue ──────────────────────────────── */}
      <div>
        <SectionHeader
          title="Operator Queue"
          subtitle={attentionItems.length > 0 ? `${attentionItems.length} items need attention` : undefined}
          right={
            attentionItems.length > 0 ? (
              <span className="text-[0.6rem] text-red-400 font-mono-ui">
                {attentionItems.length}
              </span>
            ) : undefined
          }
        />
        <div className="mt-3">
          <OperatorQueue items={attentionItems} />
        </div>
      </div>

      {/* ── Pulse Tiles ─────────────────────────────────── */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
        {pulseTiles.map((tile, i) => (
          <PulseTileCard key={i} tile={tile} />
        ))}
      </div>

      {/* ── Activity Chart ──────────────────────────────── */}
      <div>
        <SectionHeader
          title="Activity"
          subtitle="14-day session activity"
        />
        <Card className="mt-3 min-w-0 overflow-hidden">
          <CardContent className="p-4 pb-8">
            <ActivityChart data={chartData} />
          </CardContent>
        </Card>
      </div>

      {/* ── Bottom Row: Sessions + Quick Actions ────────── */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Recent Sessions */}
        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-0">
            <div className="px-4 pt-4 pb-2">
              <SectionHeader
                title="Recent Sessions"
                right={
                  <Link to="/sessions" className="text-[0.6rem] text-midground hover:text-foreground transition-colors">
                    view all →
                  </Link>
                }
              />
            </div>
            {sessions.length === 0 ? (
              <div className="flex items-center justify-center py-8 text-xs text-text-tertiary">
                No recent sessions
              </div>
            ) : (
              <div className="divide-y divide-midground/5">
                {sessions.slice(0, 6).map((s) => (
                  <SessionRow key={s.id} session={s} />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Quick Actions / Mission Control Links */}
        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-4 flex flex-col gap-3">
            <SectionHeader title="Quick Access" />
            <div className="grid grid-cols-2 gap-2">
              <Link to="/control#fleet" className="flex items-center gap-2 px-3 py-2 border border-midground/20 hover:bg-midground/5 transition-colors">
                <Network className="h-3.5 w-3.5 text-warning" />
                <span className="text-xs text-foreground">Fleet Tree</span>
              </Link>
              <Link to="/control#kanban" className="flex items-center gap-2 px-3 py-2 border border-midground/20 hover:bg-midground/5 transition-colors">
                <Eye className="h-3.5 w-3.5 text-violet-400" />
                <span className="text-xs text-foreground">Kanban Board</span>
              </Link>
              <Link to="/control#tara" className="flex items-center gap-2 px-3 py-2 border border-midground/20 hover:bg-midground/5 transition-colors">
                <Heart className="h-3.5 w-3.5 text-red-400" />
                <span className="text-xs text-foreground">Tara Workspace</span>
              </Link>
              <Link to="/sessions" className="flex items-center gap-2 px-3 py-2 border border-midground/20 hover:bg-midground/5 transition-colors">
                <Terminal className="h-3.5 w-3.5 text-foreground" />
                <span className="text-xs text-foreground">All Sessions</span>
              </Link>
              <Link to="/cron" className="flex items-center gap-2 px-3 py-2 border border-midground/20 hover:bg-midground/5 transition-colors">
                <Clock className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-xs text-foreground">Cron Jobs</span>
              </Link>
              <Link to="/control" className="flex items-center gap-2 px-3 py-2 border border-midground/20 hover:bg-midground/5 transition-colors">
                <Activity className="h-3.5 w-3.5 text-foreground" />
                <span className="text-xs text-foreground">Mission Control</span>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Error display */}
      {errors.length > 0 && (
        <div className="rounded border border-red-500/20 bg-red-500/5 px-4 py-3">
          <p className="text-[0.65rem] text-red-400">
            Some data couldn't be loaded: {errors.join(", ")}
          </p>
        </div>
      )}
    </div>
  );
}
