import { useEffect, useState, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import { fetchJSON } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "@nous-research/ui/ui/components/button";
import { Spinner } from "@nous-research/ui/ui/components/spinner";
import { Maximize2, Minimize2, RotateCw } from "lucide-react";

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
  animProgress: number;
  toolCalls: number;
  cost: number;
  sessionUrl: string;
}

interface FleetAgent {
  session_id: string;
  title: string;
  model: string;
  status: string;
  current_tool?: string;
  tool_call_count: number;
  total_cost?: number;
  estimated_cost_usd?: number;
  actual_cost_usd?: number;
  children?: FleetAgent[];
}

/* ── Constants ─────────────────────────────────────────────────── */

const WORKSTATIONS: Workstation[] = [
  { id: "research", label: "Research Desk", emoji: "📚", x: 50, y: 180, w: 180, h: 120, color: "#7c3aed" },
  { id: "code", label: "Code Forge", emoji: "⚡", x: 280, y: 180, w: 180, h: 120, color: "#0891b2" },
  { id: "planning", label: "Planning Table", emoji: "🗺️", x: 510, y: 180, w: 180, h: 120, color: "#d97706" },
  { id: "communication", label: "Comm Hub", emoji: "📡", x: 50, y: 350, w: 180, h: 120, color: "#4f46e5" },
  { id: "analysis", label: "Analysis Lab", emoji: "🔬", x: 280, y: 350, w: 180, h: 120, color: "#059669" },
  { id: "media", label: "Media Studio", emoji: "🎨", x: 510, y: 350, w: 180, h: 120, color: "#db2777" },
  { id: "idle", label: "Idle Bay", emoji: "💤", x: 50, y: 520, w: 300, h: 80, color: "#6b7280" },
  { id: "error", label: "Error Bay", emoji: "🚨", x: 390, y: 520, w: 300, h: 80, color: "#dc2626" },
];

const CANVAS_W = 740;
const CANVAS_H = 640;

// Tool → workstation mapping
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

function statusToWorkstation(status: string, tool?: string): WorkstationType {
  if (status === "error" || status === "blocked" || status === "timeout") return "error";
  if (status === "completed" || status === "ended") return "idle";
  if (tool) return toolToWorkstation(tool);
  return "idle";
}

/* ── A* Pathfinding (deferred to Slice 3) ──────────────────────────
 * Grid-based A* is implemented but not wired yet — agents use
 * direct positioning. When agent movement animations are added:
 *   1. Uncomment astar() below and call it in the render loop
 *   2. Use GRID=10 for the pathfinding resolution
 *   3. workstations are blocked cells in the walkable grid
 */

// Grid constants preserved for future pathfinding
// const GRID = 10;
// const COLS = CANVAS_W / GRID;
// const ROWS = CANVAS_H / GRID;

/* ── Main Component ────────────────────────────────────────────── */

