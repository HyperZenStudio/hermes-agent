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
}

interface FleetAgent {
  id?: string;
  session_id?: string;
  tip_id?: string;
  title?: string;
  model?: string;
  status?: string;
  current_tool?: string;
  tool_call_count?: number;
  cost?: number;
  total_cost?: number;
  estimated_cost_usd?: number;
  actual_cost_usd?: number;
  children?: FleetAgent[];
}

/* ── Constants ─────────────────────────────────────────────────── */

const CANVAS_W = 1260;
const CANVAS_H = 620;
const GRID = 12;
const COLS = Math.floor(CANVAS_W / GRID);
const ROWS = Math.floor(CANVAS_H / GRID);
const AGENT_SPEED = 0.75;
const PATH_STEP = GRID;

// Station size — roomy transit-stop cards
const WS_W = 190;
const WS_H = 130;

/* Layout: a transit-map orchestration board with two readable lanes.
 *
 * TOP ROW (the main work pipeline, left → right):
 *  Research  ======>  Planning  ======>  Code  ======>  Analysis
 *
 * BOTTOM ROW (outcomes / specialized work):
 *  Error    Communication    Media    Completed/Idle
 */

function layoutStation(id: WorkstationType): Pick<Workstation, "x" | "y" | "w" | "h"> {
  const row0Y = 150;
  const row1Y = 370;
  // Evenly spaced across the full canvas — 250px between column centers
  const cols = [135, 385, 635, 885];
  const map: Partial<Record<WorkstationType, { col: number; row: number }>> = {
    research:     { col: 0, row: 0 },
    planning:     { col: 1, row: 0 },
    code:         { col: 2, row: 0 },
    analysis:     { col: 3, row: 0 },
    error:        { col: 0, row: 1 },
    communication:{ col: 1, row: 1 },
    media:        { col: 2, row: 1 },
    idle:         { col: 3, row: 1 },
  };
  const config = map[id] ?? { col: 0, row: 0 };
  return {
    x: cols[config.col],
    y: config.row === 0 ? row0Y : row1Y,
    w: WS_W,
    h: WS_H,
  };
}

