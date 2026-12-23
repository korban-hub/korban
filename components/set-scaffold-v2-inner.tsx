// components/set-scaffold-v2-inner.tsx
// NO SSR — imported via dynamic() from app/set-scaffold-v2/page.tsx
"use client";

import "leaflet/dist/leaflet.css";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { KorbanButton, KorbanGuidance, KorbanHeader, KorbanHeaderMeta, type KorbanGuidanceFlag, type KorbanMenuLink } from "@/components/korban";
import { buildPhaseReport, calculateQuantityEngine, TIER_CAPABILITIES, computeCourtyardTotals, courtyardQuantities, computeElevationOnlyTotals, computeFrameMakeup, DEFAULT_SCREW_JACK_MAX_IN, depthAtLeast, parseFeetInches, MATERIAL_RULE_DEFAULTS, findFrameMakeupOptions, getActiveElevation, getActiveElevationSource, getActiveProject, getActiveProjectSource, getEstimateDepth, braceForBay, largestBayWithin, STANDARD_BAY_LENGTHS, partsForConfiguration, planksPerBayForWidth, readLedger, readTier, canopyStack, CANOPY, tunnelParts, saveActiveElevation, saveSectionView, setIncludeCourtyards, updateActiveProject, writeLedgerEntries, type EstimateDepth, type ProjectElevation, type SectionDraftingItem, type ScaffoldInput, stockingHours } from "@/lib/projectStore";
import { getBackendSettings, getStockItem, governingFinishRule } from "@/lib/backendStore";
import { strokeDisplayName, type StoredHighlight } from "@/lib/projectStore";
import SectionDrawing, { type SectionSummary } from "@/components/section-drawing";
import { joinedStrokes } from "@/lib/matchLines";
import { readInsets, setOut, setOutRuns, type BaySpan, type LegResult, type PlanPoint, type SegmentLegs } from "@/lib/scaffoldSetOut";
import { buildScaffoldModel, hatchBoardPart, pickHatchBays, type LegStack, type ScaffoldModel } from "@/lib/scaffoldModel";
import { buildScaffoldGroup, disposePalette, workingPalette, FEET } from "@/lib/scaffoldScene";
import { scopeItems, withScopeItemDone, type ScopeItem } from "@/lib/scopeScrub";
import { loadEstimateState } from "@/lib/estimateState";

// ── Types ─────────────────────────────────────────────────────────────────────
// PlanPoint, LegResult, BaySpan and SegmentLegs come from the set-out engine
// in lib/scaffoldSetOut.ts. The drawing and the ledger read what it hands back
// and decide nothing about geometry themselves.
type ScaffoldWidth = "3'" | "3'-6\"" | "5'";


const menuLinks: KorbanMenuLink[] = [
  { href: "/project-plan-desk", label: "Project Plan Desk" },
  { href: "/takeoff-workspace-advanced", label: "Takeoff Workspace" },
  { href: "/korban-review", label: "Overview" },
  { href: "/estimate-review", label: "Estimate" },
];

const FRAME_TYPES: { id: string; label: string }[] = [
  { id: "standard", label: "Standard" },
  { id: "mason", label: "Mason" },
  { id: "walk-through", label: "Walk-Thru" },
  { id: "half", label: "Half Frame" },
];

const BRACKET_TYPES: { id: string; label: string }[] = [
  { id: "12", label: "12\" Bracket" },
  { id: "18", label: "18\" Bracket" },
  { id: "24", label: "24\" Bracket" },
];

