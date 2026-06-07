import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { fetchJSON } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@nous-research/ui/ui/components/button";
import { Spinner } from "@nous-research/ui/ui/components/spinner";
import { Maximize2, Minimize2, RotateCw, Pause, Play } from "lucide-react";

/* ── Types ─────────────────────────────────────────────────────── */

type WorkstationType =
  | "research"
  | "code"
  | "planning"
  | "communication"
  | "analysis"
  | "media"
  | "idle"
  | "error";

interface Workstation {
  id: WorkstationType;
  label: string;
  caption: string;
  emoji: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

interface AgentSprite {
  id: string;
  title: string;
  model: string;
  status: "running" | "completed" | "error" | "stale";
  currentTool: string;
  workstationId: WorkstationType;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  path: { x: number; y: number }[];
  pathIndex: number;
  animProgress: number;
  toolCalls: number;
  cost: number;
  sessionUrl: string;
  /** Enriched from fleet API for richer station displays */
  depth: number;
  role: "orchestrator" | "leaf" | "unknown";
  idleSeconds: number;
  attentionLevel: "alert" | "watch" | "normal";
  /** True if this agent's conversation was compacted/compressed */
  compressed: boolean;
  /** Timestamp when this agent was first seen (for spawn animation) */
  spawnTime: number;
}

interface FleetAgent {
  id?: string;
  session_id?: string;
  tip_id?: string;
  title?: string;
  preview?: string;
  model?: string;
  status?: string;
  current_tool?: string;
  tool_call_count?: number;
  cost?: number;
  total_cost?: number;
  estimated_cost_usd?: number;
  actual_cost_usd?: number;
  children?: FleetAgent[];
  depth?: number;
  role?: string;
  idle_seconds?: number;
  attention_level?: string;
}

type NarrativeEventKind = "mission" | "handoff" | "tool" | "error" | "complete" | "idle";

interface NarrativeEvent {
  id: string;
  kind: NarrativeEventKind;
  title: string;
  detail: string;
  agentTitle?: string;
  workstationId?: WorkstationType;
  timestamp: number;
}

/* ── Constants ─────────────────────────────────────────────────── */

const CANVAS_W = 1260;
const CANVAS_H = 880;
const GRID = 12;
const COLS = Math.floor(CANVAS_W / GRID);
const ROWS = Math.floor(CANVAS_H / GRID);
const AGENT_SPEED = 0.75;
const PATH_STEP = GRID;
const MAX_NARRATIVE_EVENTS = 10;
const MISSION_PHASES = ["Recon", "Plan", "Build", "Verify", "Report", "Create", "Repair", "Standby"] as const;

/* ── Easing helpers — give agent movement a purposeful feel ───── */

/** Ease-out (cubic): fast start, decelerates to a stop. Good for station arrival. */
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** Ease-in-out (quadratic): gentle acceleration + deceleration. Good for transit. */
function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// Station size — 1.5× larger, transit-stop cards with room for detail
const WS_W = 285;
const WS_H = 195;

/* Layout: a neon transit-map orchestration board — 3 columns × 3 rows.
 *
 * ROW 0 — Main pipeline (left → right):
 *  Research  →  Planning  →  Code
 *
 * ROW 1 — Pipeline continues / specialized:
 *  Analysis  →  Communication  →  Media
 *
 * ROW 2 — Terminal / outcome states:
 *  Error    Idle/Completed    (spacer)
 *
 * Connectors route outside station bounds. Flow moves through the pipeline
 * first, then branches outward to outcomes.
 */

function layoutStation(id: WorkstationType): Pick<Workstation, "x" | "y" | "w" | "h"> {
  const row0Y = 115;
  const row1Y = 370;
  const row2Y = 625;
  // 3 columns, evenly spaced with 58px gaps between stations
  const cols = [60, 403, 746];
  const map: Partial<Record<WorkstationType, { col: number; row: number }>> = {
    research:      { col: 0, row: 0 },
    planning:      { col: 1, row: 0 },
    code:          { col: 2, row: 0 },
    analysis:      { col: 0, row: 1 },
    communication: { col: 1, row: 1 },
    media:         { col: 2, row: 1 },
    error:         { col: 0, row: 2 },
    idle:          { col: 1, row: 2 },
  };
  const config = map[id] ?? { col: 0, row: 0 };
  const rowYs = [row0Y, row1Y, row2Y];
  return {
    x: cols[config.col],
    y: rowYs[config.row],
    w: WS_W,
    h: WS_H,
  };
}

function makeStations(): Workstation[] {
  // Neon green + lilac palette, all ≥ 4.5:1 on #000000 (WCAG AA).
  // Pipeline: gradient from deep lilac through neon green.
  // Terminal states: cool/warm accents that still read.
  return [
    { id: "research", label: "Research / Intake", caption: "Search, files, browser, context", emoji: "🔍", ...layoutStation("research"), color: "#a78bfa" },
    { id: "planning", label: "Plan / Delegate", caption: "Tasks, orchestration, clarify", emoji: "🧭", ...layoutStation("planning"), color: "#34d399" },
    { id: "code", label: "Build / Tools", caption: "Terminal, patch, code, git", emoji: "⚡", ...layoutStation("code"), color: "#22d3ee" },
    { id: "analysis", label: "Review / Analyze", caption: "Audit, verify, vision, video", emoji: "🔬", ...layoutStation("analysis"), color: "#a78bfa" },
    { id: "communication", label: "Comms Hub", caption: "Messages, handoff, dispatch", emoji: "📡", ...layoutStation("communication"), color: "#34d399" },
    { id: "media", label: "Media Studio", caption: "Visual, audio, image gen", emoji: "🎨", ...layoutStation("media"), color: "#f472b6" },
    { id: "error", label: "Needs Attention", caption: "Errors, blocked, timeout", emoji: "⚠️", ...layoutStation("error"), color: "#ef4444" },
    { id: "idle", label: "Completed / Idle", caption: "Finished sessions", emoji: "✓", ...layoutStation("idle"), color: "#94a3b8" },
  ];
}

const WORKSTATIONS: Workstation[] = makeStations();

function toolToWorkstation(tool: string): WorkstationType {
  const t = (tool || "").toLowerCase();
  if (/web_search|browser|read_file|search_files|research|fact_store/.test(t)) return "research";
  if (/write_file|patch|terminal|execute_code|git|npm|pip/.test(t)) return "code";
  if (/skill_view|todo|delegate_task|plan|clarify/.test(t)) return "planning";
  if (/send_message|discord|telegram|slack|email/.test(t)) return "communication";
  if (/vision_analyze|video_analyze|analyze|audit/.test(t)) return "analysis";
  if (/image_generate|tts|video_gen|sketch|design/.test(t)) return "media";
  return "idle";
}

function normalizeAgentStatus(status?: string): AgentSprite["status"] {
  if (status === "active" || status === "running") return "running";
  if (status === "ended" || status === "completed") return "completed";
  if (status === "error" || status === "blocked" || status === "timeout") return "error";
  return "stale";
}

function statusToWorkstation(status: string, tool?: string): WorkstationType {
  if (status === "error" || status === "blocked" || status === "timeout") return "error";
  if (status === "completed" || status === "ended") return "idle";
  if (tool) return toolToWorkstation(tool);
  return "idle";
}

function friendlyToolName(tool: string): string {
  const t = (tool || "thinking").toLowerCase();
  if (/web_search|browser|research/.test(t)) return "Researching the web";
  if (/read_file/.test(t)) return "Reading project files";
  if (/search_files/.test(t)) return "Searching the codebase";
  if (/write_file|patch/.test(t)) return "Applying a code change";
  if (/terminal|execute_code|npm|git|pip/.test(t)) return "Running verification commands";
  if (/delegate_task/.test(t)) return "Delegating to worker agents";
  if (/skill_view|todo|plan|clarify/.test(t)) return "Planning the next move";
  if (/send_message|discord|telegram|slack|email/.test(t)) return "Preparing an update";
  if (/vision_analyze|video_analyze|analyze|audit/.test(t)) return "Inspecting evidence";
  if (/image_generate|tts|video_gen|sketch|design/.test(t)) return "Producing media assets";
  return tool ? tool.replace(/_/g, " ") : "Thinking";
}

function phaseForWorkstation(id?: WorkstationType): string {
  switch (id) {
    case "research": return "Recon";
    case "planning": return "Plan";
    case "code": return "Build";
    case "analysis": return "Verify";
    case "communication": return "Report";
    case "media": return "Create";
    case "error": return "Repair";
    case "idle": return "Standby";
    default: return "Observe";
  }
}

function workstationLabel(id?: WorkstationType): string {
  return WORKSTATIONS.find((ws) => ws.id === id)?.label ?? "Fleet";
}

function narrativeStyles(kind: NarrativeEventKind): { dot: string; border: string; text: string } {
  switch (kind) {
    case "handoff": return { dot: "bg-yellow-300", border: "border-yellow-300/30", text: "text-yellow-200" };
    case "tool": return { dot: "bg-cyan-300", border: "border-cyan-300/25", text: "text-cyan-200" };
    case "error": return { dot: "bg-red-400", border: "border-red-400/35", text: "text-red-200" };
    case "complete": return { dot: "bg-emerald-300", border: "border-emerald-300/30", text: "text-emerald-200" };
    case "idle": return { dot: "bg-slate-300", border: "border-slate-300/25", text: "text-slate-200" };
    default: return { dot: "bg-fuchsia-300", border: "border-fuchsia-300/25", text: "text-fuchsia-200" };
  }
}

function narrativeKindLabel(kind: NarrativeEventKind): string {
  switch (kind) {
    case "handoff": return "Handoff";
    case "tool": return "Tool call";
    case "error": return "Attention";
    case "complete": return "Complete";
    case "idle": return "Standby";
    default: return "Mission";
  }
}

function relativeEventAge(timestamp: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

function stableAgentOffset(id: string, index: number, ws: Workstation): { x: number; y: number } {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  const ringSlot = (hash + index * 7) % 16;
  const angle = (ringSlot / 16) * Math.PI * 2;
  const radiusX = ws.w * (0.12 + ((hash % 5) * 0.035));
  const radiusY = ws.h * (0.08 + (((hash >> 3) % 4) * 0.025));
  return {
    x: Math.cos(angle) * radiusX,
    y: Math.sin(angle) * radiusY,
  };
}

function createNarrativeEvents(
  previous: Map<string, AgentSprite>,
  nextAgents: AgentSprite[],
  hasPreviousSnapshot: boolean,
): NarrativeEvent[] {
  const now = Date.now();
  const events: NarrativeEvent[] = [];
  if (!hasPreviousSnapshot) {
    const running = nextAgents.filter((agent) => agent.status === "running").length;
    const errored = nextAgents.filter((agent) => agent.status === "error").length;
    events.push({
      id: `mission-${now}`,
      kind: errored > 0 ? "error" : running > 0 ? "mission" : "idle",
      title: errored > 0 ? "Fleet needs attention" : running > 0 ? "Fleet online" : "Fleet standing by",
      detail: `${nextAgents.length} agents visible · ${running} running · ${errored} need attention`,
      timestamp: now,
    });
    return events;
  }

  for (const agent of nextAgents) {
    const prev = previous.get(agent.id);
    if (!prev && agent.status === "running") {
      events.push({
        id: `start-${agent.id}-${now}`,
        kind: "mission",
        title: "New agent entered the fleet",
        detail: `${friendlyToolName(agent.currentTool)} in ${workstationLabel(agent.workstationId)}`,
        agentTitle: agent.title,
        workstationId: agent.workstationId,
        timestamp: now,
      });
      continue;
    }
    if (!prev) continue;
    if (agent.status === "error" && prev.status !== "error") {
      events.push({
        id: `error-${agent.id}-${now}`,
        kind: "error",
        title: "Needs attention",
        detail: `${agent.title} hit a blocker while ${friendlyToolName(agent.currentTool).toLowerCase()}`,
        agentTitle: agent.title,
        workstationId: agent.workstationId,
        timestamp: now,
      });
      continue;
    }
    if (agent.status === "completed" && prev.status !== "completed") {
      events.push({
        id: `complete-${agent.id}-${now}`,
        kind: "complete",
        title: "Agent completed its run",
        detail: `${agent.title} arrived at ${workstationLabel(agent.workstationId)}`,
        agentTitle: agent.title,
        workstationId: agent.workstationId,
        timestamp: now,
      });
      continue;
    }
    if (agent.workstationId !== prev.workstationId) {
      events.push({
        id: `handoff-${agent.id}-${now}`,
        kind: "handoff",
        title: `${phaseForWorkstation(prev.workstationId)} → ${phaseForWorkstation(agent.workstationId)}`,
        detail: `${agent.title} moved from ${workstationLabel(prev.workstationId)} to ${workstationLabel(agent.workstationId)}`,
        agentTitle: agent.title,
        workstationId: agent.workstationId,
        timestamp: now,
      });
      continue;
    }
    if (agent.status === "running" && agent.currentTool !== prev.currentTool) {
      events.push({
        id: `tool-${agent.id}-${now}`,
        kind: "tool",
        title: friendlyToolName(agent.currentTool),
        detail: `${agent.title} · ${workstationLabel(agent.workstationId)}`,
        agentTitle: agent.title,
        workstationId: agent.workstationId,
        timestamp: now,
      });
    }
  }

  return events.slice(0, 4);
}

/* ── A* Pathfinding ────────────────────────────────────────────── */

interface GridNode {
  x: number;
  y: number;
  g: number;
  h: number;
  f: number;
  parent: GridNode | null;
}

function buildWalkableGrid(): boolean[][] {
  const grid: boolean[][] = [];
  for (let row = 0; row < ROWS; row++) {
    grid[row] = [];
    for (let col = 0; col < COLS; col++) {
      grid[row][col] = true;
    }
  }
  for (const ws of WORKSTATIONS) {
    const x0 = Math.floor(ws.x / GRID);
    const y0 = Math.floor(ws.y / GRID);
    const x1 = Math.min(COLS - 1, Math.floor((ws.x + ws.w) / GRID));
    const y1 = Math.min(ROWS - 1, Math.floor((ws.y + ws.h) / GRID));
    for (let row = y0; row <= y1; row++) {
      for (let col = x0; col <= x1; col++) {
        grid[row][col] = false;
      }
    }
  }
  return grid;
}

function manhattan(a: GridNode, b: GridNode): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function astar(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  grid: boolean[][],
): { x: number; y: number }[] {
  const sx = Math.max(0, Math.min(COLS - 1, Math.floor(startX / GRID)));
  const sy = Math.max(0, Math.min(ROWS - 1, Math.floor(startY / GRID)));
  const ex = Math.max(0, Math.min(COLS - 1, Math.floor(endX / GRID)));
  const ey = Math.max(0, Math.min(ROWS - 1, Math.floor(endY / GRID)));

  const start: GridNode = { x: sx, y: sy, g: 0, h: 0, f: 0, parent: null };
  const end: GridNode = { x: ex, y: ey, g: 0, h: 0, f: 0, parent: null };
  start.h = manhattan(start, end);
  start.f = start.h;

  const open: GridNode[] = [start];
  const closed = new Set<string>();
  const key = (n: GridNode) => `${n.x},${n.y}`;

  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f);
    const current = open.shift()!;
    const ck = key(current);

    if (current.x === end.x && current.y === end.y) {
      const path: { x: number; y: number }[] = [];
      let node: GridNode | null = current;
      while (node) {
        path.push({ x: node.x * GRID + GRID / 2, y: node.y * GRID + GRID / 2 });
        node = node.parent;
      }
      path.reverse();
      return simplifyPath(path, PATH_STEP);
    }

    closed.add(ck);

    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nx = current.x + dx;
      const ny = current.y + dy;
      if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) continue;
      if (!grid[ny]?.[nx]) continue;
      const nk = `${nx},${ny}`;
      if (closed.has(nk)) continue;