function makeStations(): Workstation[] {
  return [
    { id: "research", label: "Intake / Research", caption: "Search, files, context", emoji: "📚", ...layoutStation("research"), color: "#7c3aed" },
    { id: "planning", label: "Plan / Delegate", caption: "Tasks and orchestration", emoji: "🗺", ...layoutStation("planning"), color: "#d97706" },
    { id: "code", label: "Build / Tools", caption: "Terminal, patch, code", emoji: "⚡", ...layoutStation("code"), color: "#0891b2" },
    { id: "analysis", label: "Review / Analyze", caption: "Audit and verify", emoji: "🔬", ...layoutStation("analysis"), color: "#059669" },
    { id: "communication", label: "Comms Hub", caption: "Messages and handoff", emoji: "📡", ...layoutStation("communication"), color: "#4f46e5" },
    { id: "media", label: "Media Studio", caption: "Visual/audio assets", emoji: "🎨", ...layoutStation("media"), color: "#db2777" },
    { id: "idle", label: "Completed / Idle", caption: "Finished sessions", emoji: "✓", ...layoutStation("idle"), color: "#6b7280" },
    { id: "error", label: "Needs Attention", caption: "Errors, blocked, timeout", emoji: "!", ...layoutStation("error"), color: "#dc2626" },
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
  // Main pipeline (thick continuous paths)
  { from: "research", to: "planning", label: "scope", variant: "pipeline" },
  { from: "planning", to: "code", label: "build", variant: "pipeline" },
  { from: "code", to: "analysis", label: "verify", variant: "pipeline" },
  // Downward flows into outcomes / specialized
  { from: "planning", to: "communication", label: "delegate", variant: "flow" },
  { from: "code", to: "media", label: "assets", variant: "flow" },
  { from: "analysis", to: "idle", label: "complete", variant: "flow" },
  { from: "planning", to: "error", label: "blocked", variant: "flow" },
];

function drawConnector(
  ctx: CanvasRenderingContext2D,
  fromWs: Workstation,
  toWs: Workstation,
  label: string,
  variant: "pipeline" | "flow",
  now: number,
  prefersReducedMotion: boolean,
) {
  const isPipeline = variant === "pipeline";
  const from = isPipeline
    ? { x: fromWs.x + fromWs.w + 8, y: fromWs.y + fromWs.h / 2 }
    : { x: fromWs.x + fromWs.w / 2, y: fromWs.y + fromWs.h + 8 };
  const to = isPipeline
    ? { x: toWs.x - 8, y: toWs.y + toWs.h / 2 }
    : { x: toWs.x + toWs.w / 2, y: toWs.y - 8 };
  const midX = (from.x + to.x) / 2;
  const points = isPipeline
    ? [from, { x: midX, y: from.y }, { x: midX, y: to.y }, to]
    // Horseshoe: down from source → horizontal below row0 band → up to target.
    // This avoids crossing any station interiors between rows.
    : (() => {
        const routingY = 325; // halfway between row0 bottom (280) and row1 top (370)
        return [
          from,
          { x: from.x, y: routingY },
          { x: to.x, y: routingY },
          to,
        ];
      })();

  ctx.save();

  const gradient = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
  gradient.addColorStop(0, fromWs.color + (isPipeline ? "88" : "48"));
  gradient.addColorStop(0.48, "#a78bfa" + (isPipeline ? "88" : "42"));
  gradient.addColorStop(1, toWs.color + (isPipeline ? "88" : "48"));

  // Outer glow track.
  ctx.strokeStyle = gradient;
  ctx.lineWidth = isPipeline ? 12 : 7;
  ctx.globalAlpha = isPipeline ? 0.22 : 0.13;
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

  // Moving signal packet: the signature moment, skipped for reduced motion.
  if (!prefersReducedMotion) {
    const phase = ((now / (isPipeline ? 1700 : 2400)) + (label.length * 0.071)) % 1;
    const segment = Math.min(points.length - 2, Math.floor(phase * (points.length - 1)));
    const local = phase * (points.length - 1) - segment;
    const a = points[segment];
    const b = points[segment + 1];
    const px = a.x + (b.x - a.x) * local;
    const py = a.y + (b.y - a.y) * local;
    const pulse = ctx.createRadialGradient(px, py, 0, px, py, isPipeline ? 13 : 9);
    pulse.addColorStop(0, "rgba(255,255,255,0.95)");
    pulse.addColorStop(0.42, toWs.color + "D9");
    pulse.addColorStop(1, "transparent");
    ctx.fillStyle = pulse;
    ctx.beginPath();
    ctx.arc(px, py, isPipeline ? 13 : 9, 0, Math.PI * 2);
    ctx.fill();
  }

  // Direct edge label on a pill, Graphviz/React Flow style.
  const labelX = isPipeline ? from.x + (midX - from.x) / 2 : (from.x + to.x) / 2;
  const labelY = isPipeline ? from.y - 18 : (from.y + to.y) / 2;
  ctx.font = "bold 9px 'JetBrains Mono', 'Fira Code', monospace";
  const labelW = ctx.measureText(label).width + 16;
  ctx.fillStyle = "rgba(10, 8, 24, 0.86)";
  ctx.strokeStyle = (isPipeline ? fromWs.color : "#a78bfa") + "66";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(labelX - labelW / 2, labelY - 9, labelW, 18, 9);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = isPipeline ? fromWs.color + "DD" : "#c4b5fd";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, labelX, labelY);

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
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [paused, setPaused] = useState(false);
  const liveRegionRef = useRef<HTMLDivElement>(null);
  const prevAgentSummary = useRef("");
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [prefersHighContrast, setPrefersHighContrast] = useState(false);
  const [renderTick, setRenderTick] = useState(0);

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
        setRenderTick((tick) => tick + 1);
        setLoading(false);
        return;
      }

      const flat: AgentSprite[] = [];

      function walk(node: FleetAgent, depth: number) {
        const id = node.session_id ?? node.id ?? node.tip_id ?? `agent-${flat.length}`;
        const status = normalizeAgentStatus(node.status);
        const cost = node.cost ?? node.actual_cost_usd ?? node.estimated_cost_usd ?? node.total_cost ?? 0;
        const currentTool = node.current_tool || (node.tool_call_count ? "delegate_task" : "thinking");
        const ws = statusToWorkstation(status, currentTool);
        const wsDef = WORKSTATIONS.find((w) => w.id === ws);
        const centerX = wsDef ? wsDef.x + wsDef.w / 2 : 100;
        const centerY = wsDef ? wsDef.y + wsDef.h * 0.62 : 100;

        const jitterX = wsDef ? (Math.random() - 0.5) * wsDef.w * 0.52 : 0;
        const jitterY = wsDef ? (Math.random() - 0.5) * wsDef.h * 0.28 : 0;
        const targetX = centerX + jitterX;
        const targetY = centerY + jitterY;

        flat.push({
          id,
          title: node.title || id.slice(0, 8) || "Agent",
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
          };
        }
        if (prevAgent && prevAgent.workstationId !== agent.workstationId) {
          const path = prefersReducedMotion
            ? []
            : buildTransitionPath(prevAgent, agent, walkableGrid);
          return { ...agent, x: prevAgent.x, y: prevAgent.y, path, pathIndex: 0, animProgress: 0 };
        }
        return agent;
      });
      agentsRef.current = nextAgents;
      setAgents(nextAgents);
      setRenderTick((tick) => tick + 1);

      setLoading(false);
    } catch (e) {
      setError(String(e));
      setLoading(false);
    }
  }, [prefersReducedMotion, walkableGrid]);

  useEffect(() => {
    void loadFleet();
    const interval = setInterval(() => void loadFleet(), 15_000);
    return () => clearInterval(interval);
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

      ctx.strokeStyle = "rgba(255,255,255,0.03)";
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

      // Zone bands: make the board read like a control-room transit map instead of loose cards.
      const pipelineBand = ctx.createLinearGradient(90, 135, 1190, 290);
      pipelineBand.addColorStop(0, "rgba(124,58,237,0.08)");
      pipelineBand.addColorStop(0.5, "rgba(167,139,250,0.06)");
      pipelineBand.addColorStop(1, "rgba(5,150,105,0.08)");
      ctx.fillStyle = pipelineBand;
      ctx.strokeStyle = "rgba(196,181,253,0.10)";
      ctx.beginPath();
      ctx.roundRect(70, 135, 1120, 155, 18);
      ctx.fill();
      ctx.stroke();

      const outcomeBand = ctx.createLinearGradient(90, 355, 1190, 510);
      outcomeBand.addColorStop(0, "rgba(220,38,38,0.08)");
      outcomeBand.addColorStop(0.5, "rgba(79,70,229,0.06)");
      outcomeBand.addColorStop(1, "rgba(107,114,128,0.08)");
      ctx.fillStyle = outcomeBand;
      ctx.strokeStyle = "rgba(196,181,253,0.09)";
      ctx.beginPath();
      ctx.roundRect(70, 355, 1120, 155, 18);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.86)" : "rgba(214,198,255,0.78)";
      ctx.font = "bold 13px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText("Orchestration flow", 90, 28);
      ctx.font = "10px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.60)" : "rgba(214,198,255,0.40)";
      ctx.fillText("Neon route board: stations are work phases, glowing packets are handoffs in motion", 90, 52);

      // Lane labels
      ctx.font = "bold 10px 'JetBrains Mono', 'Fira Code', monospace";
      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.86)" : "rgba(214,198,255,0.78)";
      ctx.fillText("MAIN WORK PIPELINE", 90, 103);
      ctx.fillText("OUTCOMES & SPECIALIZED WORK", 90, 310);

      // Lane dividers
      ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.16)" : "rgba(214,198,255,0.08)";
      ctx.fillRect(90, 118, 1080, 2);
      ctx.fillRect(90, 335, 1080, 2);

      // Draw connectors before stations (behind station boxes)
      const wsById = new Map(WORKSTATIONS.map((ws) => [ws.id, ws]));
      for (const conn of CONNECTORS) {
        const fromWs = wsById.get(conn.from);
        const toWs = wsById.get(conn.to);
        if (fromWs && toWs) drawConnector(ctx, fromWs, toWs, conn.label, conn.variant, now, prefersReducedMotion);
      }

      for (const ws of WORKSTATIONS) {
        ctx.fillStyle = ws.color + (prefersHighContrast ? "26" : "15");
        ctx.strokeStyle = ws.color + (prefersHighContrast ? "AA" : "40");
        ctx.lineWidth = prefersHighContrast ? 2 : 1;
        ctx.beginPath();
        ctx.roundRect(ws.x, ws.y, ws.w, ws.h, 8);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = ws.color + (prefersHighContrast ? "18" : "10");
        ctx.fillRect(ws.x + 1, ws.y + 1, ws.w - 2, 30);

        ctx.fillStyle = prefersHighContrast ? "#ffffff" : ws.color + "DD";
        ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(ws.label, ws.x + ws.w / 2, ws.y + 18);

        ctx.font = "22px sans-serif";
        ctx.fillText(ws.emoji, ws.x + ws.w / 2, ws.y + ws.h - 56);
        ctx.font = "9px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.74)" : "rgba(214,198,255,0.56)";
        ctx.fillText(ws.caption, ws.x + ws.w / 2, ws.y + ws.h - 22);
      }

      const frameAgents = agentsRef.current;
      const stationCounts = new Map<WorkstationType, number>();
      for (const agent of frameAgents) {
        stationCounts.set(agent.workstationId, (stationCounts.get(agent.workstationId) ?? 0) + 1);
      }

      for (const ws of WORKSTATIONS) {
        const count = stationCounts.get(ws.id) ?? 0;
        if (count === 0) continue;
        const bx = ws.x + ws.w - 8;
        const by = ws.y + 8;
        ctx.fillStyle = ws.color;
        ctx.beginPath();
        ctx.arc(bx, by, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.font = "bold 10px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(count), bx, by);
      }

      const speed = prefersReducedMotion ? Infinity : AGENT_SPEED * (dt / 16.667);

      for (const agent of frameAgents) {
        if (!paused && agent.path.length > 0 && agent.pathIndex < agent.path.length) {
          const waypoint = agent.path[agent.pathIndex];
          const dx = waypoint.x - agent.x;
          const dy = waypoint.y - agent.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < speed) {
            agent.x = waypoint.x;
            agent.y = waypoint.y;
            agent.pathIndex++;
            if (agent.pathIndex >= agent.path.length) {
              agent.animProgress = 1;
              agent.path = [];
              agent.pathIndex = 0;
            }
          } else {
            agent.x += (dx / dist) * speed;
            agent.y += (dy / dist) * speed;
            agent.animProgress = 1 - ((agent.path.length - agent.pathIndex) / agent.path.length);
          }
        } else if (!paused && agent.animProgress < 1 && agent.path.length === 0) {
          const dx = agent.targetX - agent.x;
          const dy = agent.targetY - agent.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < speed) {
            agent.x = agent.targetX;
            agent.y = agent.targetY;
            agent.animProgress = 1;
          } else {
            agent.x += (dx / dist) * speed;
            agent.y += (dy / dist) * speed;
          }
        }

        const alpha = agent.status === "stale" ? 0.4 : 1;
        let color = "#a78bfa";
        if (agent.status === "completed") color = "#34d399";
        else if (agent.status === "error") color = "#f87171";
        else if (agent.status === "running") color = "#60a5fa";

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

        const gradient = ctx.createRadialGradient(agent.x, agent.y, 0, agent.x, agent.y, glowSize);
        gradient.addColorStop(0, color + "48");
        gradient.addColorStop(1, "transparent");
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(agent.x, agent.y, glowSize, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(agent.x, agent.y, iconSize, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = prefersHighContrast ? "#000000" : "#fff";
        ctx.lineWidth = prefersHighContrast ? 2.5 : 1.5;
        ctx.beginPath();
        ctx.arc(agent.x, agent.y, iconSize + 2, 0, Math.PI * 2);
        ctx.stroke();

        if (agent.status === "running" && !prefersReducedMotion) {
          const pulseR = iconSize + 3 + Math.sin(now / 400) * 2;
          ctx.strokeStyle = color + "40";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, pulseR, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.globalAlpha = 1;
      }

      for (const ws of WORKSTATIONS) {
        const count = stationCounts.get(ws.id) ?? 0;
        ctx.fillStyle = ws.color + (prefersHighContrast ? "22" : "18");
        ctx.fillRect(ws.x + 1, ws.y + 1, ws.w - 2, 30);
        ctx.fillStyle = prefersHighContrast ? "#ffffff" : ws.color + "EE";
        ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(ws.label, ws.x + ws.w / 2, ws.y + 18);
        ctx.font = "9px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.fillStyle = prefersHighContrast ? "rgba(255,255,255,0.78)" : "rgba(214,198,255,0.64)";
        ctx.fillText(ws.caption, ws.x + ws.w / 2, ws.y + ws.h - 22);

        if (count > 0) {
          const bx = ws.x + ws.w - 8;
          const by = ws.y + 8;
          ctx.fillStyle = ws.color;
          ctx.beginPath();
          ctx.arc(bx, by, 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#fff";
          ctx.font = "bold 10px sans-serif";
          ctx.fillText(String(count), bx, by);
        }
      }

      if (!prefersReducedMotion) {
        animFrame.current = requestAnimationFrame(draw);
      }
    }

    draw();
    return () => cancelAnimationFrame(animFrame.current);
  }, [paused, prefersReducedMotion, prefersHighContrast, renderTick]);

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

  const handleCanvasMouseMove = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const hit = getAgentAtPoint(e.clientX, e.clientY);
      if (hit) {
        setHoveredAgent(hit);
        setTooltipPos({ x: e.clientX - rect.left + 16, y: e.clientY - rect.top - 10 });
      } else {
        setHoveredAgent(null);
      }
    },
    [getAgentAtPoint],
  );

  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = getAgentAtPoint(e.clientX, e.clientY);
    if (hit) {
      navigate(hit.sessionUrl);
    }
  }, [getAgentAtPoint, navigate]);

  const handleCanvasMouseLeave = useCallback(() => setHoveredAgent(null), []);

  const keyboardAgents = useMemo(
    () => [...agents].sort((a, b) => {
      const priority: Record<AgentSprite["status"], number> = { running: 0, error: 1, stale: 2, completed: 3 };
      return priority[a.status] - priority[b.status] || a.title.localeCompare(b.title);
    }),
    [agents],
  );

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

      <div className={cn("relative select-none overflow-auto rounded-lg border border-midground/20 bg-background-base/60 p-2 sm:p-4", fullscreen && "fixed inset-4 z-50")}>
        <div className="mx-auto mb-3 flex max-w-[1100px] flex-col gap-3 rounded-md border border-midground/15 bg-background-base/55 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-mondwest text-[0.8rem] uppercase tracking-[0.16em] text-foreground">
              Fleet orchestration map
            </h2>
            <p className="mt-1 text-[0.62rem] text-text-tertiary">
              Follow the main loop left to right: intake → plan → build → review. Lower stations show outcomes and specialized work.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-[0.58rem] uppercase tracking-[0.12em] text-text-secondary">
            <span className="rounded-full border border-midground/20 bg-midground/10 px-2 py-1">{agents.length} agents</span>
            <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-1">{agents.filter((a) => a.status === "running").length} running</span>
            <span className="rounded-full border border-red-400/25 bg-red-400/10 px-2 py-1">{agents.filter((a) => a.status === "error").length} needs attention</span>
          </div>
        </div>

        <canvas
          ref={canvasRef}
          className="mx-auto h-auto w-full cursor-crosshair"
          style={{ maxWidth: `${CANVAS_W}px`, padding: 0 }}
          onMouseMove={handleCanvasMouseMove}
          onMouseLeave={handleCanvasMouseLeave}
          onClick={handleCanvasClick}
          role="img"
          aria-label={`Fleet map showing ${agents.length} agents across ${WORKSTATIONS.length} workstations`}
        />

        {hoveredAgent && (
          <div
            className="pointer-events-none absolute z-40 min-w-[220px] border border-midground/30 bg-background-base/95 backdrop-blur-sm p-3 shadow-xl"
            style={{ left: tooltipPos.x, top: tooltipPos.y }}
          >
            <div className="flex items-center gap-2 mb-2">
              <span className={cn(
                "h-2 w-2 rounded-full",
                hoveredAgent.status === "running" && "bg-blue-400",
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

      <div className="mt-3 flex flex-wrap gap-3 text-[0.6rem] text-text-tertiary">
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-blue-400" /> Running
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
        {prefersReducedMotion && (
          <span className="flex items-center gap-1 text-yellow-400/70">
            <span className="h-2 w-2 rounded-full bg-yellow-400/50" /> Reduced motion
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
                agent.status === "running" && "bg-blue-400",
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
    </div>
  );
}