// ── Geometry helpers ──────────────────────────────────────────────────────────
function isFiniteNumber(v: number) { return Number.isFinite(v); }
function isFinitePoint(p: PlanPoint) { return isFiniteNumber(p.x) && isFiniteNumber(p.y); }
function signedArea(pts: PlanPoint[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; a += pts[i].x * pts[j].y - pts[j].x * pts[i].y; }
  return a / 2;
}
function pointInPolygon(pt: PlanPoint, poly: PlanPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if (((yi > pt.y) !== (yj > pt.y)) && (pt.x < (xj - xi) * (pt.y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
/**
 * Which way the scaffold leans off a wall segment.
 *
 * Exterior work stands the legs outside the traced line; interior work stands
 * them inside it. Same trace, same maths, opposite sign - so every leg, tick,
 * label and corner offset follows from this one function rather than each
 * caller deciding for itself.
 */
/**
 * Square to the wall, facing the way the scaffold sits.
 *
 * Exterior puts the legs outside the wall line, interior pulls them in - a
 * light well, a stair core, a wall worked from within. This used to be one
 * setting for the whole job, which is no use on a job that has both, so it is
 * asked per wall.
 */
function computeOutwardNormal(
  a: PlanPoint,
  b: PlanPoint,
  poly: PlanPoint[],
  sits: "exterior" | "interior" = "exterior",
): PlanPoint {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.sqrt(dx * dx + dy * dy);
  if (!len) return { x: 0, y: -1 };
  const n1 = { x: dy / len, y: -dx / len }, n2 = { x: -dy / len, y: dx / len };
  const area = signedArea(poly);
  const candidate = area > 0 ? n2 : n1, opp = area > 0 ? n1 : n2;
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, td = Math.max(len * 0.05, 2);
  const outward = pointInPolygon({ x: mx + candidate.x * td, y: my + candidate.y * td }, poly)
    ? opp
    : candidate;
  if (sits === "exterior") return outward;
  return { x: -outward.x, y: -outward.y };
}
/** Runs that are a traced level's straight wall between two match lines. They stand to the level's height. */
const MATCH_WALL = "match-wall-";
function getPrimaryGeometryPoints(elev: ProjectElevation | null): PlanPoint[] {
  const g = elev?.overlayGeometry; if (!g) return [];
  if (g.tracedPerimeter?.length >= 3) return g.tracedPerimeter;
  if ((g as any).overlayPoints?.length >= 3) return (g as any).overlayPoints;
  const kf = g.fullOverlayRows?.find((r: any) => r.isKeyFloor && r.points?.length >= 3);
  if (kf) return kf.points;
  const ff = g.fullOverlayRows?.find((r: any) => r.points?.length >= 3);
  if (ff) return ff.points;
  return [];
}

/** No traced plan. Everything downstream treats an empty outline as "nothing to lay out". */
/*
 * One ink for the whole layout.
 *
 * Full Bid drew its runs in orange and Korban Bid drew the same thing in
 * white, so the same building looked like two different drawings depending on
 * which round made it - and the orange one printed grey. A layout is line
 * work: white on screen, black on paper, and identical at every tier. Orange
 * is kept for what the estimator is touching - a selected leg, a tool in use.
 */
const LAYOUT_INK = "#f8fafc";
/** The pedestrian canopy on the plan: yellow, so the overhang is never read as scaffold. */
const TUNNEL_INK = "#facc15";

/** No traced plan. Everything downstream treats an empty outline as "nothing to lay out". */
const EMPTY_OUTLINE: PlanPoint[] = [];

/** Kept only so older references compile; never drawn or counted. */
const FALLBACK: PlanPoint[] = [
  { x: 160, y: 120 }, { x: 880, y: 120 }, { x: 880, y: 300 }, { x: 700, y: 300 },
  { x: 700, y: 480 }, { x: 880, y: 480 }, { x: 880, y: 600 }, { x: 160, y: 600 },
];

function parseFt(v: string): number {
  // Handle "3'-6\"" → 3.5, "3'" → 3, "10'" → 10
  const feetInches = v.match(/(\d+)['′]\s*-?\s*(\d+)/);
  if (feetInches) return parseInt(feetInches[1]) + parseInt(feetInches[2]) / 12;
  const n = parseFloat(v.replace(/[^0-9.]/g, ""));
  return isFinite(n) ? n : 0;
}

// ── Plank count per bay based on width ───────────────────────────────────────
// Delegates to the shared rule in projectStore so plank counts can't
// drift between here and the quantity engine — this helper previously
// returned 6 for 5' width while the engine assumed something different.
function planksPerBay(width: ScaffoldWidth): number {
  return planksPerBayForWidth(parseFt(width));
}

/**
 * The frames-per-leg number beside a tick, one size everywhere it is drawn.
 *
 * Scaled to the tick so it reads at any zoom, with a floor so it never
 * vanishes. It was half the tick length and crowded the drawing; a third is
 * a note on a tick, not a heading.
 */
function legLabelSize(tickLenPx: number): number {
  return Math.max(tickLenPx * 0.33, 4.2);
}

// ── Leg computation ──────────────────────────────────────────────────────────
//
// Lives in lib/scaffoldSetOut.ts, built to KORBAN-Scaffold-Geometry-Rules.md.
// This file used to carry its own version and every rule in it was a guess
// that happened to work on rectangles. Now it asks the engine and draws.

// ── Three.js 3D model — the engine's scaffold in the air ──────────────────────
/*
 * Draws lib/scaffoldModel's pieces: every post, ledger, brace, plank, rail,
 * jack, bracket, hatch board and ladder the plan set out, each run at its own
 * height. It used to re-figure its own scaffold from the outline - equal bays
 * on every wall, one height everywhere, no corners, insets, turnarounds or
 * curves - so it was a picture of a scaffold, not the scaffold. Now it draws
 * the same legs and bays the plan draws.
 *
 * Each kind of part is one geometry stamped once per piece (InstancedMesh),
 * so a job of a few thousand pieces costs the GPU what a few dozen did when
 * every tube was its own mesh - which is what froze the browser on big jobs.
 */
function ScaffoldModel3D({ model, onCapture }: { model: ScaffoldModel | null; onCapture?: (views: string[]) => void }) {
  const mountRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLImageElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const frameRef = useRef<number>(0);
  const [rotating, setRotating] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [captured, setCaptured] = useState(0);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Escape closes the expanded view.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  useEffect(() => {
    if (!mountRef.current || !model || model.pieces.length === 0) return;
    const W = mountRef.current.clientWidth, H = mountRef.current.clientHeight;
    // No size yet (the panel is still laying out): a safe minimum rather than
    // a NaN camera; the resize observer below corrects it as soon as it settles.
    const initialW = W || 400, initialH = H || 300;

    // A lighter ground to read steel and black netting against.
    const BG = 0x3b4149;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BG);

    const camera = new THREE.PerspectiveCamera(50, initialW / initialH, 0.1, 2000);

    /*
     * The most conservative rendering path there is. This machine has a
     * confirmed compositing failure - a live, correctly-sized canvas with a
     * healthy render loop displays blank white - so: no antialias, no shadow
     * maps, pixel ratio 1, low-power GPU, and preserveDrawingBuffer so the
     * frame can be copied to the <img> below. Removing any of it brought the
     * white canvas back.
     */
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: false,
        powerPreference: "low-power",
        failIfMajorPerformanceCaveat: false,
        preserveDrawingBuffer: true,
      });
    } catch (err) {
      console.error("[3D model] Failed to create WebGL renderer - likely out of GPU contexts. Try fully restarting the browser.", err);
      setRenderError("3D view unavailable right now (couldn't get a GPU context). Try fully closing and reopening the browser, then reload this page.");
      return;
    }
    renderer.setSize(initialW, initialH);
    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled = false;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    mountRef.current.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const mountEl = mountRef.current;
    const observer = new ResizeObserver(() => {
      const w = mountEl.clientWidth, h = mountEl.clientHeight;
      if (w > 0 && h > 0) {
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
    });
    observer.observe(mountEl);

    const canvas = renderer.domElement;
    const onContextLost = (e: Event) => { e.preventDefault(); console.error("[3D model] WEBGL CONTEXT LOST", e); };
    canvas.addEventListener("webglcontextlost", onContextLost, false);

    // Lights
    scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const sun = new THREE.DirectionalLight(0xfff5e0, 1.3);
    sun.position.set(20, 30, 15); scene.add(sun);
    const fill = new THREE.DirectionalLight(0x8080ff, 0.3);
    fill.position.set(-10, 5, -5); scene.add(fill);

    // One foot is 0.3 scene units - the scale the first model drew a frame at.
    const S = FEET;

    /*
     * The job: the shared stamping (lib/scaffoldScene), in the working
     * palette - steel, wood, green brackets, grey walls. The proposal draws
     * the same model with the same code under orange light.
     */
    const palette = workingPalette();
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x5a616b, roughness: 0.9 });
    const build = buildScaffoldGroup(model, palette, { wallMaterial: wallMat });
    const group = build.group;
    scene.add(group);

    // Ground and grid, sized to the job.
    const bx = (model.bounds.max.x - model.bounds.min.x) * S, bz = (model.bounds.max.z - model.bounds.min.z) * S;
    const gSize = Math.max(bx, bz) * 3 + 20;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(gSize, gSize), new THREE.MeshStandardMaterial({ color: 0x2c3138, roughness: 1.0 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set((model.bounds.min.x + model.bounds.max.x) / 2 * S, -0.01, (model.bounds.min.z + model.bounds.max.z) / 2 * S);
    scene.add(ground);
    const grid = new THREE.GridHelper(gSize, Math.max(10, Math.round(gSize / (10 * S))), 0x4a515a, 0x3a4048);
    grid.position.copy(ground.position);
    scene.add(grid);

    // Camera orbit round the job.
    const { center, camDist } = build;
    scene.fog = new THREE.FogExp2(BG, 0.45 / camDist);

    let angle = Math.PI / 4;
    let isRotating = true;
    let zoomFactor = 1;
    (mountRef.current as any).__setRotating = (v: boolean) => { isRotating = v; };
    (mountRef.current as any).__setZoomFactor = (z: number) => { zoomFactor = z; };
    /*
     * Three isometric views for the sheet: front-right, rear-left, high
     * overhead. Rendered off the live loop at print size, then the live
     * view is put back.
     */
    (mountRef.current as any).__captureViews = (): string[] => {
      /*
       * Three different views of the job, square, on white: an isometric from
       * the front-right, a straight-on front elevation (square to the longest
       * wall), and a street-level view from the front-left. No overhead - the
       * layout sheet already shows the plan. Square so they tile into one
       * rectangle on the sheet; white so the screen's ground doesn't print.
       */
      const keep = { w: renderer.domElement.width, h: renderer.domElement.height, aspect: camera.aspect };
      const keepBg = scene.background, keepFog = scene.fog;
      scene.background = new THREE.Color(0xffffff);
      scene.fog = null;
      ground.visible = false; grid.visible = false;
      renderer.setSize(1400, 1400, false);
      camera.aspect = 1; camera.updateProjectionMatrix();
      const shots: string[] = [];
      const fit = camDist * 1.12; // a touch further back: the square frame is tighter than the panel
      // The front: square to the longest wall, from its outside.
      let front = Math.PI / 2;
      if (model.walls.length) {
        const w = model.walls.reduce((b, x) => Math.hypot(x.b.x - x.a.x, x.b.z - x.a.z) > Math.hypot(b.b.x - b.a.x, b.b.z - b.a.z) ? x : b, model.walls[0]);
        const mx = (w.a.x + w.b.x) / 2 * S, mz = (w.a.z + w.b.z) / 2 * S;
        let nx = (w.b.z - w.a.z), nz = -(w.b.x - w.a.x);
        if ((mx - center.x) * nx + (mz - center.z) * nz < 0) { nx = -nx; nz = -nz; } // outward: away from the middle of the job
        front = Math.atan2(nx, nz);
      }
      const views: { a: number; out: number; up: number; look: number }[] = [
        { a: Math.PI / 4, out: 1.0, up: 0.55, look: 0.4 },     // isometric, front-right
        { a: front, out: 1.25, up: 0.14, look: 0.45 },         // front elevation, straight on
        { a: Math.PI * 1.75, out: 1.15, up: 0.16, look: 0.45 }, // street level, front-left
      ];
      for (const v of views) {
        camera.position.set(center.x + Math.sin(v.a) * fit * v.out, fit * v.up, center.z + Math.cos(v.a) * fit * v.out);
        camera.lookAt(center.x, center.y * v.look, center.z);
        renderer.render(scene, camera);
        shots.push(renderer.domElement.toDataURL("image/jpeg", 0.92));
      }
      scene.background = keepBg; scene.fog = keepFog;
      ground.visible = true; grid.visible = true;
      renderer.setSize(keep.w, keep.h, false);
      camera.aspect = keep.aspect; camera.updateProjectionMatrix();
      return shots;
    };

    let lastMirror = 0;
    function animate() {
      frameRef.current = requestAnimationFrame(animate);
      if (isRotating) angle += 0.004;
      camera.position.set(
        center.x + Math.sin(angle) * camDist * zoomFactor,
        camDist * 0.55 * zoomFactor,
        center.z + Math.cos(angle) * camDist * zoomFactor,
      );
      camera.lookAt(center.x, center.y * 0.4, center.z);
      renderer.render(scene, camera);

      /*
       * Copy the frame to an image a few times a second. On the machine this
       * was built on the WebGL canvas composites as blank white while drawing
       * perfectly - verified - and an <img> displays fine.
       */
      const now = performance.now();
      if (now - lastMirror > 200 && document.visibilityState === "visible") {
        lastMirror = now;
        const img = mirrorRef.current;
        if (img) {
          try {
            img.src = renderer.domElement.toDataURL("image/jpeg", 0.8);
            img.style.visibility = "visible";
          } catch { /* skip a frame */ }
        }
      }
    }
    animate();

    return () => {
      cancelAnimationFrame(frameRef.current);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      build.dispose();
      disposePalette(palette);
      wallMat.dispose();
      ground.geometry.dispose(); (ground.material as THREE.Material).dispose();
      grid.geometry.dispose(); (grid.material as THREE.Material).dispose();
      renderer.dispose();
      // forceContextLoss needs an extension not every browser has; never let it throw.
      try { renderer.forceContextLoss(); } catch { /* not supported here */ }
      try { observer.disconnect(); } catch { /* already gone */ }
      if (mountRef.current?.contains(renderer.domElement)) mountRef.current.removeChild(renderer.domElement);
      rendererRef.current = null;
    };
  }, [model]);

  useEffect(() => {
    if (mountRef.current) (mountRef.current as any).__setRotating?.(rotating);
  }, [rotating]);

  useEffect(() => {
    if (mountRef.current) (mountRef.current as any).__setZoomFactor?.(zoom);
  }, [zoom]);

  /** Three views, straight to the printed sheet. */
  function handleCapture() {
    const views: string[] | undefined = (mountRef.current as any)?.__captureViews?.();
    if (!views || views.length !== 3) return;
    setCaptured(views.length);
    onCapture?.(views);
  }

  if (renderError) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="rounded-2xl border border-yellow-500/40 bg-yellow-500/10 p-6 text-center max-w-sm">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-yellow-300">⚠ 3D View Unavailable</p>
          <p className="mt-2 text-xs text-zinc-400">{renderError}</p>
        </div>
      </div>
    );
  }

  const c = model?.counts;
  return (
    <div className={expanded
      ? "fixed inset-3 z-[70] flex flex-col overflow-hidden rounded-xl border border-zinc-700 bg-[#0b0b0b] shadow-2xl"
      : "flex flex-col h-full"}>
      <div className="flex-1 relative overflow-hidden rounded-t-lg bg-[#3b4149]" style={{ minHeight: 0 }}>
        {/* The canvas renders underneath; the image on top shows what it drew (see the render loop). */}
        <div ref={mountRef} className="absolute inset-0 opacity-0" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={mirrorRef} alt="" style={{ visibility: "hidden" }} className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
        {c && (
          <p className="pointer-events-none absolute left-2 bottom-1.5 font-mono text-[8.5px] text-zinc-500">
            {Math.round(c.posts / 2)} frames &middot; {c.braces} braces &middot; {c.planks} planks &middot; {c.rails} rails
            {c.hatchBoards > 0 ? ` · ${c.hatchBoards} hatch decks` : ""}{c.brackets > 0 ? ` · ${c.brackets} brackets` : ""}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 py-2 bg-[#0b0b0b] border-t border-zinc-900 flex-shrink-0">
        <button onClick={() => setZoom(z => Math.max(0.3, z - 0.15))} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white text-xs font-bold flex-shrink-0">−</button>
        <span className="text-[9px] font-mono text-zinc-600 w-9 text-center flex-shrink-0">{Math.round((1 / zoom) * 100)}%</span>
        <button onClick={() => setZoom(z => Math.min(3, z + 0.15))} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white text-xs font-bold flex-shrink-0">+</button>
        <button onClick={() => setRotating(r => !r)}
          className={`rounded-lg border px-2.5 py-1.5 text-[9px] font-bold transition ${rotating ? "border-orange-500/40 bg-orange-500/10 text-orange-300" : "border-zinc-800 text-zinc-500 hover:border-zinc-600"}`}>
          {rotating ? "⏸ Pause" : "▶ Resume"}
        </button>
        <button onClick={handleCapture} title="Three isometric views onto the printed sheet"
          className="rounded-lg border border-zinc-800 px-2.5 py-1.5 text-[9px] font-bold text-zinc-400 hover:border-orange-500/40 hover:text-orange-300 transition">
          📷 Capture
        </button>
        {captured > 0 && <span className="font-mono text-[8.5px] text-emerald-400">3 views on the sheet</span>}
        <button onClick={() => setExpanded(e => !e)} title={expanded ? "Back to the panel (Esc)" : "Fill the screen"}
          className="ml-auto rounded-lg border border-zinc-800 px-2.5 py-1.5 text-[9px] font-bold text-zinc-400 hover:border-orange-500/40 hover:text-orange-300 transition">
          {expanded ? "✕ Close" : "⤢ Expand"}
        </button>
      </div>
    </div>
  );
}

// ── Section View SVG ──────────────────────────────────────────────────────────
// Renders: the traced wall profile (steps, setbacks, decks — from
// sectionView.wallOutline, converted image px → feet via
// scale.pageUnitsPerFoot), the scaffold stacked on the chosen side at
// the wall offset, level labels, frame height labels, cross braces, and
// a drag-and-drop tray of frame/bracket pieces the estimator can drop
// onto the drawing where Korban may have missed. Dropped pieces feed
// straight back into material counts via onDropPiece.
function SectionViewPanel({
  wallOutline, wallOffset, frameTall, scaffoldWidthFt, scaffoldSide,
  draftingAdditions, onDropPiece, onRemovePiece, onToggleSide, sectionType,
  isExpanded, onToggleExpand,
}: {
  wallOutline: PlanPoint[]; wallOffset: number; frameTall: number;
  scaffoldWidthFt: number; scaffoldSide: "left" | "right";
  draftingAdditions: SectionDraftingItem[];
  onDropPiece: (kind: "frame" | "bracket", variant: string, level: number) => void;
  onRemovePiece: (id: string) => void;
  onToggleSide: (side: "left" | "right") => void;
  sectionType: string;
  isExpanded: boolean;
  onToggleExpand: () => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragKind, setDragKind] = useState<{ kind: "frame" | "bracket"; variant: string } | null>(null);

  const FRAME_H_FT = 6.333;
  const pxPerFt = 14;
  const frameHPx = FRAME_H_FT * pxPerFt;
  const totalH = Math.max(1, frameTall) * frameHPx;
  const widthPx = Math.max(scaffoldWidthFt, 0.1) * pxPerFt;
  const wallOffPx = Math.max(wallOffset, 0.5) * pxPerFt;

  const hasWallTrace = wallOutline.length >= 2;

  // Takeoff Workspace's Section View "Store" step converts the traced
  // wall outline to feet-space once, using whichever scale was active
  // at trace time — x = linear footage along the wall, y = height in
  // feet from the lowest traced point. No further scale conversion is
  // needed here, so this just reads the points as given.
  const wallPts = useMemo(() => (hasWallTrace ? wallOutline : ([] as PlanPoint[])), [wallOutline, hasWallTrace]);

  const wallSpanFt = wallPts.length ? Math.max(1, Math.max(...wallPts.map(p => p.x))) : 14;
  const wallDrawX0 = 24;
  const wallPolyPx = wallPts.map(p => `${wallDrawX0 + p.x * pxPerFt},${totalH - p.y * pxPerFt}`).join(" ");

  // Both sides measure the same wallOffPx distance from the SAME wall
  // reference point (its start edge). This is a one-bay cross-section —
  // the scaffold sits right next to the wall face, not pushed out by
  // the wall's entire traced linear footage (that was the bug: "Scaffold
  // Right" previously added the wall's full span as if it were the
  // standoff distance, so the more wall you traced, the further away
  // the scaffold drifted, and each side used a different reference
  // point entirely).
  const scaffX = scaffoldSide === "left"
    ? wallDrawX0 - wallOffPx - widthPx
    : wallDrawX0 + wallOffPx;

  const rightExtent = Math.max(scaffX + widthPx, wallDrawX0 + wallSpanFt * pxPerFt);
  const svgOriginX = Math.min(0, scaffX - 14, wallDrawX0 - 14);
  const svgW = rightExtent + 60 - svgOriginX;
  const [sectionZoom, setSectionZoom] = useState(1);
  const [sectionPan, setSectionPan] = useState({ dx: 0, dy: 0 });
  const [isPanningSection, setIsPanningSection] = useState(false);
  const svgCenterX = svgOriginX + svgW / 2;
  const svgCenterY = -22 + (totalH + 62) / 2;
  const zoomedW = svgW / sectionZoom;
  const zoomedH = (totalH + 62) / sectionZoom;
  const zoomedX = svgCenterX - zoomedW / 2 + sectionPan.dx;
  const zoomedY = svgCenterY - zoomedH / 2 + sectionPan.dy;

  function handleDrop(e: any) {
    e.preventDefault();
    if (!dragKind || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const vb = svgRef.current.viewBox.baseVal;
    const relY = (e.clientY - rect.top) / rect.height;
    const yInVb = vb.y + relY * vb.height;
    const level = Math.max(0, Math.min(frameTall - 1, Math.floor(yInVb / frameHPx)));
    onDropPiece(dragKind.kind, dragKind.variant, level);
    setDragKind(null);
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Wall side toggle + zoom */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-zinc-900 bg-[#0a0a0a] flex-shrink-0 gap-2">
        <span className="text-[8px] uppercase tracking-wider text-zinc-600">Scaffold Side</span>
        <div className="flex rounded-lg border border-zinc-800 overflow-hidden">
          <button onClick={() => onToggleSide("left")}
            className={`px-2.5 py-0.5 text-[8px] font-bold transition ${scaffoldSide === "left" ? "bg-orange-500 text-black" : "text-zinc-500 hover:text-zinc-300"}`}>
            Scaffold Left
          </button>
          <button onClick={() => onToggleSide("right")}
            className={`px-2.5 py-0.5 text-[8px] font-bold transition ${scaffoldSide === "right" ? "bg-orange-500 text-black" : "text-zinc-500 hover:text-zinc-300"}`}>
            Scaffold Right
          </button>
        </div>
        <div className="flex items-center gap-1 ml-auto">
          <button onClick={() => setSectionZoom(z => Math.max(0.3, z - 0.15))} className="rounded border border-zinc-800 w-5 h-5 text-zinc-400 hover:text-white text-[10px] font-bold">−</button>
          <span className="text-[8px] font-mono text-zinc-600 w-8 text-center">{Math.round(sectionZoom * 100)}%</span>
          <button onClick={() => setSectionZoom(z => Math.min(4, z + 0.15))} className="rounded border border-zinc-800 w-5 h-5 text-zinc-400 hover:text-white text-[10px] font-bold">+</button>
          <button onClick={() => { setSectionZoom(1); setSectionPan({ dx: 0, dy: 0 }); }} className="rounded border border-zinc-800 px-1.5 h-5 text-[8px] text-zinc-500 hover:text-white">Fit</button>
          <button onClick={onToggleExpand} title={isExpanded ? "Collapse" : "Expand"}
            className="rounded border border-zinc-800 px-1.5 h-5 text-[9px] text-zinc-400 hover:text-white hover:border-orange-500/40">
            {isExpanded ? "⤡" : "⤢"}
          </button>
        </div>
      </div>

      {/* SVG drawing */}
      <div className="flex-1 flex items-center justify-center bg-zinc-950 p-2 overflow-hidden relative">
        {!hasWallTrace && (
          <p className="absolute inset-x-3 top-2 text-[8.5px] text-zinc-600 text-center leading-relaxed z-10">
            No wall outline traced yet — trace the wall in Takeoff&apos;s Section View tab to render the real profile here. Showing scaffold only.
          </p>
        )}
        <svg
          ref={svgRef}
          viewBox={`${zoomedX} ${zoomedY} ${zoomedW} ${zoomedH}`}
          className="w-full h-full"
          style={{ maxHeight: "100%", maxWidth: "100%", cursor: isPanningSection ? "grabbing" : "grab" }}
          onDragOver={e => e.preventDefault()}
          onDrop={handleDrop}
          onMouseDown={() => setIsPanningSection(true)}
          onMouseMove={e => {
            if (!isPanningSection || !svgRef.current) return;
            const rect = svgRef.current.getBoundingClientRect(), vb = svgRef.current.viewBox.baseVal;
            const sx = vb.width / rect.width, sy = vb.height / rect.height;
            setSectionPan(p => ({ dx: p.dx - e.movementX * sx, dy: p.dy - e.movementY * sy }));
          }}
          onMouseUp={() => setIsPanningSection(false)}
          onMouseLeave={() => setIsPanningSection(false)}>

          {/* Wall profile — actual traced outline */}
          {hasWallTrace && (
            <>
              <polyline points={wallPolyPx} fill="none" stroke="#ef4444" strokeWidth="1.2" />
              <text x={wallDrawX0} y={-8} fontSize="4" fill="#ef4444" fontFamily="monospace">WALL OUTLINE (TRACED)</text>
            </>
          )}

          {/* Scaffold frames per level, bottom to top */}
          {Array.from({ length: frameTall }).map((_, jFromBottom) => {
            const level = frameTall - 1 - jFromBottom; // level index (0 = ground)
            const y = jFromBottom * frameHPx;
            const levelLabel = level === frameTall - 1 ? "Roof" : `Lvl ${level + 1}`;
            const plankN = scaffoldWidthFt >= 5 ? 4 : 3;
            const plW = (widthPx - 2) / plankN;

            return (
              <g key={level}>
                <rect x={scaffX} y={y} width={widthPx} height={frameHPx} fill="none" stroke="#9ca3af" strokeWidth="0.6" />
                {/* cross brace X */}
                <line x1={scaffX} y1={y} x2={scaffX + widthPx} y2={y + frameHPx} stroke="#6b7280" strokeWidth="0.5" opacity="0.5" />
                <line x1={scaffX + widthPx} y1={y} x2={scaffX} y2={y + frameHPx} stroke="#6b7280" strokeWidth="0.5" opacity="0.5" />
                {/* planks on top of this level */}
                {Array.from({ length: plankN }).map((_, p) => (
                  <rect key={p} x={scaffX + 1 + p * plW} y={y - 2.2} width={plW - 0.5} height="2.2"
                    fill="#92400e" stroke="#78350f" strokeWidth="0.2" />
                ))}
                {/* level label — left */}
                <text x={scaffX - 4} y={y + frameHPx / 2} textAnchor="end" dominantBaseline="middle"
                  fontSize="3.6" fill="#a1a1aa" fontFamily="monospace">{levelLabel}</text>
                {/* frame height dimension — right */}
                <text x={scaffX + widthPx + 4} y={y + frameHPx / 2} dominantBaseline="middle"
                  fontSize="3.4" fill="#71717a" fontFamily="monospace">{FRAME_H_FT.toFixed(2)}&apos;</text>
              </g>
            );
          })}

          {/* Hand-placed additions */}
          {draftingAdditions.map(item => {
            const y = (frameTall - 1 - item.level) * frameHPx;
            if (item.kind === "frame") {
              return (
                <g key={item.id} style={{ cursor: "pointer" }} onClick={() => onRemovePiece(item.id)}>
                  <rect x={scaffX + 2} y={y + 2} width={widthPx - 4} height={frameHPx - 4}
                    fill="rgba(249,115,22,0.12)" stroke="#f97316" strokeWidth="0.8" strokeDasharray="2,1" />
                  <text x={scaffX + widthPx / 2} y={y + frameHPx / 2} textAnchor="middle" dominantBaseline="middle"
                    fontSize="3" fill="#f97316" fontFamily="monospace">{item.variant}</text>
                </g>
              );
            }
            return (
              <g key={item.id} style={{ cursor: "pointer" }} onClick={() => onRemovePiece(item.id)}>
                <polygon points={`${scaffX + widthPx},${y + frameHPx} ${scaffX + widthPx + 10},${y + frameHPx} ${scaffX + widthPx},${y + frameHPx - 10}`}
                  fill="rgba(249,115,22,0.3)" stroke="#f97316" strokeWidth="0.6" />
              </g>
            );
          })}

          {/* Section cut label */}
          <text x={scaffX} y={totalH + 32} fontSize="5" fill="#f97316" fontFamily="monospace" fontWeight="bold">{sectionType}</text>
          <text x={scaffX + widthPx / 2} y={totalH + 42} textAnchor="middle" fontSize="4" fill="#2563eb" fontFamily="monospace">{scaffoldWidthFt}&apos; wide</text>

          {/* Wall offset dimension */}
          {hasWallTrace && (
            <>
              <line
                x1={scaffoldSide === "left" ? scaffX + widthPx : wallDrawX0}
                y1={totalH + 10}
                x2={scaffoldSide === "left" ? wallDrawX0 : scaffX}
                y2={totalH + 10}
                stroke="#f97316" strokeWidth="0.5" />
              <text
                x={((scaffoldSide === "left" ? scaffX + widthPx : wallDrawX0) +
                    (scaffoldSide === "left" ? wallDrawX0 : scaffX)) / 2}
                y={totalH + 18} textAnchor="middle" fontSize="3.6" fill="#f97316" fontFamily="monospace">{wallOffset}&apos; offset</text>
            </>
          )}
        </svg>
      </div>

      {/* Drafting pieces tray */}
      <div className="border-t border-zinc-900 bg-[#0b0b0b] px-3 py-2 flex-shrink-0 space-y-1.5">
        <div>
          <p className="text-[8px] uppercase tracking-wider text-zinc-600 mb-1">Frames — drag onto drawing</p>
          <div className="flex gap-1.5 flex-wrap">
            {FRAME_TYPES.map(f => (
              <div key={f.id} draggable
                onDragStart={() => setDragKind({ kind: "frame", variant: f.label })}
                className="cursor-grab select-none rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[8px] text-zinc-300 hover:border-orange-500/50">
                {f.label}
              </div>
            ))}
          </div>
        </div>
        <div>
          <p className="text-[8px] uppercase tracking-wider text-zinc-600 mb-1">Brackets — drag onto drawing</p>
          <div className="flex gap-1.5 flex-wrap">
            {BRACKET_TYPES.map(b => (
              <div key={b.id} draggable
                onDragStart={() => setDragKind({ kind: "bracket", variant: b.label })}
                className="cursor-grab select-none rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[8px] text-zinc-300 hover:border-orange-500/50">
                {b.label}
              </div>
            ))}
          </div>
        </div>
        {draftingAdditions.length > 0 && (
          <p className="text-[7.5px] text-zinc-700 italic">Click a placed piece on the drawing to remove it.</p>
        )}
      </div>
    </div>
  );
}

// ── Frame Configuration ───────────────────────────────────────────────────────
/*
 * How this leg is made up, and only how it is made up.
 *
 * This showed three combinations - Optimal, Alternate B, Alternate C - and
 * padded the two it could not fill with "no further recommendations beyond
 * optimal approach", which is a long way of printing nothing twice.
 *
 * There is one right answer. The combination that reaches the height with the
 * fewest pieces and the least screw jack is the one a yard pulls and a crew
 * builds; the others are arithmetic, not choices. Offering them invited an
 * estimator to pick the worse one, and left a panel two thirds empty on every
 * short wall.
 *
 * Real frames only - 6'-4", 5', 3' and the jack. Never an invented size.
 */
function FrameConfigOptions({
  effectiveHeightFt, screwJackMaxExtensionIn, scaffoldWidthFt,
}: { effectiveHeightFt: number; screwJackMaxExtensionIn: number; scaffoldWidthFt: number }) {
  // One, because there is one. The third argument used to ask for three.
  const makeup = useMemo(
    () => findFrameMakeupOptions(effectiveHeightFt, screwJackMaxExtensionIn, 1)[0],
    [effectiveHeightFt, screwJackMaxExtensionIn],
  );

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <div className="border-b border-zinc-900 bg-[#0b0b0b] px-3 py-2 flex-shrink-0">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">Frame Configuration</p>
      </div>
      <div className="px-3 pt-2 pb-3">
        {!makeup ? (
          <div className="rounded-xl border border-zinc-800 bg-black p-2.5">
            <p className="text-[9px] text-zinc-600 italic">
              Set a wall height and the frames that reach it appear here.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-orange-500/40 bg-orange-500/5 p-2.5">
            <p className="mb-1.5 text-[9px] font-bold uppercase tracking-wider text-orange-300">
              Frames per leg
            </p>
            <div className="space-y-1">
              {makeup.pieces.map((p) => (
                <div key={p.label} className="flex justify-between text-[9px]">
                  <span className="text-zinc-600">{p.label} Frame</span>
                  <span className="font-mono text-zinc-300">× {p.qty}</span>
                </div>
              ))}
              {makeup.screwJackExtensionIn > 0.05 && (
                <div className="flex justify-between text-[9px]">
                  <span className="text-zinc-600">Screw Jack</span>
                  <span className="font-mono text-zinc-300">{makeup.screwJackExtensionIn.toFixed(1)}&quot;</span>
                </div>
              )}
              <div className="flex justify-between text-[9px]">
                <span className="text-zinc-600">Total Frames</span>
                <span className="font-mono text-zinc-300">{makeup.frameTall}</span>
              </div>
              <div className="flex justify-between text-[9px]">
                <span className="text-zinc-600">Width</span>
                <span className="font-mono text-zinc-300">{scaffoldWidthFt}&apos;</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


// ── Main Page ─────────────────────────────────────────────────────────────────
/*
 * The drawing sheet.
 *
 * A takeoff that leaves the office is a drawing, and a drawing carries a title
 * block - whose job, who drew it, at what scale. An estimator handing a GC a
 * screenshot looks like an estimator guessing; the same layout on a sheet
 * looks like a set of plans.
 *
 * Four sizes, chosen beside the Print button. The column down the right holds
 * the mark, the company, the job, the numbers and the project data, and the
 * trade names itself at the foot - that word changes when another trade is
 * built on this.
 */
const SHEET_SIZES = {
  /*
   * Every sheet prints landscape - a building is wider than it is tall, and a
   * column down the right only works across the long edge.
   *
   * The two large sizes give their dimensions the long way round rather than
   * saying "landscape": CSS ignores the keyword once explicit dimensions are
   * named, so "24in 36in landscape" would have printed portrait.
   */
  "letter": { label: '8\u00bd \u00d7 11', css: "letter landscape", colIn: 2.1 },
  "tabloid": { label: '11 \u00d7 17', css: "tabloid landscape", colIn: 2.4 },
  "arch-d": { label: '36 \u00d7 24', css: "36in 24in", colIn: 3.4 },
  "arch-e": { label: '42 \u00d7 30', css: "42in 30in", colIn: 3.8 },
} as const;
type SheetSize = keyof typeof SHEET_SIZES;

/** The column down the right of every sheet. */
/**
 * Scope to price - what the Scope Scrub said is ours.
 *
 * Every "Price it" on the Scope of Work, as a checklist beside the set-out:
 * tick each one as the takeoff carries it. The ticks save to the job, so
 * the scrub page shows the same state. Nothing here changes a count; it is
 * the list you work the plan against.
 */
function ScopeToPrice() {
  const [items, setItems] = useState<ScopeItem[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const read = () => {
      try { setItems(scopeItems(getActiveProject().scopeScrubs, getBackendSettings().scope, "price", "scope")); } catch { /* storage unavailable */ }
    };
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  if (items.length === 0) return null;
  const done = items.filter((i) => i.done).length;
  function toggle(item: ScopeItem) {
    const project = getActiveProject();
    const next = updateActiveProject({ scopeScrubs: withScopeItemDone(project.scopeScrubs, item.scrubId, item.key, !item.done) });
    setItems(scopeItems(next.scopeScrubs, getBackendSettings().scope, "price", "scope"));
  }
  return (
    <div className="max-w-md rounded-lg border border-orange-500/30 bg-black/50 px-3 py-2">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between gap-3 text-left">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-orange-400">Scope to price</span>
        <span className="font-mono text-[10px] text-zinc-500">{done} of {items.length} carried {open ? "\u25be" : "\u25b8"}</span>
      </button>
      {open && (
        <div className="mt-2 grid gap-1 border-t border-zinc-900 pt-2">
          {items.map((item) => (
            <label key={item.key} className="grid cursor-pointer grid-cols-[14px_minmax(0,1fr)_auto] items-start gap-2 text-[10.5px] leading-[1.5]">
              <input type="checkbox" checked={item.done} onChange={() => toggle(item)} className="mt-[3px] accent-orange-500" />
              <span className={item.done ? "text-zinc-600 line-through" : "text-zinc-300"}>
                <span className="mr-1.5 font-semibold text-zinc-100">{item.term}</span>{item.text}
              </span>
              <span className="font-mono text-[9px] text-zinc-600">p. {item.page}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function SheetColumn({
  company, projectName, address, customer, jobNumber, bidNumber, estimator,
  scaleNote, data, trade, sheetTitle,
}: {
  company: string;
  projectName: string;
  address: string;
  customer: string;
  jobNumber: string;
  bidNumber: string;
  estimator: string;
  scaleNote: string;
  data: { label: string; value: string }[];
  trade: string;
  sheetTitle: string;
}) {
  return (
    <div className="korban-tb">
      {/* The maker's mark, on its own ground - Korban made the tool, the
          company made the bid, and on a sheet going to a GC the estimator's
          name is the one that should be loud. */}
      <div className="korban-tb-mark">
        <svg width="18" height="18" viewBox="0 0 44 44" aria-hidden>
          <path d="M22 5 L40 38 L4 38 Z" fill="#111" opacity="0.55" />
          <path d="M22 5 L40 38 L22 38 Z" fill="#c2410c" />
        </svg>
        <span>Korban</span>
      </div>

      <div className="korban-tb-company">
        <p className="korban-tb-who">Company</p>
        <p className="korban-tb-name">{company || "\u2014"}</p>
      </div>

      <div className="korban-tb-rule" />

      <div className="korban-tb-job">
        <p className="korban-tb-proj">{projectName || "Untitled project"}</p>
        {address && <p className="korban-tb-addr">{address}</p>}
        {customer && <p className="korban-tb-addr">{customer}</p>}
      </div>

      <div className="korban-tb-rule" />

      <dl className="korban-tb-meta">
        <dt>Job no.</dt><dd>{jobNumber || "\u2014"}</dd>
        {bidNumber && <><dt>Bid no.</dt><dd>{bidNumber}</dd></>}
        <dt>Drawn</dt><dd>{estimator || "\u2014"}</dd>
        <dt>Date</dt><dd>{new Date().toLocaleDateString()}</dd>
        <dt>Scale</dt><dd>{scaleNote}</dd>
      </dl>

      <div className="korban-tb-data">
        <p className="korban-tb-cap">Project data</p>
        <dl className="korban-tb-figs">
          {data.map((row) => (
            <Fragment key={row.label}>
              <dt>{row.label}</dt><dd>{row.value}</dd>
            </Fragment>
          ))}
        </dl>
      </div>

      <div className="korban-tb-trade">
        <span><span className="korban-tb-accent">{trade}</span> {sheetTitle}</span>
      </div>
    </div>
  );
}

export default function SetScaffoldV2Inner() {
  const [scaffoldWidth,  setScaffoldWidth]  = useState<ScaffoldWidth>("3'");
  const [bayLength,      setBayLength]      = useState("10'");
  const [showOverlay,    setShowOverlay]    = useState(true);
  const [showScaffold,   setShowScaffold]   = useState(true);
  const [editMode,       setEditMode]       = useState(false);
  /** Point-to-point measuring on the plan. A read, never an edit. */
  /** Which cut is on screen. Each carries its own profile, scale and drawing. */
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  /** What the section on screen needs, reported by the drawing. */
  const [sectionSummary, setSectionSummary] = useState<SectionSummary | null>(null);
  /**
   * Which elevation the store handed back, and why.
   *
   * "blank - not saved" means the lookup found nothing and produced an empty
   * one, which is how a page comes to show no takeoff on a job that has one.
   */
  const [elevationSource, setElevationSource] = useState<string>("matched");
  /** Whether the project on screen is the one that was active, or a stand-in. */
  const [projectSource, setProjectSource] = useState<string>("matched");
  /** Anything that went wrong loading, said out loud rather than swallowed. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [measureMode,    setMeasureMode]    = useState(false);
  /*
   * The pedestrian tunnel, picked on the plan. A bay under tunnel stands its
   * two legs on canopy frames - 6' wide to span the walkway, 7'-6" to clear
   * a person - with the stack above re-figured to the same height. Keyed
   * "segIndex-bayIndex", kept with the elevation so the pick survives.
   */
  const [tunnelMode,     setTunnelMode]     = useState(false);
  const [tunnelBayKeys,  setTunnelBayKeys]  = useState<Set<string>>(new Set());
  const [measureFrom,    setMeasureFrom]    = useState<PlanPoint|null>(null);
  const [measureTo,      setMeasureTo]      = useState<PlanPoint|null>(null);
  const [measurements,   setMeasurements]   = useState<{ a: PlanPoint; b: PlanPoint; ft: number }[]>([]);
  /**
   * Runs drawn by hand. Anywhere the traced outline does not describe - a
   * courtyard face, a canopy line, a return the plan does not show - gets
   * drawn here and counts exactly like a wall does.
   */
  const [addRunMode,     setAddRunMode]     = useState(false);
  const [runStart,       setRunStart]       = useState<PlanPoint|null>(null);
  const [runEnd,         setRunEnd]         = useState<PlanPoint|null>(null);
  const [pendingRun,     setPendingRun]     = useState<{ a: PlanPoint; b: PlanPoint }|null>(null);
  const [pendingHeight,  setPendingHeight]  = useState("");
  const [drawnRuns,      setDrawnRuns]      = useState<{ id: string; a: PlanPoint; b: PlanPoint; heightFt: number; sitsInterior: boolean }[]>([]);
  /** Strokes swiped on the plan that nobody has gripped a height for yet. */
  const [ungripped,      setUngripped]      = useState<StoredHighlight[]>([]);
  /** Off, a run goes exactly where it is drawn. On, it lines up. */
  const [snapAngle,      setSnapAngle]      = useState(true);
  const [activeMainTab,  setActiveMainTab]  = useState<"overlay" | "section">("overlay");
  /** Which paper the sheet prints on. Letter until someone says otherwise. */
  const [sheetSize,      setSheetSize]      = useState<SheetSize>("letter");
  /*
   * What the sheets hold at print time.
   *
   * A drawing cannot be in two places at once, so the sheet carries a copy of
   * the live SVG rather than the SVG itself - taken the moment Print is
   * pressed, so it is exactly what was on screen. Markup, not a picture: it
   * prints at the printer's resolution.
   */
  const planSheetRef = useRef<HTMLDivElement>(null);
  const sectionSheetRef = useRef<HTMLDivElement>(null);

  function printSheet() {
    const copyInto = (box: HTMLDivElement | null, source: Element | null) => {
      if (!box) return;
      box.replaceChildren();
      if (source) box.appendChild(source.cloneNode(true));
    };
    copyInto(
      planSheetRef.current,
      document.querySelector(activeMainTab === "section" ? ".korban-section-print" : ".korban-plan-print"),
    );
    copyInto(sectionSheetRef.current, document.querySelector(".korban-section-print"));
    window.print();
  }
  const [sectionExpanded, setSectionExpanded] = useState(false);
  // Estimate depth gates which views are available here. Quick Bid shows
  // counts and frame config only — no layout, no 3D, no sections.
  const [estimateDepth, setEstimateDepthState] = useState<EstimateDepth>("korban-bid");
  const [selectedLegKey, setSelectedLegKey] = useState<string | null>(null);
  const [deletedLegKeys, setDeletedLegKeys] = useState<Set<string>>(new Set());
  const [overriddenFC,   setOverriddenFC]   = useState<Record<string, number>>({});
  const [legOffsets,     setLegOffsets]     = useState<Record<string, { dx: number; dy: number }>>({});
  const [draggedLegKey,  setDraggedLegKey]  = useState<string | null>(null);
  const [viewerZoom,     setViewerZoom]     = useState(1);
  const [viewerPan,      setViewerPan]      = useState({ dx: 0, dy: 0 });
  const [isPanning,      setIsPanning]      = useState(false);
  const [elevation,      setElevation]      = useState<ProjectElevation | null>(null);
  const [projectName,    setProjectName]    = useState("");
  /** Everything the title block prints. Read from the project, not typed in. */
  const [sheetInfo,      setSheetInfo]      = useState({
    jobNumber: "", address: "", customer: "", estimator: "", company: "",
  });
  const [mounted,        setMounted]        = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);

  const frameHeight       = 6.333;
  const workerReachHeight = getBackendSettings()?.scaffold?.workerReachHeight ?? 6;
  const screwJackMaxExtensionIn = getBackendSettings()?.scaffold?.screwJackMaxExtension ?? DEFAULT_SCREW_JACK_MAX_IN;
  // Material rules come from backend settings so each company can encode
  // its own standard; the defaults are standard practice.
  const MATERIAL_RULES = useMemo(() => {
    const sc = (getBackendSettings()?.scaffold ?? {}) as unknown as Record<string, number | undefined>;
    return {
      crossBracesPerBayPerLift: sc.crossBracesPerBayPerLift ?? MATERIAL_RULE_DEFAULTS.crossBracesPerBayPerLift,
      guardrailTopPerBay: sc.guardrailTopPerBay ?? MATERIAL_RULE_DEFAULTS.guardrailTopPerBay,
      guardrailIntermediatePerBay: sc.guardrailIntermediatePerBay ?? MATERIAL_RULE_DEFAULTS.guardrailIntermediatePerBay,
      couplingPinsPerFrame: sc.couplingPinsPerFrame ?? MATERIAL_RULE_DEFAULTS.couplingPinsPerFrame,
    };
  }, []);
  const frameTall         = elevation?.quantityEngine?.frameTall ?? 7;
  const effectiveStackHeightFt = Math.max(0, (elevation?.wallHeight ?? 0) - workerReachHeight);
  const scaffoldWidthFt   = parseFt(scaffoldWidth);
  const bayLengthFt       = parseFt(bayLength) || 10;
  const ppb               = planksPerBay(scaffoldWidth);
  const isAerial = elevation?.overlayGeometry?.fullOverlayRows?.some((r: any) => r.overlayType === "Aerial") ?? false;
  /*
   * A typed job carries its own scale.
   *
   * Quick Bid has no plan sheet, so there is nothing to have locked a scale
   * against - the outline is built from the lengths themselves, one unit to
   * the foot. The form writes that scale down, but the drawing should not
   * hang on one write landing: a tier whose outline came from arithmetic
   * knows its own scale by construction.
   */
  const typedTier = (elevation?.activeTier ?? estimateDepth) === "quick-bid";
  /** The steel the selected trades call for - the worst of them, field by field. */
  const finishRule = governingFinishRule(elevation?.finishes ?? [], getBackendSettings());
  const puf      = (elevation?.scale as { pageUnitsPerFoot?: number } | null | undefined)?.pageUnitsPerFoot ?? (isAerial ? 4 : typedTier ? 1 : null);
  const scaleOk  = (puf != null && puf > 0) || isAerial;
  const effPuf   = puf ?? 4;

  /*
   * The traced plan, if this job has one.
   *
   * A job taken to Korban Bid and then re-bid as Full Bid still carries its old
   * traced levels, and they were still being drawn - and worse, still growing
   * their own legs beside the highlighted runs, so the job was counted twice.
   * Full Bid's plan is its strokes; anything traced before belongs to the tier
   * it was traced in.
   */
  /*
   * What this tier has, from the one table that says so.
   *
   * These used to be depth comparisons scattered through the page, which is how
   * a Full Bid ended up with a Korban Bid's section advice and a traced outline
   * it never drew.
   */
  /*
   * The record says which tier it is - not the session.
   *
   * estimateDepth is a separate value that can disagree with the elevation in
   * front of you, and when it did, this page drew a traced outline under a set
   * of highlighter strokes and offered advice about a section the job no longer
   * had. The takeoff itself is the only thing that knows what it is.
   */
  const tier = TIER_CAPABILITIES[elevation?.activeTier ?? estimateDepth]
    ?? TIER_CAPABILITIES["korban-bid"];
  const tracedApplies = tier.overlayFrom === "traced";
  const rawPoints = useMemo(
    () => tracedApplies ? getPrimaryGeometryPoints(elevation) : [],
    [elevation, tracedApplies],
  );
  /*
   * The traced plan, or nothing.
   *
   * This used to substitute a hardcoded placeholder building whenever no floor
   * plan had been traced - and then lay legs around it and count its frames
   * and planks as if it were the job. A made-up building priced as real is
   * worse than an empty screen, because it looks like an answer.
   */
  const outline   = rawPoints.length >= 3 ? rawPoints : EMPTY_OUTLINE;
  const hasPlan   = rawPoints.length >= 3;

  /**
   * Every level that was traced, with the key one first.
   *
   * A building is not one outline. The key level sets the line most of the
   * scaffold follows, and any level whose wall moves away from it needs its
   * own run - which is the thing that previously had to be drawn by hand.
   */
  /**
   * The key level's other outlines.
   *
   * A breezeway cuts a ground floor into separate buildings that are one
   * level. The largest is the outline the page has always worked from; each
   * of the others is the same level standing somewhere else, and is set out
   * by the same engine as a run of legs of its own, to the same height.
   */
  const keyPortions = useMemo(() => {
    if (!tracedApplies) return [];
    const rows = elevation?.overlayGeometry?.fullOverlayRows ?? [];
    const key = rows.find(r => r.isKeyFloor && r.portionOf == null) ?? rows.find(r => r.portionOf == null);
    if (!key) return [];
    return rows
      .filter(r => r.portionOf === key.id && (r.points?.length ?? 0) >= 3)
      /* In the building's shared position, the same as the outline it sits beside. */
      .map(r => ({
        id: r.id,
        points: ((r.alignedPoints?.length ? r.alignedPoints : r.points) as PlanPoint[]).filter(isFinitePoint),
        /* From a level joined on match lines: a run left open where a match
           line was taken out, or one the scaffold stands inside of. */
        open: Boolean(r.openOutline),
        inside: Boolean(r.insideOutline),
      }))
      .filter(r => r.points.length >= 3);
  }, [elevation, tracedApplies]);
  /** The key outline itself, when a match line left it open or turned inside out. */
  const keyShape = useMemo(() => {
    const rows = elevation?.overlayGeometry?.fullOverlayRows ?? [];
    const key = rows.find(r => r.isKeyFloor && r.portionOf == null) ?? rows.find(r => r.portionOf == null);
    return { open: tracedApplies && Boolean(key?.openOutline), inside: tracedApplies && Boolean(key?.insideOutline) };
  }, [elevation, tracedApplies]);
  const keyPortionIds = useMemo(() => new Set(keyPortions.map(p => p.id)), [keyPortions]);

  const levelOutlines = useMemo(() => {
    if (!tracedApplies) return [];
    const rows = elevation?.overlayGeometry?.fullOverlayRows ?? [];
    return rows
      /* The key level's extra portions are set out as runs of their own,
         below - not measured against the key line as if they were a floor
         above it. */
      .filter(r => (r.points?.length ?? 0) >= 3 && !keyPortionIds.has(r.id))
      .map(r => ({
        id: String(r.id),
        name: r.level || "Level",
        isKey: Boolean(r.isKeyFloor),
        color: r.color || "#f97316",
        points: r.points as PlanPoint[],
      }))
      .sort((a, b) => Number(b.isKey) - Number(a.isKey));
  }, [elevation, tracedApplies, keyPortionIds]);

  /**
   * Walls that only exist on a level other than the key one.
   *
   * Each non-key level is measured against the key outline. A wall that sits
   * within three feet of the key line is already covered - the same run carries
   * up past it, and anything it needs is reached with a bracket. A wall further
   * out than that, or turned away from it, is on its own line and gets its own
   * run.
   *
   * Specification section 3b.
   */
  /**
   * How far every leg stands off the wall, from the company's settings.
   *
   * It was a hardcoded foot. It is a rule about clearance, the same figure
   * the section view already reads, and a company that works to eighteen
   * inches should get eighteen inches everywhere rather than in one view.
   */
  const legStandoffFt =
    elevation?.scaffoldInput?.wallOffset ??
    getBackendSettings()?.scaffold?.wallOffset ??
    1;

  /**
   * Recesses in the traced plan, and what Korban decided to do with each.
   *
   * Computed here as well as inside the leg engine so the material and the
   * guidance can talk about them. Cheap - it is a walk of the outline.
   */
  const recesses = useMemo(() => {
    if (!scaleOk || effPuf <= 0 || outline.length < 5) return [];
    return readInsets(outline, { puf: effPuf, frameWidthFt: scaffoldWidthFt, bayFt: bayLengthFt, standoffFt: legStandoffFt });
  }, [outline, scaleOk, effPuf, bayLengthFt, scaffoldWidthFt, legStandoffFt]);

  const deviatingWalls = useMemo(() => {
    if (levelOutlines.length < 2 || effPuf <= 0) return [];
    const key = levelOutlines.find(l => l.isKey) ?? levelOutlines[0];
    const DEVIATION_FT = 3;
    const threshold = DEVIATION_FT * effPuf;

    /** How far a point sits from the nearest wall of the key outline, and how square to it. */
    function measureAgainstKey(a: PlanPoint, b: PlanPoint) {
      let nearest = Infinity;
      let parallel = false;
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const dir = { x: dx / len, y: dy / len };
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

      for (let i = 0; i < key.points.length; i++) {
        const p = key.points[i], q = key.points[(i + 1) % key.points.length];
        const kdx = q.x - p.x, kdy = q.y - p.y;
        const klen = Math.hypot(kdx, kdy);
        if (klen < 1e-6) continue;
        const kdir = { x: kdx / klen, y: kdy / klen };

        // Distance from this wall's midpoint to that key wall.
        const t = Math.max(0, Math.min(1, ((mid.x - p.x) * kdx + (mid.y - p.y) * kdy) / (klen * klen)));
        const foot = { x: p.x + kdx * t, y: p.y + kdy * t };
        const dist = Math.hypot(mid.x - foot.x, mid.y - foot.y);

        if (dist < nearest) {
          nearest = dist;
          // Square within about ten degrees counts as running the same way.
          parallel = Math.abs(dir.x * kdir.x + dir.y * kdir.y) > 0.985;
        }
      }
      return { nearest, parallel };
    }

    const out: { levelId: string; levelName: string; color: string; a: PlanPoint; b: PlanPoint; reason: string; levelPoints: PlanPoint[] }[] = [];
    levelOutlines.filter(l => !l.isKey).forEach(level => {
      for (let i = 0; i < level.points.length; i++) {
        const a = level.points[i], b = level.points[(i + 1) % level.points.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) < effPuf) continue;
        const { nearest, parallel } = measureAgainstKey(a, b);
        // A wall that turns away from the key line is always its own run,
        // however close it sits. A parallel one has to move three feet.
        if (!parallel) {
          out.push({ levelId: level.id, levelName: level.name, color: level.color, a, b, levelPoints: level.points, reason: "turns off the key line" });
        } else if (nearest >= threshold) {
          out.push({ levelId: level.id, levelName: level.name, color: level.color, a, b, levelPoints: level.points, reason: `${(nearest / effPuf).toFixed(1)}' off key line` });
        }
      }
    });
    return out;
  }, [levelOutlines, effPuf]);

  // SVG viewbox
  const svgViewBox = useMemo(() => {
    /*
     * Frames on the traced outline, or on the runs when there is none.
     *
     * Full Bid traces nothing - its plan is a handful of highlighter strokes -
     * so framing only on an outline left the view sitting nowhere while the
     * strokes were drawn off screen.
     */
    const pts = [
      ...outline.filter(isFinitePoint),
      ...keyPortions.flatMap(part => part.points),
      ...drawnRuns.flatMap(run => [run.a, run.b]).filter(isFinitePoint),
    ];
    if (pts.length < 2) return { x: 0, y: 0, w: 1200, h: 720 };
    const minX = pts.reduce((m, p) => p.x < m ? p.x : m, Infinity);
    const maxX = pts.reduce((m, p) => p.x > m ? p.x : m, -Infinity);
    const minY = pts.reduce((m, p) => p.y < m ? p.y : m, Infinity);
    const maxY = pts.reduce((m, p) => p.y > m ? p.y : m, -Infinity);
    const pad = effPuf * 10;
    return { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
  }, [outline, keyPortions, drawnRuns, effPuf]);

  /**
   * Which side of the traced line the scaffold stands on. Exterior pushes the
   * legs outward, interior pulls them in - a tank shell, an atrium or a lift
   * shaft is the same trace read the other way round.
   */
  /*
   * Which walls have their legs on the other side.
   *
   * Every wall says where its scaffold sits. A whole-job switch was
   * no use on a job that has an outside face and a light well, and no use at
   * all once a plan was a set of separate runs.
   */
  const interiorWalls = elevation?.interiorWalls ?? [];
  /** Moves one wall between exterior and interior. */
  function toggleWallSits(segIndex: number) {
    if (!elevation) return;
    const next = {
      ...elevation,
      interiorWalls: interiorWalls.includes(segIndex)
        ? interiorWalls.filter((n) => n !== segIndex)
        : [...interiorWalls, segIndex],
    };
    setElevation(next);
    saveActiveElevation(next);
  }

  /*
   * Turnaround bays, job wide.
   *
   * Every corner leg gets its mirror one frame width into the run and the run
   * re-sets from it, so the deck turns each corner on a braced bay instead of
   * a planked gap. Saved with the elevation, like which walls are interior.
   */
  const turnaroundBays = elevation?.turnaroundBays ?? false;
  function toggleTurnaroundBays() {
    if (!elevation) return;
    const next = { ...elevation, turnaroundBays: !turnaroundBays };
    setElevation(next);
    saveActiveElevation(next);
  }

  /*
   * The pedestrian tunnel.
   *
   * Picking a bay is the whole of it: Korban works out how many canopy
   * frames that takes (one per leg the tunnel passes), re-figures the stack
   * above them from 7'-6" up to reach the same height, and writes the
   * ledger. Clearing the last bay takes the tunnel back off the job rather
   * than leaving its parts behind.
   */
  function writeTunnel(keys: Set<string>, el: ProjectElevation | null = elevation) {
    if (!el) return;
    const legKeys = new Set<string>();
    keys.forEach((key) => {
      const [seg, bay] = key.split("-").map(Number);
      if (!Number.isFinite(seg) || !Number.isFinite(bay)) return;
      legKeys.add(`${seg}-${bay}`);
      legKeys.add(`${seg}-${bay + 1}`);
    });
    const legs = legKeys.size;
    const bays = keys.size;
    const heightFt = el.wallHeight ?? 0;
    const stack = legs > 0 && heightFt > 0 ? canopyStack(Math.max(0, heightFt - workerReachHeight), screwJackMaxExtensionIn) : null;
    const tunnel = legs > 0 && stack
      ? {
        legs, bays, coverage: "plan",
        makeup: stack.pieces, frameTall: stack.frameTall, screwJackExtensionIn: stack.screwJackExtensionIn,
        parts: tunnelParts(legs, bays, bayLengthFt, scaffoldWidthFt),
      }
      : null;
    const next = writeTunnelLedger({ ...el, tunnelBayKeys: [...keys], tunnel });
    setElevation(next);
    saveActiveElevation(next);
  }

  function toggleTunnelBay(key: string) {
    const next = new Set(tunnelBayKeys);
    if (next.has(key)) next.delete(key); else next.add(key);
    setTunnelBayKeys(next);
    writeTunnel(next);
  }

  /** Every bay of one wall under the tunnel, or back off it if it already is. */
  function toggleTunnelRun(segIndex: number) {
    const seg = allSegmentLegs.find((x) => x.segIndex === segIndex);
    if (!seg) return;
    const keys = seg.bays.map((_, i) => `${segIndex}-${i}`).filter((k) => {
      const [, i] = k.split("-").map(Number);
      return !deletedLegKeys.has(`${segIndex}-${i}`) && !deletedLegKeys.has(`${segIndex}-${i + 1}`);
    });
    const allOn = keys.length > 0 && keys.every((k) => tunnelBayKeys.has(k));
    const next = new Set(tunnelBayKeys);
    keys.forEach((k) => { if (allOn) next.delete(k); else next.add(k); });
    setTunnelBayKeys(next);
    writeTunnel(next);
  }

  /*
   * Bays on a curve. A curved wall is built as square bays, two frames each,
   * the wedge between them planked - 5' bays whatever the radius, unless the
   * estimator says otherwise for this job. A tank is the same rule round a
   * circle, outside, inside or both; the Quick Bid says which.
   */
  const curveBayFt = elevation?.curveBayFt ?? 5;
  const curveSides = elevation?.curveSides ?? "outside";
  function setCurveBayFt(bayFt: number) {
    if (!elevation) return;
    const next = { ...elevation, curveBayFt: bayFt };
    setElevation(next);
    saveActiveElevation(next);
  }

  // The set-out: every leg, bay and gap on the traced plan, from the engine.
  const tracedSegmentLegs = useMemo<SegmentLegs[]>(() => {
    if (!scaleOk || !outline.length || effPuf <= 0 || bayLengthFt <= 0) return [];
    const main = setOut(outline, {
      puf: effPuf,
      frameWidthFt: scaffoldWidthFt,
      bayFt: bayLengthFt,
      standoffFt: legStandoffFt,
      interiorWalls: keyShape.inside ? outline.map((_, i) => i) : interiorWalls,
      open: keyShape.open,
      standardBays: [...STANDARD_BAY_LENGTHS],
      turnaround: turnaroundBays,
      curveBayFt,
      curveSides,
    });
    /* Each further portion of the level, all the way round, after the main
       outline so the main outline's legs keep the numbers they had. The
       per-wall choices (interior walls, curved sides) belong to the main
       outline's walls and are not carried over. */
    const rest = keyPortions.flatMap(part => setOut(part.points, {
      puf: effPuf,
      frameWidthFt: scaffoldWidthFt,
      bayFt: bayLengthFt,
      standoffFt: legStandoffFt,
      open: part.open,
      interiorWalls: part.inside ? part.points.map((_, i) => i) : undefined,
      standardBays: [...STANDARD_BAY_LENGTHS],
      turnaround: turnaroundBays,
      curveBayFt,
    }));
    return [...main, ...rest];
  }, [outline, keyPortions, keyShape, scaffoldWidthFt, bayLengthFt, scaleOk, effPuf, interiorWalls, legStandoffFt, turnaroundBays, curveBayFt, curveSides]);

  /*
   * Strokes that meet are one scaffold turning a corner, and it is set out by
   * the same engine as a traced plan - strokes that close are a building,
   * strokes that meet but do not close are an open chain with a leg at each
   * free end. Each stroke used to be laid out on its own, floating a leg past
   * every corner it met, which put two floats on every outside corner and a
   * tick inside the building at every inside one. A stroke that meets nothing
   * still stands alone, below.
   */
  /* A match-line wall is part of the traced level: it follows the level's height. */
  const levelHeightFt = elevation?.wallHeight ?? 0;
  useEffect(() => {
    setDrawnRuns(prev => prev.some(r => r.id.startsWith(MATCH_WALL) && r.heightFt !== levelHeightFt)
      ? prev.map(r => (r.id.startsWith(MATCH_WALL) ? { ...r, heightFt: levelHeightFt } : r))
      : prev);
  }, [levelHeightFt]);
  const strokeSetOut = useMemo(() => {
    if (!scaleOk || effPuf <= 0 || bayLengthFt <= 0 || drawnRuns.length === 0) return { segments: [], singles: [] };
    return setOutRuns(
      drawnRuns.map(r => ({ id: r.id, a: r.a, b: r.b, sitsInterior: r.sitsInterior })),
      {
        puf: effPuf,
        frameWidthFt: scaffoldWidthFt,
        bayFt: bayLengthFt,
        standoffFt: legStandoffFt,
        standardBays: [...STANDARD_BAY_LENGTHS],
        turnaround: turnaroundBays,
        curveBayFt,
      },
      8 * effPuf,
    );
  }, [drawnRuns, scaleOk, effPuf, bayLengthFt, scaffoldWidthFt, legStandoffFt, turnaroundBays, curveBayFt]);

  /** Everything the engine set out: the traced plan and the chained strokes. */
  const allSegmentLegs = useMemo<SegmentLegs[]>(
    () => [...tracedSegmentLegs, ...strokeSetOut.segments],
    [tracedSegmentLegs, strokeSetOut],
  );

  /** Frames per leg on a stroke's walls - a stroke carries its own height. */
  const strokeTallBySeg = useMemo(() => {
    const reach = getBackendSettings()?.scaffold?.workerReachHeight ?? 6;
    const jack = screwJackMaxExtensionIn;
    const m = new Map<number, number>();
    for (const seg of strokeSetOut.segments) {
      const run = drawnRuns.find(r => r.id === seg.runId);
      if (run) m.set(seg.segIndex, Math.max(1, computeFrameMakeup(Math.max(0, run.heightFt - reach), jack).frameTall));
    }
    return m;
  }, [strokeSetOut, drawnRuns, elevation]);

  // Per-leg frame tall — single source of truth is `frameTall`, the same
  // value driving the 3D model and Frame Config Options (derived from
  // elevation.wallHeight via the real frame-makeup calculation). This
  // used to run its own separate, older calculation from raw elevation
  // height strings, which could drift out of sync with the rest of the
  // app — that's the disconnect that was showing "1" here while the 3D
  // model correctly showed "7". A manual per-leg override (set via the
  // Edit Bay popup) still takes priority when present.
  const getFrameTallForLeg = (segIndex: number, legIndex: number): number => {
    const legKey = `${segIndex}-${legIndex}`;
    if (overriddenFC[legKey]) return overriddenFC[legKey];
    return strokeTallBySeg.get(segIndex) ?? frameTall;
  };

  /*
   * Ladder hatch bays.
   *
   * One 10' bay per 100' of run takes the ladder - or one per elevation where
   * the job does not allow the 100' rule. One steel hatch deck at every lift
   * in place of the planks, opening in the middle; the ladder leans up from
   * one end of the deck below, the foot alternating ends lift by lift so the
   * climb zig-zags. Saved with the elevation, like turnaround bays.
   */
  const ladderHatchMode = elevation?.ladderHatchMode ?? "per100";
  /** Truck access, per elevation. No access means stocking labor in and out - see STOCKING. */
  function setTruckAccess(truckAccess: boolean) {
    if (!elevation) return;
    const next = { ...elevation, truckAccess };
    setElevation(next);
    saveActiveElevation(next);
  }
  function setLadderHatchMode(mode: "per100" | "perElevation") {
    if (!elevation) return;
    const next = { ...elevation, ladderHatchMode: mode };
    setElevation(next);
    saveActiveElevation(next);
  }
  const hatchBays = useMemo(
    () => pickHatchBays(allSegmentLegs, { mode: ladderHatchMode, bayFt: bayLengthFt }),
    [allSegmentLegs, ladderHatchMode, bayLengthFt],
  );
  /** Hatch decks: one per hatch bay per lift, the bay governed by its shorter leg. */
  const hatchBoardCount = useMemo(() => hatchBays.reduce((sum, h) => {
    const seg = allSegmentLegs.find(x => x.segIndex === h.segIndex);
    if (!seg || !seg.legs[h.bayIndex + 1]) return sum;
    return sum + Math.min(getFrameTallForLeg(h.segIndex, h.bayIndex), getFrameTallForLeg(h.segIndex, h.bayIndex + 1));
  }, 0), [hatchBays, allSegmentLegs, overriddenFC, strokeTallBySeg, frameTall]); // eslint-disable-line react-hooks/exhaustive-deps

  /*
   * Netting in the model follows the Netting add on the estimate. Read when
   * the page opens and whenever it comes back into focus, since the add is
   * ticked on Estimate Review.
   */
  const [nettingOn, setNettingOn] = useState(false);
  useEffect(() => {
    const read = () => { try { setNettingOn(loadEstimateState().approvedAlternates.includes("netting")); } catch { /* none yet */ } };
    read();
    window.addEventListener("focus", read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener("focus", read); window.removeEventListener("storage", read); };
  }, []);
  const nettingAddedHeightFt = getBackendSettings()?.alternates?.nettingAddedHeightFt ?? 3;
  /** Three isometric views from the last Capture, for the printed sheet. Not kept across a reload. */
  const [modelViews, setModelViews] = useState<string[]>([]);

  /*
   * The scaffold in the air, for the 3D model: the engine's runs as edited on
   * the plan (deleted legs gone, dragged legs moved), each leg's real stack.
   */
  const scaffoldModel = useMemo<ScaffoldModel | null>(() => {
    if (!scaleOk || effPuf <= 0 || allSegmentLegs.length === 0) return null;
    /*
     * Deleting a leg renumbers everything after it, so the tunnel bays the
     * estimator picked on the plan are carried across to the model's own
     * numbering, and each leg remembers which tick it came from.
     */
    const modelTunnelBays: { segIndex: number; bayIndex: number }[] = [];
    const originalLeg = new Map<string, number>();
    const runs: SegmentLegs[] = allSegmentLegs.filter(seg => !seg.skipped).map(seg => {
      const kept = seg.legs.map((leg, i) => ({ leg, i })).filter(({ i }) => !deletedLegKeys.has(`${seg.segIndex}-${i}`));
      kept.forEach(({ i }, k) => originalLeg.set(`${seg.segIndex}-${k}`, i));
      for (let k = 0; k + 1 < kept.length; k++) {
        if (kept[k + 1].i === kept[k].i + 1 && tunnelBayKeys.has(`${seg.segIndex}-${kept[k].i}`)) {
          modelTunnelBays.push({ segIndex: seg.segIndex, bayIndex: k });
        }
      }
      if (kept.length === seg.legs.length && kept.every(({ i }) => !legOffsets[`${seg.segIndex}-${i}`])) return seg;
      const legs = kept.map(({ leg, i }) => {
        const off = legOffsets[`${seg.segIndex}-${i}`] ?? { dx: 0, dy: 0 };
        return { ...leg, wallPoint: { x: leg.wallPoint.x + off.dx, y: leg.wallPoint.y + off.dy }, tickTip: { x: leg.tickTip.x + off.dx, y: leg.tickTip.y + off.dy } };
      });
      // A bay between legs that were neighbours keeps its kind; one that lost a leg between them is braced at its new length.
      const bays: BaySpan[] = [];
      for (let k = 0; k + 1 < kept.length; k++) {
        const a = kept[k].i, b = kept[k + 1].i;
        const lengthFt = Math.hypot(legs[k + 1].wallPoint.x - legs[k].wallPoint.x, legs[k + 1].wallPoint.y - legs[k].wallPoint.y) / effPuf;
        bays.push(b === a + 1 ? { ...(seg.bays[a] ?? { segIndex: seg.segIndex, kind: "braced", lengthFt }) } : { segIndex: seg.segIndex, lengthFt, kind: "braced" });
      }
      return { ...seg, legs, bays, lead: kept[0]?.i === 0 ? seg.lead : undefined, tail: kept.length && kept[kept.length - 1].i === seg.legs.length - 1 ? seg.tail : undefined };
    });
    const heightOf = (segIndex: number) => {
      const strokeSeg = strokeSetOut.segments.find(x => x.segIndex === segIndex);
      const run = strokeSeg ? drawnRuns.find(r => r.id === strokeSeg.runId) : undefined;
      return run?.heightFt ?? (elevation?.wallHeight ?? 0);
    };
    const tunnelLegKeys = new Set(modelTunnelBays.flatMap(t => [`${t.segIndex}-${t.bayIndex}`, `${t.segIndex}-${t.bayIndex + 1}`]));
    const stackFor = (segIndex: number, legIndex: number): LegStack => {
      const heightFt = heightOf(segIndex);
      /*
       * A tunnel leg stands on a canopy frame, so its stack is re-figured
       * from the canopy's head up - the same total height, one 6'-4" fewer -
       * and the canopy goes on the bottom of it.
       */
      const onCanopy = tunnelLegKeys.has(`${segIndex}-${legIndex}`);
      const reach = Math.max(0, heightFt - workerReachHeight);
      const mk = heightFt > 0
        ? (onCanopy ? canopyStack(reach, screwJackMaxExtensionIn) : computeFrameMakeup(reach, screwJackMaxExtensionIn))
        : null;
      // Biggest frames at the bottom, the 5' or 3' on top.
      let frames = mk ? [...mk.pieces].sort((m, n) => n.size - m.size).flatMap(piece => new Array<number>(piece.qty).fill(piece.size)) : [];
      if (!frames.length) frames = new Array<number>(Math.max(1, frameTall)).fill(6.333);
      const want = overriddenFC[`${segIndex}-${originalLeg.get(`${segIndex}-${legIndex}`) ?? legIndex}`];
      if (want && want !== frames.length) frames = want > frames.length ? [...frames, ...new Array<number>(want - frames.length).fill(6.333)] : frames.slice(0, want);
      if (onCanopy) frames = [CANOPY.heightFt, ...frames];
      return { frames, jackIn: mk?.screwJackExtensionIn ?? 0 };
    };
    const walls = [
      /* An open outline has no wall from its last point back to its first: that was a match line. */
      ...(outline.length >= 3 ? outline.map((p, i) => ({ a: p, b: outline[(i + 1) % outline.length], heightFt: elevation?.wallHeight ?? 0 }))
        .filter((_, i) => !(keyShape.open && i === outline.length - 1)) : []),
      ...keyPortions.flatMap(part => part.points.map((p, i) => ({ a: p, b: part.points[(i + 1) % part.points.length], heightFt: elevation?.wallHeight ?? 0 }))
        .filter((_, i) => !(part.open && i === part.points.length - 1))),
      ...drawnRuns.map(r => ({ a: r.a, b: r.b, heightFt: r.heightFt })),
    ];
    return buildScaffoldModel({
      runs, puf: effPuf, frameWidthFt: scaffoldWidthFt, planksPerLift: ppb, stackFor, hatchBays, walls,
      netting: nettingOn ? { addedHeightFt: nettingAddedHeightFt } : null,
      tunnelBays: modelTunnelBays,
      canopy: { widthFt: CANOPY.widthFt, planksPerBay: CANOPY.planksPerBay },
    });
  }, [scaleOk, effPuf, allSegmentLegs, deletedLegKeys, legOffsets, strokeSetOut, drawnRuns, elevation, workerReachHeight, screwJackMaxExtensionIn, frameTall, overriddenFC, outline, keyPortions, scaffoldWidthFt, ppb, hatchBays, nettingOn, nettingAddedHeightFt, tunnelBayKeys]);

  // A leg counts as "broken free" from the parallel track once its stored
  // offset has a perpendicular (off-wall) component beyond the same
  // breakout distance used while dragging. Used to hide the cross-brace
  // connecting it to its neighbours — a strut drawn to a leg that's no
  // longer in line with the run wouldn't make physical sense.
  function isLegBrokenFree(segIndex: number, legIndex: number): boolean {
    const off = legOffsets[`${segIndex}-${legIndex}`];
    if (!off) return false;
    // From the engine's own geometry, for the same reason the renderer does.
    const seg = allSegmentLegs.find(s => s.segIndex === segIndex);
    const a = seg?.a, b = seg?.b;
    if (!a || !b) return false;
    const sdx = b.x - a.x, sdy = b.y - a.y;
    const len = Math.sqrt(sdx * sdx + sdy * sdy);
    if (!len) return false;
    const nx = -sdy / len, ny = sdx / len;
    const perp = off.dx * nx + off.dy * ny;
    return Math.abs(perp) > effPuf * 0.75;
  }

  // Section view — wall outline, scaffold side, hand-placed additions
  const sectionWallOutline = useMemo(() => {
    const outline2 = elevation?.sectionView?.wallOutline;
    return outline2 && outline2.length >= 2 ? (outline2 as PlanPoint[]) : ([] as PlanPoint[]);
  }, [elevation]);
  /** Whether any cut on this job actually has a traced wall behind it. */
  const hasAnySectionTrace =
    sectionWallOutline.length >= 2 ||
    (elevation?.sectionViews ?? []).some(sv => (sv.wallOutline?.length ?? 0) >= 2);

  /*
   * Standing on a tab that has just stopped existing shows nothing at all.
   *
   * Declared here rather than up with the other tab state, because a
   * dependency array is evaluated during render - so an effect naming
   * hasAnySectionTrace above its own declaration throws before the page can
   * draw anything.
   */
  useEffect(() => {
    if (activeMainTab === "section" && !hasAnySectionTrace) setActiveMainTab("overlay");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMainTab, hasAnySectionTrace]);
  const scaffoldSide = elevation?.sectionView?.scaffoldSide ?? "left";
  const draftingAdditions = elevation?.sectionView?.draftingAdditions ?? [];
  const manualFrameCount = useMemo(() => draftingAdditions.filter(d => d.kind === "frame").length, [draftingAdditions]);
  const manualBracketCount = useMemo(() => draftingAdditions.filter(d => d.kind === "bracket").length, [draftingAdditions]);

  // Totals — correct plank formula, plus hand-placed additions from Section View
  // Courtyard quantities — stored separately from the building's own
  // elevations, and rolled into totals only when the include toggle is on.
  const courtyardTotals = useMemo(() => computeCourtyardTotals(elevation), [elevation]);

  // Quick Bid derives everything from gripped elevation areas — no plan
  // geometry exists at that depth, so the tick/perimeter path can't run.
  const isQuickBid = !depthAtLeast(estimateDepth, "full-bid");
  const quickTotals = useMemo(
    () => computeElevationOnlyTotals(elevation, {
      bayLengthFt: bayLengthFt,
      workerReachHeight,
      plankCountPerBay: ppb,
      screwJackMaxExtensionIn,
    }),
    [elevation, bayLengthFt, workerReachHeight, ppb, screwJackMaxExtensionIn],
  );
  const phaseReport = useMemo(
    () => buildPhaseReport(elevation, estimateDepth, quickTotals),
    [elevation, estimateDepth, quickTotals],
  );
  const includeCourtyards = elevation?.includeCourtyards ?? true;
  const courtyardContribution = useMemo(() => {
    if (!includeCourtyards || courtyardTotals.legs <= 0) {
      return { legs: 0, bays: 0, frames: 0, planks: 0, braces: 0, guardrails: 0, couplingPins: 0 };
    }
    const cyBays = Math.max(0, courtyardTotals.legs - courtyardTotals.faceCount);
    const cyFrameTall = courtyardTotals.frameTall || frameTall;
    return {
      legs: courtyardTotals.legs,
      bays: cyBays,
      frames: courtyardTotals.legs * cyFrameTall,
      planks: cyBays * ppb * cyFrameTall,
      // These repeat per lift just as they do on the building — they were
      // previously omitted entirely, so courtyards contributed no bracing
      // or railing to project totals.
      braces: cyBays * cyFrameTall * MATERIAL_RULES.crossBracesPerBayPerLift,
      guardrails: cyBays * (MATERIAL_RULES.guardrailTopPerBay + Math.max(0, cyFrameTall - 1) * MATERIAL_RULES.guardrailIntermediatePerBay),
      couplingPins: courtyardTotals.legs * Math.max(0, cyFrameTall - 1) * MATERIAL_RULES.couplingPinsPerFrame,
    };
  }, [includeCourtyards, courtyardTotals, frameTall, ppb, MATERIAL_RULES]);



  function handleToggleCourtyards(next: boolean) {
    setIncludeCourtyards(next);
    setElevation(cur => cur ? { ...cur, includeCourtyards: next } : cur);
  }

  // Live frame height for the 3D model — average frames-per-leg from the
  // current totals (which include per-tick overrides and deletions), so
  // edit-mode changes visibly change the 3D model, not just the numbers.
  /**
   * Frames in one leg, from the wall height.
   *
   * This used to divide total frames by total legs, which sounds reasonable and
   * is not: the frames come from the quantity engine and the legs are set out
   * by the engine in lib/scaffoldSetOut.ts, so the two counts describe different layouts. On a 21' wall it
   * reported two frames per leg - the answer you get when the division lands on
   * the minimum rather than when anything is actually two frames tall.
   *
   * Wall height is the only thing that decides how many frames stack in a leg,
   * so it is what this reads.
   */
  const liveFrameTall = useMemo(() => {
    const wall = elevation?.wallHeight ?? 0;
    if (wall > 0) {
      const reach = getBackendSettings().scaffold.workerReachHeight ?? 6;
      const jack = screwJackMaxExtensionIn;
      const makeup = computeFrameMakeup(Math.max(0, wall - reach), jack);
      if (makeup.frameTall > 0) return makeup.frameTall;
    }
    return frameTall;
  }, [elevation, frameTall]);

  // Overlay rows
  const rawOverlayRows = useMemo(() => {
    const g = elevation?.overlayGeometry; if (!g) return [];
    return (g.fullOverlayRows || []).filter((r: any) => r.points?.length >= 2).map((r: any, i: number) => ({
      id: r.id ?? i, level: r.level, isKeyFloor: Boolean(r.isKeyFloor),
      closed: Boolean(r.closed), color: r.color || (i === 0 ? "#2563eb" : "#22c55e"),
      fromRoofPlan: Boolean(r.fromRoofPlan),
      points: r.points.filter(isFinitePoint),
    })).filter((r: any) => r.points.length >= 2);
  }, [elevation]);

  useEffect(() => {
    function load() {
      try {
        const raw = getActiveElevation(), p = getActiveProject();

        /*
         * The page gets its project and elevation FIRST.
         *
         * This used to rebuild the quantity engine and the part ledger before
         * handing the page anything - and wrapped the lot in an empty catch.
         * So if the rebuild threw, the page never received the job, sat on its
         * blank defaults showing "no project", and nothing anywhere said why.
         * Takeoff and the store were both fine; this page simply never got told.
         */
        /*
         * Through the tier, not straight off the record.
         *
         * This page draws whatever outline the elevation holds. Taken raw,
         * that meant a Full Bid could be laid out over a traced floor plan
         * belonging to another round - a shape at a different scale and
         * offset, sitting across the runs the strokes actually measured.
         * readTier hands back only the work this round did.
         */
        setElevation(raw ? { ...raw, ...readTier(raw, raw.activeTier ?? getEstimateDepth()) } : raw);
        setTunnelBayKeys(new Set(raw?.tunnelBayKeys ?? []));
        setProjectName(p.projectName || "");

        /*
         * Full Bid's highlighter strokes come in as runs.
         *
         * A stroke has two points on the plan and a gripped height - the same
         * as a run drawn here by hand - so the run engine marches legs along it
         * and the material follows. That is how a few swipes become real frame
         * and plank counts instead of a division sum.
         *
         * Anything drawn here by hand is left alone.
         */
        // Only a tier built on strokes lays runs from them.
        const strokeTier = (TIER_CAPABILITIES[raw.activeTier] ?? TIER_CAPABILITIES["korban-bid"]).overlayFrom === "highlights";
        /* A plan cut across sheets was swiped sheet by sheet. Its strokes are
           brought together on their match lines first, so a wall that ran
           across the cut is laid out as one wall. A job with no match lines
           comes back exactly as it was stored. */
        const kept = raw.scale as { pageUnitsPerFoot?: number; pages?: Record<number, { pageUnitsPerFoot?: number }> } | null;
        const pagePuf = (page: number) => kept?.pages?.[page]?.pageUnitsPerFoot || kept?.pageUnitsPerFoot || 1;
        const allStrokes = strokeTier ? joinedStrokes(raw.highlights ?? [], pagePuf) : [];
        /*
         * A stroke with no height is not a run.
         *
         * This took every stroke as a run and handed the engine whatever
         * height it had, which for an ungripped one is zero - and zero comes
         * back as a single frame. So eight swipes on a forty-seven foot
         * building laid eight runs one frame tall, priced them, and said
         * nothing. A half-measured face looked exactly like a measured one.
         *
         * Only gripped strokes become runs now. The rest are counted and
         * named, so the page can say which faces are still owed a height
         * rather than quietly pricing them at six foot four.
         */
        const strokes = allStrokes.filter(h => h.lf > 0 && h.heightFt > 0);
        setUngripped(allStrokes.filter(h => h.lf > 0 && h.heightFt <= 0));
        if (strokes.length > 0) {
          const strokeIds = new Set(strokes.map(h => h.id));
          setDrawnRuns(prev => [
            ...strokes.map(h => ({
              id: h.id,
              a: { x: h.a.x, y: h.a.y },
              b: { x: h.b.x, y: h.b.y },
              heightFt: h.heightFt,
              sitsInterior: false,
            })),
            ...prev.filter(run => !strokeIds.has(run.id)),
          ]);
        }
        /*
         * A straight exterior wall left between two match lines.
         *
         * On a plan cut across three sheets the middle sheet shows nothing
         * but the walls running through it, each ending on a match line at
         * both ends. Until those match lines are connected such a wall is two
         * points and no more - not an outline the engine can walk, so it got
         * no legs at all. It is a wall like any other: it comes in as a
         * straight run at the level's height, the way a drawn run does.
         */
        if (raw && !strokeTier) {
          const tierNow = { ...raw, ...readTier(raw, raw.activeTier ?? getEstimateDepth()) };
          const rowsNow = tierNow.overlayGeometry?.fullOverlayRows ?? [];
          const keyRow = rowsNow.find(r => r.isKeyFloor && r.portionOf == null) ?? rowsNow.find(r => r.portionOf == null);
          const walls = (keyRow ? rowsNow.filter(r => (r.id === keyRow.id || r.portionOf === keyRow.id) && r.openOutline) : [])
            .map(r => ({ id: `${MATCH_WALL}${r.id}`, pts: ((r.alignedPoints?.length ? r.alignedPoints : r.points) as PlanPoint[]).filter(isFinitePoint) }))
            .filter(w => w.pts.length === 2);
          const wallIds = new Set(walls.map(w => w.id));
          setDrawnRuns(prev => [
            ...walls.map(w => ({ id: w.id, a: { ...w.pts[0] }, b: { ...w.pts[1] }, heightFt: tierNow.wallHeight ?? 0, sitsInterior: false })),
            ...prev.filter(run => !run.id.startsWith(MATCH_WALL) && !wallIds.has(run.id)),
          ]);
        }
        setElevationSource(getActiveElevationSource());
        setProjectSource(getActiveProjectSource());
        try {
          const bs = getBackendSettings();
          setSheetInfo({
            jobNumber: p.proposalNumber || p.projectId || "",
            address: p.projectAddress || "",
            customer: p.customer || "",
            estimator: bs.estimator?.estimatorName || p.estimator || "",
            company: bs.company?.companyName || "",
          });
          setEstimateDepthState(getEstimateDepth());
          setScaffoldWidth(raw.scaffoldInput.scaffoldWidth >= 5 ? "5'" : raw.scaffoldInput.scaffoldWidth >= 3.5 ? "3'-6\"" : "3'");
          setBayLength(`${raw.scaffoldInput.standardBayLength}'`);
        } catch (err) {
          setLoadError(`Settings: ${err instanceof Error ? err.message : String(err)}`);
        }

        /*
         * The load reads. It does not write the ledger.
         *
         * It used to rebuild the ledger here too - and this same function is
         * registered as the window focus handler, so the copy that ran on
         * focus was the one made on the first render, when the runs on the
         * plan were still empty. Focusing the window wrote an empty ledger
         * over a good one; a refresh brought it back, and the next focus wiped
         * it again. That was the material list fading in and out.
         *
         * One writer now: the effect below, which watches the runs and
         * rewrites whenever the layout actually changes.
         */
        setLoadError(null);
      } catch (err) {
        setLoadError(`Load: ${err instanceof Error ? err.message : String(err)}`);
      }
      setMounted(true);
    }
    load();
    window.addEventListener("focus", load); window.addEventListener("pageshow", load);
    return () => { window.removeEventListener("focus", load); window.removeEventListener("pageshow", load); };
  }, []);

  // Load Didact Gothic for the tick-number labels — closest available
  // web font to AutoCAD's RomanS drafting style (thin, monoline, no
  // serifs). This is a self-contained injection since this component
  // doesn't have access to the app's central font setup (layout.tsx) —
  // if that setup is ever touched directly, this can be replaced with a
  // proper next/font/google import there instead.
  useEffect(() => {
    if (document.getElementById("didact-gothic-font")) return;
    const link = document.createElement("link");
    link.id = "didact-gothic-font";
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Didact+Gothic&display=swap";
    document.head.appendChild(link);
  }, []);

  // ── Native pointer events on the Overlay SVG ───────────────────────────
  // React's synthetic events provably never fire on this SVG in the user's
  // environment (verified with on-screen counters: HTML buttons work, but
  // clicks anywhere on the SVG — background or ticks — register zero).
  // So these listeners attach directly to the DOM node and do their own
  // hit-testing.
  //
  // CRITICAL: every value the handlers need is read through a ref, and the
  // dependency array is kept minimal. Previously `legOffsets` (which
  // changes on every single mouse-move) was a dependency — so each move
  // tore down and re-attached the listeners, wiping the local
  // `draggingKey` variable and killing the drag after one tiny nudge.
  // That was the "moves in small increments/notches" bug: not slowness,
  // but the drag being destroyed and restarted constantly.
  const dragStateRef = useRef<{
    draggingKey: string | null;
    panning: boolean;
    lastPos: { x: number; y: number } | null;
  }>({ draggingKey: null, panning: false, lastPos: null });
  /**
   * Pulls a drawn endpoint onto the existing layout.
   *
   * A run drawn to roughly the end of a wall should meet it exactly, because
   * that junction is where the corner rules apply. Snapping to legs and to
   * other drawn ends is what lets two drawn runs turn a corner properly
   * instead of nearly touching.
   */
  /**
   * Straightens a drawn run.
   *
   * A run drawn by hand lands a few pixels off square and reads as a mistake.
   * This lines it up with the nearest wall if there is one close by, and with
   * horizontal or vertical otherwise - whichever the drawn direction is nearer
   * to. Turned off, the run goes exactly where it was drawn, which is what an
   * angled return needs.
   */
  function snapAngleTo(from: PlanPoint, to: PlanPoint): PlanPoint {
    if (!snapAngle) return to;
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return to;

    const candidates: PlanPoint[] = [
      { x: 1, y: 0 }, { x: 0, y: 1 },
    ];
    // Walls the building already has, so a run beside one lines up with it
    // rather than with the page.
    allSegmentLegs.forEach(seg => {
      const wdx = seg.b.x - seg.a.x, wdy = seg.b.y - seg.a.y;
      const wlen = Math.hypot(wdx, wdy);
      if (wlen > 1e-6) candidates.push({ x: wdx / wlen, y: wdy / wlen });
    });

    let best = { x: dx / len, y: dy / len };
    let bestDot = 0;
    candidates.forEach(c => {
      const dot = Math.abs((dx / len) * c.x + (dy / len) * c.y);
      if (dot > bestDot) { bestDot = dot; best = c; }
    });
    // Keep the direction the run was drawn in, not the candidate's.
    const sign = (dx / len) * best.x + (dy / len) * best.y < 0 ? -1 : 1;
    return { x: from.x + best.x * len * sign, y: from.y + best.y * len * sign };
  }

  function snapToLayout(pt: PlanPoint): PlanPoint {
    const radius = Math.max(effPuf * 3, 6);
    let bestPt: PlanPoint | null = null, bestDist = Infinity;
    const consider = (c: PlanPoint) => {
      const dist = Math.hypot(c.x - pt.x, c.y - pt.y);
      if (dist <= radius && dist < bestDist) { bestPt = c; bestDist = dist; }
    };
    allSegmentLegs.forEach(seg => seg.legs.forEach(l => consider(l.wallPoint)));
    drawnRuns.forEach(r => { consider(r.a); consider(r.b); });
    outline.forEach(consider);
    return bestPt ?? pt;
  }

  /**
   * Legs along a drawn run.
   *
   * Same rules as a wall - first leg on the invisible stop, march at bay
   * length, rail across anything eight feet or under. The difference is that
   * a drawn run has no building to take its side from, so the side comes from
   * the direction it was drawn, and says where its scaffold sits.
   */
  type DrawnRunLegs = {
    id: string;
    legs: LegResult[];
    lengthFt: number;
    /** Every bay on the stroke by kind, when the engine laid it; a lone stroke's bays are all braced. */
    bays?: BaySpan[];
    /** Laid by the engine as part of a chain: drawn and counted with the engine's walls, not here. */
    fromEngine?: boolean;
  };
  const drawnRunLegs = useMemo<DrawnRunLegs[]>(() => {
    if (!scaleOk || effPuf <= 0 || bayLengthFt <= 0) return [];
    const wallGap = 1 * effPuf;
    const tickLen = scaffoldWidthFt * effPuf;
    const stopPx = (scaffoldWidthFt + 1) * effPuf;

    /* Strokes the engine chained: their legs and bays, gathered back per stroke. */
    const chained: DrawnRunLegs[] = drawnRuns
      .filter(run => !strokeSetOut.singles.some(s => s.id === run.id))
      .map(run => {
        const segs = strokeSetOut.segments.filter(s => s.runId === run.id);
        return {
          id: run.id,
          legs: segs.flatMap(s => s.legs),
          lengthFt: Math.hypot(run.b.x - run.a.x, run.b.y - run.a.y) / effPuf,
          bays: segs.flatMap(s => [
            ...(s.lead ? [s.lead] : []),
            ...s.bays,
            ...(s.tail ? [{ segIndex: s.segIndex, lengthFt: s.tail.lengthFt, kind: s.tail.kind }] : []),
          ]),
          fromEngine: true,
        };
      });

    /* Strokes that meet nothing stand alone, laid out as one straight run. */
    const alone = strokeSetOut.singles.map(single => {
      const run = drawnRuns.find(r => r.id === single.id)!;
      const dx = run.b.x - run.a.x, dy = run.b.y - run.a.y;
      const len = Math.hypot(dx, dy);
      if (len <= 0) return { id: run.id, legs: [] as LegResult[], lengthFt: 0 };
      const along = { x: dx / len, y: dy / len };
      /*
       * Which side the legs stand on.
       *
       * Strokes round a building have a middle between them, and scaffold goes
       * on the outside of a building - so the side facing away from that middle
       * is the right one. A single stroke has no middle to speak of, so it
       * falls back to the right of travel. Either way the flip control wins,
       * because only the estimator can see the plan.
       */
      const ends = drawnRuns.flatMap(other => [other.a, other.b]);
      const hub = ends.length >= 4
        ? { x: ends.reduce((t, p) => t + p.x, 0) / ends.length,
            y: ends.reduce((t, p) => t + p.y, 0) / ends.length }
        : null;
      const mid = { x: (run.a.x + run.b.x) / 2, y: (run.a.y + run.b.y) / 2 };
      const right = { x: -along.y, y: along.x };
      const outward = hub
        ? ((mid.x - hub.x) * right.x + (mid.y - hub.y) * right.y) >= 0 ? 1 : -1
        : 1;
      const side = (run.sitsInterior ? -1 : 1) * outward;
      const normal = { x: right.x * side, y: right.y * side };

      /*
       * Runs that meet are one scaffold turning a corner.
       *
       * Two ends within a rail bay of each other - 8' - are the same scaffold:
       * that gap already closes with plank and rail and no leg, so the run
       * arriving floats its leg past the corner and marches from there, exactly
       * as a traced wall does. Further apart than that and there is no rail to
       * be had, so each run stands alone and earns an end leg.
       */
      const railPx = 8 * effPuf;
      const meets = (here: PlanPoint) => drawnRuns.some(other =>
        other.id !== run.id &&
        (Math.hypot(other.a.x - here.x, other.a.y - here.y) <= railPx ||
         Math.hypot(other.b.x - here.x, other.b.y - here.y) <= railPx));
      const startJoined = meets(run.a);
      const endJoined = meets(run.b);

      const positions: number[] = [];
      // Joined at the start: the leg floats past the corner. Free: it stands
      // at the end of the stroke.
      let cursor = startJoined ? -stopPx : 0;
      const last = endJoined ? len - stopPx : len;
      let guard = 0;
      while (cursor <= last + 0.01 && guard++ < 400) {
        positions.push(cursor);
        const remainingFt = (last - cursor) / effPuf;
        if (remainingFt <= 8 + 0.05) break;
        const bay = largestBayWithin(Math.min(remainingFt, bayLengthFt));
        cursor += (bay ?? bayLengthFt) * effPuf;
      }
      // A free end has nothing to rail to, so it closes with a leg of its own.
      if (!endJoined && (positions.length === 0 || len - positions[positions.length - 1] > 0.01)) {
        positions.push(len);
      }
      if (positions.length === 0) positions.push(len / 2);

      const legs: LegResult[] = positions.map((d, idx) => {
        const base = { x: run.a.x + along.x * d, y: run.a.y + along.y * d };
        return {
          wallPoint: { x: base.x + normal.x * wallGap, y: base.y + normal.y * wallGap },
          tickTip: { x: base.x + normal.x * (wallGap + tickLen), y: base.y + normal.y * (wallGap + tickLen) },
          labelPoint: { x: base.x + normal.x * (wallGap + tickLen + effPuf), y: base.y + normal.y * (wallGap + tickLen + effPuf) },
          isTurnaroundMirror: false,
          isStartLeg: idx === 0,
          isEndLeg: idx === positions.length - 1,
        };
      });
      return { id: run.id, legs, lengthFt: len / effPuf };
    });
    return [...chained, ...alone];
  }, [drawnRuns, strokeSetOut, scaleOk, effPuf, bayLengthFt, scaffoldWidthFt]);

  /**
   * Legs on the walls that only exist above or below the key level.
   *
   * Laid out by exactly the rules a key-level wall gets - a leg past the corner
   * it starts from, marching at bay length, railing across whatever is left.
   * The only difference is which line they sit on.
   */
  const levelRunLegs = useMemo(() => {
    if (!scaleOk || effPuf <= 0 || deviatingWalls.length === 0) return [];
    const wallGap = 1 * effPuf;
    const tickLen = scaffoldWidthFt * effPuf;
    const floatPx = (scaffoldWidthFt + 1) * effPuf;
    const bayPx = bayLengthFt * effPuf;

    return deviatingWalls.map((wall, index) => {
      const dx = wall.b.x - wall.a.x, dy = wall.b.y - wall.a.y;
      const len = Math.hypot(dx, dy);
      const along = { x: dx / len, y: dy / len };
      /*
       * Outward from this level's own shape, not the key one.
       *
       * An upper floor that overhangs sits outside the key line; a lower one
       * sits inside it. Asking the key outline which way is out therefore gets
       * the answer backwards on one of them, and the ticks point into the
       * building instead of away from the wall they serve.
       */
      // A level's own wall has no index on the key outline; it is worked from outside.
      const normal = computeOutwardNormal(wall.a, wall.b, wall.levelPoints, "exterior");

      const positions: number[] = [-floatPx];
      let cursor = -floatPx;
      let guard = 0;
      while (cursor + bayPx <= len + 0.01 && guard++ < 400) {
        cursor += bayPx;
        positions.push(cursor);
      }
      const leftoverFt = (len - cursor) / effPuf;
      if (leftoverFt > 7 + 0.05) {
        const closing = largestBayWithin(leftoverFt);
        if (closing !== null) { cursor += closing * effPuf; positions.push(cursor); }
      }

      const legs: LegResult[] = positions.map((d, i) => {
        const base = { x: wall.a.x + along.x * d, y: wall.a.y + along.y * d };
        return {
          wallPoint: { x: base.x + normal.x * wallGap, y: base.y + normal.y * wallGap },
          tickTip: { x: base.x + normal.x * (wallGap + tickLen), y: base.y + normal.y * (wallGap + tickLen) },
          labelPoint: { x: base.x + normal.x * (wallGap + tickLen + effPuf), y: base.y + normal.y * (wallGap + tickLen + effPuf) },
          isTurnaroundMirror: false,
          isStartLeg: i === 0,
          isEndLeg: i === positions.length - 1,
        };
      });

      return { key: `lvl-${wall.levelId}-${index}`, wall, legs, lengthFt: len / effPuf };
    });
  }, [deviatingWalls, scaleOk, effPuf, scaffoldWidthFt, bayLengthFt, outline, interiorWalls]);

  /*
   * Project totals, worked out after every kind of run exists.
   *
   * These used to be computed above the drawn and level runs, which made
   * counting them in impossible - the compiler said so plainly.
   */
  const totals = useMemo(() => {
    // Quick Bid has no traced perimeter, so quantities come from gripped
    // elevation areas instead of ticks. Courtyards are already folded in
    // by computeElevationOnlyTotals, so no separate contribution here.
    if (isQuickBid) {
      return {
        legs: quickTotals.legCount,
        bays: quickTotals.bayCount,
        frames: quickTotals.frameCount + manualFrameCount,
        brackets: manualBracketCount,
        planks: quickTotals.plankCount,
        braces: quickTotals.crossBraceCount,
        guardrails: quickTotals.guardrailCount,
        couplingPins: quickTotals.couplingPinCount,
        buildingLegs: quickTotals.legCount,
        buildingFrames: quickTotals.frameCount + manualFrameCount,
      };
    }
    // Per-bay accumulation from the real per-leg lift counts. Braces,
    // planks, guardrails and pins all repeat at every lift — counting
    // them once at ground level understated each by roughly the lift
    // count. A bay is governed by its SHORTER leg: nothing can attach to
    // a frame that isn't there.
    let legs = 0, bays = 0, totalFrames = 0;
    let braceCount = 0, plankCount = 0, railCount = 0, pinCount = 0, bracketCount = 0;
    /*
     * One bay's worth of material, by what kind of bay it is.
     *
     *   braced  - cross braces, top and intermediate rails, planks
     *   bastard - no brace is made to fit it: rails instead, two to a level, planks
     *   rail    - a planked gap. No frame, no leg, no brace. Plank at deck
     *             width and two rails to a level. Still a bay the foreman
     *             builds and still material off the truck, so it is counted
     *             as one - it just does not buy steel to stand on.
     */
    const countBay = (kind: BaySpan["kind"], bayLifts: number) => {
      bays += 1;
      plankCount += bayLifts * ppb;
      if (kind === "braced") {
        braceCount += bayLifts * MATERIAL_RULES.crossBracesPerBayPerLift;
        railCount += MATERIAL_RULES.guardrailTopPerBay + Math.max(0, bayLifts - 1) * MATERIAL_RULES.guardrailIntermediatePerBay;
      } else {
        railCount += bayLifts * 2;
      }
    };
    for (const seg of allSegmentLegs) {
      // Every leg the engine lists is a frame - a turnaround mirror included.
      const sl = seg.legs;
      const active = sl
        .map((_, i) => i)
        .filter(i => !deletedLegKeys.has(`${seg.segIndex}-${i}`));
      const lifts = active.map(i => overriddenFC[`${seg.segIndex}-${i}`] ?? getFrameTallForLeg(seg.segIndex, i));
      legs += lifts.length;
      for (const n of lifts) {
        totalFrames += n;
        pinCount += Math.max(0, n - 1) * MATERIAL_RULES.couplingPinsPerFrame;
      }
      // A bay is governed by its shorter leg: nothing can attach to a frame that isn't there.
      for (let i = 0; i < lifts.length - 1; i++) {
        const bayLifts = Math.min(lifts[i], lifts[i + 1]);
        const adjacent = active[i + 1] === active[i] + 1;
        countBay(adjacent ? (seg.bays[active[i]]?.kind ?? "braced") : "braced", bayLifts);
      }
      // The bay out of a corner leg the arriving run landed on.
      if (seg.lead && lifts.length) countBay(seg.lead.kind, lifts[0]);
      // And the tail at the end of the run: a planked gap round the corner, or
      // the bay into a followed inset's first leg.
      if (seg.tail) countBay(seg.tail.kind, lifts.length ? lifts[lifts.length - 1] : frameTall);
      // Brackets hooked off the legs in front of a followed inset, one per leg per jump.
      if (seg.brackets) bracketCount += lifts.reduce((s, n) => s + n, 0);
    }
    /*
     * Runs that are not the traced perimeter count too.
     *
     * Highlighter strokes, hand-drawn runs and the runs a deviating level
     * earns all carry legs and material - and this only ever walked the traced
     * outline, so a Full Bid with no trace at all came out as zeros on every
     * tile while the drawing showed a scaffold.
     */
    const reachFt = getBackendSettings().scaffold.workerReachHeight ?? 6;
    const jackIn = screwJackMaxExtensionIn;
    for (const run of drawnRunLegs) {
      if (run.fromEngine) continue;   // counted above, with the engine's walls
      const source = drawnRuns.find(r => r.id === run.id);
      const tall = Math.max(1, computeFrameMakeup(Math.max(0, (source?.heightFt ?? 0) - reachFt), jackIn).frameTall);
      const n = run.legs.length;
      legs += n;
      totalFrames += n * tall;
      pinCount += n * Math.max(0, tall - 1) * MATERIAL_RULES.couplingPinsPerFrame;
      const runBays = Math.max(0, n - 1);
      bays += runBays;
      braceCount += runBays * tall * MATERIAL_RULES.crossBracesPerBayPerLift;
      plankCount += runBays * tall * ppb;
      railCount += runBays * (MATERIAL_RULES.guardrailTopPerBay + Math.max(0, tall - 1) * MATERIAL_RULES.guardrailIntermediatePerBay);
    }
    for (const run of levelRunLegs) {
      const n = run.legs.length;
      legs += n;
      totalFrames += n * frameTall;
      const runBays = Math.max(0, n - 1);
      bays += runBays;
      braceCount += runBays * frameTall * MATERIAL_RULES.crossBracesPerBayPerLift;
      plankCount += runBays * frameTall * ppb;
      railCount += runBays * (MATERIAL_RULES.guardrailTopPerBay + Math.max(0, frameTall - 1) * MATERIAL_RULES.guardrailIntermediatePerBay);
    }

    /*
     * End rails: across a top-lift frame where the deck stops and a step
     * beyond lands on nothing - the end of a run, the outer end of a corner
     * turned on a turnaround frame. Two per end, from the model, which is
     * the one thing that knows where every deck is.
     */
    const endRails = scaffoldModel?.counts.endRails ?? 0;
    return {
      legs: legs + courtyardContribution.legs,
      bays: bays + courtyardContribution.bays,
      frames: totalFrames + manualFrameCount + courtyardContribution.frames,
      brackets: bracketCount + manualBracketCount,
      planks: plankCount + courtyardContribution.planks,
      braces: braceCount + courtyardContribution.braces,
      guardrails: railCount + endRails + courtyardContribution.guardrails,
      endRails,
      couplingPins: pinCount + courtyardContribution.couplingPins,
      // Building-only figures, kept so the UI can show what a courtyard adds
      buildingLegs: legs,
      buildingFrames: totalFrames + manualFrameCount,
      // Ladder access: a steel hatch deck at every lift of every hatch bay.
      hatchBays: hatchBays.length,
      hatchBoards: hatchBoardCount,
    };
  }, [isQuickBid, quickTotals, allSegmentLegs, drawnRunLegs, drawnRuns, levelRunLegs, frameTall, ppb, deletedLegKeys, overriddenFC, elevation, manualFrameCount, manualBracketCount, courtyardContribution, MATERIAL_RULES, hatchBays, hatchBoardCount, scaffoldModel]);

  /*
   * The ledger has to follow the level runs, not just the configuration.
   * Changing a width rewrites it already; tracing another floor has to as well,
   * or the load list quietly describes a building with one fewer run on it.
   */
  /*
   * The figures in the title block.
   *
   * The same counts the tiles and the load list read, so a sheet handed to a
   * foreman cannot disagree with the sheet handed to the yard.
   */
  const sheetFigures = [
    { label: "Coverage", value: `${Math.round(elevation?.linearFeet ?? 0).toLocaleString()} LF` },
    { label: "Wall height", value: (elevation?.wallHeight ?? 0) > 0 ? `${(elevation?.wallHeight ?? 0).toFixed(1)}'` : "\u2014" },
    { label: "Frames", value: totals.frames.toLocaleString() },
    { label: "Planks", value: totals.planks.toLocaleString() },
    { label: "Bays", value: totals.bays.toLocaleString() },
    { label: "Legs", value: totals.legs.toLocaleString() },
  ];

  /*
   * What the ledger watches.
   *
   * The drawn runs were missing from this, and on a Full Bid every leg is a
   * drawn run - so the signature never changed, the ledger was written once on
   * mount before the strokes had even become runs, and never again. The panel
   * here looked right only because changing the width forced a rewrite; the
   * load list read what storage held, which was the ledger from before the
   * scaffold existed.
   */
  const ledgerSignature = [
    levelRunLegs.map(r => `${r.key}:${r.legs.length}`).join("|"),
    drawnRunLegs.map(r => `${r.id}:${r.legs.length}`).join("|"),
    drawnRuns.map(r => `${r.id}:${r.heightFt}`).join("|"),
    allSegmentLegs.reduce((sum, seg) => sum + seg.legs.length, 0),
    scaffoldWidthFt, bayLengthFt, elevation?.wallHeight ?? 0, interiorWalls.join(","),
  ].join("~");

  useEffect(() => {
    if (!mounted || !elevation) return;
    const next = writeTunnelLedger(writeFreestandingLedger(writeScaffoldLedger(elevation)));
    /*
     * Compared by content, not by how many lines came out.
     *
     * The earlier version only rewrote when the number of lines changed, which
     * is almost never - a stale ledger has the same shape as a fresh one, just
     * with the wrong parts in it. That is how a load list came to show FO6L and
     * WP8 while the configuration read a three-foot frame on ten-foot bays: the
     * parts were correct for a setting nobody had used in days.
     */
    const before = JSON.stringify((elevation.partLedger ?? []).map(r => [r.partNo, r.qty, r.source]).sort());
    const after = JSON.stringify((next.partLedger ?? []).map(r => [r.partNo, r.qty, r.source]).sort());
    /*
     * Never replace a real load list with nothing.
     *
     * A render where the runs have not arrived yet computes an empty ledger,
     * and saving that wipes a good one. Clearing a job is done deliberately by
     * the reset, not by a half-built render.
     */
    const wouldEmpty = (next.partLedger ?? []).length === 0 && (elevation.partLedger ?? []).length > 0;
    /*
     * The quantities are saved too, not only the parts.
     *
     * This compared the ledger alone, and the ledger can come out identical
     * while the counts behind it have moved - so the job's quantities never
     * reached storage, and every page that reads them later, Review most
     * of all, showed nothing.
     */
    const engineMoved = JSON.stringify(next.quantityEngine) !== JSON.stringify(elevation.quantityEngine);
    if ((before !== after || engineMoved) && !wouldEmpty) { setElevation(next); saveActiveElevation(next); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledgerSignature, mounted]);

  /**
   * Keeps a section drawing after it has been corrected.
   *
   * Only the estimator's pieces are stored. Korban's are laid out again from
   * the profile every time, so a change to the configuration is reflected
   * rather than frozen into a drawing made under the old one.
   */
  /** Which side of the wall a section's scaffold stands on - saved with it. */
  function handleSectionSide(sectionId: string, side: "left" | "right") {
    if (!elevation) return;
    const next = {
      ...elevation,
      sectionViews: (elevation.sectionViews ?? []).map(sv =>
        sv.id === sectionId ? { ...sv, scaffoldSide: side } : sv,
      ),
    };
    setElevation(next);
    saveActiveElevation(next);
  }

  /**
   * What the scaffold is for, on a Full or Korban Bid.
   *
   * The Quick Bid has always asked. A Full or Korban Bid never did, so a job
   * measured by tracing a plan reached the proposal with no trade attached and
   * the sheet said whatever the proposal tab's own dropdown happened to be set
   * to - a second record of something only the takeoff knows.
   *
   * Written to the elevation, which is the one record. The Quick Bid form, this
   * panel and the proposal all read and write the same field.
   */
  function toggleFinish(finish: string) {
    if (!elevation) return;
    const current = elevation.finishes ?? [];
    const next = {
      ...elevation,
      finishes: current.includes(finish)
        ? current.filter((name) => name !== finish)
        : [...current, finish],
    };
    setElevation(next);
    saveActiveElevation(next);
  }

  function handleSaveSection(sectionId: string, drawn: SectionDraftingItem[]) {
    if (!elevation) return;
    const mine = drawn.filter(i => i.source === "user");
    const next = {
      ...elevation,
      sectionViews: (elevation.sectionViews ?? []).map(sv =>
        sv.id === sectionId ? { ...sv, draftingAdditions: mine } : sv,
      ),
    };
    setElevation(next);
    saveActiveElevation(next);
  }

  const liveRef = useRef({ editMode, allSegmentLegs, deletedLegKeys, legOffsets, effPuf, scaffoldWidthFt, outline,
                           measureMode, measureFrom, addRunMode, runStart, tunnelMode });
  liveRef.current = { editMode, allSegmentLegs, deletedLegKeys, legOffsets, effPuf, scaffoldWidthFt, outline,
                      measureMode, measureFrom, addRunMode, runStart, tunnelMode };
  /*
   * The plan's pointer handlers are hung once and read live state through
   * the ref above; a function closed over this render would toggle against
   * the elevation as it was when the plan first drew.
   */
  const toggleTunnelBayRef = useRef(toggleTunnelBay);
  toggleTunnelBayRef.current = toggleTunnelBay;

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || activeMainTab !== "overlay") return;

    function toViewBox(e: PointerEvent) {
      const r = svg!.getBoundingClientRect();
      const vb = svg!.viewBox.baseVal;
      const scale = Math.min(r.width / vb.width, r.height / vb.height);
      const offX = (r.width - vb.width * scale) / 2;
      const offY = (r.height - vb.height * scale) / 2;
      return {
        x: vb.x + (e.clientX - r.left - offX) / scale,
        y: vb.y + (e.clientY - r.top - offY) / scale,
      };
    }

    function findNearestLeg(pt: { x: number; y: number }): string | null {
      const { allSegmentLegs: segs, deletedLegKeys: dels, legOffsets: offs, effPuf: puf, scaffoldWidthFt: wft } = liveRef.current;
      const hitRadius = Math.max(wft * puf * 0.9, puf * 2);
      let best: string | null = null;
      let bestDist = hitRadius;
      for (const seg of segs) {
        const sl = seg.legs;
        sl.forEach((leg, i) => {
          const k = `${seg.segIndex}-${i}`;
          if (dels.has(k)) return;
          const off = offs[k] ?? { dx: 0, dy: 0 };
          const mx = (leg.wallPoint.x + leg.tickTip.x) / 2 + off.dx;
          const my = (leg.wallPoint.y + leg.tickTip.y) / 2 + off.dy;
          const d = Math.sqrt((pt.x - mx) ** 2 + (pt.y - my) ** 2);
          if (d < bestDist) { bestDist = d; best = k; }
        });
      }
      return best;
    }

    /** The bay nearest a click: by the middle of the two legs it runs between. */
    function findNearestBay(pt: { x: number; y: number }): string | null {
      const { allSegmentLegs: segs, deletedLegKeys: dels, legOffsets: offs, effPuf: puf } = liveRef.current;
      let best: string | null = null;
      let bestDist = puf * 8;
      for (const seg of segs) {
        for (let i = 0; i + 1 < seg.legs.length; i++) {
          if (dels.has(`${seg.segIndex}-${i}`) || dels.has(`${seg.segIndex}-${i + 1}`)) continue;
          const a = seg.legs[i], b = seg.legs[i + 1];
          const oa = offs[`${seg.segIndex}-${i}`] ?? { dx: 0, dy: 0 };
          const ob = offs[`${seg.segIndex}-${i + 1}`] ?? { dx: 0, dy: 0 };
          const mx = (a.wallPoint.x + a.tickTip.x + oa.dx * 2 + b.wallPoint.x + b.tickTip.x + ob.dx * 2) / 4;
          const my = (a.wallPoint.y + a.tickTip.y + oa.dy * 2 + b.wallPoint.y + b.tickTip.y + ob.dy * 2) / 4;
          const d = Math.hypot(pt.x - mx, pt.y - my);
          if (d < bestDist) { bestDist = d; best = `${seg.segIndex}-${i}`; }
        }
      }
      return best;
    }

    function onPointerDown(e: PointerEvent) {
      const pt = toViewBox(e);
      dragStateRef.current.lastPos = { x: pt.x, y: pt.y };

      // Putting a bay under the tunnel takes the click before panning does.
      if (liveRef.current.tunnelMode) {
        const bay = findNearestBay(pt);
        if (bay) { toggleTunnelBayRef.current(bay); return; }
      }

      // Measuring and drawing take the click before anything that pans or
      // moves a leg, so neither can be triggered by accident mid-task.
      if (liveRef.current.measureMode) {
        const from = liveRef.current.measureFrom;
        if (!from) { setMeasureFrom({ x: pt.x, y: pt.y }); setMeasureTo(null); return; }
        const puf = liveRef.current.effPuf;
        const ft = puf > 0 ? Math.hypot(pt.x - from.x, pt.y - from.y) / puf : 0;
        setMeasurements(prev => [...prev, { a: from, b: { x: pt.x, y: pt.y }, ft: parseFloat(ft.toFixed(2)) }]);
        setMeasureFrom(null); setMeasureTo(null);
        return;
      }

      if (liveRef.current.addRunMode) {
        const start = liveRef.current.runStart;
        if (!start) { setRunStart(snapToLayout({ x: pt.x, y: pt.y })); setRunEnd(null); return; }
        // Line it up first, then let it grab anything it lands near.
        const snapped = snapToLayout(snapAngleTo(start, { x: pt.x, y: pt.y }));
        // Two clicks in the same place is a misclick, not a run. Anything
        // under a bay cannot carry a leg either, so it is not one.
        const lengthFt = Math.hypot(snapped.x - start.x, snapped.y - start.y) / Math.max(liveRef.current.effPuf, 0.0001);
        if (lengthFt < 4) { setRunStart(null); setRunEnd(null); return; }
        setPendingRun({ a: start, b: snapped });
        setRunStart(null); setRunEnd(null);
        return;
      }

      if (liveRef.current.editMode) {
        const hit = findNearestLeg(pt);
        if (hit) {
          setSelectedLegKey(hit);
          dragStateRef.current.draggingKey = hit;
          setDraggedLegKey(hit);
          e.preventDefault();
          // Capture the pointer so the drag keeps tracking even if the
          // cursor briefly leaves the SVG bounds mid-drag.
          try { svg!.setPointerCapture(e.pointerId); } catch {}
        } else {
          setSelectedLegKey(null);
        }
      } else {
        dragStateRef.current.panning = true;
        setIsPanning(true);
      }
    }

    function onPointerMove(e: PointerEvent) {
      const st = dragStateRef.current;

      /*
       * A line you cannot see while you draw it is a line you draw twice.
       * This handler used to return here unless a leg was being dragged or the
       * plan was being panned, so a half-drawn run and a half-made measurement
       * both stayed invisible until the second click landed.
       */
      if (liveRef.current.addRunMode && liveRef.current.runStart) {
        const pt = toViewBox(e);
        setRunEnd(snapAngleTo(liveRef.current.runStart, { x: pt.x, y: pt.y }));
        return;
      }
      if (liveRef.current.measureMode && liveRef.current.measureFrom) {
        const pt = toViewBox(e);
        setMeasureTo({ x: pt.x, y: pt.y });
        return;
      }

      if (!st.draggingKey && !st.panning) return;
      // Track absolute position in viewBox space (continuous, full
      // precision) rather than the browser's movementX/movementY, which
      // report in whole rounded screen pixels and quantize badly at zoom.
      const pt = toViewBox(e);
      if (!st.lastPos) { st.lastPos = { x: pt.x, y: pt.y }; return; }
      const deltaX = pt.x - st.lastPos.x;
      const deltaY = pt.y - st.lastPos.y;
      st.lastPos = { x: pt.x, y: pt.y };
      if (st.draggingKey) {
        const k = st.draggingKey;
        setLegOffsets(p => {
          const rawDx = (p[k]?.dx ?? 0) + deltaX;
          const rawDy = (p[k]?.dy ?? 0) + deltaY;
          // Parallel lock: decompose the offset into "along the wall run"
          // and "perpendicular to it". Movement along the wall stays fully
          // free; the perpendicular component is held at zero (keeping the
          // tick in line with its neighbours) until the user deliberately
          // pulls beyond the breakout distance, at which point it moves
          // freely in any direction.
          const { outline: ol, effPuf: puf } = liveRef.current;
          const si = Number(k.split("-")[0]);
          const a = ol[si], b = ol[(si + 1) % ol.length];
          if (!a || !b) return { ...p, [k]: { dx: rawDx, dy: rawDy } };
          const sdx = b.x - a.x, sdy = b.y - a.y;
          const len = Math.sqrt(sdx * sdx + sdy * sdy);
          if (!len) return { ...p, [k]: { dx: rawDx, dy: rawDy } };
          const ax = sdx / len, ay = sdy / len;   // along the wall
          const nx = -ay, ny = ax;                 // perpendicular to it
          const along = rawDx * ax + rawDy * ay;
          const perp = rawDx * nx + rawDy * ny;
          const breakout = puf * 0.75;              // ~9" before it frees — quicker release
          const usedPerp = Math.abs(perp) > breakout ? perp : 0;
          return { ...p, [k]: { dx: ax * along + nx * usedPerp, dy: ay * along + ny * usedPerp } };
        });
      } else if (st.panning) {
        setViewerPan(p => ({ dx: p.dx - deltaX, dy: p.dy - deltaY }));
      }
    }

    function onPointerUp(e: PointerEvent) {
      const st = dragStateRef.current;
      if (st.draggingKey) { try { svg!.releasePointerCapture(e.pointerId); } catch {} }
      st.draggingKey = null;
      st.panning = false;
      st.lastPos = null;
      setDraggedLegKey(null);
      setIsPanning(false);
    }

    svg.addEventListener("pointerdown", onPointerDown);
    svg.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      svg.removeEventListener("pointerdown", onPointerDown);
      svg.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [activeMainTab, mounted]);

  // Live dimension readout while dragging a tick — measures from the
  // dragged leg to its immediate neighbours in the same wall run, in feet,
  // updating in real time as it moves.
  const dragDimensions = useMemo(() => {
    if (!draggedLegKey || effPuf <= 0) return null;
    const [si, li] = draggedLegKey.split("-").map(Number);
    const seg = allSegmentLegs.find(s => s.segIndex === si);
    if (!seg) return null;
    const sl = seg.legs;
    const posOf = (idx: number) => {
      const leg = sl[idx];
      if (!leg) return null;
      const k = `${si}-${idx}`;
      if (deletedLegKeys.has(k)) return null;
      const off = legOffsets[k] ?? { dx: 0, dy: 0 };
      return { x: (leg.wallPoint.x + leg.tickTip.x) / 2 + off.dx, y: (leg.wallPoint.y + leg.tickTip.y) / 2 + off.dy };
    };
    const self = posOf(li);
    if (!self) return null;
    const out: { a: PlanPoint; b: PlanPoint; feet: number }[] = [];
    for (const nIdx of [li - 1, li + 1]) {
      const nb = posOf(nIdx);
      if (!nb) continue;
      const dist = Math.sqrt((nb.x - self.x) ** 2 + (nb.y - self.y) ** 2) / effPuf;
      out.push({ a: self, b: nb, feet: dist });
    }
    return out.length ? out : null;
  }, [draggedLegKey, allSegmentLegs, legOffsets, deletedLegKeys, effPuf]);

  function saveConfig(updates: Partial<ScaffoldInput>) {
    const cur = elevation ?? getActiveElevation();
    const si = { ...cur.scaffoldInput, ...updates };
    const qe = calculateQuantityEngine({ linearFeet: cur.linearFeet, wallHeight: cur.wallHeight, ...si, workerReachHeight });
    const withEngine = { ...cur, scaffoldInput: si, quantityEngine: qe };
    // Set Scaffold is where width, bay length and frame configuration are
    // decided, so it is the only page that can say which parts those are.
    // Writing them here is what stops the load list guessing downstream.
    const next = writeTunnelLedger(writeFreestandingLedger(writeScaffoldLedger(withEngine)));
    setElevation(next); saveActiveElevation(next);
  }

  /**
   * The rear runs of a freestanding scaffold, as parts.
   *
   * A freestanding job is two structures: the one being worked off, and the
   * buttress holding it up. The second was being worked out in full on the
   * Quick Bid panel - frames, braces, jacks, tubes, clamps - and written down
   * nowhere, so it reached the yard as though the scaffold were tied to a
   * building. A crew would arrive to build a run with nothing to tie it to.
   *
   * Its own source, so it sits beside the scaffold rather than inside it: the
   * material list can show it apart, and switching a job back to tie-in clears
   * it without disturbing anything else. Parts come resolved from wherever the
   * plan was worked out - this page knows nothing about the base rule, and
   * should not have to.
   */
  function writeFreestandingLedger(el: ProjectElevation): ProjectElevation {
    return writeLedgerEntries(el, "freestanding", el.freestanding?.parts ?? []);
  }

  /**
   * Canopy frames, where a tunnel runs under the scaffold.
   *
   * Its own source for the same reason the free stand has one: it is a
   * decision that can be taken back, and a tunnel switched off should take
   * its frames with it without disturbing a single other line.
   */
  function writeTunnelLedger(el: ProjectElevation): ProjectElevation {
    return writeLedgerEntries(el, "tunnel", el.tunnel?.parts ?? []);
  }

  /**
   * Turns this elevation's configuration into part numbers.
   *
   * The quantity engine counts categories. A yard pulls parts. Only this page
   * knows the run is 3' wide on 10' bays, which makes the frames FO6L3, the
   * braces B102 and the planks WP10 - so only this page can write it down.
   *
   * Frame configuration is honoured piece by piece: a leg made of one 6'-4"
   * and one 5' frame writes both part numbers, not two of the tall one.
   */
  function writeScaffoldLedger(el: ProjectElevation): ProjectElevation {
    const si = el.scaffoldInput;
    const qe = el.quantityEngine;
    /*
     * Nothing laid out means nothing to load.
     *
     * This used to ask the stored engine alone, and on a Full Bid the legs are
     * on the runs - so a job with a drawing full of scaffold returned an empty
     * ledger and the material list had nothing to show.
     */
    if ((!qe || qe.legCount <= 0) && totals.legs <= 0) return writeLedgerEntries(el, "scaffold", []);

    /*
     * One bay length, read once, used everywhere below.
     *
     * A load list came back with B82 - an eight-foot bay on a three-foot frame -
     * while the panel read ten-foot bays and 3'-6" frames. Both numbers wrong at
     * once, which a single stale value cannot explain. Reading it once here, and
     * recording what was used on every line, means the next load list says which
     * number it was built from rather than leaving it to be guessed at.
     */
    const bayLengthUsed = si.standardBayLength > 0 ? si.standardBayLength : 10;
    const widthUsed = si.scaffoldWidth > 0 ? si.scaffoldWidth : 3;
    const configNote = `${bayLengthUsed}' bay, ${widthUsed}' wide`;
    const parts = partsForConfiguration(widthUsed, bayLengthUsed);
    /*
     * Legs as drawn, not as the quantity engine estimated them.
     *
     * The engine works from linear feet and a bay length; the plan works from
     * the actual walls, corners and levels. They do not agree, and the plan is
     * the one that is right - which is why the panel read 46 legs while the
     * load list read 34, missing every leg on the deviating level.
     */
    const drawnLegCount = tracedSegmentLegs.reduce((sum, seg) => sum + seg.legs.length, 0);
    /*
     * The legs on the traced perimeter.
     *
     * With nothing traced this fell back to the stored engine's leg count -
     * which on a Full Bid is the job's own total, already carried by the
     * highlighted runs. The ledger was billing a perimeter that does not exist
     * on top of the runs that do, so the load list and the project tiles
     * described two different scaffolds.
     */
    const hasOtherRuns = drawnRunLegs.length > 0 || levelRunLegs.length > 0;
    const legs = drawnLegCount > 0 ? drawnLegCount : hasOtherRuns ? 0 : qe.legCount;
    /*
     * Bays, declared here with legs - before anything counts from them.
     *
     * This used to sit further down, below the plank count that uses it.
     * JavaScript refuses to read a const before its line, so every ledger
     * rebuild threw "Cannot access 'bayCount' before initialization" - and
     * the load wrapped it in an empty catch, so Set Scaffold never received
     * the project and showed a blank job with no explanation for a week.
     */
    /*
     * Every bay the engine laid, by kind. A braced bay buys braces; a bastard
     * bay and a planked gap buy rails in their place. All of them buy plank.
     */
    const engineBays = tracedSegmentLegs.flatMap(seg => [...(seg.lead ? [seg.lead] : []), ...seg.bays, ...(seg.tail ? [seg.tail] : [])]);
    const bracedBays = engineBays.filter(b => b.kind === "braced").length;
    const railedBays = engineBays.length - bracedBays;
    const bayCount = drawnLegCount > 0
      ? engineBays.length
      : hasOtherRuns ? 0 : (qe.bayCount ?? 0);
    const bracedCount = drawnLegCount > 0 ? bracedBays : bayCount;
    const entries: { partNo: string; qty: number; note?: string }[] = [];

    // Frames, by the actual makeup of a leg rather than one tall stack.
    const makeup = qe.frameMakeup ?? [];
    /*
     * Legs under a pedestrian tunnel stand on a canopy frame in place of
     * their bottom frame, and their stack above is re-figured to the same
     * height - so they are billed their own makeup, and the canopy itself
     * rides on the tunnel's own line. The ledger used to bill those legs the
     * full stack and the canopy on top.
     */
    const tunnel = el.tunnel;
    const tunnelLegs = tunnel && tunnel.legs > 0 && tunnel.makeup.length > 0 ? Math.min(legs, tunnel.legs) : 0;
    const standardLegs = legs - tunnelLegs;
    const frameFor = (label: string) =>
      label.startsWith("6") ? parts.frame : label.startsWith("5") ? parts.frame5 : parts.frame3;
    if (makeup.length > 0) {
      makeup.forEach((piece) => {
        entries.push({
          partNo: frameFor(piece.label),
          qty: piece.qty * standardLegs,
          note: `${piece.qty} per leg x ${standardLegs} legs`,
        });
      });
      if (tunnelLegs > 0 && tunnel) {
        tunnel.makeup.forEach((piece) => {
          entries.push({
            partNo: frameFor(piece.label),
            qty: piece.qty * tunnelLegs,
            note: `${piece.qty} per leg x ${tunnelLegs} legs under the tunnel, on a canopy frame`,
          });
        });
      }
    } else {
      entries.push({ partNo: parts.frame, qty: qe.frameCount });
    }

    entries.push({
      partNo: parts.plank,
      qty: bayCount > 0 ? bayCount * planksPerBayForWidth(widthUsed) * Math.max(1, qe.frameTall ?? 1) : qe.plankCount,
      note: configNote,
    });

    /*
     * Braces, jump by jump. A brace part carries both the bay length and the
     * frame it braces - B104 is a ten-foot bay on a 6'-4" frame, B102 the same
     * bay on a 3'. A leg of one tall frame and one short one needs both, so
     * counting one part times the total put the wrong brace on every job with
     * a mixed makeup.
     */
    const bracesPerBayPerJump =
      (getBackendSettings()?.scaffold as unknown as Record<string, number | undefined> | undefined)
        ?.crossBracesPerBayPerLift ?? MATERIAL_RULE_DEFAULTS.crossBracesPerBayPerLift;
    if (makeup.length > 0 && bracedCount > 0) {
      makeup.forEach((piece) => {
        const heightFt = piece.label.startsWith("6") ? 6.333 : piece.label.startsWith("5") ? 5 : 3;
        entries.push({
          partNo: braceForBay(bayLengthUsed, heightFt),
          qty: bracedCount * piece.qty * bracesPerBayPerJump,
          note: `${piece.label} jumps - ${configNote}`,
        });
      });
    } else if (bracedCount > 0 || drawnLegCount === 0) {
      entries.push({ partNo: parts.brace, qty: drawnLegCount > 0 ? 0 : qe.crossBraceCount, note: configNote });
    }
    /*
     * Guardrail from the bays the engine laid, the same way the tiles count it:
     * a braced bay takes a top rail and one a jump below it; a bastard bay or a
     * planked gap takes two a level in place of braces. The quantity engine's
     * own figure, worked from linear feet, only stands when nothing is drawn -
     * adding the railed bays on top of it was billing those bays twice.
     */
    if (drawnLegCount > 0) {
      const jumpsHere = Math.max(1, qe.frameTall ?? 1);
      const bracedRails = bracedBays * (MATERIAL_RULES.guardrailTopPerBay + Math.max(0, jumpsHere - 1) * MATERIAL_RULES.guardrailIntermediatePerBay);
      if (bracedRails > 0) entries.push({ partNo: parts.guardrail, qty: bracedRails, note: configNote });
      if (railedBays > 0) {
        entries.push({
          partNo: parts.guardrail,
          qty: railedBays * 2 * jumpsHere,
          note: `${railedBays} bastard bay${railedBays === 1 ? "" : "s"} and planked gap${railedBays === 1 ? "" : "s"} - rails in place of braces, two a level`,
        });
      }
    } else {
      entries.push({ partNo: parts.guardrail, qty: qe.guardrailCount, note: configNote });
    }
    entries.push({ partNo: "BP1", qty: qe.basePlateCount });
    entries.push({ partNo: "AL1S", qty: qe.screwJackCount });
    /*
     * Coupling pins at every frame joint but the top. A tunnel leg has a
     * different number of joints, and its canopy-to-frame joint is saddle
     * pins, not these.
     */
    const pinsPerJoint = MATERIAL_RULES.couplingPinsPerFrame;
    const tunnelPinShift = tunnelLegs > 0 && tunnel
      ? tunnelLegs * (Math.max(0, tunnel.frameTall - 1) - Math.max(0, (qe.frameTall ?? 1) - 1)) * pinsPerJoint
      : 0;
    entries.push({ partNo: "CPS", qty: Math.max(0, (qe.couplingPinCount ?? 0) + tunnelPinShift) });

    /*
     * Drawn runs are runs. Their legs, frames and decks count exactly as a
     * traced wall's do - they are written under their own source so they can
     * be recomputed without disturbing anything else, but they land in the
     * same totals and on the same load list.
     */
    const drawnLegs = drawnRunLegs.reduce((sum, r) => sum + r.legs.length, 0);
    let drawnBays = 0;
    if (drawnLegs > 0) {
      const drawnJumps = drawnRuns.reduce((sum, run) => {
        const reach = getBackendSettings().scaffold.workerReachHeight ?? 6;
        const mk = computeFrameMakeup(Math.max(0, run.heightFt - reach), screwJackMaxExtensionIn);
        return sum + Math.max(1, mk.frameTall);
      }, 0) / Math.max(1, drawnRuns.length);
      const jumps = Math.max(1, Math.round(drawnJumps));
      // Bays by kind where the engine laid the strokes; a lone stroke's bays are all braced.
      const strokeBays = drawnRunLegs.flatMap(r => r.bays ?? new Array<BaySpan>(Math.max(0, r.legs.length - 1)).fill({ segIndex: -1, lengthFt: bayLengthFt, kind: "braced" }));
      const strokeBraced = strokeBays.filter(b => b.kind === "braced").length;
      const strokeRailed = strokeBays.length - strokeBraced;
      drawnBays = strokeBays.length;
      entries.push({ partNo: parts.frame, qty: drawnLegs * jumps, note: "drawn runs" });
      entries.push({ partNo: "BP1", qty: drawnLegs, note: "drawn runs" });
      entries.push({ partNo: "AL1S", qty: drawnLegs, note: "drawn runs" });
      if (drawnBays > 0) {
        entries.push({ partNo: parts.plank, qty: drawnBays * planksPerBayForWidth(si.scaffoldWidth) * jumps, note: "drawn runs" });
        if (strokeBraced > 0) entries.push({ partNo: braceForBay(bayLengthUsed, 6.333), qty: strokeBraced * jumps * bracesPerBayPerJump, note: `drawn runs - ${configNote}` });
        if (strokeRailed > 0) entries.push({ partNo: parts.guardrail, qty: strokeRailed * 2 * jumps, note: "drawn runs - bastard bays and planked gaps, rails in place of braces" });
      }
    }

    /*
     * Runs on levels that leave the key line. Their legs are legs, their frames
     * are frames - the only thing that makes them different is which line they
     * stand on, and the material does not care about that.
     */
    const levelLegs = levelRunLegs.reduce((sum, r) => sum + r.legs.length, 0);
    let levelBays = 0;
    if (levelLegs > 0) {
      const jumps = Math.max(1, makeup.reduce((sum, piece) => sum + piece.qty, 0));
      levelBays = Math.max(0, levelLegs - levelRunLegs.length);
      entries.push({ partNo: parts.frame, qty: levelLegs * jumps, note: "level runs" });
      entries.push({ partNo: "BP1", qty: levelLegs, note: "level runs" });
      entries.push({ partNo: "AL1S", qty: levelLegs, note: "level runs" });
      if (levelBays > 0) {
        entries.push({ partNo: parts.plank, qty: levelBays * planksPerBayForWidth(widthUsed) * jumps, note: "level runs" });
        entries.push({ partNo: braceForBay(bayLengthUsed, 6.333), qty: levelBays * jumps * bracesPerBayPerJump, note: `level runs - ${configNote}` });
        entries.push({ partNo: parts.guardrail, qty: levelBays * 4, note: "level runs" });
      }
    }

    /*
     * Brackets in front of a followed inset.
     *
     * The legs stay on the main line, back points in line with the rest, and
     * a bracket hooked off each one reaches in to a foot off the inset wall.
     * One per leg per jump, sized to the reach.
     */
    allSegmentLegs.filter(seg => seg.brackets && seg.legs.length > 0).forEach(seg => {
      const reach = seg.bracketReachFt ?? 0;
      const partNo = reach <= 1.05 ? "BR12S" : reach <= 1.7 ? "BR20S" : "BR30S";
      entries.push({
        partNo,
        qty: seg.legs.length * Math.max(1, qe.frameTall ?? 1),
        note: `${seg.legs.length} legs in front of a ${reach.toFixed(1)}' inset - one per leg per jump`,
      });
    });

    /*
     * Ladder access. One hatch bay per 100' of run (or one per elevation), one
     * steel hatch deck at every lift of it, ladder included. On the truck the
     * deck takes the place of that lift's planks; in the labor it is still a
     * bay of plank, because it is handled like one - so the planks come off
     * the load list below and stay in the counts the hours are figured from.
     */
    const hatchPlanksDisplaced = hatchBoardCount * planksPerBayForWidth(widthUsed);
    if (hatchBoardCount > 0) {
      entries.push({
        partNo: hatchBoardPart(bayLengthUsed),
        qty: hatchBoardCount,
        note: `${hatchBays.length} hatch bay${hatchBays.length === 1 ? "" : "s"}, one deck per lift; replaces ${hatchPlanksDisplaced} planks here, still planks for labor`,
      });
    }

    // Anything dropped onto the section drawing is real material too.
    const drafted = el.sectionView?.draftingAdditions ?? [];
    const bracketCounts = new Map<string, number>();
    drafted.forEach((item) => {
      if (item.kind !== "bracket") return;
      bracketCounts.set(item.variant, (bracketCounts.get(item.variant) ?? 0) + 1);
    });
    bracketCounts.forEach((qty, variant) => {
      entries.push({ partNo: variant, qty, note: "placed in section view" });
    });

    // Merge duplicates - two makeup rows can land on the same part number.
    const merged = new Map<string, { partNo: string; qty: number; note?: string }>();
    entries.forEach((entry) => {
      if (!entry.partNo || entry.qty <= 0) return;
      const existing = merged.get(entry.partNo);
      if (existing) existing.qty += entry.qty;
      else merged.set(entry.partNo, { ...entry });
    });

    /*
     * What was actually laid out, written back as the job's quantities.
     *
     * The takeoff measures the building; this lays the scaffold on it, and the
     * two do not produce the same material. Second runs on setbacks, brackets,
     * hand-drawn runs - all of it was reaching the load list and none of it was
     * reaching the price, which was still whatever linear feet divided by bay
     * length had produced.
     *
     * Counted off the same lines the yard loads, so the two can never drift.
     */
    const rows = [...merged.values()];
    const countOf = (match: (partNo: string) => boolean) =>
      rows.reduce((total, row) => total + (match(row.partNo) ? row.qty || 0 : 0), 0);

    /*
     * The load list is a breakdown of the project data, not a second opinion.
     *
     * Both used to be worked out independently - this walked each kind of run
     * and did its own arithmetic while the tiles counted the legs on screen -
     * so the two drifted and no amount of fixing one side settled it. The parts
     * here say WHICH frames and WHICH braces; how many is already known.
     *
     * The breakdown is kept and the family is squared to the total, so the
     * sizes stay honest and the sum cannot disagree with the tiles.
     */
    function squareTo(target: number, match: (partNo: string) => boolean) {
      const family = rows.filter(row => match(row.partNo));
      if (family.length === 0) return;
      const have = family.reduce((total, row) => total + (row.qty || 0), 0);
      const drift = Math.round(target) - have;
      if (drift === 0) return;
      // Onto the biggest line in the family - the odd frame or brace lands on
      // the size there is most of, which is where a yard would put it.
      const biggest = family.reduce((best, row) => (row.qty || 0) > (best.qty || 0) ? row : best, family[0]);
      biggest.qty = Math.max(0, (biggest.qty || 0) + drift);
    }
    const setTo = (partNo: string, qty: number, note?: string) => {
      const row = rows.find(r => r.partNo === partNo);
      if (row) row.qty = Math.max(0, Math.round(qty));
      else if (qty > 0) rows.push({ partNo, qty: Math.round(qty), note });
    };

    squareTo(totals.frames, (partNo) => /^(FO|FM)/.test(partNo));
    squareTo(Math.max(0, totals.planks - hatchPlanksDisplaced), (partNo) => /^WP/.test(partNo));
    squareTo(totals.braces, (partNo) => /^B\d/.test(partNo));
    setTo(parts.guardrail, totals.guardrails);
    setTo("BP1", totals.legs);
    setTo("AL1S", totals.legs);
    setTo("CPS", totals.couplingPins);

    /*
     * Courtyards are gripped, not traced, so they are nowhere on this plan -
     * but their coverage is as real as any exterior face and has to be in the
     * quantities the job is priced from.
     */
    const courtyards = courtyardQuantities(el);

    // One count, shared by the tiles, the load list and the price.
    void countOf;
    const planQuantities = {
      legCount: totals.legs,
      bayCount: totals.bays,
      frameCount: totals.frames,
      plankCount: totals.planks,
      crossBraceCount: totals.braces,
      guardrailCount: totals.guardrails,
      basePlateCount: totals.legs,
      screwJackCount: totals.legs,
      couplingPinCount: totals.couplingPins,
    };

    return writeLedgerEntries(
      { ...el, quantityEngine: { ...qe, ...planQuantities } },
      "scaffold",
      rows,
    );
  }


  function handleToggleScaffoldSide(side: "left" | "right") {
    saveSectionView({ scaffoldSide: side });
    setElevation(cur => cur ? { ...cur, sectionView: { ...cur.sectionView, scaffoldSide: side } } : cur);
  }

  function handleDropDraftingPiece(kind: "frame" | "bracket", variant: string, level: number) {
    const item: SectionDraftingItem = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, kind, variant, level };
    const next = [...draftingAdditions, item];
    saveSectionView({ draftingAdditions: next });
    setElevation(cur => cur ? { ...cur, sectionView: { ...cur.sectionView, draftingAdditions: next } } : cur);
  }

  function handleRemoveDraftingPiece(id: string) {
    const next = draftingAdditions.filter(d => d.id !== id);
    saveSectionView({ draftingAdditions: next });
    setElevation(cur => cur ? { ...cur, sectionView: { ...cur.sectionView, draftingAdditions: next } } : cur);
  }

  const sectionType = elevation?.sectionView?.sectionType ?? "A-A";
  const wallOffset = elevation?.sectionView?.wallOffset ?? 1;

  /*
   * Configuration and Project Data, as one piece shared by the Overlay and the
   * Section tabs - so a change to it can never reach one tab and miss the other.
   */
  const configColumn = (
          <div className="flex flex-col border-l border-zinc-900 bg-[#0a0a0a] flex-shrink-0 overflow-y-auto" style={{ width: "220px" }}>
            <div className="border-b border-zinc-900 px-3 py-2 flex-shrink-0">
              <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-500">Configuration</p>
            </div>
            <div className="px-3 py-3 space-y-3 border-b border-zinc-900">
              <div>
                <label className="text-[9px] text-zinc-600 block mb-1">Width</label>
                <select value={scaffoldWidth} onChange={e => { setScaffoldWidth(e.target.value as ScaffoldWidth); saveConfig({ scaffoldWidth: parseFt(e.target.value) }); }}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-[10px] font-mono text-orange-300 outline-none">
                  <option>3&apos;</option><option>3&apos;-6&quot;</option><option>5&apos;</option>
                </select>
              </div>
              <div>
                {/*
                  * What the layout is built from.
                  *
                  * Everything below depends on these numbers and none of them
                  * were visible - so a wall height of zero looked exactly like
                  * a wall height of twenty-one, and the only symptom was frames
                  * per leg quietly reading two.
                  */}
                <div className="mb-3 rounded-lg border border-zinc-800 bg-black p-2">
                  <p className="mb-1 font-mono text-[8.5px] uppercase tracking-[0.16em] text-zinc-600">
                    Built from
                  </p>
                  {(() => {
                    /*
                     * What this job was built from, in the language of the tier
                     * that built it.
                     *
                     * This used to read an elevation's name, its sections and
                     * its traced levels on every job - ideas a Full Bid does
                     * not have - and took coverage and wall height from figures
                     * that only appear after Store Elevations. So a job with
                     * two highlighter strokes on screen reported "not set"
                     * twice and one frame per leg, which is the floor value and
                     * reads like a real answer.
                     *
                     * Coverage is known the moment a stroke is swiped, and the
                     * heights are on the strokes themselves. Read them there.
                     */
                    const strokes = elevation?.highlights ?? [];
                    const strokeLf = strokes.reduce((sum, h) => sum + (h.lf || 0), 0);
                    const withHeight = strokes.filter(h => (h.heightFt || 0) > 0);
                    const missing = strokes.length - withHeight.length;
                    const strokeHeight = withHeight.length > 0
                      ? withHeight.reduce((sum, h) => sum + h.heightFt * (h.lf || 1), 0) /
                        Math.max(withHeight.reduce((sum, h) => sum + (h.lf || 1), 0), 0.0001)
                      : 0;

                    const usesStrokes = tier.overlayFrom === "highlights";
                    const coverageFt = usesStrokes && strokeLf > 0 ? strokeLf : (elevation?.linearFeet ?? 0);
                    const heightFt = usesStrokes && strokeHeight > 0 ? strokeHeight : (elevation?.wallHeight ?? 0);

                    const tierName = elevation?.activeTier === "full-bid" ? "Full Bid"
                      : elevation?.activeTier === "quick-bid" ? "Quick Bid" : "Korban Bid";

                    const rows: [string, string][] = [
                      ...(loadError ? [["Error", loadError] as [string, string]] : []),
                      ["Job", projectSource === "substituted"
                        ? "recovered - was missing"
                        : projectName || "no project"],
                      ["Tier", tierName],
                    ];

                    if (usesStrokes) {
                      rows.push(["Highlights", strokes.length > 0 ? String(strokes.length) : "none yet"]);
                    } else {
                      rows.push(
                        ["Elevation", elevationSource === "fallback"
                          ? "blank - not saved"
                          : elevation?.elevationName || "unnamed"],
                        ["Levels traced", String(levelOutlines.length || 0)],
                      );
                      if (tier.sectionView) rows.push(["Sections", String(elevation?.sectionViews?.length ?? 0)]);
                    }

                    rows.push(
                      ["Coverage", coverageFt > 0 ? `${Math.round(coverageFt).toLocaleString()} LF` : "not set"],
                      // Says which heights are missing rather than reporting none.
                      ["Wall height", heightFt > 0
                        ? `${heightFt.toFixed(1)}'${missing > 0 ? ` - ${missing} without` : ""}`
                        : usesStrokes && strokes.length > 0 ? "no heights yet" : "not set"],
                      ["Scale", scaleOk ? "set" : "not set"],
                      // From the height shown above, not from a stored figure
                      // that only appears after Store Elevations - otherwise a
                      // job with real heights on its strokes still read 1.
                      ["Frames per leg", heightFt > 0
                        ? String(Math.max(1, computeFrameMakeup(
                            Math.max(0, heightFt - workerReachHeight), screwJackMaxExtensionIn).frameTall))
                        : "-"],
                    );
                    return rows;
                  })().map(([label, value]) => (
                    <div key={label} className="flex items-baseline justify-between gap-2 border-b border-zinc-900 py-0.5 last:border-0">
                      <span className="text-[9.5px] text-zinc-500">{label}</span>
                      <span className={`font-mono text-[10px] font-bold ${
                        (["not set", "no project", "blank - not saved", "recovered - was missing", "no heights yet", "none yet", "-"].includes(value)
                          || value.includes(" without") || label === "Error")
                          ? "text-red-400" : "text-zinc-300"
                      }`}>
                        {value}
                      </span>
                    </div>
                  ))}
                </div>

                <label className="text-[9px] text-zinc-600 block mb-1">Bay Length</label>
                <input value={bayLength} onChange={e => { setBayLength(e.target.value); saveConfig({ standardBayLength: parseFt(e.target.value) || 10 }); }}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-[10px] font-mono text-orange-300 outline-none" />
              </div>
              <div className="text-[9px] text-zinc-600 pt-1">
                {scaleOk ? <span className="text-emerald-400">⊠ Scale set</span> : <span className="text-yellow-600">⚠ No scale</span>}
              </div>
            </div>

            {/* Stats */}
            <div className="border-b border-zinc-900 px-3 py-2 flex-shrink-0">
              <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-500">Project Data</p>
            </div>
            <div className="px-3 py-3 space-y-2">
              {[["Frames", totals.frames], ["Planks", totals.planks], ["Bays", totals.bays], ["Legs", totals.legs]].map(([l, v]) => (
                <div key={l as string} className="flex items-center justify-between rounded-lg border border-orange-500/25 bg-orange-500/5 px-2.5 py-1.5">
                  <span className="text-[9px] uppercase tracking-wider text-orange-700">{l}</span>
                  <span className="font-mono text-sm font-bold text-orange-300">{Number(v).toLocaleString()}</span>
                </div>
              ))}

              {/* Courtyards — only surfaced when some exist. Toggling
                  recalculates every figure above in place. */}
              {courtyardTotals.courtyardCount > 0 && (
                <div className={`rounded-lg border px-2.5 py-2 transition ${includeCourtyards ? "border-emerald-500/30 bg-emerald-500/5" : "border-zinc-800 bg-black"}`}>
                  <label className="flex cursor-pointer items-center gap-2">
                    <input type="checkbox" checked={includeCourtyards}
                      onChange={e => handleToggleCourtyards(e.target.checked)}
                      className="h-3 w-3 accent-emerald-500" />
                    <span className={`text-[9px] font-bold ${includeCourtyards ? "text-emerald-300" : "text-zinc-500"}`}>
                      Include courtyards
                    </span>
                  </label>
                  <p className="mt-1 text-[8px] leading-relaxed text-zinc-500">
                    {courtyardTotals.courtyardCount} courtyard{courtyardTotals.courtyardCount > 1 ? "s" : ""} · {courtyardTotals.faceCount} face{courtyardTotals.faceCount > 1 ? "s" : ""} · {courtyardTotals.linearFeet.toLocaleString()} LF
                  </p>
                  {includeCourtyards && courtyardContribution.legs > 0 && (
                    <p className="mt-0.5 text-[8px] text-emerald-500/80">
                      Adding {courtyardContribution.legs} legs · {courtyardContribution.frames.toLocaleString()} frames
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
  );

  return (
    <main className="korban-root h-screen flex flex-col overflow-hidden bg-[#080604] text-white">
      <KorbanHeader
        title="Set Scaffold"
        subtitle="Overlay · 3D Model · Section View"
        menuLinks={menuLinks}
        actionsAlwaysVisible
        actions={
          <>
            <KorbanHeaderMeta label="Project" value={projectName} />
            <KorbanHeaderMeta label="Job No." value={sheetInfo.jobNumber || "-"} />
            <KorbanButton as="a" href="/takeoff-workspace-advanced" variant="ghost">← Takeoff</KorbanButton>
            <KorbanButton as="a" href="/project-plan-desk" variant="ghost">Project Plan Desk</KorbanButton>
            <KorbanButton as="a" href="/korban-review" variant="primary">Overview →</KorbanButton>
          </>
        }
      />

      <style>{`
        /*
         * Printing a takeoff.
         *
         * Everything that is for working - panels, buttons, guidance - comes
         * off, and what is left is the drawing on white with a title block in
         * the corner. The plan is already vector, so it prints at the printer's
         * resolution rather than as a screenshot of a screen.
         *
         * A takeoff that leaves the office is a drawing. A screenshot looks like
         * a guess; the same layout in a title block looks like a set of plans.
         */
        @media print {
          @page { size: ${SHEET_SIZES[sheetSize].css}; margin: 0.3in; }
          html, body {
            background: #fff !important;
            margin: 0 !important; padding: 0 !important;
            width: auto !important; height: auto !important;
            overflow: visible !important;
          }
          body * { visibility: hidden !important; }
          /*
           * The page itself gets out of the way.
           *
           * The workspace is a full-height column that hides its overflow,
           * which on paper would crop a sheet to the size of a screen. In
           * print it becomes an ordinary block that grows with its contents,
           * and the sheets inside it position against the page.
           */
          .korban-root {
            position: static !important;
            display: block !important;
            height: auto !important;
            min-height: 0 !important;
            overflow: visible !important;
            background: #fff !important;
          }
          .korban-sheet-draw { overflow: hidden; }

          /* Only the sheets, and everything inside them. */
          .korban-sheet, .korban-sheet * { visibility: visible !important; }
          /*
           * The sheet fills the paper.
           *
           * It used to sit in the middle of the page at the size the screen
           * layout gave it, with white all round - a drawing floating on a
           * sheet rather than a drawing sheet. Pinned to the page edges, the
           * drawing gets every inch the paper has.
           */
          /*
           * The sheet fills the paper.
           *
           * It used to sit in the middle of the page at whatever size the
           * screen layout gave it, with white all round - a drawing floating
           * on a sheet rather than a drawing sheet. The sheets are lifted out
           * of the page's layout and laid one per page, so the drawing gets
           * every inch the paper has.
           */
          .korban-sheet {
            display: grid !important;
            grid-template-columns: minmax(0,1fr) ${SHEET_SIZES[sheetSize].colIn}in;
            gap: 0.14in;
            position: absolute !important;
            left: 0;
            width: 100%;
            height: 100vh;
            margin: 0;
            padding: 0.12in;
            background: #fff;
            color: #111;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          }
          /* One per page, stacked down the printed document. */
          .korban-sheet:nth-of-type(1) { top: 0; }
          .korban-sheet:nth-of-type(2) { top: 100vh; }
          .korban-sheet:nth-of-type(3) { top: 200vh; }
          /* The three model views: the main one across 75% of the sheet, the other two under it at 50% and 30%. */
          /* One rectangle: the main view the full height on the left, the other two stacked on the right. */
          .korban-views { display: grid; grid-template-columns: 2fr 1fr; grid-template-rows: 1fr 1fr; gap: 0.08in; height: 100%; }
          .korban-views figure { margin: 0; position: relative; min-height: 0; min-width: 0; border: 1px solid #ccc; overflow: hidden; background: #fff; }
          .korban-views .v1 { grid-row: 1 / span 2; }
          .korban-views img { display: block; width: 100%; height: 100%; object-fit: cover; }
          .korban-views figcaption { position: absolute; left: 0.06in; bottom: 0.05in; font-size: 7.5pt; letter-spacing: 0.12em; text-transform: uppercase; color: #444; background: rgba(255,255,255,0.85); padding: 0.02in 0.06in; }

          /* The interface corner brackets, at the corners of the paper. */
          .korban-sheet::before, .korban-sheet::after {
            content: ""; position: absolute; width: 0.2in; height: 0.2in;
          }
          .korban-sheet::before {
            left: 0.04in; top: 0.04in;
            border-left: 1.6px solid #c2410c; border-top: 1.6px solid #c2410c;
          }
          .korban-sheet::after {
            right: 0.04in; bottom: 0.04in;
            border-right: 1.6px solid #c2410c; border-bottom: 1.6px solid #c2410c;
          }

          /*
           * The drawing itself.
           *
           * It is already vector on screen, so it prints at the printer's
           * resolution rather than as a picture of a screen. What was glow on
           * black becomes ink on paper.
           */
          .korban-sheet-draw {
            border: 1px solid #111;
            display: flex; align-items: center; justify-content: center;
            overflow: hidden; background: #fff; min-height: 0;
          }
          .korban-sheet-draw svg { width: 100% !important; height: 100% !important; }
          .korban-sheet-draw [stroke="#f8fafc"],
          .korban-sheet-draw [stroke="#fafafa"],
          .korban-sheet-draw [stroke="#e4e4e7"],
          .korban-sheet-draw [stroke="#d4d4d8"],
          .korban-sheet-draw [stroke="#a1a1aa"] { stroke: #111 !important; }
          .korban-sheet-draw [fill="#fafafa"],
          .korban-sheet-draw [fill="#e4e4e7"],
          .korban-sheet-draw [fill="#d4d4d8"],
          .korban-sheet-draw [fill="#a1a1aa"] { fill: #111 !important; }
          .korban-sheet-draw text { fill: #111 !important; }

          /* The column. */
          .korban-tb {
            border: 1px solid #111;
            display: flex; flex-direction: column; gap: 0.11in;
            padding: 0.11in 0.09in 0.08in;
            min-height: 0;
          }
          .korban-tb-rule { border-top: 1px solid #111; }
          .korban-tb-mark {
            display: flex; align-items: center; justify-content: center; gap: 6px;
            background: #f2f2f2; border-bottom: 1px solid #111;
            margin: -0.11in -0.09in 0; padding: 5px 8px;
          }
          .korban-tb-mark svg { opacity: 0.55; }
          .korban-tb-mark span {
            font-size: 8.5pt; font-weight: 700; letter-spacing: 0.22em;
            text-transform: uppercase; color: #c2410c; opacity: 0.75;
          }
          .korban-tb-company { text-align: center; }
          .korban-tb-who {
            margin: 0; font-size: 6pt; letter-spacing: 0.18em;
            text-transform: uppercase; color: #6b6b6b;
          }
          .korban-tb-name {
            margin: 3px 0 0; font-size: 9.5pt; font-weight: 700;
            letter-spacing: 0.14em; text-transform: uppercase;
          }
          .korban-tb-job { text-align: center; }
          .korban-tb-proj {
            margin: 0; font-family: var(--font-title), ui-sans-serif, system-ui;
            font-size: 15.5pt; font-weight: 700; line-height: 1.02;
            text-transform: uppercase;
          }
          .korban-tb-addr { margin: 3px 0 0; font-size: 7pt; color: #6b6b6b; line-height: 1.4; }
          .korban-tb-meta {
            display: grid; grid-template-columns: auto 1fr; gap: 3px 8px;
            margin: 0; font-size: 7pt; line-height: 1.4;
          }
          .korban-tb-meta dt {
            color: #6b6b6b; text-transform: uppercase; font-size: 6pt; align-self: center;
          }
          .korban-tb-meta dd { margin: 0; font-weight: 600; text-align: right; }
          /* The data sits at the foot, so there is no dead space under it at
             any sheet size. */
          .korban-tb-data { margin-top: auto; }
          .korban-tb-cap {
            margin: 0 0 7px; font-size: 6pt; letter-spacing: 0.16em;
            text-transform: uppercase; color: #6b6b6b;
          }
          .korban-tb-figs {
            display: grid; grid-template-columns: 1fr auto; gap: 4px 8px;
            align-items: baseline; margin: 0;
          }
          .korban-tb-figs dt {
            font-size: 6.5pt; letter-spacing: 0.08em; text-transform: uppercase; color: #6b6b6b;
          }
          .korban-tb-figs dd { margin: 0; font-size: 9.5pt; font-weight: 700; text-align: right; }
          .korban-tb-trade {
            border-top: 1px solid #111; padding-top: 7px; text-align: center;
          }
          .korban-tb-trade span {
            font-size: 7.5pt; letter-spacing: 0.16em; text-transform: uppercase; font-weight: 700;
          }
          .korban-tb-accent { color: #c2410c; }

          .korban-no-print { display: none !important; }
        }
      `}</style>

      {/*
        * The sheets.
        *
        * Hidden on screen, laid out on paper by the rules above. The drawing is
        * whatever view is on screen - you choose what you are looking at, then
        * print it - and a Korban Bid with a section drawn prints both, the plan
        * first and the section behind it.
        *
        * These hold the live drawing rather than a copy of it, so what prints
        * is exactly what was on screen, at the printer's resolution.
        */}
      <div className="korban-sheet hidden">
        <div ref={planSheetRef} className="korban-sheet-draw" />
        <SheetColumn
          company={sheetInfo.company}
          projectName={projectName}
          address={sheetInfo.address}
          customer={sheetInfo.customer}
          jobNumber={sheetInfo.jobNumber}
          bidNumber=""
          estimator={sheetInfo.estimator}
          scaleNote={scaleOk ? "As noted" : "Not to scale"}
          data={sheetFigures}
          trade="Scaffold"
          sheetTitle={activeMainTab === "section" ? "Section" : "Layout"}
        />
      </div>

      {/* A Korban Bid that has a section carries it on its own sheet, behind
          the plan - the two answer different questions and neither reads well
          crowded onto one page. */}
      {activeMainTab !== "section" && tier.sectionView && (elevation?.sectionViews?.length ?? 0) > 0 && (
        <div className="korban-sheet hidden">
          <div ref={sectionSheetRef} className="korban-sheet-draw" />
          <SheetColumn
            company={sheetInfo.company}
            projectName={projectName}
            address={sheetInfo.address}
            customer={sheetInfo.customer}
            jobNumber={sheetInfo.jobNumber}
            bidNumber=""
            estimator={sheetInfo.estimator}
            scaleNote={scaleOk ? "As noted" : "Not to scale"}
            data={sheetFigures}
            trade="Scaffold"
            sheetTitle="Section"
          />
        </div>
      )}

      {/* The model, three ways, on its own sheet behind the drawing - once Capture has been pressed. */}
      {modelViews.length === 3 && (
        <div className="korban-sheet hidden">
          <div className="korban-sheet-draw korban-views">
            <figure className="v1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={modelViews[0]} alt="Scaffold model, isometric" />
              <figcaption>View 1 — Isometric</figcaption>
            </figure>
            <figure className="v2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={modelViews[1]} alt="Scaffold model, front elevation" />
              <figcaption>View 2 — Front elevation</figcaption>
            </figure>
            <figure className="v3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={modelViews[2]} alt="Scaffold model, street level" />
              <figcaption>View 3 — Street level</figcaption>
            </figure>
          </div>
          <SheetColumn
            company={sheetInfo.company}
            projectName={projectName}
            address={sheetInfo.address}
            customer={sheetInfo.customer}
            jobNumber={sheetInfo.jobNumber}
            bidNumber=""
            estimator={sheetInfo.estimator}
            scaleNote="Not to scale"
            data={sheetFigures}
            trade="Scaffold"
            sheetTitle="3D views"
          />
        </div>
      )}

      {/* Where the scaffold stands relative to the trace, and what Korban
          makes of the job as it is. Both sit above the workspace because both
          change how everything below them should be read. */}
      {!isQuickBid && (
        <div className="flex flex-wrap items-start gap-3 border-b border-zinc-900 bg-[#0b0b0b] px-6 py-2">
          {/*
            * Exterior / Interior used to live here as one switch for the whole
            * job. A job can have both - an outside face and a light well - so
            * each wall carries its own flip instead, on the run itself.
            */}

          {(() => {
            const flags: KorbanGuidanceFlag[] = [];
            if (!scaleOk) {
              flags.push({ tone: "warn", text: "No scale set. Nothing here is a real dimension yet." });
            }
            if (outline.length < 3) {
              // Full Bid's plan IS its strokes, so this only applies where a
              // trace was expected and never happened.
              if (drawnRuns.length === 0) {
                flags.push({ tone: "warn", text: tracedApplies
                  ? "No floor plan traced. Nothing laid out on the plan until a level is traced."
                  : "No highlights yet. Swipe the faces in Takeoff and they lay out here." });
              }
            }
            // Two runs turning into the same notch need room for both.
            const minNotch = (scaffoldWidthFt + 1) * 2;
            /*
             * Measured on the walls the scaffold actually sees, not on the raw
             * trace. Testing the trace counted every small jog as a short wall
             * and warned on buildings whose walls are all long - the jogs are
             * absorbed before a leg is ever placed.
             */
            const shortWalls = allSegmentLegs.filter(seg => {
              const len = Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y) / Math.max(effPuf, 0.0001);
              return len > 0 && len < minNotch;
            });
            const tightNotch = shortWalls.length > 0;
            if (tightNotch) {
              flags.push({ tone: "warn", text: `${shortWalls.length} wall${shortWalls.length === 1 ? "" : "s"} under ${minNotch}'. Two runs will not turn in that - may need tube and clamp.` });
            }
            if ((elevation?.wallHeight ?? 0) <= 0) {
              flags.push({ tone: "warn", text: "No wall height, so every leg is at minimum. Grip an elevation in Takeoff." });
            }
            /*
             * The section draws what its own profile needs. If that is a
             * different leg from the one Takeoff built from the elevation grip,
             * one of them is describing the wrong wall - and the material list
             * is priced off Takeoff's. Say so rather than quietly disagree.
             */
            // Sections belong to Korban Bid. A job re-bid at a lower tier was
            // still being told about a section from a takeoff it no longer has.
            if (tier.sectionView && sectionSummary && liveFrameTall > 0 && sectionSummary.frameTall !== liveFrameTall) {
              const h = sectionSummary.heightFt;
              flags.push({ tone: "warn", text: `${sectionSummary.label} needs ${sectionSummary.frameTall} frame${sectionSummary.frameTall === 1 ? "" : "s"} per leg - that cut is ${Math.floor(h)}'-${Math.round((h % 1) * 12)}". Takeoff built ${liveFrameTall}. Check the grip on that face.` });
            }
            if (recesses.length > 0) {
              const by = (k: string) => recesses.filter(r => r.treatment === k).length;
              const parts: string[] = [];
              if (by("follow")) parts.push(`${by("follow")} followed on the main line with brackets`);
              if (by("double")) parts.push(`${by("double")} crossed, with a second run on the back wall`);
              if (by("turnin")) parts.push(`${by("turnin")} crossed, with a set turned in`);
              if (by("outline")) parts.push(`${by("outline")} deep enough to follow wall by wall`);
              flags.push({ tone: "note", text: `${recesses.length} inset${recesses.length === 1 ? "" : "s"} in this plan - ${parts.join(", ")}. Under 8" I run straight past.` });
            }
            const curveRuns = allSegmentLegs.filter(seg => seg.kind === "curve" && seg.curve);
            if (curveRuns.length > 0) {
              const bays = curveRuns.reduce((s, seg) => s + seg.bays.filter(b => b.kind !== "rail").length, 0);
              const wedges = curveRuns.reduce((s, seg) => s + (seg.curve?.wedges ?? 0), 0);
              const where = curveRuns.map(seg => `${seg.curve!.closed ? "tank" : "curve"} ${seg.curve!.radiusFt.toFixed(0)}' radius ${seg.curve!.side}`).join(", ");
              const wide = curveRuns.some(seg => seg.tail?.kind === "bastard");
              flags.push({ tone: wide ? "warn" : "note", text: `Korban found a ${where} - ${bays} square ${curveBayFt}' bays, two frames each, ${wedges} wedges planked between. Bay on curve is ${curveBayFt}' - change it beside Turnaround bays.${wide ? " One closing gap is wider than a plank can bridge - it is marked dashed; a shorter bay size may close it." : ""}` });
            }
            if (turnaroundBays) {
              const mirrors = allSegmentLegs.reduce((sum, seg) => sum + seg.legs.filter(l => l.isTurnaroundMirror).length, 0);
              flags.push({ tone: "note", text: `Turnaround bays on - ${mirrors} corner frame${mirrors === 1 ? "" : "s"} added, every run re-set from its corner.` });
            }
            if (hatchBays.length > 0) {
              flags.push({ tone: "note", text: `${hatchBays.length} hatch bay${hatchBays.length === 1 ? "" : "s"} (${ladderHatchMode === "per100" ? "one per 100'" : "one per elevation"}), ${hatchBoardCount} hatch decks. Those lifts' planks come off the load list.` });
            }
            if (elevation?.truckAccess === false) {
              const h = stockingHours(totals.frames);
              flags.push({ tone: "note", text: `No truck access: stock in ${h} hrs, stock out ${h} hrs.` });
            }
            if (tunnelBayKeys.size > 0 && elevation?.tunnel) {
              const t = elevation.tunnel;
              flags.push({ tone: "note", text: `${t.legs} legs on canopy frames over ${t.bays} bay${t.bays === 1 ? "" : "s"} of tunnel: ${t.frameTall} frames above each, canopy decked and railed.` });
            }
            if ((scaffoldModel?.counts.endRails ?? 0) > 0) {
              const ends = (scaffoldModel?.counts.endRails ?? 0) / 2;
              flags.push({ tone: "note", text: `${ends} open end${ends === 1 ? "" : "s"}: end rails added, ${scaffoldModel?.counts.endRails} rails in the count.` });
            }
            const skippedWalls = allSegmentLegs.filter(seg => seg.skipped && seg.kind === "outer").length;
            if (skippedWalls > 0) {
              flags.push({ tone: "note", text: `${skippedWalls} wall${skippedWalls === 1 ? "" : "s"} too short to stand a frame against - the runs either side carry past and plank back.` });
            }
            if (levelRunLegs.length > 0) {
              const legs = levelRunLegs.reduce((sum, r) => sum + r.legs.length, 0);
              const names = [...new Set(levelRunLegs.map(r => r.wall.levelName))].join(", ");
              flags.push({ tone: "note", text: `${levelRunLegs.length} wall${levelRunLegs.length === 1 ? "" : "s"} off the key line on ${names} - own run, ${legs} legs, shown in that level's colour.` });
            } else if (levelOutlines.length > 1) {
              flags.push({ tone: "note", text: `${levelOutlines.length} levels, all within 3' of the key line. One run covers it, brackets pick up the rest.` });
            }
            if (interiorWalls.length > 0) {
              flags.push({ tone: "note", text: `${interiorWalls.length} wall${interiorWalls.length === 1 ? "" : "s"} set interior - legs inside the wall line. Check those corners for clearance.` });
            }
            if (scaleOk && outline.length >= 3 && (elevation?.wallHeight ?? 0) <= 0) {
              flags.push({ tone: "warn", text: "No wall height. Stack falls back to one jump - grip an elevation in Takeoff." });
            }
            if (flags.length === 0) return null;
            return <KorbanGuidance flags={flags} title="Korban thinks..." className="max-w-xl" requireAck />;
          })()}
          <ScopeToPrice />
        </div>
      )}

      {/* Quick Bid — no plan geometry exists at this depth, so there's no
          layout, 3D, or section to show. Counts, frame options, material
          list, and an honest account of what the number does and doesn't
          cover. That's the whole job at this tier. */}
      {isQuickBid ? (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1100px] px-6 py-6">
            <div className="flex items-baseline justify-between">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-orange-400">Quick Bid</p>
                <p className="mt-1 text-[13px] text-zinc-400">Budgetary pricing from elevation coverage.</p>
              </div>
              <a href="/estimate-depth" className="text-[10px] text-zinc-600 hover:text-orange-300">change depth ›</a>
            </div>

            {/* Headline counts */}
            <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
              {[["Frames", totals.frames], ["Planks", totals.planks], ["Bays", totals.bays], ["Legs", totals.legs]].map(([l, v]) => (
                <div key={l as string} className="rounded-xl border border-orange-500/25 bg-orange-500/5 px-4 py-3">
                  <p className="text-[9px] uppercase tracking-wider text-orange-700">{l}</p>
                  <p className="mt-1 font-mono text-2xl font-bold text-orange-300">{Number(v).toLocaleString()}</p>
                </div>
              ))}
            </div>

            {/*
              * Faces that are drawn but not measured.
              *
              * Said here rather than left to be noticed, because the counts
              * below are honest only about what was gripped - and a bid that
              * is three quarters measured should say so on the screen where
              * the layout is read, not come out looking complete.
              */}
            {ungripped.length > 0 && (
              <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-2.5">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-amber-300/80">
                  {ungripped.length} face{ungripped.length === 1 ? "" : "s"} swiped, not gripped
                </p>
                <p className="mt-1 text-[10px] leading-4 text-zinc-500">
                  {ungripped.map(strokeDisplayName).join(", ")} &mdash; no height, so no run and no
                  material. Grip them on the Elevations tab in Takeoff and they appear here.
                </p>
              </div>
            )}

            <div className="mt-4 flex flex-wrap gap-4 text-[11px] text-zinc-500">
              <span>{quickTotals.linearFeet.toLocaleString()} LF gripped</span>
              <span>·</span>
              <span>{quickTotals.areaCount} coverage area{quickTotals.areaCount === 1 ? "" : "s"}</span>
              <span>·</span>
              <span>avg {quickTotals.avgHeightFt}&apos; tall</span>
              {courtyardTotals.courtyardCount > 0 && (<><span>·</span><span>{courtyardTotals.courtyardCount} courtyard{courtyardTotals.courtyardCount === 1 ? "" : "s"}</span></>)}
            </div>

            {/*
              * Work being performed.
              *
              * Reads before the frame configuration it drives, because the
              * trade is the reason the steel is the width it is.
              */}
            {!typedTier && (
              <div className="mt-6 rounded-xl border border-zinc-900 bg-[#0b0b0b] p-4">
                <div className="flex items-baseline justify-between">
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                    Work Being Performed
                  </p>
                  <span className="font-mono text-[9px] text-zinc-600">
                    carries to the proposal
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {getBackendSettings().material.finishRules.map((rule) => {
                    const picked = (elevation?.finishes ?? []).includes(rule.finish);
                    return (
                      <button
                        key={rule.finish}
                        type="button"
                        onClick={() => toggleFinish(rule.finish)}
                        aria-pressed={picked}
                        title={`${rule.scaffoldWidth === 3.5 ? "3'-6\"" : `${rule.scaffoldWidth}'`} frame, ${rule.planksPerJump} planks per jump${rule.bracketPartNo ? ` plus ${rule.bracketPartNo}` : ""}`}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                          picked
                            ? "border-orange-500 bg-orange-500/15 text-orange-300"
                            : "border-white/10 text-zinc-500 hover:border-white/25 hover:text-zinc-300"
                        }`}
                      >
                        {rule.finish}
                      </button>
                    );
                  })}
                </div>
                {finishRule ? (
                  <p className="mt-2.5 text-[10px] leading-4 text-zinc-600">
                    Built to{" "}
                    <span className="text-amber-200/80">{finishRule.finish}</span>, the most
                    demanding of {(elevation?.finishes ?? []).length} selected &mdash;{" "}
                    {finishRule.scaffoldWidth === 3.5 ? "3'-6\"" : `${finishRule.scaffoldWidth}'`}{" "}
                    frame, {finishRule.planksPerJump} planks per jump
                    {finishRule.bracketPartNo ? ` plus ${finishRule.bracketPartNo}` : ""}.
                  </p>
                ) : (
                  <p className="mt-2.5 text-[10px] leading-4 text-zinc-600">
                    Nothing selected, so the proposal cannot say what the scaffold is for.
                  </p>
                )}
                {finishRule?.requiresFreestanding && (
                  <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-2.5 py-2 text-[10px] leading-4 text-amber-200/80">
                    {finishRule.freestandingFinishes.join(" and ")} cannot be tied &mdash; the
                    cladding is the wall, and a tie through it is a hole in finished work. This run
                    stands freestanding: the base has to be a third of the height, the rear runs are
                    planked three wide as a passage, and no brackets &mdash; a bracket hangs the deck
                    outside the base the third was built for.
                  </p>
                )}
              </div>
            )}

            <div className="mt-6 grid gap-4 lg:grid-cols-2">
              {/* Frame configuration — needs only a height, so it works here */}
              <div className="rounded-xl border border-zinc-900 bg-[#0b0b0b] overflow-hidden">
                <FrameConfigOptions effectiveHeightFt={effectiveStackHeightFt} screwJackMaxExtensionIn={screwJackMaxExtensionIn} scaffoldWidthFt={scaffoldWidthFt} />
              </div>

              {/* Material list */}
              <div className="rounded-xl border border-zinc-900 bg-[#0b0b0b]">
                <div className="flex items-center justify-between border-b border-zinc-900 px-4 py-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">Material List</p>
                  <a href="/inventory/load-list" className="text-[9px] text-orange-400 hover:text-orange-300">Full Load List →</a>
                </div>
                <div className="p-3 space-y-1">
                  {[
                    /*
                     * Read from the ledger, which is where the part numbers
                     * actually live. These used to be typed in here - FO6L3,
                     * WP10, B82, GR8 - so the panel showed an eight-foot brace
                     * on a ten-foot bay and a three-foot frame whatever the
                     * width was set to. It happened to look right on a three
                     * foot job at ten foot bays, and was wrong on every other.
                     */
                    ...readLedger(elevation).map(row => ({
                      partNo: row.partNo,
                      description: getStockItem(row.partNo)?.description ?? row.partNo,
                      qty: row.qty,
                    })),
                  ].map(item => (
                    <div key={item.partNo} className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${item.qty > 0 ? "border-orange-500/25 bg-orange-500/5" : "border-zinc-900 bg-black"}`}>
                      <span className="w-12 flex-shrink-0 font-mono text-[9px] text-orange-400">{item.partNo}</span>
                      <span className="flex-1 truncate text-[10px] text-zinc-500">{item.description}</span>
                      <span className={`font-mono text-[11px] font-bold ${item.qty > 0 ? "text-orange-300" : "text-zinc-700"}`}>
                        {item.qty > 0 ? item.qty.toLocaleString() : "—"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/*
              * Where this stands - a summary, and a way on.
              *
              * This used to list what Korban did not know and finish with a
              * button to Move to Full Bid. An estimator on a tier chose that
              * tier, usually because a budget number is what was asked for,
              * and a page that answers the work by listing its shortcomings
              * and pointing at a deeper tier is not advising - it is
              * second-guessing the person using it. The caveats still have a
              * home on Overview, where the three rounds are read side by side
              * and the comparison is the point.
              */}
            <div className="mt-4 rounded-xl border border-zinc-800 bg-[#0b0b0b] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Where this stands</p>
                <a
                  href="/korban-review"
                  className="rounded-xl bg-orange-500 px-4 py-1.5 text-[11px] font-bold text-black transition hover:bg-orange-400"
                >
                  Overview &rarr;
                </a>
              </div>
              <p className="mt-2.5 text-[13px] leading-relaxed text-zinc-300">{phaseReport.covered}</p>
            </div>
          </div>
        </div>
      ) : (
      <div className="flex flex-1 overflow-hidden">
        <div className="flex flex-col flex-1 overflow-hidden border-r border-zinc-900">
          <div className="flex items-end gap-1 border-b border-zinc-900 bg-[#0b0b0b] px-6 pt-2 flex-shrink-0">
            {([
              { id: "overlay", label: "Overlay / Takeoff", icon: "⊞" },
              { id: "section", label: "Section View", icon: "✂" },
            ] as { id: typeof activeMainTab; label: string; icon: string }[])
              /*
               * No cut, no Section View tab.
               *
               * The panel behind it drew the scaffold regardless and printed
               * "no wall outline traced yet - showing scaffold only", which
               * reads as a section of a building nobody measured. A section
               * is a cut through a traced wall; without one there is nothing
               * to show, so the tab is not offered.
               */
              .filter(tab => tab.id !== "section" ||
                (tier.sectionView && hasAnySectionTrace))
              .map(tab => {
              const active = activeMainTab === tab.id;
              return (
                <button key={tab.id} onClick={() => setActiveMainTab(tab.id)}
                  className={`relative flex items-center gap-2 rounded-t-lg border border-b-0 px-6 pt-2.5 pb-3 text-[11px] font-bold uppercase tracking-[0.15em] transition ${active ? "text-white border-zinc-700" : "text-zinc-600 hover:text-zinc-400 border-zinc-800"}`}
                  style={{ background: active ? "#1a1a1a" : "#0b0b0b" }}>
                  <span>{tab.icon}</span>{tab.label}
                  {active && (
                    <span className="absolute left-1/2 -translate-x-1/2 bottom-0 h-[2px] w-6 rounded-full bg-white/80 shadow-[0_0_4px_1px_rgba(255,255,255,0.35)]" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex flex-1 overflow-hidden">

        {/* ── Tab: Overlay / Takeoff ──────────────────────────────────── */}
        {activeMainTab === "overlay" && (
        <section className="flex w-full overflow-hidden">
          {/* Main drawing area */}
          <div className="flex flex-col flex-1 overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-900 bg-[#0b0b0b] px-3 py-2 flex-shrink-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-orange-400">Floor Plan · Scaffold Layout</p>
              <div className="flex items-center gap-1.5">
                <button onClick={() => setShowOverlay(c => !c)} className={`rounded-lg border px-2 py-1 text-[9px] font-bold ${showOverlay ? "border-blue-500/40 bg-blue-500/10 text-blue-300" : "border-zinc-800 text-zinc-600"}`}>Overlay</button>
                <button onClick={() => setShowScaffold(c => !c)} className={`rounded-lg border px-2 py-1 text-[9px] font-bold ${showScaffold ? "border-orange-500/40 bg-orange-500/10 text-orange-300" : "border-zinc-800 text-zinc-600"}`}>Scaffold</button>
                <button onClick={toggleTurnaroundBays}
                  disabled={!elevation}
                  title="Every corner leg gets a frame one frame width in, and the run re-sets from it - the deck turns each corner on a braced bay. Off goes back to the primary layout."
                  className={`rounded-lg border px-2 py-1 text-[9px] font-bold disabled:opacity-30 ${turnaroundBays ? "border-orange-500/40 bg-orange-500/10 text-orange-300" : "border-zinc-800 text-zinc-600 hover:border-orange-500/40"}`}>
                  Turnaround bays
                </button>
                <span className="flex items-center gap-1 rounded-lg border border-zinc-800 px-1.5 py-0.5" title="Can the truck get to this elevation? No access: the crew hand-carries the material, 2 men per 40 frames, in and again out.">
                  <span className="font-mono text-[8.5px] uppercase tracking-[0.12em] text-zinc-500">Truck</span>
                  {([[true, "access"], [false, "no access"]] as const).map(([v, label]) => (
                    <button key={label} onClick={() => setTruckAccess(v)} disabled={!elevation}
                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold disabled:opacity-30 ${(elevation?.truckAccess !== false) === v ? "bg-orange-500/15 text-orange-300" : "text-zinc-600 hover:text-zinc-300"}`}>
                      {label}
                    </button>
                  ))}
                </span>
                <span className="flex items-center gap-1 rounded-lg border border-zinc-800 px-1.5 py-0.5" title="Ladder hatch bays: one 10' bay per 100' of run takes the ladder, a steel hatch deck at every lift. Where the job does not allow the 100' rule, one per elevation.">
                  <span className="font-mono text-[8.5px] uppercase tracking-[0.12em] text-zinc-500">Hatch</span>
                  {([["per100", "per 100'"], ["perElevation", "per elev."]] as const).map(([mode, label]) => (
                    <button key={mode} onClick={() => setLadderHatchMode(mode)} disabled={!elevation}
                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold disabled:opacity-30 ${ladderHatchMode === mode ? "bg-orange-500/15 text-orange-300" : "text-zinc-600 hover:text-zinc-300"}`}>
                      {label}
                    </button>
                  ))}
                </span>
                {allSegmentLegs.some(seg => seg.kind === "curve") && (
                  <span className="flex items-center gap-1 rounded-lg border border-zinc-800 px-1.5 py-0.5" title="Korban found a curve. Bays on a curve are square, two frames each, the wedge between planked. 5' is the rule; pick another size only if the job calls for it.">
                    <span className="font-mono text-[8.5px] uppercase tracking-[0.12em] text-zinc-500">Bay on curve</span>
                    {[4, 5, 6, 7, 8, 10].map(b => (
                      <button key={b} onClick={() => setCurveBayFt(b)} disabled={!elevation}
                        className={`rounded px-1.5 py-0.5 text-[9px] font-bold disabled:opacity-30 ${curveBayFt === b ? "bg-orange-500/15 text-orange-300" : "text-zinc-600 hover:text-zinc-300"}`}>
                        {b}&apos;
                      </button>
                    ))}
                  </span>
                )}
                <button onClick={() => { setEditMode(m => !m); setMeasureMode(false); setAddRunMode(false); setTunnelMode(false); }} className={`rounded-lg border px-2 py-1 text-[9px] font-bold ${editMode ? "border-orange-500 bg-orange-500 text-black" : "border-zinc-700 text-zinc-400 hover:border-orange-500/40"}`}>{editMode ? "\u2713 Editing" : "Edit Bay"}</button>
                <button onClick={() => { setAddRunMode(m => !m); setEditMode(false); setMeasureMode(false); setTunnelMode(false); setRunStart(null); setRunEnd(null); }}
                  title="Draw a run anywhere on the plan"
                  className={`rounded-lg border px-2 py-1 text-[9px] font-bold ${addRunMode ? "border-orange-500 bg-orange-500 text-black" : "border-zinc-700 text-zinc-400 hover:border-orange-500/40"}`}>
                  {addRunMode ? "Drawing..." : "+ Add Run"}
                </button>
                {addRunMode && (
                  <button onClick={() => setSnapAngle(v => !v)}
                    title="Line runs up with the nearest wall, or with horizontal and vertical. Off for an angled run."
                    className={`rounded-lg border px-2 py-1 text-[9px] font-bold ${snapAngle ? "border-orange-500/50 bg-orange-500/15 text-orange-300" : "border-zinc-700 text-zinc-500 hover:border-zinc-500"}`}>
                    {snapAngle ? "Snap on" : "Snap off"}
                  </button>
                )}

                <button
                  onClick={() => { setTunnelMode(m => !m); setEditMode(false); setAddRunMode(false); setMeasureMode(false); }}
                  disabled={!scaleOk || !elevation}
                  title="Pedestrian tunnel: click a bay to stand its legs on canopy frames, click again to take it off. The canopy hangs 3' past the outer leg, over the walkway."
                  className={`rounded-lg border px-2 py-1 text-[9px] font-bold disabled:opacity-30 ${tunnelMode ? "border-yellow-400 bg-yellow-400 text-black" : "border-zinc-700 text-zinc-400 hover:border-yellow-400/40"}`}>
                  {tunnelMode ? "Picking tunnel" : "Tunnel"}
                </button>
                {tunnelMode && (
                  <span className="flex items-center gap-1 rounded-lg border border-yellow-400/30 bg-yellow-400/5 px-1.5 py-0.5">
                    <span className="font-mono text-[8.5px] uppercase tracking-[0.12em] text-yellow-200/70">Whole wall</span>
                    {allSegmentLegs.filter(seg => !seg.skipped && seg.legs.length > 1).map(seg => (
                      <button key={seg.segIndex} onClick={() => toggleTunnelRun(seg.segIndex)}
                        title={`Every bay of wall ${seg.segIndex + 1} under the tunnel`}
                        className="rounded px-1.5 py-0.5 text-[9px] font-bold text-zinc-500 hover:text-yellow-200">
                        {seg.segIndex + 1}
                      </button>
                    ))}
                    {tunnelBayKeys.size > 0 && (
                      <button onClick={() => { setTunnelBayKeys(new Set()); writeTunnel(new Set()); }}
                        className="rounded px-1.5 py-0.5 text-[9px] font-bold text-zinc-600 hover:text-white">
                        Clear {tunnelBayKeys.size}
                      </button>
                    )}
                  </span>
                )}
                <button onClick={() => { setMeasureMode(m => !m); setEditMode(false); setAddRunMode(false); setTunnelMode(false); setMeasureFrom(null); setMeasureTo(null); }}
                  disabled={!scaleOk}
                  title={scaleOk ? "Measure between two points" : "No scale on this elevation"}
                  className={`rounded-lg border px-2 py-1 text-[9px] font-bold disabled:opacity-30 ${measureMode ? "border-cyan-400/60 bg-cyan-400/15 text-cyan-300" : "border-zinc-700 text-zinc-400 hover:border-cyan-400/40"}`}>
                  Measure
                </button>
                {measurements.length > 0 && (
                  <button onClick={() => setMeasurements([])} className="rounded-lg border border-zinc-800 px-2 py-1 text-[9px] text-zinc-500 hover:text-white">
                    Clear {measurements.length}
                  </button>
                )}
                <div className="flex items-center gap-1">
                  <button onClick={() => setViewerZoom(z => Math.max(0.2, z - 0.15))} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white text-xs font-bold">−</button>
                  <span className="text-[9px] font-mono text-zinc-600 w-9 text-center">{Math.round(viewerZoom * 100)}%</span>
                  <button onClick={() => setViewerZoom(z => Math.min(4, z + 0.15))} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white text-xs font-bold">+</button>
                  <button onClick={() => { setViewerZoom(1); setViewerPan({ dx: 0, dy: 0 }); }} className="rounded border border-zinc-800 px-2 h-6 text-[9px] text-zinc-500 hover:text-white">Fit</button>
                </div>

                {/*
                  * The drawing sheet, set apart.
                  *
                  * These two put ink on paper while everything beside them
                  * changes what is on screen, so they carry a faint light of
                  * their own - enough to read as a different kind of tool
                  * without becoming another colour in the bar.
                  */}
                <div
                  className="korban-no-print ml-1 flex items-center gap-1 rounded-lg border border-zinc-700/70 px-1.5 py-1"
                  style={{ background: "rgba(255,255,255,0.055)", boxShadow: "0 0 10px rgba(255,255,255,0.07)" }}
                >
                  <select
                    value={sheetSize}
                    onChange={(e) => setSheetSize(e.target.value as SheetSize)}
                    title="Paper size. Every size prints landscape."
                    className="rounded border border-zinc-700 bg-black/60 px-1 py-0.5 font-mono text-[9px] text-zinc-300 outline-none hover:border-zinc-500 focus:border-orange-500/50"
                  >
                    {(Object.keys(SHEET_SIZES) as SheetSize[]).map((key) => (
                      <option key={key} value={key}>{SHEET_SIZES[key].label}</option>
                    ))}
                  </select>
                  <button
                    onClick={printSheet}
                    title="Print what is on screen as a drawing sheet, with the title block and project data"
                    className="rounded border border-zinc-600 bg-white/5 px-2 py-0.5 text-[9px] font-bold text-zinc-200 transition hover:border-white/50 hover:bg-white/10"
                  >
                    Print
                  </button>
                </div>
              </div>
            </div>

            {/* SVG canvas */}
            <div className="flex-1 relative overflow-hidden bg-black">
              {/*
                * Neither prompt belongs on a typed job.
                *
                * "Trace a level in Takeoff" and "lock a scale" are both
                * instructions a Quick Bid estimator cannot act on - there is
                * no plan sheet to trace or measure against. Telling someone to
                * do an impossible thing reads as a broken page, not a next
                * step.
                */}
              {mounted && !typedTier && scaleOk && !hasPlan && drawnRuns.length === 0 && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/85 backdrop-blur-sm">
                <div className="rounded-2xl border border-zinc-700 bg-zinc-900/60 p-6 text-center">
                  <p className="text-xs font-bold uppercase tracking-[0.2em] text-zinc-300">No floor plan traced</p>
                  <p className="mt-2 max-w-xs text-xs text-zinc-500">
                    Nothing to lay legs around. Trace a level in Takeoff and it shows up here.
                    Coverage from your grips still counts toward material.
                  </p>
                  <a href="/takeoff-workspace-advanced" className="mt-4 inline-block rounded-xl bg-orange-500 px-5 py-2 text-xs font-bold text-black">Go to Takeoff &rarr;</a>
                </div>
              </div>
            )}
              {mounted && !typedTier && !scaleOk && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/85 backdrop-blur-sm">
                <div className="rounded-2xl border border-yellow-500/40 bg-yellow-500/10 p-6 text-center">
                  <p className="text-xs font-bold uppercase tracking-[0.2em] text-yellow-300">⚠ Scale Not Set</p>
                  <p className="mt-2 text-xs text-zinc-500 max-w-xs">Set scale in Takeoff Workspace first.</p>
                  <a href="/takeoff-workspace-advanced" className="mt-4 inline-block rounded-xl bg-yellow-400 px-5 py-2 text-xs font-bold text-black">Go to Takeoff →</a>
                </div>
              </div>
            )}
            {/* A drawn run is not a run until it has a height - that is what
                decides how many frames go in each leg. */}
            {pendingRun && (
              <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/70">
                <div className="w-72 rounded-xl border border-orange-500/40 bg-korban-raised p-4">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-orange-300">
                    New run
                  </p>
                  <p className="mt-1 text-[11px] leading-[1.5] text-zinc-500">
                    {Math.round(Math.hypot(pendingRun.b.x - pendingRun.a.x, pendingRun.b.y - pendingRun.a.y) / Math.max(effPuf, 0.0001))}
                    &apos; long. How tall does it stand?
                  </p>
                  <input
                    autoFocus
                    value={pendingHeight}
                    onChange={e => setPendingHeight(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    placeholder={`Height, e.g. 21'-2"`}
                    className="mt-2 w-full rounded-lg border border-zinc-800 bg-black px-3 py-2 text-right font-mono text-[13px] font-bold text-orange-300 outline-none placeholder:text-zinc-700 focus:border-orange-500/50"
                  />
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => { setPendingRun(null); setPendingHeight(""); }}
                      className="flex-1 rounded-lg border border-zinc-800 py-1.5 font-mono text-[10px] text-zinc-500 hover:text-zinc-300"
                    >
                      Discard
                    </button>
                    <button
                      onClick={() => {
                        const h = parseFeetInches(pendingHeight);
                        if (h <= 0) return;
                        setDrawnRuns(prev => [...prev, {
                          id: `run-${Date.now().toString(36)}`,
                          a: pendingRun.a, b: pendingRun.b, heightFt: h, sitsInterior: false,
                        }]);
                        setPendingRun(null); setPendingHeight("");
                      }}
                      className="flex-1 rounded-lg bg-orange-500 py-1.5 font-mono text-[10px] font-bold text-black hover:bg-orange-400"
                    >
                      Add run
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/*
              * The traced walls, each with its own flip.
              *
              * Scaffold goes outside a building until it does not - a light
              * well, a stair core, a wall worked from within. One switch for
              * the whole job could not say that, so every wall says it itself.
              */}
            {tracedSegmentLegs.length > 0 && (
              <div className="absolute bottom-2 right-2 z-40 max-h-[45%] w-[176px] overflow-y-auto rounded-lg border border-zinc-800 bg-black/90 p-2">
                <p className="mb-1 font-mono text-[8.5px] uppercase tracking-[0.14em] text-zinc-600">
                  Scaffold sits
                </p>
                {tracedSegmentLegs.filter(seg => seg.legs.length > 0).map(seg => {
                  const interior = interiorWalls.includes(seg.segIndex);
                  const lengthFt = Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y) / Math.max(effPuf, 0.0001);
                  return (
                    <button
                      key={seg.segIndex}
                      onClick={() => toggleWallSits(seg.segIndex)}
                      title="Exterior puts the legs outside the wall line, interior pulls them in"
                      className="flex w-full items-center gap-2 border-t border-zinc-900 py-1 text-left first:border-0 hover:bg-zinc-900/60"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-zinc-400">
                        Wall {seg.segIndex + 1} &middot; {Math.round(lengthFt)}&apos;
                      </span>
                      <span className={`font-mono text-[9px] ${interior ? "text-orange-300" : "text-zinc-600"}`}>
                        {interior ? "interior" : "exterior"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Drawn runs, listed so each can be set exterior or interior, or removed. */}
            {drawnRuns.length > 0 && (
              <div className="absolute bottom-2 left-2 z-40 max-w-[220px] rounded-lg border border-zinc-800 bg-black/90 p-2">
                <p className="mb-1 font-mono text-[8.5px] uppercase tracking-[0.14em] text-zinc-600">
                  Drawn runs
                </p>
                {drawnRuns.map(run => (
                  <div key={run.id} className="flex items-center gap-2 border-t border-zinc-900 py-1 first:border-0">
                    <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-zinc-400">
                      {Math.round(drawnRunLegs.find(r => r.id === run.id)?.lengthFt ?? 0)}&apos; x {run.heightFt}&apos;
                    </span>
                    {/* Same words as a traced wall: where the scaffold sits. */}
                    <button
                      onClick={() => setDrawnRuns(prev => prev.map(r => r.id === run.id ? { ...r, sitsInterior: !r.sitsInterior } : r))}
                      title="Exterior puts the legs outside the wall line, interior pulls them in"
                      className={`font-mono text-[9px] ${run.sitsInterior ? "text-orange-300" : "text-zinc-600"} hover:text-orange-300`}
                    >
                      {run.sitsInterior ? "interior" : "exterior"}
                    </button>
                    <button
                      onClick={() => setDrawnRuns(prev => prev.filter(r => r.id !== run.id))}
                      className="font-mono text-[10px] text-zinc-700 hover:text-red-400"
                    >
                      &times;
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Decorative grid — MUST be pointer-events-none: it's absolutely
                positioned, which paints it ABOVE the static-flow svg per CSS
                stacking rules. Without this, it invisibly covers the whole
                canvas and swallows every click before the svg can see it —
                which is exactly the "zero clicks register anywhere" bug. */}
            <div className="korban-no-print pointer-events-none absolute inset-0 opacity-[0.06] bg-[linear-gradient(to_right,#ffffff_1px,transparent_1px),linear-gradient(to_bottom,#ffffff_1px,transparent_1px)] bg-[size:32px_32px]" />
            {/* korban-plan-print is what the print rules lift onto the sheet. */}
            <svg ref={svgRef} className="korban-plan-print relative z-10 h-full w-full"
              viewBox={`${svgViewBox.x + (svgViewBox.w * (1 - 1 / viewerZoom)) / 2 + viewerPan.dx} ${svgViewBox.y + (svgViewBox.h * (1 - 1 / viewerZoom)) / 2 + viewerPan.dy} ${svgViewBox.w / viewerZoom} ${svgViewBox.h / viewerZoom}`}
              style={{
                cursor: isPanning
                  ? "grabbing"
                  : editMode || addRunMode || measureMode || tunnelMode
                    // Orange crosshair - the mouse is a drawing tool right now,
                    // not a plain pointer. Add Run and Measure want a mark on
                    // the drawing just as much as edit mode does, and said
                    // nothing about it.
                    ? `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cg stroke='%23f97316' stroke-width='2'%3E%3Cline x1='12' y1='1' x2='12' y2='9'/%3E%3Cline x1='12' y1='15' x2='12' y2='23'/%3E%3Cline x1='1' y1='12' x2='9' y2='12'/%3E%3Cline x1='15' y1='12' x2='23' y2='12'/%3E%3C/g%3E%3Ccircle cx='12' cy='12' r='1.5' fill='%23f97316'/%3E%3C/svg%3E") 12 12, crosshair`
                    : "grab",
              }}>

              {/*
                * Overlay.
                *
                * There used to be an else branch here: with no overlay rows
                * to draw, it drew a hardcoded C-shaped building - a blue
                * outline with a tinted fill and a green one inside it, at
                * fixed coordinates owing nothing to any job.
                *
                * It was left over from before there was anything real to
                * draw. On a Full Bid, whose outline comes from its strokes,
                * fullOverlayRows is empty BY DESIGN - so the placeholder drew
                * every single time, at a scale and an offset belonging to
                * nothing, across the runs the strokes had actually measured.
                *
                * It survived clearing the job, switching rounds and re-doing
                * the takeoff, because there was no data behind it to clear.
                * Nothing to draw now draws nothing.
                */}
              {showOverlay && rawOverlayRows.length > 0 && (
                <g>
                  {rawOverlayRows.map((r: any, i: number) => (
                    <path key={i}
                      d={`M${r.points[0]?.x} ${r.points[0]?.y} ${r.points.slice(1).map((p: any) => `L${p.x} ${p.y}`).join(" ")}${r.closed ? " Z" : ""}`}
                      fill="transparent" stroke={LAYOUT_INK}
                      strokeWidth={r.isKeyFloor ? "1" : "0.7"}
                      /* The line above, dashed - a roof plan's perimeter
                         carries the overhang, not the wall at grade. */
                      strokeDasharray={r.fromRoofPlan ? "6 4" : undefined} />
                  ))}
                </g>
              )}

              {/* Scaffold ticks */}
              {/* Runs on levels that deviate from the key line. Drawn in the
                  level's own colour so it is clear at a glance that they are a
                  second run and not part of the main one. */}
              {levelRunLegs.map(run => (
                <g key={run.key}>
                  <line x1={run.wall.a.x} y1={run.wall.a.y} x2={run.wall.b.x} y2={run.wall.b.y}
                    stroke={run.wall.color} strokeWidth={0.8} opacity="0.45" strokeDasharray="5,3" />
                  {run.legs.map((leg, i) => (
                    <g key={i}>
                      <line x1={leg.wallPoint.x} y1={leg.wallPoint.y} x2={leg.tickTip.x} y2={leg.tickTip.y}
                        stroke={run.wall.color} strokeWidth={1.8} strokeLinecap="square" />
                      {/* Frames per leg, same as any other run. A leg without a
                          count is a leg nobody can build from. */}
                      <text x={leg.labelPoint.x} y={leg.labelPoint.y}
                        textAnchor="middle" dominantBaseline="middle" opacity="0.9"
                        fill={run.wall.color}
                        style={{
                          fontSize: legLabelSize(scaffoldWidthFt * effPuf),
                          fontFamily: "'Didact Gothic', var(--font-fira-code), ui-monospace, sans-serif",
                        }}>{liveFrameTall}</text>
                    </g>
                  ))}
                </g>
              ))}

              {/* Drawn runs, their legs, and the two tools. */}
              {drawnRuns.map(run => {
                const computed = drawnRunLegs.find(r => r.id === run.id);
                return (
                  <g key={run.id}>
                    {/*
                      * A stroke is a line of building. Solid where it came from
                      * the highlighter - that is a wall somebody marked - and
                      * dashed where it was drawn here by hand.
                      */}
                    {(() => {
                      const stroke = (elevation?.highlights ?? []).find(h => h.id === run.id);
                      const mid = { x: (run.a.x + run.b.x) / 2, y: (run.a.y + run.b.y) / 2 };
                      const angle = Math.atan2(run.b.y - run.a.y, run.b.x - run.a.x) * 180 / Math.PI;
                      const flip = angle > 90 || angle < -90;
                      /*
                       * The label sits off the line, on the side away from the
                       * legs - it used to be nudged straight up whatever way
                       * the line ran, so on a vertical wall it lay across it.
                       */
                      const first = computed?.legs[0];
                      const rdx = run.b.x - run.a.x, rdy = run.b.y - run.a.y;
                      const rlen = Math.hypot(rdx, rdy) || 1;
                      const perp = { x: -rdy / rlen, y: rdx / rlen };
                      const legSide = first
                        ? Math.sign((first.tickTip.x - first.wallPoint.x) * perp.x + (first.tickTip.y - first.wallPoint.y) * perp.y) || 1
                        : 1;
                      const off = effPuf * 2.2 * -legSide;
                      const at = { x: mid.x + perp.x * off, y: mid.y + perp.y * off };
                      return (
                        <>
                          <line x1={run.a.x} y1={run.a.y} x2={run.b.x} y2={run.b.y}
                            stroke={LAYOUT_INK} strokeWidth={stroke ? 2 : 1.2}
                            strokeDasharray={stroke ? undefined : "4,3"} opacity={stroke ? 0.9 : 0.55} />
                          {stroke && (
                            <g transform={`rotate(${flip ? angle + 180 : angle} ${at.x} ${at.y})`}>
                              {/* Small. It is a note on a drawing, not a
                                  heading - it was set larger than the
                                  building's own dimensions. */}
                              <text x={at.x} y={at.y}
                                textAnchor="middle" fontSize={effPuf * 0.62} fill="#a1a1aa"
                                fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                                letterSpacing={effPuf * 0.03}
                                stroke="#000" strokeWidth={effPuf * 0.16} paintOrder="stroke">
                                {stroke.label.toUpperCase()} &middot; {Math.round(stroke.lf)}&apos;
                              </text>
                              {/* Whatever the estimator called it, on its own line
                                  under the name rather than run on after it. */}
                              {stroke.note && (
                                <text x={at.x} y={at.y + effPuf * 0.78}
                                  textAnchor="middle" fontSize={effPuf * 0.55} fill="#71717a"
                                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                                  letterSpacing={effPuf * 0.03}
                                  stroke="#000" strokeWidth={effPuf * 0.14} paintOrder="stroke">
                                  {stroke.note.toUpperCase()}
                                </text>
                              )}
                            </g>
                          )}
                        </>
                      );
                    })()}
                    {/*
                      * A lone stroke's legs and braces. A stroke the engine
                      * chained is drawn with the engine's walls above - ticks,
                      * bays by kind, tails and all - so nothing is drawn twice.
                      */}
                    {!computed?.fromEngine && computed?.legs.slice(0, -1).map((leg, i) => {
                      const next = computed.legs[i + 1];
                      if (!next) return null;
                      const rdx = run.b.x - run.a.x, rdy = run.b.y - run.a.y;
                      const rlen = Math.hypot(rdx, rdy) || 1;
                      const al = { x: rdx / rlen, y: rdy / rlen };
                      const nx = leg.tickTip.x - leg.wallPoint.x, ny = leg.tickTip.y - leg.wallPoint.y;
                      const nlen = Math.hypot(nx, ny) || 1;
                      const nrm = { x: nx / nlen, y: ny / nlen };
                      const cx = (leg.wallPoint.x + next.wallPoint.x) / 2;
                      const cy = (leg.wallPoint.y + next.wallPoint.y) / 2;
                      const bp = Math.hypot(next.wallPoint.x - leg.wallPoint.x, next.wallPoint.y - leg.wallPoint.y);
                      const hb = bp * 0.3;
                      return (
                        <line key={`dbrace-${i}`}
                          x1={cx - al.x * hb + nrm.x * nlen * 0.15} y1={cy - al.y * hb + nrm.y * nlen * 0.15}
                          x2={cx + al.x * hb + nrm.x * nlen * 0.9} y2={cy + al.y * hb + nrm.y * nlen * 0.9}
                          stroke={LAYOUT_INK} strokeWidth="0.7" opacity="0.5" />
                      );
                    })}
                    {!computed?.fromEngine && computed?.legs.map((leg, i) => {
                      // A drawn run carries its own height, so its frame count
                      // is its own - not the elevation's.
                      const reach = getBackendSettings().scaffold.workerReachHeight ?? 6;
                      const jack = screwJackMaxExtensionIn;
                      const tall = Math.max(1, computeFrameMakeup(Math.max(0, run.heightFt - reach), jack).frameTall);
                      return (
                        <g key={i}>
                          <line x1={leg.wallPoint.x} y1={leg.wallPoint.y} x2={leg.tickTip.x} y2={leg.tickTip.y}
                            stroke={LAYOUT_INK} strokeWidth={1.8} strokeLinecap="square" />
                          <text x={leg.labelPoint.x} y={leg.labelPoint.y}
                            textAnchor="middle" dominantBaseline="middle" opacity="0.9"
                            fill={LAYOUT_INK}
                            style={{
                              fontSize: legLabelSize(scaffoldWidthFt * effPuf),
                              fontFamily: "'Didact Gothic', var(--font-fira-code), ui-monospace, sans-serif",
                            }}>{tall}</text>
                        </g>
                      );
                    })}
                    <text x={(run.a.x+run.b.x)/2} y={(run.a.y+run.b.y)/2-4} textAnchor="middle"
                      fontSize="4.5" fill={LAYOUT_INK} fontFamily="monospace"
                      stroke="#000" strokeWidth="1.4" paintOrder="stroke">
                      {Math.round(computed?.lengthFt ?? 0)}&apos; x {run.heightFt}&apos;
                    </text>
                  </g>
                );
              })}

              {runStart && runEnd && (
                <g>
                  <line x1={runStart.x} y1={runStart.y} x2={runEnd.x} y2={runEnd.y}
                    stroke="#f97316" strokeWidth={1.4} strokeDasharray="3,2" />
                  {/* Crosshair on both ends. A line you are drawing should say
                      exactly where it will land, not roughly. */}
                  {[runStart, runEnd].map((p, i) => (
                    <g key={i}>
                      <line x1={p.x - 4} y1={p.y} x2={p.x + 4} y2={p.y} stroke="#f97316" strokeWidth={0.8} />
                      <line x1={p.x} y1={p.y - 4} x2={p.x} y2={p.y + 4} stroke="#f97316" strokeWidth={0.8} />
                      <circle cx={p.x} cy={p.y} r={1.6} fill="none" stroke="#f97316" strokeWidth={0.6} />
                    </g>
                  ))}
                  <text x={(runStart.x + runEnd.x) / 2} y={(runStart.y + runEnd.y) / 2 - 4}
                    textAnchor="middle" fontSize="4.5" fill="#f97316" fontFamily="monospace"
                    stroke="#000" strokeWidth="1.4" paintOrder="stroke">
                    {(Math.hypot(runEnd.x - runStart.x, runEnd.y - runStart.y) / Math.max(effPuf, 0.0001)).toFixed(1)}&apos;
                  </text>
                </g>
              )}

              {measurements.map((m, i) => (
                <g key={`meas${i}`}>
                  <line x1={m.a.x} y1={m.a.y} x2={m.b.x} y2={m.b.y} stroke="#22d3ee" strokeWidth={1.2} />
                  <circle cx={m.a.x} cy={m.a.y} r={1.6} fill="#22d3ee" />
                  <circle cx={m.b.x} cy={m.b.y} r={1.6} fill="#22d3ee" />
                  <text x={(m.a.x+m.b.x)/2} y={(m.a.y+m.b.y)/2-3} textAnchor="middle"
                    fontSize="4.5" fill="#22d3ee" fontFamily="monospace" fontWeight="bold"
                    stroke="#000" strokeWidth="1.4" paintOrder="stroke">{m.ft}&apos;</text>
                </g>
              ))}

              {measureFrom && measureTo && (
                <line x1={measureFrom.x} y1={measureFrom.y} x2={measureTo.x} y2={measureTo.y}
                  stroke="#22d3ee" strokeWidth={1.2} strokeDasharray="3,2" />
              )}

              {/*
                * The wall comes from the engine, not from a second lookup.
                * Re-deriving it here by index was how legs ended up drawn
                * against the wrong wall whenever a jog had been absorbed.
                */}
              {showScaffold && scaleOk && allSegmentLegs.map(({ segIndex, legs, bays: segBays, lead, tail, brackets, bracketReachFt, a: segStart, b: segEnd, normal }) => {
                if (!segStart || !segEnd) return null;
                const dx = segEnd.x - segStart.x, dy = segEnd.y - segStart.y, len = Math.sqrt(dx * dx + dy * dy);
                const wg = 1 * effPuf, tl = scaffoldWidthFt * effPuf;
                const sl = legs;
                const al = len > 0 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };

                return (
                  <g key={`seg-${segIndex}`} fill={LAYOUT_INK} stroke={LAYOUT_INK} strokeLinecap="square" opacity="0.9">
                    {/*
                      * The pedestrian tunnel. The canopy frame is 6' wide
                      * against a 3' scaffold, so it hangs past the outer leg
                      * out over the walkway - and that overhang is what is
                      * drawn, in yellow, because it is the part of the plan
                      * that is canopy frame and nothing else. The bay itself
                      * is washed the same colour so the run reads at a glance.
                      */}
                    {sl.slice(0, -1).map((leg, i) => {
                      const next = sl[i + 1]; if (!next) return null;
                      if (!tunnelBayKeys.has(`${segIndex}-${i}`)) return null;
                      if (deletedLegKeys.has(`${segIndex}-${i}`) || deletedLegKeys.has(`${segIndex}-${i + 1}`)) return null;
                      const o1 = legOffsets[`${segIndex}-${i}`] ?? { dx: 0, dy: 0 };
                      const o2 = legOffsets[`${segIndex}-${i + 1}`] ?? { dx: 0, dy: 0 };
                      const over = (CANOPY.widthFt - scaffoldWidthFt) * effPuf;
                      const a1 = { x: leg.tickTip.x + o1.dx, y: leg.tickTip.y + o1.dy };
                      const b1 = { x: next.tickTip.x + o2.dx, y: next.tickTip.y + o2.dy };
                      const a2 = { x: a1.x + normal.x * over, y: a1.y + normal.y * over };
                      const b2 = { x: b1.x + normal.x * over, y: b1.y + normal.y * over };
                      const w1 = { x: leg.wallPoint.x + o1.dx, y: leg.wallPoint.y + o1.dy };
                      const w2 = { x: next.wallPoint.x + o2.dx, y: next.wallPoint.y + o2.dy };
                      return (
                        <g key={`tunnel-${i}`}>
                          {/* Barely a tint: enough to follow the run, never enough to sit on the counts. */}
                          <polygon points={`${w1.x},${w1.y} ${w2.x},${w2.y} ${b2.x},${b2.y} ${a2.x},${a2.y}`}
                            fill={TUNNEL_INK} fillOpacity="0.05" stroke="none" />
                          {/* The canopy's outer line, where the overhang ends. */}
                          <line x1={a2.x} y1={a2.y} x2={b2.x} y2={b2.y} stroke={TUNNEL_INK} strokeWidth="0.8" strokeOpacity="0.55" />
                        </g>
                      );
                    })}
                    {/*
                      * And the canopy leg itself: each tick carries on in
                      * yellow past its white tip, the three feet the canopy
                      * frame hangs out over the walkway. The leg is what the
                      * estimator reads on a plan, so that is what is marked.
                      */}
                    {sl.map((leg, i) => {
                      if (deletedLegKeys.has(`${segIndex}-${i}`)) return null;
                      if (!tunnelBayKeys.has(`${segIndex}-${i}`) && !tunnelBayKeys.has(`${segIndex}-${i - 1}`)) return null;
                      const off = legOffsets[`${segIndex}-${i}`] ?? { dx: 0, dy: 0 };
                      const t = { x: leg.tickTip.x + off.dx, y: leg.tickTip.y + off.dy };
                      /*
                       * The frame count sits a foot past the tick, so the
                       * canopy leg breaks around it: a stub off the tick, the
                       * count, then the rest of the leg out to the overhang.
                       */
                      const at = (ft: number) => ({ x: t.x + normal.x * effPuf * ft, y: t.y + normal.y * effPuf * ft });
                      const overFt = CANOPY.widthFt - scaffoldWidthFt;
                      const p0 = at(0), p1 = at(Math.min(0.45, overFt)), p2 = at(Math.min(2.1, overFt)), p3 = at(overFt);
                      return (
                        <g key={`canopy-tick-${i}`} stroke={TUNNEL_INK} strokeWidth="1.8" strokeLinecap="square">
                          <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} />
                          {overFt > 2.1 && <line x1={p2.x} y1={p2.y} x2={p3.x} y2={p3.y} />}
                        </g>
                      );
                    })}
                    {/* Cross braces — skipped if either connected leg has
                        broken free from the parallel track (see
                        isLegBrokenFree above) */}
                    {sl.slice(0, -1).map((leg, i) => {
                      const next = sl[i + 1]; if (!next) return null;
                      if (isLegBrokenFree(segIndex, i) || isLegBrokenFree(segIndex, i + 1)) return null;
                      const o1 = legOffsets[`${segIndex}-${i}`] ?? { dx: 0, dy: 0 };
                      const o2 = legOffsets[`${segIndex}-${i + 1}`] ?? { dx: 0, dy: 0 };
                      /*
                       * A bastard bay. No cross brace is made to fit an odd
                       * length, so none is drawn - it is marked back point to
                       * back point with a dashed line instead, which is how
                       * the foreman is told this one bay is built differently
                       * before he gets there and finds out.
                       */
                      /*
                       * A wedge between square bays on a curve. No brace -
                       * the two frames are not parallel - it is planked
                       * across, so it is drawn as the planked gap it is.
                       */
                      if (segBays?.[i]?.kind === "rail") {
                        return (
                          <polygon key={`wedge-${i}`}
                            points={`${leg.wallPoint.x + o1.dx},${leg.wallPoint.y + o1.dy} ${leg.tickTip.x + o1.dx},${leg.tickTip.y + o1.dy} ${next.tickTip.x + o2.dx},${next.tickTip.y + o2.dy} ${next.wallPoint.x + o2.dx},${next.wallPoint.y + o2.dy}`}
                            fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeWidth="0.5" opacity="0.6" />
                        );
                      }
                      if (segBays?.[i]?.kind === "bastard") {
                        return (
                          <line key={`bastard-${i}`}
                            x1={leg.tickTip.x + o1.dx} y1={leg.tickTip.y + o1.dy}
                            x2={next.tickTip.x + o2.dx} y2={next.tickTip.y + o2.dy}
                            strokeWidth="0.8" strokeDasharray="4,3" opacity="0.75" />
                        );
                      }
                      const cx = (leg.wallPoint.x + o1.dx + next.wallPoint.x + o2.dx) / 2;
                      const cy = (leg.wallPoint.y + o1.dy + next.wallPoint.y + o2.dy) / 2;
                      const bp = Math.sqrt((next.wallPoint.x - leg.wallPoint.x) ** 2 + (next.wallPoint.y - leg.wallPoint.y) ** 2);
                      const hb = bp * 0.3;
                      return (
                        <line key={`brace-${i}`}
                          x1={cx - al.x * hb + normal.x * wg * 0.5} y1={cy - al.y * hb + normal.y * wg * 0.5}
                          x2={cx + al.x * hb + normal.x * (wg + tl) * 0.9} y2={cy + al.y * hb + normal.y * (wg + tl) * 0.9}
                          strokeWidth="0.7" opacity="0.5" />
                      );
                    })}
                    {/* Tick lines - one per leg the engine listed, turnaround frames included */}
                    {sl.map((leg, i) => {
                      const k = `${segIndex}-${i}`;
                      if (deletedLegKeys.has(k)) return null;
                      if (!isFiniteNumber(leg.wallPoint.x)) return null;
                      const sel = selectedLegKey === k;
                      const ft = overriddenFC[k] ?? getFrameTallForLeg(segIndex, i);
                      const off = legOffsets[k] ?? { dx: 0, dy: 0 };
                      const wp = { x: leg.wallPoint.x + off.dx, y: leg.wallPoint.y + off.dy };
                      const tp = { x: leg.tickTip.x + off.dx, y: leg.tickTip.y + off.dy };
                      const lp = { x: leg.labelPoint.x + off.dx, y: leg.labelPoint.y + off.dy };
                      return (
                        <g key={k}>
                          {editMode && <circle cx={(wp.x + tp.x) / 2} cy={(wp.y + tp.y) / 2} r={tl * 0.55}
                            fill={sel ? "rgba(249,115,22,0.18)" : "rgba(249,115,22,0.04)"}
                            stroke={sel ? "#f97316" : "rgba(249,115,22,0.25)"}
                            strokeWidth={sel ? "1.5" : "0.7"} strokeDasharray={sel ? "none" : "3,2"} />}
                          <line x1={wp.x} y1={wp.y} x2={tp.x} y2={tp.y}
                            strokeWidth={sel ? "2.5" : "1.8"} stroke={sel ? "#f97316" : LAYOUT_INK} />
                          <text x={lp.x} y={lp.y}
                            opacity="0.9" textAnchor="middle" dominantBaseline="middle"
                            fill={sel ? "#f97316" : LAYOUT_INK}
                            style={{
                              cursor: editMode ? "pointer" : "default",
                              fontSize: legLabelSize(tl),
                              fontFamily: "'Didact Gothic', var(--font-fira-code), ui-monospace, sans-serif",
                              fontWeight: 400,
                            }}>{ft}</text>
                        </g>
                      );
                    })}
                    {/*
                      * The bay out of a corner leg the arriving run landed on.
                      * That leg is drawn with the arriving run; this run owns
                      * the bay, so it is braced or dashed from here.
                      */}
                    {lead && sl[0] && (() => {
                      const first = sl[0];
                      const d = lead.lengthFt * effPuf;
                      const c0 = { x: first.wallPoint.x - al.x * d, y: first.wallPoint.y - al.y * d };
                      const c1 = { x: first.tickTip.x - al.x * d, y: first.tickTip.y - al.y * d };
                      if (lead.kind === "bastard") {
                        return <line x1={c1.x} y1={c1.y} x2={first.tickTip.x} y2={first.tickTip.y}
                          strokeWidth="0.8" strokeDasharray="4,3" opacity="0.75" />;
                      }
                      const cx = (c0.x + first.wallPoint.x) / 2, cy = (c0.y + first.wallPoint.y) / 2, hb = d * 0.3;
                      return <line x1={cx - al.x * hb + normal.x * wg * 0.5} y1={cy - al.y * hb + normal.y * wg * 0.5}
                        x2={cx + al.x * hb + normal.x * (wg + tl) * 0.9} y2={cy + al.y * hb + normal.y * (wg + tl) * 0.9}
                        strokeWidth="0.7" opacity="0.5" />;
                    })()}
                    {/*
                      * Brackets in front of a followed inset. The legs stay on
                      * the main line; each bracket hooks off its leg and
                      * reaches in to a foot off the inset wall.
                      */}
                    {brackets && bracketReachFt ? sl.map((leg, i) => {
                      const k = `${segIndex}-${i}`;
                      if (deletedLegKeys.has(k)) return null;
                      const off = legOffsets[k] ?? { dx: 0, dy: 0 };
                      const wp = { x: leg.wallPoint.x + off.dx, y: leg.wallPoint.y + off.dy };
                      const reach = bracketReachFt * effPuf;
                      const hook = { x: wp.x - normal.x * reach, y: wp.y - normal.y * reach };
                      const lip = { x: hook.x + al.x * effPuf * 0.8, y: hook.y + al.y * effPuf * 0.8 };
                      return (
                        <g key={`bracket-${k}`} opacity="0.9">
                          <line x1={wp.x} y1={wp.y} x2={hook.x} y2={hook.y} strokeWidth="1.4" />
                          <line x1={hook.x} y1={hook.y} x2={lip.x} y2={lip.y} strokeWidth="1.4" />
                        </g>
                      );
                    }) : null}
                    {/*
                      * The tail of the run, exactly as the engine hands it
                      * back and never diagonal: a planked gap straight on to
                      * the next run's deck, the strip across to a deck lying
                      * alongside, or the bay into a followed inset's first
                      * leg. A planked gap has no tick on it, because there is
                      * no leg there - that is the whole point of it.
                      */}
                    {tail && (() => {
                      const { a0, a1, b0, b1 } = tail;
                      if (![a0, a1, b0, b1].every(isFinitePoint)) return null;
                      if (tail.isBay) {
                        if (tail.kind === "bastard") {
                          return <line x1={a1.x} y1={a1.y} x2={b1.x} y2={b1.y}
                            strokeWidth="0.8" strokeDasharray="4,3" opacity="0.75" />;
                        }
                        return (
                          <g opacity="0.5">
                            <line x1={a0.x} y1={a0.y} x2={b1.x} y2={b1.y} strokeWidth="0.7" />
                            <line x1={a1.x} y1={a1.y} x2={b0.x} y2={b0.y} strokeWidth="0.7" />
                          </g>
                        );
                      }
                      return (
                        <g opacity="0.45">
                          <line x1={a0.x} y1={a0.y} x2={b0.x} y2={b0.y} strokeWidth="0.7" />
                          <line x1={a1.x} y1={a1.y} x2={b1.x} y2={b1.y} strokeWidth="0.7" />
                        </g>
                      );
                    })()}
                  </g>
                );
              })}

              {/* Live dimension guides while dragging a tick — dashed lines
                  to each adjacent leg for visual reference. The actual
                  measurements render in the HTML popup below at a fixed,
                  always-readable size (in-SVG text scaled with the drawing
                  and became unreadable when zoomed out). */}
              {dragDimensions?.map((d, i) => (
                <g key={`dim-${i}`} pointerEvents="none">
                  <line x1={d.a.x} y1={d.a.y} x2={d.b.x} y2={d.b.y}
                    stroke="#f97316" strokeWidth={effPuf * 0.09} strokeDasharray={`${effPuf * 0.4},${effPuf * 0.25}`} opacity="0.95" />
                  <circle cx={d.b.x} cy={d.b.y} r={effPuf * 0.18} fill="#f97316" opacity="0.9" />
                </g>
              ))}

              {/* Edit popup */}
            </svg>

            {/* Edit popup — HTML overlay with real HTML buttons. The old
                version drew this inside the SVG with SVG onClick handlers,
                which provably never fire in this environment (HTML buttons
                do). Positioned by
                converting the selected tick's viewBox coords to container
                pixels with the same letterbox-aware transform the native
                hit-testing uses. */}
            {editMode && selectedLegKey && (() => {
              const [si, li] = selectedLegKey.split("-").map(Number);
              const seg = allSegmentLegs.find(s => s.segIndex === si);
              const legs = seg?.legs ?? [];
              const leg = legs[li]; if (!leg) return null;
              const svg = svgRef.current; if (!svg) return null;
              const off = legOffsets[selectedLegKey] ?? { dx: 0, dy: 0 };
              const vb = svg.viewBox.baseVal;
              const r = svg.getBoundingClientRect();
              const host = svg.parentElement?.getBoundingClientRect() ?? r;
              const scale = Math.min(r.width / vb.width, r.height / vb.height);
              const offX = (r.width - vb.width * scale) / 2 + (r.left - host.left);
              const offY = (r.height - vb.height * scale) / 2 + (r.top - host.top);
              const px = (leg.tickTip.x + off.dx - vb.x) * scale + offX;
              const py = (leg.tickTip.y + off.dy - vb.y) * scale + offY;
              const fc = overriddenFC[selectedLegKey] ?? frameTall;
              return (
                <div className="absolute z-40 flex flex-col items-center gap-0.5"
                  style={{ left: Math.max(4, Math.min(px - 40, (host.width || 300) - 84)), top: py + 30 }}>
                  {/* Slim pill — neutral outline, bright orange only on the remove icon */}
                  <div className="flex items-center justify-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-1 min-w-[76px]">
                    <button onClick={() => setOverriddenFC(p => ({ ...p, [selectedLegKey]: Math.max(1, (p[selectedLegKey] ?? frameTall) - 1) }))}
                      className="flex items-center justify-center text-zinc-400 hover:text-white">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
                    </button>
                    <span className="text-[11px] font-mono font-bold text-zinc-100 min-w-[14px] text-center">{fc}</span>
                    <button onClick={() => setOverriddenFC(p => ({ ...p, [selectedLegKey]: (p[selectedLegKey] ?? frameTall) + 1 }))}
                      className="flex items-center justify-center text-zinc-400 hover:text-white">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                    </button>
                    <span className="w-px h-3 bg-zinc-700 mx-0.5" />
                    <button onClick={() => { setDeletedLegKeys(p => { const n = new Set(p); n.add(selectedLegKey); return n; }); setSelectedLegKey(null); }}
                      className="flex items-center justify-center text-orange-500 hover:text-orange-400">
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
                    </button>
                  </div>
                  {/* Live spacing readout while dragging — plain floating
                      text, no background/border, matches pill width */}
                  {dragDimensions && dragDimensions.length > 0 && (
                    <div className="flex items-center justify-center gap-1 min-w-[76px]">
                      {dragDimensions.map((d, i) => (
                        <Fragment key={i}>
                          {i > 0 && <span className="w-px h-2 bg-zinc-700" />}
                          <span className="text-[7px] font-mono font-bold text-orange-300 whitespace-nowrap">
                            {Math.floor(d.feet)}&apos;-{Math.round((d.feet % 1) * 12)}&quot;
                          </span>
                        </Fragment>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
            </div>
          </div>

          {/* Right sidebar — configuration + stats, out of the way of the drawing */}
          {configColumn}
        </section>
        )}

        {/* ── Tab: Section View & Frame Configuration ──────────────────── */}
        {activeMainTab === "section" && hasAnySectionTrace && (
        <section className="flex w-full overflow-hidden">
          {/*
            * The section gets the whole width. Frame Configuration Options had a
            * column of its own offering alternates nobody chose between; the
            * optimal configuration now sits at the top of Materials at this
            * Section in the right-hand column, and the editing tools live in a
            * slim column inside the drawing.
            */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <div className="border-b border-zinc-900 bg-[#0b0b0b] px-3 py-2 flex-shrink-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-400">Section View</p>
            </div>
            {/*
              * Every cut the estimator traced. A job can have several and they
              * share nothing - not the profile, not the scale, not the drawing.
              */}
            {(elevation?.sectionViews?.length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-1 border-b border-zinc-900 bg-black px-3 py-2">
                {(elevation?.sectionViews ?? []).map(sv => (
                  <button key={sv.id} onClick={() => setActiveSectionId(sv.id)}
                    className={`rounded-lg border px-2.5 py-1 text-[9px] font-bold transition ${
                      (activeSectionId ?? elevation?.sectionViews?.[0]?.id) === sv.id
                        ? "border-emerald-500 bg-emerald-500 text-black"
                        : "border-zinc-800 text-zinc-400 hover:border-emerald-500/40"
                    }`}>
                    {sv.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 overflow-hidden" style={{ minHeight: 0 }}>
              {(elevation?.sectionViews?.length ?? 0) > 0 ? (
                /* korban-section-print is what the sheet copies at print time. */
                <div className="korban-section-print h-full w-full">
                <SectionDrawing
                  section={(elevation?.sectionViews ?? []).find(
                    sv => sv.id === (activeSectionId ?? elevation?.sectionViews?.[0]?.id),
                  ) ?? null}
                  scaffoldWidthFt={scaffoldWidthFt}
                  planksPerDeck={planksPerBayForWidth(scaffoldWidthFt)}
                  workerReachFt={workerReachHeight}
                  screwJackMaxIn={screwJackMaxExtensionIn}
                  onSave={handleSaveSection}
                  onSideChange={handleSectionSide}
                  onSummary={setSectionSummary}
                />
                </div>
              ) : (
              <SectionViewPanel
                wallOutline={sectionWallOutline}
                wallOffset={wallOffset}
                frameTall={frameTall}
                scaffoldWidthFt={scaffoldWidthFt}
                scaffoldSide={scaffoldSide}
                draftingAdditions={draftingAdditions}
                onDropPiece={handleDropDraftingPiece}
                onRemovePiece={handleRemoveDraftingPiece}
                onToggleSide={handleToggleScaffoldSide}
                sectionType={sectionType}
                isExpanded={sectionExpanded}
                onToggleExpand={() => setSectionExpanded(v => !v)}
              />
              )}
            </div>
          </div>

          {configColumn}
        </section>
        )}
          </div>
        </div>

        {/* ── Persistent right column — 3D model, always mounted & rotating,
              with the Total Project Material List beneath it ─────────── */}
        <div className="flex flex-col flex-shrink-0 overflow-hidden" style={{ width: "30%" }}>
          {/* Not on the section tab - it has its own drawing, and dropping the
              model lifts the material lists to the top of the column. */}
          {tier.model3d && activeMainTab !== "section" && (
          <div className="flex flex-col flex-shrink-0" style={{ height: "55%" }}>
            <div className="border-b border-zinc-900 bg-[#0b0b0b] px-3 py-2 flex-shrink-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-orange-400">3D Scaffold Model</p>
            </div>
            <div className="flex-1 overflow-hidden" style={{ minHeight: 0 }}>
              {mounted && !hasPlan && drawnRuns.length === 0 && (
                <div className="flex h-full items-center justify-center p-4 text-center">
                  <p className="max-w-[16rem] text-[11px] leading-[1.6] text-zinc-600">
                    Nothing laid out yet, so there is no building to model.
                  </p>
                </div>
              )}
              {mounted && (hasPlan || drawnRuns.length > 0) && (
                <ScaffoldModel3D model={scaffoldModel} onCapture={setModelViews} />
              )}
            </div>
          </div>
          )}

          {/*
            * This section's own materials, above the project's - only while a
            * section is on screen. The optimal frame configuration leads it:
            * the one leg this cut calls for, from its own traced height.
            */}
          {activeMainTab === "section" && sectionSummary && (
            <div className="flex-shrink-0 border-b-4 border-zinc-900 px-4 pt-3 pb-2" style={{ maxHeight: "55%", overflowY: "auto" }}>
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-400">
                  Materials at {sectionSummary.label}
                </p>
                <span className="font-mono text-[9px] text-zinc-600">
                  {Math.floor(sectionSummary.heightFt)}&apos;-{Math.round((sectionSummary.heightFt % 1) * 12)}&quot; wall
                </span>
              </div>

              <div className="mt-2 rounded-lg border border-orange-500/30 bg-orange-500/5 px-2.5 py-2">
                <p className="text-[8.5px] font-bold uppercase tracking-[0.16em] text-orange-300">
                  Optimal &middot; {sectionSummary.frameTall} frame{sectionSummary.frameTall === 1 ? "" : "s"} per leg
                </p>
                {sectionSummary.pieces.map(piece => (
                  <div key={piece.label} className="mt-1 flex justify-between text-[9.5px]">
                    <span className="text-zinc-400">{piece.label} frame</span>
                    <span className="font-mono text-zinc-300">&times; {piece.qty}</span>
                  </div>
                ))}
              </div>

              <div className="mt-2 space-y-1">
                {sectionSummary.materials.map(row => (
                  <div key={`${row.kind}-${row.partNo}`} className="flex items-center gap-2 rounded border border-zinc-900 bg-black px-2 py-1">
                    <span className="w-14 flex-shrink-0 font-mono text-[8.5px] text-orange-400">{row.partNo}</span>
                    <span className="flex-1 truncate text-[9.5px] capitalize text-zinc-500">
                      {getStockItem(row.partNo)?.description ?? row.kind}
                    </span>
                    <span className="font-mono text-[10px] font-bold text-orange-300">{row.qty}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Clear separation between the 3D view and the material list */}
          <div className="border-t-4 border-zinc-900 flex-1 overflow-y-auto min-h-0">
            <div className="px-4 pt-3 pb-1 flex items-center justify-between">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">Total Project Material List</p>
              <a href="/inventory/load-list" className="text-[9px] text-orange-400 hover:text-orange-300">Full Load List →</a>
            </div>
            <div className="px-4 pb-4 space-y-1">
              {[
                // Same source as everywhere else. See the note on the other
                // material panel for why these were not typed in here.
                ...readLedger(elevation).map(row => ({
                  partNo: row.partNo,
                  description: getStockItem(row.partNo)?.description ?? row.partNo,
                  qty: row.qty,
                })),
              // A part nobody is buying does not belong on a material list.
              // The bracket line printed on every job, blank, whether or not
              // a single bracket had been placed.
              ].filter(item => (item.qty ?? 0) > 0).map(item => (
                <div key={item.partNo} className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 transition ${item.qty > 0 ? "border-orange-500/25 bg-orange-500/5" : "border-zinc-900 bg-black"}`}>
                  <span className="text-[8px] font-mono text-orange-400 w-12 flex-shrink-0">{item.partNo}</span>
                  <span className="text-[9px] text-zinc-500 flex-1 truncate">{item.description}</span>
                  <span className={`font-mono text-[10px] font-bold ${item.qty > 0 ? "text-orange-300" : "text-zinc-700"}`}>
                    {item.qty > 0 ? item.qty.toLocaleString() : "—"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      )}
    </main>
  );
}