      const g = current.g + 1;
      const existing = open.find((n) => n.x === nx && n.y === ny);
      if (!existing) {
        const node: GridNode = {
          x: nx, y: ny, g,
          h: manhattan({ x: nx, y: ny, g: 0, h: 0, f: 0, parent: null }, end),
          f: 0, parent: current,
        };
        node.f = node.g + node.h;
        open.push(node);
      } else if (g < existing.g) {
        existing.g = g;
        existing.f = g + existing.h;
        existing.parent = current;
      }
    }
  }

  return [{ x: startX, y: startY }, { x: endX, y: endY }];
}

function simplifyPath(path: { x: number; y: number }[], minDist: number): { x: number; y: number }[] {
  if (path.length <= 2) return path;
  const simplified: { x: number; y: number }[] = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const prev = simplified[simplified.length - 1];
    const dx = path[i].x - prev.x;
    const dy = path[i].y - prev.y;
    if (Math.sqrt(dx * dx + dy * dy) >= minDist) {
      simplified.push(path[i]);
    }
  }
  simplified.push(path[path.length - 1]);
  return simplified;
}

function workstationDockPoint(id: WorkstationType): { x: number; y: number } {
  const ws = WORKSTATIONS.find((w) => w.id === id);
  if (!ws) return { x: 100, y: 100 };
  const x = ws.x + ws.w / 2;
  const top = ws.y - GRID * 2;
  const bottom = ws.y + ws.h + GRID * 2;
  const y = top >= GRID ? top : Math.min(CANVAS_H - GRID, bottom);
  return { x, y };
}

function buildTransitionPath(
  from: AgentSprite,
  to: AgentSprite,
  grid: boolean[][],
): { x: number; y: number }[] {
  const fromDock = workstationDockPoint(from.workstationId);
  const toDock = workstationDockPoint(to.workstationId);
  const route = astar(fromDock.x, fromDock.y, toDock.x, toDock.y, grid);
  return [{ x: from.x, y: from.y }, fromDock, ...route.slice(1), { x: to.targetX, y: to.targetY }];
}

/* ── Path Connectors ─────────────────────────────────────────────── */

interface Connector {
  from: WorkstationType;
  to: WorkstationType;
  label: string;
  variant: "pipeline" | "flow";
}

const CONNECTORS: Connector[] = [
  // Main horizontal pipeline (row 0)
  { from: "research", to: "planning", label: "scope", variant: "pipeline" },
  { from: "planning", to: "code", label: "build", variant: "pipeline" },
  // Pipeline continues → row 1
  { from: "research", to: "analysis", label: "review", variant: "flow" },
  { from: "code", to: "media", label: "assets", variant: "flow" },
  // Row 1 horizontal
  { from: "analysis", to: "communication", label: "report", variant: "pipeline" },
  { from: "communication", to: "media", label: "publish", variant: "pipeline" },
  // Branches to terminal states (row 2)
  { from: "analysis", to: "error", label: "blocked", variant: "flow" },
  { from: "communication", to: "idle", label: "complete", variant: "flow" },
  { from: "media", to: "idle", label: "done", variant: "flow" },
];

function drawDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r * 0.75, cy);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r * 0.75, cy);
  ctx.closePath();
}

function drawTriangle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, _now: number) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r * 0.87, cy + r * 0.5);
  ctx.lineTo(cx - r * 0.87, cy + r * 0.5);
  ctx.closePath();
}