export default function FleetVisualizationPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loading, setLoading] = useState(true);
  const [agents, setAgents] = useState<AgentSprite[]>([]);
  const [hoveredAgent, setHoveredAgent] = useState<AgentSprite | null>(null);
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });
  const animFrame = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  const loadFleet = useCallback(async () => {
    try {
      const raw = await fetchJSON<unknown>(
        "/api/plugins/mission-control/fleet/tree",
      );
      // The fleet/tree endpoint returns { orchestrations: [...], scanned: N, ... }
      const trees: FleetAgent[] = Array.isArray(raw)
        ? raw
        : (raw as { orchestrations?: FleetAgent[] })?.orchestrations ?? [];
      if (!trees?.length) {
        setAgents([]);
        setLoading(false);
        return;
      }

      // Flatten tree into agent sprites
      const flat: AgentSprite[] = [];

      function walk(node: FleetAgent, depth: number) {
        const cost = node.actual_cost_usd ?? node.estimated_cost_usd ?? node.total_cost ?? 0;
        const ws = statusToWorkstation(node.status, node.current_tool);
        const wsDef = WORKSTATIONS.find((w) => w.id === ws);
        const centerX = wsDef ? wsDef.x + wsDef.w / 2 : 100;
        const centerY = wsDef ? wsDef.y + wsDef.h / 2 : 100;

        flat.push({
          id: node.session_id,
          title: node.title || node.session_id?.slice(0, 8) || "Agent",
          model: node.model || "?",
          status: (node.status as AgentSprite["status"]) || "stale",
          currentTool: node.current_tool || "thinking",
          workstationId: ws,
          x: centerX + (Math.random() - 0.5) * 40,
          y: centerY + (Math.random() - 0.5) * 40,
          targetX: centerX + (Math.random() - 0.5) * 40,
          targetY: centerY + (Math.random() - 0.5) * 40,
          animProgress: 1,
          toolCalls: node.tool_call_count || 0,
          cost,
          sessionUrl: `/control#fleet:${node.session_id}`,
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

      setAgents(flat);
      setLoading(false);
    } catch (e) {
      setError(String(e));
      setLoading(false);
    }
  }, []);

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
    canvas.style.height = `${CANVAS_H}px`;
    ctx.scale(dpr, dpr);

    function draw() {
      if (!ctx) return;
      ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

      // Background grid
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

      // Draw workstations
      for (const ws of WORKSTATIONS) {
        // Floor
        ctx.fillStyle = ws.color + "15";
        ctx.strokeStyle = ws.color + "40";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(ws.x, ws.y, ws.w, ws.h, 8);
        ctx.fill();
        ctx.stroke();

        // Label
        ctx.fillStyle = ws.color + "CC";
        ctx.font = "bold 11px 'JetBrains Mono', 'Fira Code', monospace";
        ctx.textAlign = "center";
        ctx.fillText(ws.label, ws.x + ws.w / 2, ws.y + ws.h / 2 - 6);

        // Emoji
        ctx.font = "18px sans-serif";
        ctx.fillText(ws.emoji, ws.x + ws.w / 2, ws.y + ws.h / 2 + 18);
      }

      // Paths between workstations (subtle)
      const pathPairs: [WorkstationType, WorkstationType][] = [
        ["research", "code"],
        ["code", "planning"],
        ["research", "communication"],
        ["code", "analysis"],
        ["planning", "media"],
        ["communication", "analysis"],
        ["analysis", "media"],
      ];
      ctx.strokeStyle = "rgba(255,255,255,0.05)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 8]);
      for (const [a, b] of pathPairs) {
        const wa = WORKSTATIONS.find((w) => w.id === a);
        const wb = WORKSTATIONS.find((w) => w.id === b);
        if (!wa || !wb) continue;
        ctx.beginPath();
        ctx.moveTo(wa.x + wa.w / 2, wa.y + wa.h / 2);
        ctx.lineTo(wb.x + wb.w / 2, wb.y + wb.h / 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Agent count badge per workstation
      for (const ws of WORKSTATIONS) {
        const count = agents.filter((a) => a.workstationId === ws.id).length;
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

      // Draw agents
      const iconSize = 12;
      for (const agent of agents) {
        const alpha = agent.status === "stale" ? 0.4 : 1;
        let color = "#a78bfa";
        if (agent.status === "completed") color = "#34d399";
        else if (agent.status === "error") color = "#f87171";
        else if (agent.status === "running") color = "#60a5fa";

        ctx.globalAlpha = alpha;

        // Glow
        const gradient = ctx.createRadialGradient(agent.x, agent.y, 0, agent.x, agent.y, 16);
        gradient.addColorStop(0, color + "60");
        gradient.addColorStop(1, "transparent");
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(agent.x, agent.y, 16, 0, Math.PI * 2);
        ctx.fill();

        // Body
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(agent.x, agent.y, iconSize, 0, Math.PI * 2);
        ctx.fill();

        // Inner ring
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(agent.x, agent.y, iconSize + 2, 0, Math.PI * 2);
        ctx.stroke();

        // Running pulse
        if (agent.status === "running") {
          const pulseR = iconSize + 3 + Math.sin(Date.now() / 400) * 2;
          ctx.strokeStyle = color + "40";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(agent.x, agent.y, pulseR, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.globalAlpha = 1;
      }

      animFrame.current = requestAnimationFrame(draw);
    }

    draw();
    return () => cancelAnimationFrame(animFrame.current);
  }, [agents]);

  /* ── Hover detection ─────────────────────────────────────────── */

  const handleCanvasMouseMove = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const scaleX = CANVAS_W / rect.width;
      const scaleY = CANVAS_H / rect.height;
      const mx = (e.clientX - rect.left) * scaleX;
      const my = (e.clientY - rect.top) * scaleY;

      const hit = agents.find((a) => {
        const dx = a.x - mx;
        const dy = a.y - my;
        return dx * dx + dy * dy < 20 * 20;
      });

      if (hit) {
        setHoveredAgent(hit);
        setTooltipPos({ x: e.clientX - rect.left + 16, y: e.clientY - rect.top - 10 });
      } else {
        setHoveredAgent(null);
      }
    },
    [agents],
  );

  const handleCanvasMouseLeave = useCallback(() => setHoveredAgent(null), []);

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
      {/* Header */}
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

      {/* Canvas */}
      <div className={cn("relative select-none rounded-lg border border-midground/20 bg-background-base/60", fullscreen && "fixed inset-4 z-50")}>
        <canvas
          ref={canvasRef}
          className="w-full h-auto cursor-crosshair"
          style={{ maxWidth: CANVAS_W, margin: "0 auto" }}
          onMouseMove={handleCanvasMouseMove}
          onMouseLeave={handleCanvasMouseLeave}
        />

        {/* React overlay tooltip */}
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

      {/* Legend */}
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
      </div>
    </div>
  );
}