function drawConnector(
  ctx: CanvasRenderingContext2D,
  fromWs: Workstation,
  toWs: Workstation,
  label: string,
  variant: "pipeline" | "flow",
  now: number,
  prefersReducedMotion: boolean,
  traffic: number = 0,
) {
  const isPipeline = variant === "pipeline";
  const from = isPipeline
    ? { x: fromWs.x + fromWs.w + 10, y: fromWs.y + fromWs.h / 2 }
    : { x: fromWs.x + fromWs.w / 2, y: fromWs.y + fromWs.h + 10 };
  const to = isPipeline
    ? { x: toWs.x - 10, y: toWs.y + toWs.h / 2 }
    : { x: toWs.x + toWs.w / 2, y: toWs.y - 10 };
  const midX = (from.x + to.x) / 2;
  const points = isPipeline
    ? [from, { x: midX, y: from.y }, { x: midX, y: to.y }, to]
    // Horseshoe routing: compute the gap between the two rows
    : (() => {
        const fromBottom = fromWs.y + fromWs.h;
        const toTop = toWs.y;
        const gap = toTop - fromBottom;
        const routingY = fromBottom + gap * 0.45;
        return [
          from,
          { x: from.x, y: routingY },
          { x: to.x, y: routingY },
          to,
        ];
      })();

  ctx.save();

  const gradient = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
  gradient.addColorStop(0, fromWs.color + (isPipeline ? "AA" : "55"));
  gradient.addColorStop(0.45, "#34d399" + (isPipeline ? "88" : "44"));
  gradient.addColorStop(1, toWs.color + (isPipeline ? "AA" : "55"));

  // Outer glow track.
  ctx.strokeStyle = gradient;
  ctx.lineWidth = isPipeline ? 14 : 8;
  ctx.globalAlpha = isPipeline ? 0.25 : 0.15;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.stroke();

  // Inner rail.
  ctx.globalAlpha = 1;
  ctx.strokeStyle = gradient;
  ctx.lineWidth = isPipeline ? 3.4 : 1.8;
  ctx.setLineDash(isPipeline ? [] : [8, 8]);
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.stroke();
  ctx.setLineDash([]);

  // Direction arrow.
  const prev = points[points.length - 2];
  const angle = Math.atan2(to.y - prev.y, to.x - prev.x);
  ctx.fillStyle = toWs.color + "CC";
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - 12 * Math.cos(angle - Math.PI / 6), to.y - 12 * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(to.x - 12 * Math.cos(angle + Math.PI / 6), to.y - 12 * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();

  // Moving signal packets — show N packets when agents are traversing
  if (!prefersReducedMotion) {
    const packetCount = Math.max(1, traffic > 0 ? Math.min(traffic, 5) : 1);
    for (let pi = 0; pi < packetCount; pi++) {
      const offset = pi * (1 / packetCount);
      const phase = ((now / (isPipeline ? 1700 : 2400)) + (label.length * 0.071) + offset) % 1;
      const segment = Math.min(points.length - 2, Math.floor(phase * (points.length - 1)));
      const local = phase * (points.length - 1) - segment;
      const aPt = points[segment];
      const bPt = points[segment + 1];
      const px = aPt.x + (bPt.x - aPt.x) * local;
      const py = aPt.y + (bPt.y - aPt.y) * local;
      const packetAlpha = traffic > 0 ? 0.95 : 0.7;
      const packetSize = (isPipeline ? 16 : 11) * (traffic > 1 ? 0.8 : 1);
      const pulse = ctx.createRadialGradient(px, py, 0, px, py, packetSize);
      pulse.addColorStop(0, `rgba(52,211,153,${packetAlpha})`);
      pulse.addColorStop(0.42, toWs.color + "E6");
      pulse.addColorStop(1, "transparent");
      ctx.fillStyle = pulse;
      ctx.beginPath();
      ctx.arc(px, py, packetSize, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Edge label pill — neon themed, glows when traffic present
  const labelX = isPipeline ? from.x + (midX - from.x) / 2 : (from.x + to.x) / 2;
  const labelY = isPipeline ? from.y - 20 : (from.y + to.y) / 2;
  const displayLabel = traffic > 0 ? `${traffic}→` : label;
  ctx.font = "bold 10px 'JetBrains Mono', 'Fira Code', monospace";
  const labelW = ctx.measureText(displayLabel).width + 18;
  ctx.fillStyle = traffic > 0 ? "#0a0a0a" : "#080808";
  ctx.strokeStyle = traffic > 0 ? "#34d399aa" : "#34d39966";
  ctx.lineWidth = traffic > 0 ? 1.5 : 1.2;
  ctx.beginPath();
  ctx.roundRect(labelX - labelW / 2, labelY - 10, labelW, 20, 10);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#34d399";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(displayLabel, labelX, labelY);

  ctx.restore();
}

/* ── Main Component ────────────────────────────────────────────── */

export default function FleetVisualizationPage() {
  const navigate = useNavigate();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loading, setLoading] = useState(true);
  const [agents, setAgents] = useState<AgentSprite[]>([]);
  const agentsRef = useRef<AgentSprite[]>([]);
  const [hoveredAgent, setHoveredAgent] = useState<AgentSprite | null>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });
  const animFrame = useRef(0);
  const lastReducedFrameRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [directorMode, setDirectorMode] = useState(true);
  const [narrativeEvents, setNarrativeEvents] = useState<NarrativeEvent[]>([]);
  const hasFleetSnapshot = useRef(false);
  const liveRegionRef = useRef<HTMLDivElement>(null);
  const prevAgentSummary = useRef("");
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [prefersHighContrast, setPrefersHighContrast] = useState(false);
  const [forceAnimate, setForceAnimate] = useState(false);
  const effectiveReducedMotion = prefersReducedMotion && !forceAnimate;
  const [renderTick, setRenderTick] = useState(0);
  const [selectedStation, setSelectedStation] = useState<WorkstationType | null>(null);
  const [hoveredStation, setHoveredStation] = useState<WorkstationType | null>(null);
  const hoveredStationRef = useRef<WorkstationType | null>(null);

  useEffect(() => {
    const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const contrastQuery = window.matchMedia("(prefers-contrast: more)");
    const syncMediaPreferences = () => {
      setPrefersReducedMotion(reducedQuery.matches);
      setPrefersHighContrast(contrastQuery.matches);
    };
    syncMediaPreferences();
    reducedQuery.addEventListener("change", syncMediaPreferences);
    contrastQuery.addEventListener("change", syncMediaPreferences);
    return () => {
      reducedQuery.removeEventListener("change", syncMediaPreferences);
      contrastQuery.removeEventListener("change", syncMediaPreferences);
    };
  }, []);

  const walkableGrid = useMemo(() => buildWalkableGrid(), []);

  const loadFleet = useCallback(async () => {
    try {
      const raw = await fetchJSON<unknown>(
        "/api/plugins/mission-control/fleet/tree",
      );
      const trees: FleetAgent[] = Array.isArray(raw)
        ? raw
        : (raw as { orchestrations?: FleetAgent[] })?.orchestrations ?? [];
      if (!trees?.length) {
        agentsRef.current = [];
        setAgents([]);
        const timestamp = Date.now();
        const idleEvent: NarrativeEvent = {
          id: `idle-${timestamp}`,
          kind: "idle",
          title: "Fleet standing by",
          detail: "No active orchestrations are broadcasting right now",
          timestamp,
        };
        setNarrativeEvents((events) => [idleEvent, ...events].slice(0, MAX_NARRATIVE_EVENTS));
        hasFleetSnapshot.current = true;
        setRenderTick((tick) => tick + 1);
        setLoading(false);
        return;
      }

      const flat: AgentSprite[] = [];
      const stationSlotCounts = new Map<WorkstationType, number>();

      function walk(node: FleetAgent, depth: number) {
        const id = node.session_id ?? node.id ?? node.tip_id ?? `agent-${flat.length}`;
        const status = normalizeAgentStatus(node.status);
        const cost = node.cost ?? node.actual_cost_usd ?? node.estimated_cost_usd ?? node.total_cost ?? 0;
        const currentTool = node.current_tool || (node.tool_call_count ? "delegate_task" : "thinking");
        const ws = statusToWorkstation(status, currentTool);
        const wsDef = WORKSTATIONS.find((w) => w.id === ws);
        const centerX = wsDef ? wsDef.x + wsDef.w / 2 : 100;
        const centerY = wsDef ? wsDef.y + wsDef.h * 0.62 : 100;

        const slotIndex = stationSlotCounts.get(ws) ?? 0;
        stationSlotCounts.set(ws, slotIndex + 1);
        const offset = wsDef ? stableAgentOffset(id, slotIndex, wsDef) : { x: 0, y: 0 };
        const targetX = centerX + offset.x;
        const targetY = centerY + offset.y;

        flat.push({
          id,
          title: node.title || node.preview?.slice(0, 40) || id.slice(0, 8) || "Agent",
          model: node.model || "?",
          status,
          currentTool,
          workstationId: ws,
          x: targetX,
          y: targetY,
          targetX,
          targetY,
          path: [],
          pathIndex: 0,
          animProgress: 1,
          toolCalls: node.tool_call_count || 0,
          cost,
          sessionUrl: `/control#fleet:${id}`,
          depth: node.depth ?? depth,
          role: (node.role === "orchestrator" || node.role === "leaf") ? node.role : depth === 0 ? "orchestrator" : "leaf",
          idleSeconds: node.idle_seconds ?? 0,
          attentionLevel: (node.attention_level === "alert" || node.attention_level === "watch") ? node.attention_level : "normal",
          compressed: (node as any).compressed === true || (node as any).is_compressed === true,
          spawnTime: 0,
        });

        if (node.children) {
          for (const child of node.children) {
            walk(child, depth + 1);
          }
        }
      }

      for (const tree of trees) {
        walk(tree, 0);
      }

      const now = Date.now();
      const prevMap = new Map(agentsRef.current.map((a) => [a.id, a]));
      const nextAgents = flat.map((agent) => {
        const prevAgent = prevMap.get(agent.id);
        if (
          prevAgent &&
          prevAgent.workstationId === agent.workstationId &&
          prevAgent.status === agent.status
        ) {
          return {
            ...agent,
            x: prevAgent.x,
            y: prevAgent.y,
            targetX: prevAgent.targetX,
            targetY: prevAgent.targetY,
            path: prevAgent.path,
            pathIndex: prevAgent.pathIndex,
            animProgress: prevAgent.animProgress,
            spawnTime: prevAgent.spawnTime,
          };
        }
        if (prevAgent && prevAgent.workstationId !== agent.workstationId) {
          const path = effectiveReducedMotion
            ? []
            : buildTransitionPath(prevAgent, agent, walkableGrid);
          return { ...agent, x: prevAgent.x, y: prevAgent.y, path, pathIndex: 0, animProgress: 0, spawnTime: prevAgent.spawnTime };
        }
        return { ...agent, spawnTime: prevAgent?.spawnTime ?? now };
      });
      const newEvents = createNarrativeEvents(prevMap, nextAgents, hasFleetSnapshot.current);
      if (newEvents.length > 0) {
        setNarrativeEvents((events) => [...newEvents, ...events].slice(0, MAX_NARRATIVE_EVENTS));
      }
      hasFleetSnapshot.current = true;
      agentsRef.current = nextAgents;
      setAgents(nextAgents);
      setRenderTick((tick) => tick + 1);

      setLoading(false);
    } catch (e) {
      setError(String(e));
      setLoading(false);
    }
  }, [effectiveReducedMotion, walkableGrid]);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void loadFleet(), 0);
    const interval = window.setInterval(() => void loadFleet(), 15_000);
    return () => {
      window.clearTimeout(initialLoad);
      window.clearInterval(interval);
    };
  }, [loadFleet]);

  /* ── Canvas Render Loop ──────────────────────────────────────── */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = CANVAS_W * dpr;
    canvas.height = CANVAS_H * dpr;
    canvas.style.width = `${CANVAS_W}px`;
    canvas.style.maxWidth = "100%";
    canvas.style.height = "auto";
    ctx.scale(dpr, dpr);

    let lastTime = performance.now();

    function draw() {
      if (!ctx) return;
      const now = performance.now();
      const dt = Math.min(now - lastTime, 50);
      lastTime = now;

      ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

      // True black background — neon pops on #000
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      if (!effectiveReducedMotion) {
        // Director-mode ambient field: deliberately dim so semantic packets stay dominant.
        const drift = now / 1800;
        for (let i = 0; i < 54; i++) {
          const x = (i * 97 + drift * (8 + (i % 5))) % CANVAS_W;
          const y = (i * 53 + Math.sin(drift + i) * 8 + CANVAS_H) % CANVAS_H;
          const alpha = directorMode ? 0.14 : 0.08;
          ctx.fillStyle = i % 3 === 0 ? `rgba(167,139,250,${alpha})` : `rgba(52,211,153,${alpha})`;
          ctx.beginPath();
          ctx.arc(x, y, i % 7 === 0 ? 1.8 : 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
        const sweepY = (now / 24) % CANVAS_H;
        const sweep = ctx.createLinearGradient(0, sweepY - 28, 0, sweepY + 28);
        sweep.addColorStop(0, "rgba(52,211,153,0)");
        sweep.addColorStop(0.5, directorMode ? "rgba(52,211,153,0.055)" : "rgba(52,211,153,0.025)");
        sweep.addColorStop(1, "rgba(52,211,153,0)");
        ctx.fillStyle = sweep;
        ctx.fillRect(0, Math.max(0, sweepY - 28), CANVAS_W, 56);
      }

      // Subtle grid — barely visible, guides the eye
      ctx.strokeStyle = "rgba(52,211,153,0.03)";
      ctx.lineWidth = 1;
      for (let x = 0; x < CANVAS_W; x += 40) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, CANVAS_H);
        ctx.stroke();
      }
      for (let y = 0; y < CANVAS_H; y += 40) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(CANVAS_W, y);
        ctx.stroke();
      }

      // Zone bands — three rows: pipeline, secondary, terminal
      // Row 0 band: y=100 to y=316
      const row0Band = ctx.createLinearGradient(60, 100, 1031, 316);
      row0Band.addColorStop(0, "rgba(167,139,250,0.06)");
      row0Band.addColorStop(0.5, "rgba(52,211,153,0.05)");
      row0Band.addColorStop(1, "rgba(34,211,238,0.06)");
      ctx.fillStyle = row0Band;
      ctx.strokeStyle = "rgba(52,211,153,0.08)";
      ctx.beginPath();
      ctx.roundRect(40, 100, 1180, 216, 18);
      ctx.fill();
      ctx.stroke();

      // Row 1 band: y=355 to y=571
      const row1Band = ctx.createLinearGradient(60, 355, 1031, 571);
      row1Band.addColorStop(0, "rgba(167,139,250,0.06)");
      row1Band.addColorStop(0.5, "rgba(52,211,153,0.05)");
      row1Band.addColorStop(1, "rgba(244,114,182,0.06)");
      ctx.fillStyle = row1Band;
      ctx.strokeStyle = "rgba(167,139,250,0.08)";
      ctx.beginPath();
      ctx.roundRect(40, 355, 1180, 216, 18);
      ctx.fill();
      ctx.stroke();

      // Row 2 band: y=610 to y=826
      const row2Band = ctx.createLinearGradient(60, 610, 345, 826);
      row2Band.addColorStop(0, "rgba(239,68,68,0.08)");
      row2Band.addColorStop(1, "rgba(148,163,184,0.06)");
      ctx.fillStyle = row2Band;
      ctx.strokeStyle = "rgba(239,68,68,0.08)";
      ctx.beginPath();
      ctx.roundRect(40, 610, 688, 216, 18);
      ctx.fill();
      ctx.stroke();

      // Broadcast frame + header: subtle OBS-style treatment for livestream crops.
      ctx.save();
      const vignette = ctx.createRadialGradient(CANVAS_W / 2, CANVAS_H / 2, 180, CANVAS_W / 2, CANVAS_H / 2, 760);
      vignette.addColorStop(0, "rgba(0,0,0,0)");
      vignette.addColorStop(1, "rgba(0,0,0,0.48)");
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.strokeStyle = prefersHighContrast ? "rgba(255,255,255,0.55)" : "rgba(167,139,250,0.24)";
      ctx.lineWidth = 2;
      const corner = 34;
      const inset = 18;
      for (const [x, y, sx, sy] of [[inset, inset, 1, 1], [CANVAS_W - inset, inset, -1, 1], [inset, CANVAS_H - inset, 1, -1], [CANVAS_W - inset, CANVAS_H - inset, -1, -1]] as const) {
        ctx.beginPath();
        ctx.moveTo(x, y + sy * corner);
        ctx.lineTo(x, y);
        ctx.lineTo(x + sx * corner, y);
        ctx.stroke();
      }
      ctx.restore();

      // Header
      ctx.fillStyle = prefersHighContrast ? "#ffffff" : "#a78bfa";
      ctx.font = "bold 14px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText("ORCHESTRATION FLOW", 60, 22);
      ctx.font = "10px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.65)" : "rgba(167,139,250,0.45)";
      ctx.fillText("Neon route board — stations are work phases, glowing packets are handoffs", 60, 42);

      // Lane labels + dividers
      ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.fillStyle = prefersHighContrast ? "#ffffff" : "#a78bfa";
      ctx.fillText("PIPELINE", 60, 80);
      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.16)" : "rgba(52,211,153,0.10)";
      ctx.fillRect(60, 95, 1030, 1);
      ctx.fillStyle = prefersHighContrast ? "#ffffff" : "#34d399";
      ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.fillText("SPECIALIZED WORK", 60, 335);
      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.16)" : "rgba(167,139,250,0.10)";
      ctx.fillRect(60, 350, 1030, 1);
      ctx.fillStyle = prefersHighContrast ? "#ffffff" : "#94a3b8";
      ctx.fillText("TERMINAL STATES", 60, 590);
      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.16)" : "rgba(239,68,68,0.10)";
      ctx.fillRect(60, 605, 688, 1);

      // Draw connectors before stations (behind station boxes)
      const wsById = new Map(WORKSTATIONS.map((ws) => [ws.id, ws]));
      // Compute connector throughput
      const connectorTraffic = new Map<string, number>();
      for (const conn of CONNECTORS) {
        connectorTraffic.set(`${conn.from}→${conn.to}`, 0);
      }
      const currentAgents = agentsRef.current;
      for (const agent of currentAgents) {
        if (agent.path.length > 0 && agent.pathIndex > 0 && agent.pathIndex < agent.path.length) {
          for (const conn of CONNECTORS) {
            const fromWs = wsById.get(conn.from);
            const toWs = wsById.get(conn.to);
            if (!fromWs || !toWs) continue;
            const prevMap2 = new Map(currentAgents.map(a => [a.id, a]));
            const prev = prevMap2.get(agent.id);
            if (prev && prev.workstationId === conn.from && agent.workstationId === conn.to) {
              const key = `${conn.from}→${conn.to}`;
              connectorTraffic.set(key, (connectorTraffic.get(key) ?? 0) + 1);
            }
          }
        }
      }
      for (const conn of CONNECTORS) {
        const fromWs = wsById.get(conn.from);
        const toWs = wsById.get(conn.to);
        if (fromWs && toWs) {
          const traffic = connectorTraffic.get(`${conn.from}→${conn.to}`) ?? 0;
          drawConnector(ctx, fromWs, toWs, conn.label, conn.variant, now, effectiveReducedMotion, traffic);
        }
      }

      const frameAgents = agentsRef.current;
      const stationCounts = new Map<WorkstationType, number>();
      for (const agent of frameAgents) {
        stationCounts.set(agent.workstationId, (stationCounts.get(agent.workstationId) ?? 0) + 1);
      }
      const runningCount = frameAgents.filter((agent) => agent.status === "running").length;
      const errorCount = frameAgents.filter((agent) => agent.status === "error").length;
      const completedCount = frameAgents.filter((agent) => agent.status === "completed").length;
      const hottestStation = WORKSTATIONS.reduce<Workstation | null>((best, ws) => {
        if (!best) return ws;
        return (stationCounts.get(ws.id) ?? 0) > (stationCounts.get(best.id) ?? 0) ? ws : best;
      }, null);
      const latestCanvasEvent = narrativeEvents[0];

      // In-canvas broadcast scoreboard: keeps livestream screenshots self-explanatory.
      ctx.save();
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.strokeStyle = errorCount > 0 ? "rgba(248,113,113,0.42)" : "rgba(52,211,153,0.22)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(780, 610, 440, 156, 16);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = errorCount > 0 ? "#fca5a5" : "#34d399";
      ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(errorCount > 0 ? "FLEET ATTENTION" : runningCount > 0 ? "HERMES FLEET LIVE" : "FLEET STANDBY", 804, 632);
      const metricY = 662;
      const metrics = [
        { label: "RUN", value: runningCount, color: "#22d3ee" },
        { label: "ERR", value: errorCount, color: "#ef4444" },
        { label: "DONE", value: completedCount, color: "#34d399" },
        { label: "ALL", value: frameAgents.length, color: "#a78bfa" },
      ];
      metrics.forEach((metric, index) => {
        const x = 804 + index * 96;
        ctx.fillStyle = metric.color;
        ctx.font = "bold 22px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.fillText(String(metric.value), x, metricY);
        ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.78)" : "rgba(226,232,240,0.58)";
        ctx.font = "bold 9px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.fillText(metric.label, x, metricY + 27);
      });
      ctx.fillStyle = "rgba(226,232,240,0.72)";
      ctx.font = "10px 'JetBrains Mono', 'Fira Code', monospace";
      const eventLine = latestCanvasEvent ? `${narrativeKindLabel(latestCanvasEvent.kind)} · ${latestCanvasEvent.title}` : "Waiting for first event";
      ctx.fillText(eventLine.slice(0, 54), 804, 720);
      ctx.fillStyle = "rgba(148,163,184,0.66)";
      ctx.fillText(`Hot station: ${hottestStation ? hottestStation.label : "none"}`.slice(0, 54), 804, 740);
      ctx.restore();

      // Idle fleet overlay — if no running agents, show subtle central watermark
      if (runningCount === 0 && frameAgents.length > 0) {
        ctx.save();
        // Slower, subtler pulse under reduced motion
        const pulsePeriod = effectiveReducedMotion ? 6000 : 3000;
        const pulseAmplitude = effectiveReducedMotion ? 0.015 : 0.03;
        ctx.globalAlpha = 0.12 + Math.sin(now / pulsePeriod) * pulseAmplitude;
        ctx.fillStyle = "#a78bfa";
        ctx.font = "bold 32px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("NO ACTIVE MISSIONS", CANVAS_W / 2, CANVAS_H / 2 - 10);
        ctx.font = "12px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.fillStyle = "#64748b";
        ctx.fillText(`${frameAgents.length} agents in terminal state`, CANVAS_W / 2, CANVAS_H / 2 + 22);
        ctx.restore();
      }

      // ── Per-station agent data for richer displays ──────────────
      const stationAgents = new Map<WorkstationType, AgentSprite[]>();
      const stationModels = new Map<WorkstationType, Map<string, number>>();
      for (const ws of WORKSTATIONS) {
        stationAgents.set(ws.id, []);
        stationModels.set(ws.id, new Map());
      }
      for (const agent of frameAgents) {
        stationAgents.get(agent.workstationId)?.push(agent);
        const modelMap = stationModels.get(agent.workstationId)!;
        modelMap.set(agent.model, (modelMap.get(agent.model) ?? 0) + 1);
      }

      // ── Station Cards ────────────────────────────────────────────
      for (const ws of WORKSTATIONS) {
        const stationCount = stationCounts.get(ws.id) ?? 0;
        const agentsHere = stationAgents.get(ws.id) ?? [];
        const modelMap = stationModels.get(ws.id) ?? new Map();
        const isLatestEventStation = latestCanvasEvent?.workstationId === ws.id && Date.now() - latestCanvasEvent.timestamp < 12_000;
        const isHotStation = hottestStation?.id === ws.id && stationCount > 0;
        const maxAgents = Math.max(1, ...Array.from(stationCounts.values()));
        const density = Math.min(1, stationCount / maxAgents);

        // Density-graded fill
        const fillAlpha = prefersHighContrast ? 0.26 : 0.08 + density * 0.14;
        ctx.fillStyle = ws.color + Math.round(fillAlpha * 255).toString(16).padStart(2, "0");
        ctx.strokeStyle = ws.color + (prefersHighContrast ? "CC" : isHotStation ? "88" : "40");
        ctx.lineWidth = prefersHighContrast ? 2.5 : isHotStation ? 2 : 1.5;

        if (!effectiveReducedMotion && stationCount > 0 && (ws.id === "error" || isHotStation || isLatestEventStation)) {
          ctx.shadowColor = ws.color;
          ctx.shadowBlur = 18 + Math.sin(now / 800) * 6;
        }

        ctx.beginPath();
        ctx.roundRect(ws.x, ws.y, ws.w, ws.h, 12);
        ctx.fill();
        ctx.stroke();
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;

        // Hover highlight
        if (hoveredStationRef.current === ws.id) {
          ctx.strokeStyle = ws.color + "CC";
          ctx.lineWidth = 3;
          ctx.shadowColor = ws.color + "66";
          ctx.shadowBlur = 12;
          ctx.beginPath();
          ctx.roundRect(ws.x - 2, ws.y - 2, ws.w + 4, ws.h + 4, 14);
          ctx.stroke();
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          // Click hint text — brighter and pulsing
          const pulseAlpha = 0.6 + Math.sin(now / 600) * 0.3;
          ctx.fillStyle = ws.color + Math.round(pulseAlpha * 255).toString(16).padStart(2, "0");
          ctx.font = "bold 9px 'JetBrains Mono', 'Fira Code', monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillText("click for station detail", ws.x + ws.w / 2, ws.y - 6);
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
        }

        // --- Header strip with emoji + label + sparkline ---
        const HEADER_H = 36;
        ctx.fillStyle = ws.color + (prefersHighContrast ? "26" : "10");
        ctx.beginPath();
        ctx.roundRect(ws.x + 1, ws.y + 1, ws.w - 2, HEADER_H, [12, 12, 0, 0]);
        ctx.fill();

        ctx.font = "14px sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(ws.emoji, ws.x + 12, ws.y + HEADER_H / 2);

        ctx.fillStyle = prefersHighContrast ? "#ffffff" : ws.color;
        ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.fillText(ws.label, ws.x + 32, ws.y + HEADER_H / 2);

        // Sparkline dots
        const recentTools = agentsHere
          .filter(a => a.currentTool && a.currentTool !== "thinking")
          .slice(0, 5)
          .map(a => a.currentTool);
        const sparkX = ws.x + ws.w - 66;
        const sparkY = ws.y + HEADER_H / 2;
        for (let i = 0; i < 5; i++) {
          const dotX = sparkX + i * 10;
          const hasTool = i < recentTools.length;
          const runningAgent = agentsHere.find(a => a.status === "running" && a.currentTool === recentTools[i]);
          ctx.fillStyle = hasTool
            ? (runningAgent ? "#22d3ee" : ws.color + "88")
            : "rgba(255,255,255,0.08)";
          ctx.beginPath();
          ctx.arc(dotX, sparkY, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // --- Body: agent roster ---
        const BODY_TOP = ws.y + HEADER_H + 6;
        const BODY_H = ws.h - HEADER_H - 32;
        const sortedAgents = [...agentsHere].sort((a, b) => {
          const prio: Record<string, number> = { running: 0, error: 1, stale: 2, completed: 3 };
          return (prio[a.status] ?? 4) - (prio[b.status] ?? 4);
        });

        if (sortedAgents.length > 0) {
          const maxRows = Math.floor(BODY_H / 16);
          const displayAgents = sortedAgents.slice(0, maxRows);
          const moreCount = sortedAgents.length - displayAgents.length;

          ctx.textAlign = "left";
          ctx.textBaseline = "top";
          for (let i = 0; i < displayAgents.length; i++) {
            const agent = displayAgents[i];
            const rowY = BODY_TOP + i * 16;
            const shortName = agent.title.slice(0, 20) + (agent.title.length > 20 ? "…" : "");

            ctx.fillStyle =
              agent.status === "running" ? "#22d3ee" :
              agent.status === "error" ? "#ef4444" :
              agent.status === "completed" ? "#34d399" : "#64748b";
            ctx.beginPath();
            ctx.arc(ws.x + 12, rowY + 5, 3.5, 0, Math.PI * 2);
            ctx.fill();

            if (agent.role === "orchestrator") {
              ctx.fillStyle = "rgba(167,139,250,0.7)";
              ctx.font = "8px sans-serif";
              ctx.fillText("⬡", ws.x + 20, rowY + 1);
            }

            ctx.fillStyle = agent.status === "running" ? "rgba(226,232,240,0.9)" :
                            agent.status === "error" ? "rgba(252,165,165,0.9)" : "rgba(148,163,184,0.7)";
            ctx.font = "9px 'JetBrains Mono', 'Fira Code', monospace";
            const nameX = agent.role === "orchestrator" ? 32 : 20;
            ctx.fillText(shortName, ws.x + nameX, rowY + 2);

            ctx.fillStyle = "rgba(148,163,184,0.45)";
            ctx.font = "7px 'JetBrains Mono', 'Fira Code', monospace";
            ctx.textAlign = "right";
            const modelShort = agent.model.split("/").pop()?.slice(0, 8) ?? agent.model.slice(0, 8);
            ctx.fillText(modelShort, ws.x + ws.w - 10, rowY + 2);
            ctx.textAlign = "left";
          }

          if (moreCount > 0) {
            const moreY = BODY_TOP + displayAgents.length * 16;
            ctx.fillStyle = "rgba(148,163,184,0.4)";
            ctx.font = "8px 'JetBrains Mono', 'Fira Code', monospace";
            ctx.fillText(`+${moreCount} more`, ws.x + 12, moreY + 2);
          }
        } else {
          // Empty station — show a subtle "available" state
          ctx.fillStyle = "rgba(148,163,184,0.15)";
          ctx.font = "9px 'JetBrains Mono', 'Fira Code', monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("available", ws.x + ws.w / 2, BODY_TOP + BODY_H / 2 - 7);
          ctx.fillStyle = "rgba(148,163,184,0.08)";
          ctx.fillText("—", ws.x + ws.w / 2, BODY_TOP + BODY_H / 2 + 9);
        }

        // --- Footer: tool indicator + model bar ---
        const FOOTER_Y = ws.y + ws.h - 26;
        const runningHere = agentsHere.filter(a => a.status === "running");
        if (runningHere.length > 0) {
          const toolLabel = friendlyToolName(runningHere[0].currentTool || "working");
          ctx.fillStyle = "rgba(34,211,238,0.7)";
          ctx.font = "8px 'JetBrains Mono', 'Fira Code', monospace";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(toolLabel.slice(0, 28), ws.x + 12, FOOTER_Y);
        } else if (stationCount > 0) {
          ctx.fillStyle = "rgba(148,163,184,0.4)";
          ctx.font = "8px 'JetBrains Mono', 'Fira Code', monospace";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(stationCount === 1 ? "1 agent idle" : `${stationCount} agents idle`, ws.x + 12, FOOTER_Y);
        }

        // Model distribution mini-bar
        if (modelMap.size > 0) {
          const barW = ws.w - 30;
          const barH = 4;
          const barX = ws.x + 15;
          const barY = FOOTER_Y + 10;
          const totalModels = Array.from(modelMap.values()).reduce((s, v) => s + v, 0);
          const modelColors = ["#22d3ee", "#a78bfa", "#34d399", "#f472b6", "#fbbf24", "#ef4444"];
          let barCursor = barX;
          let ci = 0;
          for (const [, count] of modelMap) {
            const segW = Math.max(3, (count / totalModels) * barW);
            ctx.fillStyle = modelColors[ci % modelColors.length];
            ctx.fillRect(barCursor, barY, segW, barH);
            barCursor += segW;
            ci++;
          }
        }

        // Cost burn rate — right side of footer
        if (stationCount > 0) {
          const totalStationCost = agentsHere.reduce((sum, a) => sum + (a.cost || 0), 0);
          const costText = totalStationCost > 0 ? `$${totalStationCost.toFixed(2)}` : "";
          const compressCount = agentsHere.filter(a => a.compressed).length;
          if (costText) {
            ctx.fillStyle = "rgba(251,191,36,0.6)";
            ctx.font = "7px 'JetBrains Mono', 'Fira Code', monospace";
            ctx.textAlign = "right";
            ctx.textBaseline = "middle";
            ctx.fillText(costText, ws.x + ws.w - 12, FOOTER_Y);
            ctx.textAlign = "left";
          }
          // Compression badge
          if (compressCount > 0) {
            ctx.fillStyle = "rgba(148,163,184,0.5)";
            ctx.font = "7px 'JetBrains Mono', 'Fira Code', monospace";
            ctx.textAlign = "right";
            ctx.textBaseline = "middle";
            ctx.fillText(`📦${compressCount}`, ws.x + ws.w - (costText ? 56 : 12), FOOTER_Y);
            ctx.textAlign = "left";
          }
        }

        // --- Dual badge ---
        if (stationCount > 0) {
          const bx = ws.x + ws.w - 16;
          const by = ws.y + 16;
          if (runningHere.length > 0 && !effectiveReducedMotion) {
            ctx.strokeStyle = ws.color + "66";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(bx, by, 16 + Math.sin(now / 600) * 2, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.fillStyle = ws.color;
          ctx.beginPath();
          ctx.arc(bx, by, 14, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "rgba(0,0,0,0.4)";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 11px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(stationCount), bx, by);
        }

        // Narrative badge
        if (isLatestEventStation && latestCanvasEvent) {
          const badgeText = narrativeKindLabel(latestCanvasEvent.kind).toUpperCase();
          ctx.font = "bold 7px 'JetBrains Mono', 'Fira Code', monospace";
          const badgeW = ctx.measureText(badgeText).width + 14;
          const badgeX = ws.x + 12;
          const badgeY = ws.y + ws.h - 10;
          ctx.fillStyle = latestCanvasEvent.kind === "error" ? "rgba(239,68,68,0.85)" : "rgba(217,70,239,0.70)";
          ctx.strokeStyle = "rgba(255,255,255,0.18)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(badgeX, badgeY - 10, badgeW, 16, 8);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(badgeText, badgeX + badgeW / 2, badgeY - 2);
        }
      }

      const speed = effectiveReducedMotion ? Infinity : AGENT_SPEED * (dt / 16.667);

      for (const agent of frameAgents) {
        if (!paused && agent.path.length > 0 && agent.pathIndex < agent.path.length) {
          const waypoint = agent.path[agent.pathIndex];
          const dx = waypoint.x - agent.x;
          const dy = waypoint.y - agent.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          // Ease the effective speed along the path for smoother transit feel
          const easedSpeed = speed * (0.7 + 0.3 * easeInOutQuad(agent.animProgress));
          if (dist < easedSpeed) {
            agent.x = waypoint.x;
            agent.y = waypoint.y;
            agent.pathIndex++;
            if (agent.pathIndex >= agent.path.length) {
              agent.animProgress = 1;
              agent.path = [];
              agent.pathIndex = 0;
            }
          } else {
            agent.x += (dx / dist) * easedSpeed;
            agent.y += (dy / dist) * easedSpeed;
            agent.animProgress = 1 - ((agent.path.length - agent.pathIndex) / agent.path.length);
          }
        } else if (!paused && agent.animProgress < 1 && agent.path.length === 0) {
          const dx = agent.targetX - agent.x;
          const dy = agent.targetY - agent.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          // Ease-out on arrival: agents decelerate as they near their target.
          // Progress is estimated from distance — closer → more deceleration.
          const progress = Math.min(1, Math.max(0, 1 - dist / 120));
          const easedSpeed = speed * (0.4 + 0.6 * easeOutCubic(progress));
          if (dist < easedSpeed) {
            agent.x = agent.targetX;
            agent.y = agent.targetY;
            agent.animProgress = 1;
          } else {
            agent.x += (dx / dist) * easedSpeed;
            agent.y += (dy / dist) * easedSpeed;
          }
        }

        const alpha = agent.status === "stale" ? 0.4 : 1;
        let color = "#a78bfa";
        if (agent.status === "completed") color = "#34d399";
        else if (agent.status === "error") color = "#ef4444";
        else if (agent.status === "running") color = "#22d3ee";

        const stationCount = stationCounts.get(agent.workstationId) ?? 1;
        const iconSize = stationCount > 24 ? 8 : stationCount > 12 ? 10 : 12;
        const glowSize = iconSize + (stationCount > 24 ? 7 : 10);

        ctx.globalAlpha = alpha;

        if (agent.path.length > 0 && agent.pathIndex > 0 && agent.pathIndex < agent.path.length) {
          const prevWp = agent.path[agent.pathIndex - 1];
          ctx.strokeStyle = color + "20";
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          ctx.moveTo(prevWp.x, prevWp.y);
          ctx.lineTo(agent.x, agent.y);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Attention level ring
        if (agent.attentionLevel === "alert") {
          ctx.strokeStyle = "#ef444480";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, glowSize + 4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (agent.attentionLevel === "watch") {
          ctx.strokeStyle = "#fbbf2466";
          ctx.lineWidth = 1;
          ctx.setLineDash([1, 4]);
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, glowSize + 3, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Glow
        const gradient = ctx.createRadialGradient(agent.x, agent.y, 0, agent.x, agent.y, glowSize);
        gradient.addColorStop(0, color + "48");
        gradient.addColorStop(1, "transparent");
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(agent.x, agent.y, glowSize, 0, Math.PI * 2);
        ctx.fill();

        // Chain spawn animation — expanding ring for new agents (<5s old)
        if (!effectiveReducedMotion && agent.spawnTime > 0) {
          const age = (now - agent.spawnTime) / 1000;
          if (age < 5) {
            const spawnProgress = age / 5; // 0 → 1 over 5 seconds
            const spawnR = glowSize + 4 + spawnProgress * 18;
            const spawnAlpha = 0.6 * (1 - spawnProgress);
            ctx.strokeStyle = color + Math.round(spawnAlpha * 255).toString(16).padStart(2, "0");
            ctx.lineWidth = 2 * (1 - spawnProgress * 0.6);
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.arc(agent.x, agent.y, spawnR, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            // Small spark particles
            if (spawnProgress < 0.5 && agent.depth > 0) {
              const sparkAlpha = spawnAlpha * 0.7;
              ctx.fillStyle = color + Math.round(sparkAlpha * 255).toString(16).padStart(2, "0");
              for (let s = 0; s < 3; s++) {
                const sparkAngle = (now / 200 + s * 2.1) % (Math.PI * 2);
                const sparkDist = spawnR + 3 + Math.sin(now / 300 + s) * 4;
                ctx.beginPath();
                ctx.arc(
                  agent.x + Math.cos(sparkAngle) * sparkDist,
                  agent.y + Math.sin(sparkAngle) * sparkDist,
                  1.2, 0, Math.PI * 2,
                );
                ctx.fill();
              }
            }
          }
        }

        // Role-differentiated shape
        ctx.fillStyle = color;
        if (agent.role === "orchestrator") {
          drawDiamond(ctx, agent.x, agent.y, iconSize + 1);
          ctx.fill();
          ctx.strokeStyle = prefersHighContrast ? "#000000" : "#fff";
          ctx.lineWidth = prefersHighContrast ? 2.5 : 1.2;
          drawDiamond(ctx, agent.x, agent.y, iconSize + 3);
          ctx.stroke();
        } else if (agent.status === "error") {
          drawTriangle(ctx, agent.x, agent.y, iconSize + 1, now);
          ctx.fill();
          ctx.strokeStyle = prefersHighContrast ? "#000000" : "#fff";
          ctx.lineWidth = prefersHighContrast ? 2.5 : 1.2;
          drawTriangle(ctx, agent.x, agent.y, iconSize + 3, now);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, iconSize, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = prefersHighContrast ? "#000000" : "#fff";
          ctx.lineWidth = prefersHighContrast ? 2.5 : 1.5;
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, iconSize + 2, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Running pulse
        if (agent.status === "running" && !effectiveReducedMotion) {
          const pulseR = iconSize + 4 + Math.sin(now / 400 + agent.id.charCodeAt(0) * 0.1) * 3;
          ctx.strokeStyle = color + "40";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, pulseR, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Idle fade ring for stale agents
        if (agent.status === "stale" && agent.idleSeconds > 300 && !effectiveReducedMotion) {
          const idleR = iconSize + 6 + Math.min(agent.idleSeconds / 600, 1) * 8;
          ctx.strokeStyle = "rgba(100,116,139,0.2)";
          ctx.lineWidth = 0.8;
          ctx.setLineDash([2, 6]);
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, idleR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        if (directorMode && (stationCount <= 8 || agent.status === "error")) {
          const shortLabel = agent.status === "error" ? "! " : "";
          const label = `${shortLabel}${agent.title}`.slice(0, 20);
          const labelW = Math.min(150, ctx.measureText(label).width + 14);
          const labelX = Math.min(CANVAS_W - labelW - 8, Math.max(8, agent.x + iconSize + 8));
          const labelY = Math.min(CANVAS_H - 24, Math.max(8, agent.y - 12));
          ctx.fillStyle = agent.status === "error" ? "rgba(127,29,29,0.74)" : "rgba(0,0,0,0.58)";
          ctx.strokeStyle = color + "66";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(labelX, labelY, labelW, 22, 11);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = prefersHighContrast ? "#ffffff" : "rgba(248,250,252,0.88)";
          ctx.font = "bold 9px 'JetBrains Mono', 'Fira Code', monospace";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(label, labelX + 7, labelY + 11);
        }

        ctx.globalAlpha = 1;
      }

      // ── Redraw station headers + badges over agents ───────────
      for (const ws of WORKSTATIONS) {
        const count = stationCounts.get(ws.id) ?? 0;
        const HEADER_H = 36;

        // Redraw header strip over agents
        ctx.fillStyle = ws.color + (prefersHighContrast ? "26" : "10");
        ctx.beginPath();
        ctx.roundRect(ws.x + 1, ws.y + 1, ws.w - 2, HEADER_H, [12, 12, 0, 0]);
        ctx.fill();

        // Redraw emoji icon
        ctx.font = "14px sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(ws.emoji, ws.x + 12, ws.y + HEADER_H / 2);

        // Redraw label
        ctx.fillStyle = prefersHighContrast ? "#ffffff" : ws.color;
        ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.fillText(ws.label, ws.x + 32, ws.y + HEADER_H / 2);

        // Redraw count badge
        if (count > 0) {
          const bx = ws.x + ws.w - 16;
          const by = ws.y + 16;
          const agentsHere = stationAgents.get(ws.id) ?? [];
          const runningHere = agentsHere.filter(a => a.status === "running");
          if (runningHere.length > 0 && !effectiveReducedMotion) {
            ctx.strokeStyle = ws.color + "66";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(bx, by, 16 + Math.sin(now / 600) * 2, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.fillStyle = ws.color;
          ctx.beginPath();
          ctx.arc(bx, by, 14, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "rgba(0,0,0,0.4)";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 11px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(count), bx, by);
        }
      }

      if (!effectiveReducedMotion) {
        animFrame.current = requestAnimationFrame(draw);
      } else {
        // Reduced motion: throttle to ~2 FPS so hover effects, overlays, and
        // information badges still update — but without rapid motion.
        const REDUCED_FRAME_MS = 500;
        const nowMs = performance.now();
        if (!lastReducedFrameRef.current || nowMs - lastReducedFrameRef.current >= REDUCED_FRAME_MS) {
          lastReducedFrameRef.current = nowMs;
          animFrame.current = requestAnimationFrame(draw);
        } else {
          // Schedule a check at the next eligible time
          animFrame.current = requestAnimationFrame(draw);
        }
      }
    }

    draw();
    return () => cancelAnimationFrame(animFrame.current);
  }, [paused, effectiveReducedMotion, prefersHighContrast, directorMode, renderTick]);

  /* ── Screen reader announcements ─────────────────────────────── */

  useEffect(() => {
    const live = liveRegionRef.current;
    if (!live) return;
    const counts: Record<WorkstationType, number> = {
      research: 0, code: 0, planning: 0, communication: 0, analysis: 0, media: 0, idle: 0, error: 0,
    };
    for (const a of agents) {
      counts[a.workstationId]++;
    }
    const running = agents.filter((a) => a.status === "running").length;
    const errored = agents.filter((a) => a.status === "error").length;
    const summary = `${agents.length} agents: ${running} running, ${errored} errors`;
    if (summary !== prevAgentSummary.current) {
      prevAgentSummary.current = summary;
      live.textContent = summary;
      setTimeout(() => { if (live) live.textContent = ""; }, 100);
    }
  }, [agents]);

  /* ── Hover detection ─────────────────────────────────────────── */

  const getAgentAtPoint = useCallback((clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const scaleX = CANVAS_W / rect.width;
    const scaleY = CANVAS_H / rect.height;
    const mx = (clientX - rect.left) * scaleX;
    const my = (clientY - rect.top) * scaleY;
    return agentsRef.current.find((a) => {
      const dx = a.x - mx;
      const dy = a.y - my;
      return dx * dx + dy * dy < 20 * 20;
    }) ?? null;
  }, []);

  /* ── Station hit detection ──────────────────────────────────── */

  const getStationAtPoint = useCallback((clientX: number, clientY: number): WorkstationType | null => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const scaleX = CANVAS_W / rect.width;
    const scaleY = CANVAS_H / rect.height;
    const mx = (clientX - rect.left) * scaleX;
    const my = (clientY - rect.top) * scaleY;
    for (const ws of WORKSTATIONS) {
      if (mx >= ws.x && mx <= ws.x + ws.w && my >= ws.y && my <= ws.y + ws.h) {
        return ws.id;
      }
    }
    return null;
  }, []);

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    // Station click takes priority over agent click
    const stationHit = getStationAtPoint(e.clientX, e.clientY);
    if (stationHit) {
      setSelectedStation(stationHit);
      return;
    }
    const agentHit = getAgentAtPoint(e.clientX, e.clientY);
    if (agentHit) {
      navigate(agentHit.sessionUrl);
    }
  }, [getAgentAtPoint, getStationAtPoint, navigate]);

  const handleCanvasMouseMove = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const stationHit = getStationAtPoint(e.clientX, e.clientY);
      setHoveredStation(stationHit);
      hoveredStationRef.current = stationHit;
      if (stationHit && !hoveredAgent) {
        // Show station cursor hint without agent tooltip
        setHoveredAgent(null);
        return;
      }
      const hit = getAgentAtPoint(e.clientX, e.clientY);
      if (hit) {
        setHoveredAgent(hit);
        setTooltipPos({ x: e.clientX - rect.left + 16, y: e.clientY - rect.top - 10 });
      } else {
        setHoveredAgent(null);
      }
    },
    [getAgentAtPoint, getStationAtPoint, hoveredAgent],
  );

  const handleCanvasMouseLeave = useCallback(() => setHoveredAgent(null), []);

  const keyboardAgents = useMemo(
    () => [...agents].sort((a, b) => {
      const priority: Record<AgentSprite["status"], number> = { running: 0, error: 1, stale: 2, completed: 3 };
      return priority[a.status] - priority[b.status] || a.title.localeCompare(b.title);
    }),
    [agents],
  );

  const fleetSummary = useMemo(() => {
    const running = agents.filter((a) => a.status === "running");
    const errored = agents.filter((a) => a.status === "error");
    const completed = agents.filter((a) => a.status === "completed").length;
    const active = running[0] ?? errored[0] ?? agents[0];
    const activePhase = phaseForWorkstation(active?.workstationId);
    const currentAction = active
      ? friendlyToolName(active.currentTool)
      : "Awaiting the next mission";
    const phaseCounts = MISSION_PHASES.reduce<Record<string, number>>((counts, phase) => {
      counts[phase] = 0;
      return counts;
    }, {});
    const stationCounts = WORKSTATIONS.reduce<Record<WorkstationType, number>>((counts, ws) => {
      counts[ws.id] = 0;
      return counts;
    }, {} as Record<WorkstationType, number>);
    for (const agent of agents) {
      const phase = phaseForWorkstation(agent.workstationId);
      phaseCounts[phase] = (phaseCounts[phase] ?? 0) + 1;
      stationCounts[agent.workstationId] += 1;
    }
    const hotStation = WORKSTATIONS.reduce<Workstation | null>((best, ws) => {
      if (!best) return ws;
      return stationCounts[ws.id] > stationCounts[best.id] ? ws : best;
    }, null);
    const utilization = agents.length === 0 ? 0 : Math.round((running.length / agents.length) * 100);
    const fleetCost = agents.reduce((sum, a) => sum + (a.cost || 0), 0);
    return {
      running: running.length,
      errored: errored.length,
      completed,
      active,
      activePhase,
      currentAction,
      hotStation,
      phaseCounts,
      stationCounts,
      utilization,
      fleetCost,
      statusLabel: errored.length > 0 ? "Attention needed" : running.length > 0 ? "Live mission" : "Standing by",
    };
  }, [agents]);

  const tickerEvents = narrativeEvents.slice(0, 6);

  /* ── Render ──────────────────────────────────────────────────── */

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Spinner className="h-7 w-7" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 py-24">
        <p className="text-sm text-red-400">Failed to load fleet data</p>
        <p className="text-xs text-text-tertiary">{error}</p>
        <Button ghost onClick={() => { setLoading(true); setError(null); void loadFleet(); }}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="relative flex min-w-0 flex-1 flex-col px-3 sm:px-6 pt-2 sm:pt-4">
      <div
        ref={liveRegionRef}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      />

      <div className="mb-4 flex items-center justify-between gap-4">
        <div>
          <h1 className="font-mondwest text-display text-[0.75rem] uppercase tracking-[0.18em] text-foreground">
            Fleet Map
          </h1>
          <p className="mt-1 text-[0.65rem] text-text-tertiary">
            {agents.length} agent{agents.length !== 1 ? "s" : ""} across {WORKSTATIONS.length} workstations
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            ghost
            className={cn("h-7 px-2 text-[0.58rem] uppercase tracking-[0.12em]", directorMode && "border border-fuchsia-300/30 bg-fuchsia-300/10 text-fuchsia-100")}
            aria-pressed={directorMode}
            aria-label={directorMode ? "Disable director mode" : "Enable director mode"}
            onClick={() => setDirectorMode((enabled) => !enabled)}
          >
            Director
          </Button>
          {prefersReducedMotion && (
            <Button
              ghost
              className={cn("h-7 px-2 text-[0.58rem] uppercase tracking-[0.12em]", forceAnimate && "border border-cyan-300/30 bg-cyan-300/10 text-cyan-100")}
              aria-pressed={forceAnimate}
              aria-label={forceAnimate ? "Respect OS motion preference" : "Force animate (override OS)"}
              onClick={() => setForceAnimate((f) => !f)}
              title="Override OS reduced-motion preference"
            >
              Animate
            </Button>
          )}
          <Button
            ghost
            size="icon"
            className="h-7 w-7"
            aria-label={paused ? "Resume animation" : "Pause animation"}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </Button>
          <Button
            ghost
            size="icon"
            className="h-7 w-7"
            aria-label="Refresh fleet map"
            onClick={() => { setLoading(true); void loadFleet(); }}
          >
            <RotateCw className="h-3.5 w-3.5" />
          </Button>
          <Button
            ghost
            size="icon"
            className="h-7 w-7"
            aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            onClick={() => setFullscreen((f) => !f)}
          >
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>

      <div className={cn("relative select-none overflow-auto rounded-lg border border-midground/20 bg-background-base/60 p-2 sm:p-4", fullscreen && "fixed inset-4 z-50 bg-background-base/95 p-4 shadow-[0_0_80px_rgba(167,139,250,0.22)] backdrop-blur-xl")}>
        {/* ── Compact KPI Strip (60px) ────────────────────────── */}
        <div className="mx-auto mb-2 max-w-[1260px]">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-fuchsia-300/15 bg-gradient-to-r from-fuchsia-500/8 via-background-base/60 to-emerald-400/8 px-4 py-1.5">
            {/* Status label + live indicator */}
            <div className="flex items-center gap-2">
              <span className={cn(
                "h-2 w-2 rounded-full animate-pulse",
                fleetSummary.errored > 0 ? "bg-red-400" : fleetSummary.running > 0 ? "bg-cyan-400" : "bg-slate-500",
              )} />
              <span className="text-[0.58rem] uppercase tracking-[0.2em] text-fuchsia-200/80">
                {fleetSummary.statusLabel}
              </span>
            </div>
            {/* KPI badges */}
            <span className="text-[0.58rem] uppercase tracking-[0.12em] text-text-secondary">
              <span className="text-foreground font-semibold">{agents.length}</span> agents
            </span>
            <span className="text-[0.58rem] text-cyan-300/80">
              <span className="font-semibold">{fleetSummary.running}</span> running
            </span>
            <span className="text-[0.58rem] text-red-300/80">
              <span className="font-semibold">{fleetSummary.errored}</span> attention
            </span>
            <span className="text-[0.58rem] text-emerald-300/80">
              <span className="font-semibold">{fleetSummary.completed}</span> done
            </span>
            <span className="text-[0.58rem] text-fuchsia-300/80">
              {fleetSummary.utilization}% util
            </span>
            <span className="text-[0.58rem] text-yellow-300/80">
              hot: <span className="font-semibold">{fleetSummary.hotStation?.label ?? "—"}</span>
            </span>
            <span className="text-[0.58rem] text-amber-300/70">
              💰 <span className="font-semibold">${fleetSummary.fleetCost.toFixed(2)}</span>
            </span>
            {/* Phase indicator */}
            <span className="ml-auto text-[0.58rem] uppercase tracking-[0.14em] text-emerald-200/70">
              {fleetSummary.activePhase}
            </span>
            {/* Ticker scroll — latest 3 events */}
            {tickerEvents.length > 0 && (
              <div className="ml-4 flex items-center gap-2 overflow-hidden max-w-[340px]" aria-label="Live event ticker">
                <span className="shrink-0 text-[0.52rem] uppercase tracking-[0.14em] text-cyan-300/60">Live</span>
                <div className="flex min-w-0 gap-2 overflow-x-auto no-scrollbar">
                  {tickerEvents.slice(0, 3).map((ev) => {
                    const s = narrativeStyles(ev.kind);
                    return (
                      <span key={`ticker-${ev.id}`} className={cn("inline-flex shrink-0 items-center gap-1 rounded-full border bg-background-base/50 px-2 py-0.5 text-[0.54rem]", s.border)}>
                        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", s.dot)} />
                        <span className={cn("shrink-0 text-[0.5rem] uppercase tracking-[0.1em]", s.text)}>{narrativeKindLabel(ev.kind)}</span>
                        <span className="truncate text-text-tertiary">{ev.title}</span>
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        <canvas
          ref={canvasRef}
          className={cn(
            "mx-auto h-auto w-full rounded-lg border border-fuchsia-300/10 bg-black shadow-[0_0_48px_rgba(52,211,153,0.08)]",
            hoveredStation ? "cursor-pointer" : "cursor-crosshair",
          )}
          style={{ maxWidth: `${CANVAS_W}px`, padding: 0 }}
          onMouseMove={handleCanvasMouseMove}
          onMouseLeave={handleCanvasMouseLeave}
          onClick={handleCanvasClick}
          role="img"
          aria-label={`Fleet map showing ${agents.length} agents across 8 workstations: ${fleetSummary.running} running, ${fleetSummary.errored} needing attention, ${fleetSummary.completed} completed`}
        />

        {/* Legend inline over canvas footer */}
        <div className="mx-auto mt-2 flex max-w-[1260px] flex-wrap gap-3 text-[0.6rem] text-text-tertiary">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-cyan-400" /> Running
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-emerald-400" /> Completed
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-red-400" /> Error
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-gray-400" /> Stale
          </span>
          <span className="flex items-center gap-1">
            <span className="text-[0.6rem]">⬡</span> Orchestrator
          </span>
          <span className="flex items-center gap-1">
            <span className="text-[0.55rem]">⚠</span> Alert
          </span>
          <span className="flex items-center gap-1 text-text-tertiary/70">
            Click a station card for detail view
          </span>
          {effectiveReducedMotion && (
            <span className="flex items-center gap-1 text-yellow-400/70">
              <span className="h-2 w-2 rounded-full bg-yellow-400/50" /> Reduced motion
            </span>
          )}
          {forceAnimate && (
            <span className="flex items-center gap-1 text-cyan-300/80">
              <span className="h-2 w-2 rounded-full bg-cyan-300" /> Force animate
            </span>
          )}
          {prefersHighContrast && (
            <span className="flex items-center gap-1 text-cyan-300/80">
              <span className="h-2 w-2 rounded-full border border-white bg-cyan-300/70" /> High contrast
            </span>
          )}
          {paused && (
            <span className="flex items-center gap-1 text-yellow-400/70">
              <span className="h-2 w-2 rounded-full bg-yellow-400/50" /> Paused
            </span>
          )}
        </div>

        {hoveredAgent && (
          <div
            className="pointer-events-none absolute z-40 min-w-[220px] border border-midground/30 bg-background-base/95 backdrop-blur-sm p-3 shadow-xl"
            style={{ left: tooltipPos.x, top: tooltipPos.y }}
          >
            <div className="flex items-center gap-2 mb-2">
              <span className={cn(
                "h-2 w-2 rounded-full",
                hoveredAgent.status === "running" && "bg-cyan-400",
                hoveredAgent.status === "completed" && "bg-emerald-400",
                hoveredAgent.status === "error" && "bg-red-400",
                hoveredAgent.status === "stale" && "bg-gray-400",
              )} />
              <p className="font-mondwest text-xs text-foreground truncate">{hoveredAgent.title}</p>
            </div>
            <p className="text-[0.6rem] text-text-tertiary mb-1">{hoveredAgent.model}</p>
            <div className="flex gap-4 text-[0.6rem]">
              <span className="text-text-secondary">{hoveredAgent.toolCalls} tools</span>
              <span className="text-text-secondary">${hoveredAgent.cost.toFixed(2)}</span>
            </div>
            <p className="mt-1 text-[0.6rem] text-midground truncate">
              {hoveredAgent.currentTool}
            </p>
            <Link
              to={hoveredAgent.sessionUrl}
              className="mt-2 inline-block text-[0.6rem] text-midground hover:text-foreground transition-colors pointer-events-auto"
            >
              open in Fleet →
            </Link>
          </div>
        )}
      </div>

      <section className="mt-4 rounded-lg border border-midground/15 bg-background-base/45 p-3" aria-label="Fleet narrative event timeline">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2 className="font-mondwest text-[0.68rem] uppercase tracking-[0.16em] text-foreground">
              Livestream event timeline
            </h2>
            <p className="mt-1 text-[0.58rem] text-text-tertiary">
              Human-readable, public-safe story of what the fleet is doing.
            </p>
          </div>
          <span className="rounded-full border border-fuchsia-300/20 bg-fuchsia-300/10 px-2 py-1 text-[0.56rem] uppercase tracking-[0.12em] text-fuchsia-100">
            {narrativeEvents.length} events
          </span>
        </div>
        <ol className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {narrativeEvents.length > 0 ? narrativeEvents.map((event) => {
            const styles = narrativeStyles(event.kind);
            return (
              <li key={event.id} className={cn("rounded-md border bg-black/20 p-2", styles.border)}>
                <div className="flex items-start gap-2">
                  <span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", styles.dot)} />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className={cn("truncate text-[0.66rem] font-semibold", styles.text)}>{event.title}</p>
                      <span className="shrink-0 rounded-full border border-midground/15 bg-black/25 px-1.5 py-0.5 text-[0.48rem] uppercase tracking-[0.1em] text-text-tertiary">
                        {narrativeKindLabel(event.kind)}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[0.6rem] text-text-secondary">{event.detail}</p>
                    <p className="mt-1 text-[0.54rem] uppercase tracking-[0.12em] text-text-tertiary">
                      {phaseForWorkstation(event.workstationId)} · {relativeEventAge(event.timestamp)} · {new Date(event.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                    </p>
                  </div>
                </div>
              </li>
            );
          }) : (
            <li className="rounded-md border border-midground/15 bg-black/20 p-3 text-[0.62rem] text-text-tertiary">
              Waiting for Fleet Map activity to generate the first narrative card.
            </li>
          )}
        </ol>
      </section>

      <nav className="mt-4 rounded-lg border border-midground/15 bg-background-base/40 p-3" aria-label="Fleet agents">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="font-mondwest text-[0.68rem] uppercase tracking-[0.16em] text-foreground">
            Agent drilldown
          </h2>
          <p className="text-[0.6rem] text-text-tertiary">
            Keyboard accessible links to Mission Control
          </p>
        </div>
        <div className="grid max-h-48 gap-1 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-3">
          {keyboardAgents.map((agent) => (
            <Link
              key={agent.id}
              to={agent.sessionUrl}
              className="group flex min-w-0 items-center gap-2 rounded border border-transparent px-2 py-1.5 text-[0.68rem] text-text-secondary transition-colors hover:border-midground/30 hover:bg-midground/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-midground"
            >
              <span className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                agent.status === "running" && "bg-cyan-400",
                agent.status === "completed" && "bg-emerald-400",
                agent.status === "error" && "bg-red-400",
                agent.status === "stale" && "bg-gray-400",
              )} />
              <span className="min-w-0 flex-1 truncate group-hover:text-foreground">
                {agent.title}
              </span>
              <span className="shrink-0 font-mono-ui text-[0.58rem] uppercase text-text-tertiary">
                {agent.status}
              </span>
            </Link>
          ))}
        </div>
      </nav>

      {/* ── Station Detail Modal ──────────────────────────────── */}
      {selectedStation && (() => {
        const ws = WORKSTATIONS.find((w) => w.id === selectedStation);
        if (!ws) return null;
        const stationAgents = agents.filter((a) => a.workstationId === selectedStation);
        const runningCount = stationAgents.filter((a) => a.status === "running").length;
        const errorCount = stationAgents.filter((a) => a.status === "error").length;
        const completedCount = stationAgents.filter((a) => a.status === "completed").length;
        const totalCost = stationAgents.reduce((sum, a) => sum + (a.cost || 0), 0);
        const totalToolCalls = stationAgents.reduce((sum, a) => sum + (a.toolCalls || 0), 0);
        const uniqueModels = [...new Set(stationAgents.map((a) => a.model))];
        const orchestratorCount = stationAgents.filter((a) => a.role === "orchestrator").length;
        const sortedAgents = [...stationAgents].sort((a, b) => {
          const prio: Record<string, number> = { running: 0, error: 1, stale: 2, completed: 3 };
          return (prio[a.status] ?? 4) - (prio[b.status] ?? 4);
        });

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
            onClick={() => setSelectedStation(null)}
            onKeyDown={(e) => { if (e.key === "Escape") setSelectedStation(null); }}
            role="dialog"
            aria-modal="true"
            aria-label={`${ws.label} station detail`}
          >
            <div
              className="relative max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-fuchsia-300/20 bg-background-base/98 p-6 shadow-[0_0_60px_rgba(167,139,250,0.2)] backdrop-blur-xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Close button */}
              <button
                className="absolute right-4 top-4 rounded-full border border-midground/20 p-1.5 text-text-tertiary hover:text-foreground hover:border-midground/50 transition-colors"
                onClick={() => setSelectedStation(null)}
                aria-label="Close station detail"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
              </button>

              {/* Header */}
              <div className="flex items-center gap-3 mb-4">
                <span className="text-2xl">{ws.emoji}</span>
                <div>
                  <h2 className="font-mondwest text-lg uppercase tracking-[0.14em] text-foreground">{ws.label}</h2>
                  <p className="text-[0.62rem] text-text-tertiary">{ws.caption}</p>
                </div>
              </div>

              {/* KPI summary row */}
              <div className="grid grid-cols-4 gap-3 mb-5">
                <div className="rounded-lg border border-midground/15 bg-black/25 px-3 py-2 text-center">
                  <p className="text-xl font-bold text-foreground">{stationAgents.length}</p>
                  <p className="text-[0.54rem] uppercase tracking-[0.12em] text-text-tertiary">Total</p>
                </div>
                <div className="rounded-lg border border-cyan-400/20 bg-cyan-400/10 px-3 py-2 text-center">
                  <p className="text-xl font-bold text-cyan-300">{runningCount}</p>
                  <p className="text-[0.54rem] uppercase tracking-[0.12em] text-cyan-400/70">Running</p>
                </div>
                <div className="rounded-lg border border-red-400/20 bg-red-400/10 px-3 py-2 text-center">
                  <p className="text-xl font-bold text-red-300">{errorCount}</p>
                  <p className="text-[0.54rem] uppercase tracking-[0.12em] text-red-400/70">Errors</p>
                </div>
                <div className="rounded-lg border border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-center">
                  <p className="text-xl font-bold text-emerald-300">{completedCount}</p>
                  <p className="text-[0.54rem] uppercase tracking-[0.12em] text-emerald-400/70">Done</p>
                </div>
              </div>

              {/* Stats row */}
              <div className="flex flex-wrap gap-4 mb-4 text-[0.6rem] text-text-secondary">
                <span>💰 ${totalCost.toFixed(3)} cost</span>
                <span>🔧 {totalToolCalls} tool calls</span>
                <span>🧠 {uniqueModels.length} models</span>
                <span>⬡ {orchestratorCount} orchestrators</span>
                <span>🖥️ {uniqueModels.map((m) => m.split("/").pop()?.slice(0, 8) ?? m.slice(0, 8)).join(", ")}</span>
              </div>

              {/* Agent roster */}
              <div className="space-y-1.5">
                <h3 className="text-[0.62rem] uppercase tracking-[0.14em] text-text-tertiary mb-2">
                  Agent Roster ({stationAgents.length})
                </h3>
                {sortedAgents.length === 0 ? (
                  <p className="rounded-lg border border-midground/15 bg-black/20 p-3 text-[0.62rem] text-text-tertiary text-center">
                    No agents in this station right now.
                  </p>
                ) : (
                  sortedAgents.map((agent) => (
                    <div
                      key={agent.id}
                      className="group flex items-center justify-between gap-3 rounded-lg border border-midground/10 bg-black/20 px-3 py-2 hover:border-midground/25 transition-colors cursor-pointer"
                      onClick={() => navigate(agent.sessionUrl)}
                      title="Click to open agent details"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={cn(
                          "h-2.5 w-2.5 shrink-0 rounded-full",
                          agent.status === "running" && "bg-cyan-400 animate-pulse",
                          agent.status === "completed" && "bg-emerald-400",
                          agent.status === "error" && "bg-red-400",
                          agent.status === "stale" && "bg-gray-400",
                        )} />
                        <span className="truncate text-[0.72rem] text-foreground">{agent.title}</span>
                        {agent.role === "orchestrator" && (
                          <span className="shrink-0 text-[0.6rem] text-fuchsia-300/70" title="Orchestrator">⬡</span>
                        )}
                        {agent.attentionLevel === "alert" && (
                          <span className="shrink-0 text-[0.55rem] text-red-400/80">⚠</span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 shrink-0 text-[0.58rem]">
                        <span className="text-text-secondary">{agent.model.split("/").pop()?.slice(0, 12) ?? agent.model.slice(0, 12)}</span>
                        <span className="text-text-tertiary">{friendlyToolName(agent.currentTool).slice(0, 16)}</span>
                        <span className="text-text-tertiary tabular-nums">{agent.toolCalls} calls</span>
                        <span className="text-text-tertiary tabular-nums">${agent.cost.toFixed(2)}</span>
                        <span className={cn(
                          "rounded-full px-1.5 py-0.5 text-[0.48rem] uppercase tracking-[0.1em]",
                          agent.status === "running" && "border border-cyan-400/30 bg-cyan-400/10 text-cyan-300/80",
                          agent.status === "completed" && "border border-emerald-400/30 bg-emerald-400/10 text-emerald-300/80",
                          agent.status === "error" && "border border-red-400/30 bg-red-400/10 text-red-300/80",
                          agent.status === "stale" && "border border-slate-400/30 bg-slate-400/10 text-slate-300/80",
                        )}>
                          {agent.status}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Footer hint */}
              <p className="mt-4 text-[0.54rem] text-text-tertiary text-center">
                Click any agent to navigate to their Mission Control session · Press <kbd className="px-1 rounded border border-midground/20 bg-black/30 text-[0.5rem]">Esc</kbd> or click outside to close
              </p>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
