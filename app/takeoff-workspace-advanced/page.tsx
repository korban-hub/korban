"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { KorbanHeader, KorbanTriangle, type KorbanGuidanceFlag, type KorbanGuidanceStep, type KorbanMenuLink, type KorbanTrianglePrompt } from "@/components/korban";
import {
  switchElevationTier,
  calculateQuantityEngine,
  type StoredHighlight,
  courtyardQuantities,
  createProject,
  updateActiveProject,
  parseFeetInches, alignElevationTier, alignOverlayRows, readTier,
  assignStrokeFaces, groupStrokesByFace, strokeDisplayName, FACE_ORDER, computeFrameMakeup, DEPTH_ORDER, getActiveElevation, getActiveProject, getEstimateDepth, planksPerBayForWidth, saveActiveElevation, setEstimateDepth, type EstimateDepth } from "@/lib/projectStore";
import { clearPlanSheet, loadPlanSheet, savePlanPage, savePlanSheet } from "@/lib/planStore";
import { classifySheet, isPlanTag, usefulSheets, type SheetGuess } from "@/lib/sheetIndex";
import { carryStroke, floatPoint, floatSector, joinSectors, joinedStrokes, joinStrokePages, nextMatchLetter, openMatchLetters, openStrokeLetters, type MatchSector } from "@/lib/matchLines";
import { getBackendSettings } from "@/lib/backendStore";
import QuickBidForm from "@/components/quick-bid-form";

// -- Types --------------------------------------------------------------------
/* Roof Plan sits with the plans: it is often the cleanest perimeter in the
   set, and anything traced off it draws dashed because it is a line above. */
type PageTag        = "Floor Plan" | "Roof Plan" | "Elevation View" | "Section View";
type ActiveTab      = "floor" | "elevation" | "section";
/** Top-level tabs are now bid depths; tools live as panels inside each. */
type DepthTab       = "quick-bid" | "full-bid" | "korban-bid";
type Pt             = { x: number; y: number };
type ScaffoldWidth  = "3'" | "3'-6\"" | "5'";

type ScaleState = {
  locked: boolean; label: string; pageUnitsPerFoot: number | null;
  point1: Pt|null; point2: Pt|null; pickingPoint: 1|2|null; measurementInput: string;
  /** Read off the title block and awaiting a nod, rather than measured here. */
  fromSheet?: boolean;
  /** Where a locked scale came from: the sheet's printed note, or two picked points. */
  source?: "sheet" | "points";
  /** A printed scale that has been proven against a dimension on the sheet. */
  checked?: boolean;
  /** The sheet it was locked on. A scale belongs to its sheet. */
  page?: number;
  /** Saved before the printed-scale correction, and looks like it needs setting again. */
  stale?: boolean;
};

/** What is kept of a locked scale when the job is saved. */
type SavedScale = { pageUnitsPerFoot: number; label: string; source: "sheet" | "points"; checked: boolean };

type ExtractedPage = { id: string; pageNumber: number; tag: PageTag; thumbnail: string; scale: ScaleState; };

type FloorLevel = {
  id: string; levelName: string; isKeyFloor: boolean;
  linealFeet: number; color: string;
  /** Traced off a roof plan - the line above, so it draws dashed. */
  fromRoofPlan?: boolean;
  tracePoints: Pt[]; traceClosed: boolean; traceMode: boolean; stored: boolean;
  /**
   * Per-level anchor point - a fixed feature (column, corner, grid
   * intersection) that appears on every level's sheet. All levels get
   * shifted so their reference points coincide, which is what makes
   * floors traced from different pages stack correctly.
   */
  refPoint: Pt | null;
  /**
   * The other closed outlines of this level.
   *
   * A breezeway cuts a ground floor into two buildings that are still one
   * level. `tracePoints` is the outline being worked; these are the ones
   * already finished. Together they are the level: one name, one reference
   * point, footage added up.
   */
  portions: Pt[][];
  /*
   * Match lines.
   *
   * A floor cut along a match line is drawn on two sheets, or four. Each
   * piece is an outline like any other portion - it just lives on a sheet of
   * its own - and the edge along the cut is marked with a letter. These sit
   * beside `portions` and `tracePoints` rather than inside them, so a level
   * that was never split carries none of it.
   */
  /** The sheet each portion was traced on. */
  portionPages?: number[];
  /** Each portion's marked edges: edge index to letter. */
  portionMatches?: Record<number, string>[];
  /** The sheet the outline being worked was traced on. */
  tracePage?: number;
  /** Its marked edges. */
  traceMatches?: Record<number, string>;
  /** The sheet the reference point was picked on. */
  refPage?: number;
};

type ElevGripArea = {
  id: string; areaIndex: number;
  rect: { x:number; y:number; w:number; h:number }|null;
  lf: number; heightFt: number; frameTall: number; legs: number; bayCount: number;
  stored: boolean;
  /**
   * Which floors this gripped region actually spans. The grip already
   * measures the height; these say which levels that measurement
   * corresponds to - the missing link that lets Korban derive a run's
   * base elevation (e.g. a podium wall tagged From: Level 4 starts at
   * whatever height the Level 1-4 grip measured). Null = untagged,
   * which behaves exactly as before: ground to top of grip.
   */
  fromLevelId: string | null;
  toLevelId: string | null;
  /** The height was typed, not gripped off the sheet. */
  manual?: boolean;
};

/**
 * An area that has been measured.
 *
 * It used to mean "has a box drawn on the sheet", which left out a height
 * typed by hand - and left out every area on a job that had been reopened,
 * because the box is never saved, only what it measured. Storing again after
 * a reload dropped them. The height is the measurement; the box is how one
 * way of taking it looks while it is being taken.
 */
const areaMeasured = (a: ElevGripArea) => a.heightFt > 0;

/** Feet and inches, to the nearest inch: 32.5 reads 32'-6". Nothing on an elevation is shown as a decimal. */
function feetInches(ft: number): string {
  const inches = Math.round(ft * 12);
  return `${Math.floor(inches / 12)}'-${inches % 12}"`;
}

type ElevationData = {
  direction: string;
  areas: ElevGripArea[];
};

type FrameItem = { partNo: string; description: string; qty: number; };

type SectionView = {
  id: string; label: string;
  /**
   * topOfWallDistance is the WALL'S OWN HEIGHT in feet. The top working deck
   * lands a worker's reach below it, which the frame engine subtracts. It is
   * not a clearance measurement - naming it "distance" is a holdover.
   */
  wallOffset: number; topOfWallDistance: number;
  frameWidth: ScaffoldWidth;
  wallOutline: Pt[]; wallComplete: boolean;
  /** Which side of the traced wall the scaffold sits on. Toggle appears once the wall outline is complete. */
  scaffoldSide: "left" | "right";
  frameMakeup: FrameItem[];
  totalLF: number; totalLegs: number; totalFrames: number; totalPlanks: number;
};

type DraftPiece = { id: string; type: string; x: number; y: number; };

/*
 * How much larger than the PDF's own size a sheet is drawn on screen.
 *
 * Every point picked on a sheet is measured on that drawing, so every scale
 * has to be in the drawing's units too. A printed scale is worked out at the
 * PDF's true size and was being used as it came - which made everything
 * measured against it read exactly this much long. One number, used both to
 * draw the sheet and to convert a printed scale, so they cannot drift apart.
 */
const RENDER_SCALE = 1.2;

/** How many full-size sheets stay drawn in memory at once. */
const RENDER_CACHE_SHEETS = 10;

/** A sheet whose short side is under this is almost certainly a reduced print. */
const FULL_SIZE_SHORT_SIDE_IN = 17;

/** How far a check dimension may miss and still count as a match. */
const SCALE_CHECK_TOLERANCE = 0.03;

/* Printed scales at the PDF's true size, in points per foot: what an
   uncorrected "confirmed" scale was saved as. Two picked points never land
   on one of these exactly. */
const RAW_PRINTED_SCALES = [
  ...[1/16, 3/32, 1/8, 3/16, 1/4, 3/8, 1/2, 3/4, 1, 1.5, 3].map(inches => 72 * inches),
  ...[10, 20, 30, 40, 50, 60, 100].map(feet => 72 / feet),
];
function looksUncorrected(puf: number): boolean {
  return RAW_PRINTED_SCALES.some(raw => Math.abs(raw - puf) < raw * 0.0005);
}

/*
 * Sheets the estimator dropped, so the index does not file them again.
 * Kept per job on this machine.
 */
const DROPPED_SHEETS_KEY = "korbanDroppedSheets";
function readDroppedSheets(projectId: string | undefined): string[] {
  if (!projectId || typeof window === "undefined") return [];
  try {
    const all = JSON.parse(window.localStorage.getItem(DROPPED_SHEETS_KEY) ?? "{}");
    return Array.isArray(all?.[projectId]) ? all[projectId] : [];
  } catch { return []; }
}
function writeDroppedSheets(projectId: string | undefined, change: (prev: string[]) => string[]) {
  if (!projectId || typeof window === "undefined") return;
  try {
    const all = JSON.parse(window.localStorage.getItem(DROPPED_SHEETS_KEY) ?? "{}") ?? {};
    all[projectId] = Array.from(new Set(change(Array.isArray(all[projectId]) ? all[projectId] : [])));
    window.localStorage.setItem(DROPPED_SHEETS_KEY, JSON.stringify(all));
  } catch { /* remembering is a convenience, not the work */ }
}
const sheetKey = (tag: string, pageNumber: number) => `${tag}|${pageNumber}`;

const DEFAULT_SCALE: ScaleState = { locked:false, label:"", pageUnitsPerFoot:null, point1:null, point2:null, pickingPoint:null, measurementInput:"", fromSheet:false };
const SECTION_LABELS = ["A-A","B-B","C-C","D-D"];
// Clockwise order
const ELEVATION_DIRS = ["North","East","South","West"];

/**
 * Level colours.
 *
 * The old set put orange next to amber, which on a dark plan at low zoom is
 * the same colour twice. These are spaced around the wheel so two traces are
 * never mistaken for each other, and any of them can be changed per level.
 */
const LEVEL_COLORS = ["#f97316","#22d3ee","#a855f7","#84cc16","#fb7185","#fbbf24"];

/** What a level can be changed to. Fixed, so the drawing stays coherent. */
const LEVEL_PALETTE = [
  "#f97316","#fb923c","#fbbf24","#84cc16","#22c55e","#14b8a6",
  "#22d3ee","#60a5fa","#a855f7","#e879f9","#fb7185","#f4f4f5",
];

function getFrameParts(width: ScaffoldWidth): FrameItem[] {
  const framePartNo = width==="5'"?"FO6L":width==="3'-6\""?"FO6L42":"FO6L3";
  const frame5PartNo = width==="5'"?"FM5":width==="3'-6\""?"FO5L42":"FO5L3";
  const frame3PartNo = width==="5'"?"FM5":width==="3'-6\""?"FM342":"FM33";
  return [
    { partNo:framePartNo,  description:`6'-4" H Frame ${width}`,  qty:0 },
    { partNo:frame5PartNo, description:`5' H Frame ${width}`,     qty:0 },
    { partNo:frame3PartNo, description:`3' H Frame ${width}`,     qty:0 },
    { partNo:"AL1S",       description:"Screw Jack w/ Base",      qty:0 },
    { partNo:"BP1",        description:"Fixed Base Plate",        qty:0 },
    { partNo:"B82",        description:"8x2 Cross Brace",         qty:0 },
    { partNo:"GR8",        description:"8' Guard Rail",           qty:0 },
    { partNo:"CPS",        description:"Coupling Pin",            qty:0 },
    { partNo:"BR12L",      description:"12\" Side Bracket",       qty:0 },
    { partNo:"BR20L",      description:"20\" Side Bracket",       qty:0 },
    { partNo:"BR30S",      description:"30\" Side Bracket",       qty:0 },
    { partNo:"WP10",       description:"10' Wood Plank",          qty:0 },
  ];
}

function newElevArea(areaIndex: number, direction: string): ElevGripArea {
  return { id:`${direction}-${areaIndex}-${Date.now()}`, areaIndex, rect:null, lf:0, heightFt:0, frameTall:0, legs:0, bayCount:0, stored:false, fromLevelId:null, toLevelId:null };
}

function makeElevData(dirs: string[]): ElevationData[] {
  return dirs.map(d => ({ direction:d, areas:[1,2,3].map(i=>newElevArea(i,d)) }));
}

/**
 * A courtyard reuses the exact same shape as building elevations, so all
 * the existing grip/tag logic works on it unchanged - it's just stored
 * and totalled separately. Faces default to N/E/S/W but the estimator
 * decides which are actually used; three walls and an open side is
 * common, so unused faces simply never get gripped.
 */
type Courtyard = { id: string; name: string; faces: ElevationData[] };

function makeCourtyard(index: number): Courtyard {
  const id = `courtyard-${index}-${Date.now()}`;
  return {
    id,
    name: `Courtyard ${index}`,
    faces: ELEVATION_DIRS.map(d => ({ direction: d, areas: [1,2,3].map(i => newElevArea(i, `${id}-${d}`)) })),
  };
}

const TAB_TAGS: Record<ActiveTab,PageTag> = { floor:"Floor Plan", elevation:"Elevation View", section:"Section View" };

/**
 * A colour per level, so a stepped building reads at a glance.
 *
 * Amber is level one because that is the highlighter the rest of the page
 * uses; the others are distinct at a glance and hold up on a white sheet.
 */
const STROKE_LEVEL_COLORS = ["#fbbf24", "#38bdf8", "#a78bfa", "#34d399", "#fb7185", "#f472b6"];
function strokeLevelColor(level?: number) {
  return STROKE_LEVEL_COLORS[((level ?? 1) - 1) % STROKE_LEVEL_COLORS.length];
}
/**
 * Which sheet kinds a tab will show.
 *
 * The floor tab always takes roof plans as well as floor plans. In Full Bid
 * it takes the elevation sheets too, because that tier has no second tab to
 * put them on and the heights still have to be read off something - they sit
 * under the plans in the same strip, a scroll away.
 */
function tabAccepts(tab:ActiveTab, tag:PageTag, depth?:EstimateDepth) {
  if (tab === "floor") {
    return isPlanTag(tag) || (depth === "full-bid" && tag === "Elevation View");
  }
  return tag===TAB_TAGS[tab];
}

/** Plans first, elevations under them - the order the work is done in. */
const SHEET_STRIP_ORDER: PageTag[] = ["Floor Plan", "Roof Plan", "Elevation View", "Section View"];

const menuLinks: KorbanMenuLink[] = [
  { href:"/takeoff-workspace",        label:"Standard Takeoff"  },
  { href:"/takeoff-workspace-aerial", label:"Aerial Takeoff"    },
  { href:"/set-scaffold-v2",          label:"Set Scaffold"      },
];

/** Turns a width label into feet. "3'-6"" is 3.5, "5'" is 5. */
function parseFt(v: string): number {
  const feetInches = v.match(/(\d+)['\u2032]\s*-?\s*(\d+)/);
  if (feetInches) return parseInt(feetInches[1]) + parseInt(feetInches[2]) / 12;
  const n = parseFloat(v.replace(/[^0-9.]/g, ""));
  return isFinite(n) ? n : 0;
}

// Haversine-style pixel perimeter calculation
function calcPerimeterFt(pts: Pt[], puf: number): number {
  if (pts.length < 2 || puf <= 0) return 0;
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i+1)%pts.length];
    total += Math.sqrt((b.x-a.x)**2 + (b.y-a.y)**2);
  }
  return parseFloat((total / puf).toFixed(1));
}

// -- Tooltip component --------------------------------------------------------
function Tooltip({ text, children }: { text: string; children: React.ReactNode }) {
  const [show, setShow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>|null>(null);
  return (
    <div className="relative flex-1 min-w-0"
      onMouseEnter={()=>{ timer.current=setTimeout(()=>setShow(true),900); }}
      onMouseLeave={()=>{ if(timer.current)clearTimeout(timer.current); setShow(false); }}>
      {children}
      {show&&(
        <div className="absolute left-0 bottom-full mb-1 z-50 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[9px] text-zinc-300 shadow-xl whitespace-nowrap pointer-events-none">
          {text}
        </div>
      )}
    </div>
  );
}

// -- Main Page ----------------------------------------------------------------
/**
 * The drawing cursor.
 *
 * The system crosshair is a thin black cross, which vanishes against line work
 * on a white sheet - exactly where it is needed. This is the orange one Set
 * Scaffold already uses, so an armed tool looks the same in both places.
 */
const KORBAN_CROSSHAIR =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cg stroke='%23f97316' stroke-width='2'%3E%3Cline x1='12' y1='1' x2='12' y2='9'/%3E%3Cline x1='12' y1='15' x2='12' y2='23'/%3E%3Cline x1='1' y1='12' x2='9' y2='12'/%3E%3Cline x1='15' y1='12' x2='23' y2='12'/%3E%3C/g%3E%3Ccircle cx='12' cy='12' r='1.5' fill='%23f97316'/%3E%3C/svg%3E") 12 12, crosshair`;

export default function TakeoffWorkspaceAdvancedPage() {
  const [activeTab,      setActiveTab]      = useState<ActiveTab>("elevation");
  // Which bid depth is open. Higher depths build on lower ones - work
  // carries forward, never backward.
  const [depthTab,       setDepthTab]       = useState<DepthTab>("quick-bid");
  const [guideHidden,    setGuideHidden]    = useState(false);
  const [pdfDoc,         setPdfDoc]         = useState<any>(null);
  const [pdfLib,         setPdfLib]         = useState<any>(null);
  /** The original upload, kept so an image can be re-rotated from source. */
  const [imageSource,    setImageSource]    = useState<string>("");
  const [pdfLoading,     setPdfLoading]     = useState(false);
  const [currentPageNo,  setCurrentPageNo]  = useState(1);
  const [pageNoInput,    setPageNoInput]    = useState("1");
  const [totalPages,     setTotalPages]     = useState(0);
  const [viewerUrl,      setViewerUrl]      = useState("");
  const [renderingPage,  setRenderingPage]  = useState(false);
  const [viewerZoom,     setViewerZoom]     = useState(0.65);
  /**
   * Sheet rotation, in degrees. Applied when the page is rendered rather than
   * by spinning the image in CSS - a CSS rotation would leave every traced
   * point and scale line pointing at the old orientation.
   *
   * Held per page below rather than as one current value, so there is nothing
   * to drift out of step with it.
   */
  /**
   * Rotation per page, because a set is not all one way up.
   *
   * Landscape plans bound with portrait details, pages brought in from
   * another set, sheets scanned sideways - one set routinely holds all of it.
   * This was a single value shared by every page, so turning a sheet that
   * read sideways turned every other sheet with it, and the next page came up
   * wrong in the opposite direction.
   *
   * Seeded from the way each page's own text runs, and overridden by the
   * Rotate button, which now only ever affects the page in front of you.
   */
  const [pageRotations,  setPageRotations]  = useState<Record<number, number>>({});
  /** The sheet's own pixel size. Everything on the page is measured in these. */
  const [naturalSize,    setNaturalSize]    = useState({ w: 0, h: 0 });
  /** When this takeoff was last written down. Null means not yet, this session. */
  const [lastSaved,      setLastSaved]      = useState<Date | null>(null);
  /** What the cursor would snap to right now, so the user sees it before clicking. */
  const [snapPreview,    setSnapPreview]    = useState<{ pt: Pt; kind: "ref" | "corner" } | null>(null);
  /** Which level's colour swatch is open. */
  const [colorPickerFor, setColorPickerFor] = useState<string | null>(null);
  /** Point-to-point measuring. Independent of everything else on the sheet. */
  const [measureMode,    setMeasureMode]    = useState(false);
  /** True whenever a tool is waiting for a click on the sheet. */
  const [measureFrom,    setMeasureFrom]    = useState<Pt|null>(null);
  const [measureTo,      setMeasureTo]      = useState<Pt|null>(null);
  const [measurements,   setMeasurements]   = useState<{ a: Pt; b: Pt; ft: number }[]>([]);
  /** Sheets already drawn, per open document. */
  const renderCache = useRef<WeakMap<object, Map<string,string>>>(new WeakMap());
  /** Where the next traced point will land, shown before the click. */
  const [tracePreview,   setTracePreview]   = useState<Pt|null>(null);
  /** Every sheet's locked scale, by page number. Saved with the job. */
  const [pageScales,     setPageScales]     = useState<Record<number, SavedScale>>({});
  /** The sheet on screen, in inches at the PDF's true size. */
  const [pageInches,     setPageInches]     = useState<{ w: number; h: number } | null>(null);
  /** Proving a printed scale against a dimension read off the sheet. */
  const [checkMode,      setCheckMode]      = useState(false);
  const [checkFrom,      setCheckFrom]      = useState<Pt|null>(null);
  const [checkTo,        setCheckTo]        = useState<Pt|null>(null);
  const [checkSpan,      setCheckSpan]      = useState<{ a: Pt; b: Pt } | null>(null);
  const [checkInput,     setCheckInput]     = useState("");
  const [checkFail,      setCheckFail]      = useState<{ reads: number; says: number } | null>(null);
  /** One height typed once, for every face. */
  const [heightForAll,   setHeightForAll]   = useState("");
  /* The swipe whose height is being applied to every swipe, while its "apply to all" is ticked. */
  const [applyAllFrom, setApplyAllFrom] = useState<string | null>(null);
  /** Advice you cannot close is nagging. Both panels dismiss independently. */
  const [walkthroughHidden, setWalkthroughHidden] = useState(false);
  /* Cleared prompts are remembered per job, so a new job starts with both triangles fresh. */
  const [refMore, setRefMore] = useState(false);
  const [triangleName, setTriangleName] = useState<string | null>(null);
  const [promptScope, setPromptScope] = useState("job");
  useEffect(() => { try { setPromptScope(getActiveProject()?.projectId || "job"); } catch { /* no job yet */ } }, []);
  const [extractedPages, setExtractedPages] = useState<ExtractedPage[]>([]);
  /** What the set says its own sheets are, read out of the title blocks. */
  const [sheetGuesses, setSheetGuesses] = useState<SheetGuess[]>([]);
  const [scanningSheets, setScanningSheets] = useState(false);
  const [sheetIndexOpen, setSheetIndexOpen] = useState(false);
  const [activeExtracted,setActiveExtracted]= useState<ExtractedPage|null>(null);

  /**
   * One scale per sub section.
   *
   * Floor plans, elevations and section views are each drawn to a scale, and
   * a set almost always holds that scale across every sheet of the kind. It
   * used to be asked for again on every sheet turned to. The first scale
   * locked in a sub section is now that sub section's: every sheet in it
   * measures by it, and nothing is asked again until the sub section changes.
   *
   * A sheet can still carry its own (pageScales) - for the odd one printed at
   * a different scale. Korban Thinks raises that in red when it sees it.
   */
  const [sectionScales, setSectionScales] = useState<Record<ActiveTab, (SavedScale & { page: number }) | null>>({
    floor: null, elevation: null, section: null,
  });
  const [tabScales, setTabScales] = useState<Record<ActiveTab,ScaleState>>({
    floor:{ ...DEFAULT_SCALE }, elevation:{ ...DEFAULT_SCALE }, section:{ ...DEFAULT_SCALE },
  });

  // Floor
  const [floorLevels,  setFloorLevels]  = useState<FloorLevel[]>([
    { id:"main", levelName:"Level", isKeyFloor:true, linealFeet:0, color:"#f97316", tracePoints:[], traceClosed:false, traceMode:false, stored:false, refPoint:null, portions:[] },
  ]);
  const [activeLevel,  setActiveLevel]  = useState("main");
  const [refPickLevelId, setRefPickLevelId] = useState<string|null>(null);
  /**
   * The match-line question, open on one edge of one outline.
   *
   * `part` is the portion's index, or -1 for the outline being worked.
   * `linking` is the second half of the question: which letter it meets.
   */
  /* The first reference point picked is given to every level that has none, while this is ticked. */
  const [refApplyAll, setRefApplyAll] = useState(false);
  const refSource = floorLevels.find(l=>l.refPoint) ?? null;
  const refOwed = floorLevels.filter(l=>!l.refPoint).length;
  useEffect(() => {
    if (!refApplyAll || !refSource || refOwed === 0) return;
    setFloorLevels(prev=>prev.map(l=>l.refPoint ? l : { ...l, refPoint: { ...refSource.refPoint! }, refPage: refSource.refPage }));
  }, [refApplyAll, refSource, refOwed]);
  /**
   * Levels taken off the sheet.
   *
   * A level is traced over the top of the ones already there, and with three
   * or four of them on one sheet - or the other half of a split plan floated
   * in beside - the outline in hand is hard to pick out. Each level's tile
   * has its own Hide: that level's outline, its pieces, the pieces floated in
   * on a match line and its reference point come off the sheet, and Show puts
   * them back. Any mix of levels can be hidden. It changes what is seen and
   * nothing else - footage, levels and what is saved are untouched - and it
   * is not saved, so the page always opens with every level showing.
   */
  const [hiddenLevels, setHiddenLevels] = useState<string[]>([]);
  const levelHidden = (id: string) => hiddenLevels.includes(id);
  /* A level that is being traced is on the sheet: starting one shows it. */
  const tracingIds = floorLevels.filter(l => l.traceMode).map(l => l.id).join("|");
  useEffect(() => {
    if (!tracingIds) return;
    const tracing = tracingIds.split("|");
    setHiddenLevels(prev => (prev.some(id => tracing.includes(id)) ? prev.filter(id => !tracing.includes(id)) : prev));
  }, [tracingIds]);
  const [matchAsk, setMatchAsk] = useState<{ levelId: string; part: number; edge: number; at: Pt; linking: boolean; strokeId?: string } | null>(null);
  /** Sheets whose own text says Match or Matchline. */
  const [matchPages, setMatchPages] = useState<Set<number>>(new Set());
  /** Edges already answered "no" this visit, so passing over them again does not ask again. */
  const matchDeclined = useRef<Set<string>>(new Set());
  /*
   * What a drag on a reference point is moving.
   *
   * Held and dragged, a reference point is a handle on the whole takeoff:
   * every outline on the sheet slides with it, each staying where it was
   * against the others. With Alt held it moves the point alone, which is
   * what re-aligns one level against the rest.
   */
  const refDragKind = useRef<{ alone: boolean; last: Pt } | null>(null);
  /** A level's reference point being dragged to a new spot. */
  const [refDragLevelId, setRefDragLevelId] = useState<string|null>(null);
  const [overlayStored,setOverlayStored]= useState(false);

  // Elevation
  const [elevData,      setElevData]      = useState<ElevationData[]>(makeElevData(ELEVATION_DIRS));
  const [selectedElev,  setSelectedElev]  = useState("North");
  const [selectedArea,  setSelectedArea]  = useState(1);
  const [gripMode,      setGripMode]      = useState(false);
  /*
   * The highlighter.
   *
   * Full Bid's way onto a floor plan: press at one end of a face, drag to the
   * other, release. The stroke owns everything inside its length - setbacks,
   * pop-outs, every in and out - the way a project manager's marker does when
   * he shows a crew where they are working.
   */
  const [highlightMode, setHighlightMode] = useState(false);
  /** True while the line being drawn is being held square. */
  const [orthoActive, setOrthoActive] = useState(false);
  const [highlights,    setHighlights]    = useState<StoredHighlight[]>([]);
  /**
   * Project north, in degrees clockwise from the top of the sheet.
   *
   * The plan's own north arrow. Everything about which elevation a stroke
   * belongs to hangs off this one number, and it is set once per sheet.
   */
  const [projectNorthDeg, setProjectNorthDeg] = useState(0);
  /** The face being gripped, when the estimator is working a face rather than one stroke. */
  const [selectedFace, setSelectedFace] = useState<string>("");
  /**
   * The level new strokes belong to.
   *
   * A building that steps - podium, tower, a penthouse set back - is swiped
   * once per level, and the levels are told apart by colour on the plan.
   */
  const [activeStrokeLevel, setActiveStrokeLevel] = useState(1);
  /**
   * Which half of a Full Bid takeoff the estimator is in.
   *
   * Swipe everything first, then go back and put heights on it. Two passes,
   * because they are two different jobs: one is reading a floor plan and
   * running a marker down it, the other is reading elevation sheets. Asking
   * for a height between every swipe means breaking off the first job to do
   * the second, over and over.
   */
  const [highlightsComplete, setHighlightsComplete] = useState(false);
  /** Lights the height boxes for a few seconds after the overlay is completed. */
  const [heightsPulse, setHeightsPulse] = useState(false);
  /**
   * Whether the second and third coverage areas are on screen.
   *
   * A face usually needs one. Showing three empty cards made a simple
   * elevation look like a form and pushed the grip buttons off the bottom, so
   * the other two stay folded away until a face actually steps.
   */
  const [showExtraAreas, setShowExtraAreas] = useState(false);
  /*
   * Elevations, Korban Bid.
   *
   * Most faces are one height, so that is what a face asks for: a height,
   * typed or gripped. A face at more than one height switches to areas.
   * Keyed by zone and face, so a courtyard's north is not the building's.
   */
  const [multiHeights, setMultiHeights] = useState<Record<string, boolean>>({});
  const [elevDrafts, setElevDrafts] = useState<Record<string, string>>({});
  const [areasShown, setAreasShown] = useState<Record<string, number>>({});
  const [rangeOpen, setRangeOpen] = useState<Record<string, boolean>>({});
  const [dupOpen, setDupOpen] = useState(false);
  /* Which faces each face has been copied to, so those names stay orange. */
  const [dupDone, setDupDone] = useState<Record<string, string[]>>({});
  /** The top of the strokes list, to come back to for the second pass. */
  const highlightsTopRef = useRef<HTMLDivElement|null>(null);
  /**
   * What is in each height box while it is being typed.
   *
   * Kept apart from the figure it produces, so typing 4 on the way to 47 does
   * not leave the box reading 4 the moment the number parses.
   */
  const [heightDrafts, setHeightDrafts] = useState<Record<string,string>>({});
  /** One elevation tile per stroke, kept in step with them. */
  const [highlightElev, setHighlightElev] = useState<ElevationData[]>([]);
  /** The tile a swipe will fill. Tiles come first; the stroke measures one. */
  const [activeHighlight, setActiveHighlight] = useState<string|null>(null);
  /**
   * The stroke a measurement or a swipe belongs to.
   *
   * Declared after activeHighlight, because a const is not hoisted - put
   * above its own reader it throws on first render rather than reading
   * undefined. The better failure, but a failure all the same.
   */
  const activeStroke = highlights.find(h => h.id === (activeHighlight ?? highlights[0]?.id));
  const [strokeFrom,    setStrokeFrom]    = useState<{x:number;y:number}|null>(null);
  const [strokeTo,      setStrokeTo]      = useState<{x:number;y:number}|null>(null);
  const [gripStart,     setGripStart]     = useState<Pt|null>(null);
  const [gripCurrent,   setGripCurrent]   = useState<Pt|null>(null);
  const [elevStored,    setElevStored]    = useState(false);
  // Courtyards - interior voids gripped like elevations but stored and
  // totalled separately. activeZone is "building" (shown as
  // "Exterior" in the UI) or a courtyard id.
  const [courtyards,    setCourtyards]    = useState<Courtyard[]>([]);
  const [activeZone,    setActiveZone]    = useState<string>("building");
  const [includeCourtyards, setIncludeCourtyards] = useState(true);

  // Section
  const [sections,        setSections]        = useState<SectionView[]>([]);
  const [activeSection,   setActiveSection]   = useState("aa");
  const [wallOutlineMode, setWallOutlineMode] = useState(false);
  const [sectionStored,   setSectionStored]   = useState(false);

  const [projectName, setProjectName]   = useState("");
  const [backendSettings, setBackendSettings] = useState<any>(null);
  // Estimate depth gates which tabs are available. Quick Bid is
  // elevations-only; floor plans and sections unlock further up.
  const [estimateDepth, setEstimateDepthState] = useState<EstimateDepth>("korban-bid");
  const fileRef  = useRef<HTMLInputElement>(null);
  const imgRef   = useRef<HTMLImageElement>(null);
  const viewerRef= useRef<HTMLDivElement>(null);
  /*
   * Panning the sheet with a tool in hand.
   *
   * While tracing, every press on the sheet is a point, so there was no way
   * to slide the sheet sideways except the scroll bar - and a press on the
   * scroll bar was taken as a point too. Space held down, or the middle
   * mouse button, turns a drag into a pan and nothing else.
   */
  const spaceHeld = useRef(false);
  const panFrom = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [panning, setPanning] = useState(false);
  /** A press that lands on the viewer's own scroll bars, not on the sheet. */
  function onScrollBar(e: React.MouseEvent): boolean {
    const box = viewerRef.current;
    if (!box) return false;
    const r = box.getBoundingClientRect();
    return e.clientX - r.left - box.clientLeft >= box.clientWidth || e.clientY - r.top - box.clientTop >= box.clientHeight;
  }
  useEffect(() => {
    const typing = (t: EventTarget | null) => {
      const tag = (t as HTMLElement | null)?.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || typing(e.target)) return;
      spaceHeld.current = true;
      e.preventDefault(); // the page would otherwise jump down a screen
    };
    const up = (e: KeyboardEvent) => { if (e.code === "Space") { spaceHeld.current = false; } };
    const blur = () => { spaceHeld.current = false; panFrom.current = null; setPanning(false); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); window.removeEventListener("blur", blur); };
  }, []);

  useEffect(() => {
    try {
      setProjectName(getActiveProject().projectName||"");
      const depth = getEstimateDepth();
      /*
       * Put the elevation's tier right before anything can write to it.
       *
       * The tab opens on whatever tier the project says, but the elevation
       * only ever learned its tier from a CLICK on that tab - so a job worked
       * at the tab it already opened on filed every measurement under the
       * wrong tier. Reconciling here, on load, means the Quick Bid form and
       * every drawing tool below write into the tier the estimator is
       * actually in.
       */
      try {
        const current = getActiveElevation();
        const aligned = alignElevationTier(current, depth);
        if (aligned !== current) saveActiveElevation(aligned);
      } catch { /* no elevation to align yet */ }
      setEstimateDepthState(depth);
      setDepthTab(depth as DepthTab);
      try{ setGuideHidden(localStorage.getItem("korbanGuideHidden")==="1"); }catch{}
      setActiveTab(depth === "quick-bid" ? "elevation" : "floor");
      const bs = getBackendSettings();
      setBackendSettings(bs);
      const wallOff = bs?.scaffold?.wallOffset ?? 1;
      // Top of Wall is the wall's own height. The top working deck lands a
      // worker's reach below it, which the frame engine subtracts - seeding
      // this with the reach height made every section one frame tall.
      const topOfWall = getActiveElevation()?.wallHeight ?? 0;
      const fw: ScaffoldWidth = "3'";
      setSections([{ id:"aa", label:"A-A", wallOffset:wallOff, topOfWallDistance:topOfWall, frameWidth:fw, wallOutline:[], wallComplete:false, scaffoldSide:"left", frameMakeup:getFrameParts(fw), totalLF:0, totalLegs:0, totalFrames:0, totalPlanks:0 }]);
    } catch {
      setSections([{ id:"aa", label:"A-A", wallOffset:1, topOfWallDistance:0, frameWidth:"3'", wallOutline:[], wallComplete:false, scaffoldSide:"left", frameMakeup:getFrameParts("3'"), totalLF:0, totalLegs:0, totalFrames:0, totalPlanks:0 }]);
    }
  }, []);

  /**
   * Brings the plan set back first.
   *
   * The overlay only draws over a sheet - there is no such thing as a trace
   * floating on nothing - so the sheet has to arrive before anything else is
   * worth restoring. It comes from IndexedDB, at the page it was left on.
   */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const projectId = getActiveProject()?.projectId;
        if (!projectId) return;
        const plan = await loadPlanSheet(projectId);
        if (!plan || cancelled) return;
        await openPlan(plan.data, plan.mimeType, plan.fileName, plan.pageNumber ?? 1, false);
      } catch {
        // No stored sheet is the normal case on a new bid.
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Puts the takeoff back when the page reopens.
   *
   * Everything here was already being written to the project store - which is
   * why Set Scaffold still showed the layout after leaving this page - but
   * nothing ever read it back. Every trace, reference point and grip lived in
   * React state and died the moment the component unmounted, so returning to
   * Takeoff meant starting the whole job again.
   *
   * What comes back: traced outlines, their reference points, colours, level
   * names and lineal feet; the locked scales; and the gripped figures per
   * elevation.
   *
   * What cannot: the plan sheet itself, which is far too large to keep in
   * browser storage, and the drawn grip rectangles, which are not stored -
   * only the numbers they produced. So the sheet needs re-uploading, but
   * nothing needs re-tracing or re-measuring.
   *
   * Read through the tier, not off the elevation.
   *
   * This took whatever geometry the record happened to hold and drew it, with
   * no regard for which round was open - so a Full Bid, whose outline comes
   * from its own strokes, came back wearing a traced floor plan left over from
   * another round. On screen that is a green outline and a blue box sitting at
   * an offset from every run, describing a building the strokes never
   * measured.
   */
  useEffect(() => {
    try {
      const elev = getActiveElevation();
      const geo = elev ? readTier(elev, getEstimateDepth()).overlayGeometry : null;
      if (!geo) return;

      const rows = geo.fullOverlayRows ?? [];
      if (rows.length > 0) {
        /* A portion is saved as a row of its own that names its level's row. */
        const partOf = (row: unknown) => (row as { portionOf?: number | null }).portionOf ?? null;
        /* A level joined on match lines was saved as the building it makes.
           Its pieces, as traced, ride on its row and are what comes back. */
        type SavedPieces = { sectors?: { points: Pt[]; page: number; matches: Record<number, string> }[]; sectorRef?: { point: Pt; page: number } | null };
        const piecesOf = (row: unknown) => {
          const kept = (row as SavedPieces).sectors;
          return Array.isArray(kept) && kept.length > 0 && kept.every(piece => Array.isArray(piece?.points)) ? kept : null;
        };
        setFloorLevels(rows.filter(row => partOf(row) === null).map((row, i): FloorLevel => {
          const level: FloorLevel = {
            portions: rows.filter(other => partOf(other) === row.id && (other.points?.length ?? 0) >= 3).map(other => other.points as Pt[]),
            id: `lvl-${row.id ?? i}`,
            levelName: row.level || `Level ${i + 1}`,
            isKeyFloor: Boolean(row.isKeyFloor),
            linealFeet: row.linealFeet ?? 0,
            color: row.color || LEVEL_COLORS[i % LEVEL_COLORS.length],
            tracePoints: (row.points ?? []) as Pt[],
            traceClosed: Boolean(row.closed),
            fromRoofPlan: Boolean(row.fromRoofPlan),
            traceMode: false,
            stored: true,
            refPoint: ((row as unknown as { refPoint?: Pt | null }).refPoint ?? null),
          };
          const pieces = piecesOf(row);
          if (!pieces) return level;
          const last = pieces[pieces.length - 1], rest = pieces.slice(0, -1);
          const ref = (row as SavedPieces).sectorRef ?? null;
          return {
            ...level,
            tracePoints: last.points, traceClosed: true, tracePage: last.page || undefined, traceMatches: last.matches ?? {},
            portions: rest.map(piece => piece.points),
            portionPages: rest.map(piece => piece.page ?? 0),
            portionMatches: rest.map(piece => piece.matches ?? {}),
            refPoint: ref ? ref.point : level.refPoint,
            refPage: ref?.page || undefined,
          };
        }));
        setOverlayStored(true);
        setLastSaved(new Date());
      }

      // A locked scale is the thing most expensive to redo, and the easiest
      // to get subtly wrong the second time.
      const puf = (geo.scale as { pageUnitsPerFoot?: number } | null)?.pageUnitsPerFoot
        ?? (elev.scale as { pageUnitsPerFoot?: number } | null)?.pageUnitsPerFoot;
      const kept = ((geo.scale ?? elev.scale) ?? null) as
        { v?: number; tabs?: Record<string, Partial<ScaleState> | null>; pages?: Record<number, SavedScale> } | null;
      if (kept?.v === 2 && kept.tabs) {
        /*
         * Each tab gets back its own scale, and each sheet its own.
         *
         * One figure used to be put on both tabs, so elevations drawn at a
         * different scale than the plan measured against the plan's.
         */
        const back = (saved: Partial<ScaleState> | null | undefined, now: ScaleState): ScaleState =>
          saved && (saved.pageUnitsPerFoot ?? 0) > 0
            ? { ...DEFAULT_SCALE, ...saved, locked: true, fromSheet: false, pickingPoint: null, point1: null, point2: null }
            : now;
        setPageScales(kept.pages ?? {});
        setTabScales(prev => ({
          ...prev,
          floor:     back(kept.tabs?.floor, prev.floor),
          elevation: back(kept.tabs?.elevation, prev.elevation),
        }));
        const held = (saved: Partial<ScaleState> | null | undefined) =>
          saved && (saved.pageUnitsPerFoot ?? 0) > 0
            ? { pageUnitsPerFoot: saved.pageUnitsPerFoot as number, label: saved.label ?? "", source: saved.source ?? "points" as const,
                checked: Boolean(saved.checked), page: saved.page ?? 0 }
            : null;
        setSectionScales(prev => ({ ...prev, floor: held(kept.tabs?.floor), elevation: held(kept.tabs?.elevation) }));
      } else if (puf && puf > 0) {
        /* Saved before scales were kept per sheet. One that sits exactly on a
           printed scale's raw figure was confirmed off a sheet before the
           correction, and reads long - flagged, never silently changed. */
        const stale = looksUncorrected(puf);
        setTabScales(prev => ({
          ...prev,
          floor:     { ...prev.floor,     locked: true, pageUnitsPerFoot: puf, label: "", stale },
          elevation: { ...prev.elevation, locked: true, pageUnitsPerFoot: puf, label: "", stale },
        }));
        if (!stale) {
          const one = { pageUnitsPerFoot: puf, label: "", source: "points" as const, checked: false, page: 0 };
          setSectionScales(prev => ({ ...prev, floor: one, elevation: one }));
        }
      }

      /*
       * Every section takes the gripped wall height. One height per job, from
       * the one place it was measured.
       */
      const grippedHeight = elev.wallHeight ?? 0;
      // Highlighter strokes come back with everything else.
      setProjectNorthDeg(geo.projectNorthDeg ?? 0);
      if ((elev.highlights ?? []).length > 0) {
        /* Re-derived on load as well as on change: a record written before
           faces existed arrives with none, and should not have to be
           re-swiped to get them. */
        setHighlights(assignStrokeFaces(elev.highlights, geo.projectNorthDeg ?? 0));
      }

      // Traced sections come back the same as everything else does.
      const storedSections = elev.sectionViews ?? [];
      /*
       * The heights come back onto the tiles.
       *
       * The tiles were rebuilt empty on every return, so a gripped height was
       * on the stroke but not on screen - and looked lost.
       */
      if ((elev.highlights ?? []).length > 0) {
        setHighlightElev(elev.highlights.map(h => ({
          direction: h.label,
          areas: [{ ...newElevArea(1, h.label), lf: h.lf, heightFt: h.heightFt }],
        })));
      }

      if (storedSections.length > 0) {
        setSections(storedSections.map(row => ({
          id: row.id,
          label: row.label,
          wallOffset: row.wallOffset,
          topOfWallDistance: grippedHeight > 0 ? grippedHeight : row.topOfWallDistance,
          frameWidth: (row.frameWidth as ScaffoldWidth) || "3'",
          wallOutline: row.wallOutline.map(p => ({ x: p.x, y: p.y })),
          wallComplete: row.wallOutline.length >= 2,
          scaffoldSide: row.scaffoldSide,
          frameMakeup: getFrameParts((row.frameWidth as ScaffoldWidth) || "3'"),
          totalLF: 0, totalLegs: 0, totalFrames: 0, totalPlanks: 0,
        })));
        setActiveSection(storedSections[0].id);
        const withScale = storedSections.find(row => (row.pageUnitsPerFoot ?? 0) > 0);
        if (withScale?.pageUnitsPerFoot) {
          setTabScales(prev => ({
            ...prev,
            section: {
              ...prev.section, locked: true,
              pageUnitsPerFoot: withScale.pageUnitsPerFoot,
              label: withScale.scaleLabel || "",
            },
          }));
        }
        setSectionStored(true);
      }

      const heights = geo.elevationHeights ?? [];
      if (heights.length > 0) {
        setElevData(prev => prev.map(ed => {
          const stored = heights.find(h => h.elevation === ed.direction);
          if (!stored?.areas?.length) return ed;
          return {
            ...ed,
            areas: stored.areas.map((a, i) => ({
              id: `${ed.direction}-restored-${i}`,
              areaIndex: a.areaIndex ?? i + 1,
              // The box itself was never stored, only what it measured.
              rect: null,
              lf: a.lf ?? 0,
              heightFt: a.heightFt ?? 0,
              frameTall: a.frameTall ?? 0,
              legs: a.legs ?? 0,
              bayCount: a.bayCount ?? 0,
              stored: true,
              fromLevelId: a.fromLevelId ?? null,
              toLevelId: a.toLevelId ?? null,
            })),
          };
        }));
        setElevStored(true);
      }
    } catch {
      // A project with nothing stored yet is the normal case on a new bid.
    }
  }, []);

  async function getPdfLib() {
    if (pdfLib) return pdfLib;
    const lib = await import("pdfjs-dist/legacy/build/pdf.mjs") as any;
    lib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.mjs",import.meta.url).toString();
    setPdfLib(lib); return lib;
  }

  /** How far the estimator has turned this page, on top of the sheet's own. */
  function rotationFor(n: number) { return pageRotations[n] ?? 0; }

  async function renderPage(pdf:any, n:number, sc:number, rot:number = rotationFor(n)): Promise<string> {
    const page=await pdf.getPage(n);
    /*
     * The sheet's own rotation comes first, and ours is added to it.
     *
     * getViewport's rotation option REPLACES the page's /Rotate rather than
     * adding to it - it defaults to the page's own and we were always passing
     * a number, so every sheet rendered as though it declared none. Large
     * format sheets are routinely stored at /Rotate 90, which is why they
     * came up a quarter turn out, and why turning one by hand then put it
     * somewhere else again.
     */
    const own = page.rotate ?? 0;
    /*
     * A sheet already drawn is not drawn again.
     *
     * Every visit to a page used to redraw it from the PDF - a full-size
     * sheet, each time, including the one just left. Going back and forth
     * between a plan and an elevation paid for both on every trip. Kept per
     * document, so a new plan set starts clean, and capped so a sixty page
     * set does not sit in memory whole.
     */
    const cacheKey = `${n}|${sc}|${(own + rot) % 360}`;
    let drawn = renderCache.current.get(pdf);
    if (!drawn) { drawn = new Map(); renderCache.current.set(pdf, drawn); }
    const had = drawn.get(cacheKey);
    if (had) { drawn.delete(cacheKey); drawn.set(cacheKey, had); return had; }
    const vp=page.getViewport({ scale:sc, rotation:(own + rot) % 360 });
    const canvas=document.createElement("canvas");
    canvas.width=vp.width; canvas.height=vp.height;
    const ctx=canvas.getContext("2d")!;
    ctx.fillStyle="#18181b"; ctx.fillRect(0,0,canvas.width,canvas.height);
    await page.render({ canvasContext:ctx, viewport:vp }).promise;
    const url = canvas.toDataURL("image/jpeg",0.82);
    drawn.set(cacheKey, url);
    /* Oldest full-size sheets go first; thumbnails are small and stay. */
    const full = Array.from(drawn.keys()).filter(k=>parseFloat(k.split("|")[1]) >= 1);
    for (const k of full.slice(0, Math.max(0, full.length - RENDER_CACHE_SHEETS))) drawn.delete(k);
    return url;
  }

  // Real fit - calculates zoom from image natural size vs container
  function fitToViewer() {
    if (!imgRef.current || !viewerRef.current) return;
    const containerRect = viewerRef.current.getBoundingClientRect();
    const vw = containerRect.width - 64, vh = containerRect.height - 64;
    const iw = imgRef.current.naturalWidth, ih = imgRef.current.naturalHeight;
    if (!iw || !ih || vw <= 0 || vh <= 0) { setViewerZoom(0.65); return; }
    // A hair under a true fit so the sheet does not touch the panel edges.
    const fit = Math.min(vw / iw, vh / ih) * 0.98;
    setViewerZoom(fit > 0 && isFinite(fit) ? fit : 0.65);
  }

  /**
   * Records the sheet's own pixel size, which everything else is measured in.
   *
   * onLoad alone is not enough: a cached image is already decoded by the time
   * React attaches the handler, so the event never fires and the size stays at
   * zero - which made the zoom silently do nothing on any page viewed twice.
   * The effect below covers that case.
   */
  function handleImgLoad() {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return;
    setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
  }

  useEffect(() => {
    if (!viewerUrl) { setNaturalSize({ w: 0, h: 0 }); return; }
    let cancelled = false;
    // Decoded already? Take it now. Otherwise measure it off-document, which
    // works whether the browser serves it from cache or the network.
    const current = imgRef.current;
    if (current?.complete && current.naturalWidth) {
      setNaturalSize({ w: current.naturalWidth, h: current.naturalHeight });
      return;
    }
    const probe = new Image();
    probe.onload = () => {
      if (!cancelled) setNaturalSize({ w: probe.naturalWidth, h: probe.naturalHeight });
    };
    probe.src = viewerUrl;
    return () => { cancelled = true; };
  }, [viewerUrl]);

  /**
   * Opens a plan set, and keeps it.
   *
   * The sheet is written to IndexedDB against this project so reopening the
   * page finds it again. Without that, an estimator came back to an empty
   * viewer with a perfectly good takeoff sitting unreadable behind it, and the
   * only way forward was to do the job over.
   */
  const openPlan = useCallback(async (
    buf: ArrayBuffer, mimeType: string, fileName: string, page = 1, persist = true,
  ) => {
    const isImg = mimeType.startsWith("image/");
    setPdfLoading(true); setViewerUrl(""); setPdfDoc(null);
    setExtractedPages([]); setActiveExtracted(null);
    setCurrentPageNo(page); setPageNoInput(String(page));
    try {
      if (isImg) {
        const url = URL.createObjectURL(new Blob([buf], { type: mimeType }));
        setImageSource(url);
        setViewerUrl(url); setTotalPages(1);
      } else {
        const lib = await getPdfLib();
        // pdf.js takes ownership of the buffer it is given, so it gets a copy
        // and the original stays intact for storing.
        const pdf = await lib.getDocument({ data: buf.slice(0) }).promise;
        setPdfDoc(pdf); setTotalPages(pdf.numPages);
        void scanSheets(pdf);
        const wanted = Math.min(Math.max(1, page), pdf.numPages);
        setCurrentPageNo(wanted); setPageNoInput(String(wanted));
        setViewerUrl(await renderPage(pdf, wanted, RENDER_SCALE));
      }
      if (persist) {
        const projectId = getActiveProject()?.projectId;
        if (projectId) {
          void savePlanSheet(projectId, {
            data: buf, fileName, mimeType, pageNumber: page, savedAt: new Date().toISOString(),
          });
        }
      }
    } catch (e) { console.error(e); } finally { setPdfLoading(false); }
  }, [pdfLib]);

  const handleFile = useCallback(async (file:File) => {
    if (!file) return;
    const isImg=file.type.startsWith("image/"), isPdf=file.type==="application/pdf";
    if (!isImg&&!isPdf) return;
    const buf = await file.arrayBuffer();
    await openPlan(buf, file.type, file.name, 1, true);
  },[openPlan]);

  /** Turns the sheet a quarter at a time and re-renders at the new angle. */
  async function rotateSheet() {
    const next = (rotationFor(currentPageNo) + 90) % 360;
    setPageRotations(prev=>({ ...prev, [currentPageNo]: next }));
    if (pdfDoc) {
      setRenderingPage(true);
      try { setViewerUrl(await renderPage(pdfDoc, currentPageNo, RENDER_SCALE, next)); }
      catch {} finally { setRenderingPage(false); }
      return;
    }
    if (!imageSource) return;
    // An uploaded image has no viewport of its own, so it goes through a
    // canvas - the pixels themselves turn, and the coordinates follow.
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const swap = next === 90 || next === 270;
      canvas.width  = swap ? img.height : img.width;
      canvas.height = swap ? img.width  : img.height;
      const ctx = canvas.getContext("2d")!;
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((next * Math.PI) / 180);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      setViewerUrl(canvas.toDataURL("image/jpeg", 0.9));
    };
    img.src = imageSource;
  }

  async function goToPage(n:number) {
    // Cheap, and it saves hunting for the elevation sheet every time.
    try {
      const projectId = getActiveProject()?.projectId;
      if (projectId) void savePlanPage(projectId, n);
    } catch { /* the page number is not worth an error */ }
    if (!pdfDoc||renderingPage) return;
    const p=Math.max(1,Math.min(n,totalPages));
    setCurrentPageNo(p); setPageNoInput(String(p)); setRenderingPage(true);
    try { setViewerUrl(await renderPage(pdfDoc,p,RENDER_SCALE)); }
    catch {} finally { setRenderingPage(false); }
  }

  /*
   * Enter closes the outline.
   *
   * With a trace under way and three points down, Enter does what the Close
   * button does. It is taken before the browser gets it: the Start button
   * usually still has the keyboard after it was clicked, and Enter on it
   * would start the trace over and throw the points away. Typing in a box
   * is left alone.
   */
  const enterCloses = useRef<() => boolean>(() => false);
  enterCloses.current = () => {
    const level = floorLevels.find(l => l.id === activeLevel && l.traceMode && !l.traceClosed)
      ?? floorLevels.find(l => l.traceMode && !l.traceClosed);
    if (!level || activeTab !== "floor") return false;
    if (level.tracePoints.length >= 3) {
      const lf = feetOfLevel({ ...level, traceClosed: true });
      setFloorLevels(prev => prev.map(l => l.id === level.id ? { ...l, traceClosed: true, traceMode: false, linealFeet: lf } : l));
    }
    return true;
  };
  useEffect(() => {
    function onEnter(e: KeyboardEvent) {
      if (e.key !== "Enter") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (enterCloses.current()) { e.preventDefault(); e.stopPropagation(); }
    }
    window.addEventListener("keydown", onEnter, true);
    return () => window.removeEventListener("keydown", onEnter, true);
  }, []);

  // Arrow-key page navigation - left / right step through plan pages, same as
  // the toolbar's chevron buttons. Ignored while typing in an input/textarea
  // so it doesn't hijack normal text editing (e.g. the measurement input,
  // level name fields).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      /* Esc puts the tool down. Before anything else, so it works while a
         box on the page still has the cursor. */
      if (e.key === "Escape" && (measureMode || checkMode)) {
        e.preventDefault();
        setMeasureMode(false); setMeasureFrom(null); setMeasureTo(null);
        endScaleCheck();
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (!pdfDoc || totalPages <= 1) return;
      if (e.key === "ArrowRight") { e.preventDefault(); goToPage(currentPageNo + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); goToPage(currentPageNo - 1); }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pdfDoc, totalPages, currentPageNo, renderingPage, measureMode, checkMode]);

  /**
   * Reads the set's own index out of its title blocks.
   *
   * Runs once when a PDF is opened. Every page's text layer goes through the
   * classifier, which looks at the sheet number and the sheet title and says
   * what it thinks each page is. Nothing is applied: the result is a list the
   * estimator glances at and accepts, because a sheet tagged wrong silently
   * is worse than one not tagged at all.
   *
   * Text only. Architectural PDFs come out of CAD as vector, so the title
   * block is real text and this costs almost nothing. A scanned set has no
   * text layer, finds nothing, and the panel says so rather than guessing
   * from the drawing - which would be wrong often and wrong confidently.
   */
  const scanSheets = useCallback(async (pdf: any) => {
    const saysMatch = new Set<number>();
    if (!pdf) return;
    setScanningSheets(true);
    try {
      const found: SheetGuess[] = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        try {
          const page = await pdf.getPage(n);
          const content = await page.getTextContent();
          /* Strings, the matrix each was drawn with and its height. The
             matrix gives position and angle; position is how the title block
             is found at all. */
          const items = (content.items ?? [])
            .filter((item: any) => typeof item?.str === "string" && item.str.trim() !== "")
            .map((item: any) => ({ str: item.str, transform: item.transform, height: item.height }));
          /* "MATCHLINE" or "MATCH LINE" anywhere on the sheet, or "MATCH" as
             a label of its own. The bare word inside a longer note - "match
             existing finish" is on half the sheets ever drawn - is not one. */
          if (items.some((item: { str: string }) => /\bMATCH\s*-?\s*LINE\b/i.test(item.str) || /^\s*MATCH(\s+[A-Z0-9]{1,2})?\s*$/i.test(item.str))) {
            saysMatch.add(n);
          }
          const view = page.getViewport({ scale: 1 });
          found.push(classifySheet(n, items, {
            width: view.width,
            height: view.height,
            /* The sheet's own declared rotation. The renderer already applies
               it, so the text angle must not be read on top of it. */
            rotation: page.rotate ?? 0,
          }));
        } catch {
          /* One unreadable page is not a reason to abandon the set. */
        }
      }
      setSheetGuesses(found);
      setMatchPages(saysMatch);
      /*
       * Nothing is turned automatically.
       *
       * Korban can work out which way a sheet's text runs, and that figure is
       * on every guess - but it is not applied, and it should not be until it
       * has been checked against real sets. Sheets were coming up upside down,
       * and the cause was the renderer ignoring each page's own declared
       * rotation, not anything the text said. One fault at a time: the
       * renderer now honours the sheet, and the Rotate button turns the page
       * in front of you and remembers it.
       */
      /*
       * The confident ones file themselves.
       *
       * The point of reading the index is that an estimator opens a sixty
       * page set and the tabs are already populated - plans under Floor Plan,
       * elevations under Elevations, sections under Section View. Making him
       * confirm a sheet the set itself titled "EXTERIOR ELEVATIONS", where
       * the number series agrees, is asking him to do the work twice.
       *
       * Only where both signals agree. A sheet identified on its number alone,
       * or on a title the series contradicts, waits in the panel to be taken -
       * those are the ones worth a human glance, and they are few.
       */
      const dropped = readDroppedSheets(getActiveProject()?.projectId);
      const sure = usefulSheets(found).filter(g=>g.confidence==="high"&&!dropped.includes(sheetKey(g.tag, g.pageNumber)));
      for (const guess of sure) await acceptSheetFrom(pdf, guess);
      setSheetIndexOpen(usefulSheets(found).length > sure.length);
    } finally {
      setScanningSheets(false);
    }
  }, []);

  /**
   * Takes a page the index identified and files it under its tab.
   *
   * The same thing the estimator does by hand with Extract, done from the
   * list - including the scale the title block printed, offered rather than
   * locked, because a printed scale only holds if the PDF is at the size it
   * was drawn to.
   */
  async function acceptSheet(guess: SheetGuess) {
    if (!pdfDoc) return;
    await acceptSheetFrom(pdfDoc, guess);
  }

  /*
   * Takes the document rather than reading it from state, because the scan
   * runs while the PDF is still being opened and setPdfDoc has not landed.
   */
  async function acceptSheetFrom(pdf: any, guess: SheetGuess) {
    if (!pdf) return;
    /* Deduped inside the setter rather than against state read out here -
       during the scan's loop that state has not caught up yet. */
    const thumb = await renderPage(pdf, guess.pageNumber, 0.18);
    /* Taking a sheet back is the estimator changing his mind about dropping it. */
    writeDroppedSheets(getActiveProject()?.projectId, prev=>prev.filter(k=>k!==sheetKey(guess.tag, guess.pageNumber)));
    setExtractedPages(prev=>prev.some(pg=>pg.pageNumber===guess.pageNumber&&pg.tag===guess.tag) ? prev : [...prev,{
      id:`idx-${guess.tag}-${guess.pageNumber}`,
      pageNumber:guess.pageNumber,
      tag:guess.tag,
      thumbnail:thumb,
      /*
       * The sheet's own scale, carried but not locked.
       *
       * The title block printed it, so there is no reason to make an
       * estimator pick two points and measure a wall he can already read off
       * the drawing. But a printed scale only holds if the PDF is at the size
       * it was drawn to - half-size prints and "fit to page" exports are
       * common enough - so it arrives as something to confirm rather than
       * something to trust. Confirm locks it; the two-point pick is still
       * there for the sheets that printed none.
       */
      scale: {
        ...DEFAULT_SCALE,
        label: guess.scaleLabel,
        /* At the size the sheet is drawn on screen, which is what every
           picked point is measured in. */
        pageUnitsPerFoot: guess.pageUnitsPerFootHint ? guess.pageUnitsPerFootHint * RENDER_SCALE : null,
        fromSheet: Boolean(guess.pageUnitsPerFootHint),
        source: "sheet" as const,
        page: guess.pageNumber,
      },
    }]);
  }

  /**
   * Whether the sheet on screen is a roof plan.
   *
   * Taken from whichever page was filed for this page number - by the sheet
   * index or by hand - so a trace knows what it was drawn over without the
   * estimator having to remember.
   */
  function currentPageIsRoofPlan() {
    return extractedPages.some(pg=>pg.pageNumber===currentPageNo&&pg.tag==="Roof Plan");
  }

  async function extractCurrentPage() {
    if (!viewerUrl) return;
    const tag=TAB_TAGS[activeTab];
    if (extractedPages.find(p=>p.pageNumber===currentPageNo&&p.tag===tag)) return;
    let thumb=viewerUrl;
    if (pdfDoc) thumb=await renderPage(pdfDoc,currentPageNo,0.18);
    writeDroppedSheets(getActiveProject()?.projectId, prev=>prev.filter(k=>k!==sheetKey(tag, currentPageNo)));
    const pg:ExtractedPage = { id:`${activeTab}-${currentPageNo}`, pageNumber:currentPageNo, tag, thumbnail:thumb, scale:{...tabScales[activeTab]} };
    setExtractedPages(prev=>[...prev,pg]);
    setActiveExtracted(pg);
  }

  async function loadExtracted(pg:ExtractedPage) {
    setActiveExtracted(pg);
    if (!pdfDoc) return;
    setCurrentPageNo(pg.pageNumber); setPageNoInput(String(pg.pageNumber)); setRenderingPage(true);
    try {
      setViewerUrl(await renderPage(pdfDoc,pg.pageNumber,RENDER_SCALE));
      // Only restore this page's saved scale if it was actually locked when
      // extracted, and only when the tab doesn't already have a scale set.
      // Previously this overwrote unconditionally, so clicking a thumbnail
      // that had been extracted before scale was set would silently wipe
      // the scale you'd just locked - the "scale doesn't persist" bug.
      /*
       * The sheet brings its own scale with it.
       *
       * On a tier where one tab holds both plans and elevations, the scale
       * has to follow the page or a wall height gets measured against a floor
       * plan. So opening a sheet adopts whatever that sheet knows - a scale
       * locked on it before, or the one its title block printed, which
       * arrives unlocked and waiting for a nod.
       *
       * A sheet that knows nothing leaves the tab's scale alone rather than
       * wiping work: that was the old "scale doesn't persist" bug.
       */
      setTabScales(prev=>{
        const saved = pageScales[pg.pageNumber];
        if (saved) return { ...prev, [activeTab]: lockedFrom(saved, pg.pageNumber) };
        /* The sub section already has its scale: this sheet measures by it. */
        const held = sectionScales[activeTab];
        if (held) return { ...prev, [activeTab]: lockedFrom(held, pg.pageNumber) };
        const brought = pg.scale?.locked || pg.scale?.fromSheet;
        if (brought) return { ...prev, [activeTab]: { ...pg.scale, page: pg.pageNumber } };
        return prev;
      });
    } catch {} finally { setRenderingPage(false); }
  }

  // -- Scale ------------------------------------------------------------------
  const scale=tabScales[activeTab];
  function setScale(u:Partial<ScaleState>) { setTabScales(p=>({...p,[activeTab]:{...p[activeTab],...u}})); }

  function lockedFrom(saved: SavedScale, pageNo: number): ScaleState {
    return { ...DEFAULT_SCALE, locked: true, pageUnitsPerFoot: saved.pageUnitsPerFoot, label: saved.label,
             source: saved.source, checked: saved.checked, page: pageNo };
  }

  /**
   * Locks a scale onto the sheet on screen.
   *
   * One way in for both kinds - picked points and the printed note - so both
   * are written to the tab, to the sheet's thumbnail and to the per-sheet
   * record that is saved with the job. Confirm used to lock the tab only,
   * which is why a confirmed scale was gone the next time the sheet opened.
   */
  function commitScale(puf: number, label: string, source: "sheet" | "points", checked: boolean) {
    if (!(puf > 0)) return;
    const saved: SavedScale = { pageUnitsPerFoot: puf, label, source, checked };
    const locked = lockedFrom(saved, currentPageNo);
    setScale(locked);
    setPageScales(prev=>({ ...prev, [currentPageNo]: saved }));
    /* The first scale locked in a sub section is the sub section's. Locking
       again on the sheet it was set on corrects it; locking on any other
       sheet is that sheet's own, and leaves the rest alone. */
    setSectionScales(prev=>{
      const held = prev[activeTab];
      return !held || held.page === currentPageNo || held.page === 0
        ? { ...prev, [activeTab]: { ...saved, page: currentPageNo } }
        : prev;
    });
    setExtractedPages(prev=>prev.map(pg=>
      pg.pageNumber===currentPageNo ? { ...pg, scale: locked } : pg));
  }

  /** Lets go of the scale on this sheet, so it can be set again. */
  function releaseScale() {
    endScaleCheck();
    /* A sheet with a scale of its own gives that up and goes back to the sub
       section's. A sheet measuring by the sub section's lets go of that, for
       every sheet using it. */
    const heldHere = sectionScales[activeTab];
    const ownHere = pageScales[currentPageNo];
    if (heldHere && (!ownHere || heldHere.page === currentPageNo || heldHere.page === 0
        || ownHere.pageUnitsPerFoot === heldHere.pageUnitsPerFoot)) {
      setSectionScales(prev=>({ ...prev, [activeTab]: null }));
    }
    /* Back to what the sheet itself offers, if it printed a scale. */
    const guess = sheetGuesses.find(g=>g.pageNumber===currentPageNo&&g.pageUnitsPerFootHint);
    const offer: ScaleState = guess?.pageUnitsPerFootHint
      ? { ...DEFAULT_SCALE, label: guess.scaleLabel, fromSheet: true, source: "sheet", page: currentPageNo,
          pageUnitsPerFoot: guess.pageUnitsPerFootHint * RENDER_SCALE }
      : { ...DEFAULT_SCALE };
    setPageScales(prev=>{ const next = { ...prev }; delete next[currentPageNo]; return next; });
    setExtractedPages(prev=>prev.map(pg=>
      pg.pageNumber===currentPageNo ? { ...pg, scale: offer } : pg));
    setScale(offer);
  }

  /** Puts one typed height on every swiped face. Each box can still be changed after. */
  function applyHeightToAll() {
    const ft = parseFeetInches(heightForAll);
    if (!Number.isFinite(ft) || !(ft > 0)) return;
    const ids = highlights.filter(h=>h.lf>0).map(h=>h.id);
    setHighlights(prev=>prev.map(row=>row.lf>0 ? { ...row, heightFt: ft } : row));
    setHeightDrafts(prev=>{ const next = { ...prev }; for (const id of ids) next[id] = heightForAll; return next; });
  }

  function endScaleCheck() {
    setCheckMode(false); setCheckFrom(null); setCheckTo(null);
    setCheckSpan(null); setCheckInput(""); setCheckFail(null);
  }

  /**
   * Proves the scale against a dimension the sheet prints.
   *
   * A printed scale is only true if the PDF is at the size it was drawn to.
   * Sheet size catches most reduced sets; this catches the rest, and takes
   * one measurement.
   */
  function judgeScaleCheck() {
    if (!checkSpan || !scale.pageUnitsPerFoot) return;
    const says = parseFeetInches(checkInput);
    if (!says || says <= 0) return;
    const px = Math.hypot(checkSpan.b.x-checkSpan.a.x, checkSpan.b.y-checkSpan.a.y);
    const reads = px / scale.pageUnitsPerFoot;
    if (Math.abs(reads - says) / says <= SCALE_CHECK_TOLERANCE) {
      commitScale(scale.pageUnitsPerFoot, scale.label, scale.source ?? "sheet", true);
      endScaleCheck();
      return;
    }
    setCheckFail({ reads, says });
  }

  /** The check missed: the measured dimension becomes the scale. */
  function adoptCheckAsScale() {
    if (!checkSpan || !checkFail) return;
    const px = Math.hypot(checkSpan.b.x-checkSpan.a.x, checkSpan.b.y-checkSpan.a.y);
    commitScale(px / checkFail.says, checkInput, "points", true);
    endScaleCheck();
  }

  /** The sheet on screen looks like a reduced print of a larger drawing. */
  const reducedSheet = pageInches ? Math.min(pageInches.w, pageInches.h) < FULL_SIZE_SHORT_SIDE_IN : false;
  const sheetSizeLabel = pageInches ? `${Math.round(Math.min(pageInches.w, pageInches.h))}x${Math.round(Math.max(pageInches.w, pageInches.h))}` : "";

  /** What is known about the scale of a given sheet, best source first. */
  function knownScaleFor(pageNo: number): ScaleState | null {
    const saved = pageScales[pageNo];
    if (saved) return lockedFrom(saved, pageNo);
    const held = sectionScales[activeTab];
    if (held) return lockedFrom(held, pageNo);
    const taken = extractedPages.find(pg=>pg.pageNumber===pageNo&&(pg.scale?.locked||pg.scale?.fromSheet));
    if (taken) return { ...taken.scale, page: pageNo };
    const guess = sheetGuesses.find(g=>g.pageNumber===pageNo&&g.pageUnitsPerFootHint);
    if (guess?.pageUnitsPerFootHint) {
      return { ...DEFAULT_SCALE, label: guess.scaleLabel, fromSheet: true, source: "sheet", page: pageNo,
               pageUnitsPerFoot: guess.pageUnitsPerFootHint * RENDER_SCALE };
    }
    return null;
  }

  /*
   * The sheet on screen brings its scale to whichever tab is open.
   *
   * It used to arrive only on a click of the sheet's thumbnail. Switch tabs
   * with the sheet already up, or step to it with the arrows, and the tab sat
   * at "no scale" with the answer printed on the drawing in front of it.
   *
   * Keyed on what is known rather than on the scale itself, so unlocking or
   * choosing to pick two points is not undone the moment it happens.
   */
  const knownHere = viewerUrl ? knownScaleFor(currentPageNo) : null;
  const knownKey = `${activeTab}|${currentPageNo}|${knownHere ? `${knownHere.locked?"L":"S"}${knownHere.pageUnitsPerFoot}` : "-"}`;
  useEffect(() => {
    if (!knownHere) return;
    setTabScales(prev=>{
      const cur = prev[activeTab];
      if (cur.pickingPoint || cur.point1) return prev;
      if (cur.pageUnitsPerFoot===knownHere.pageUnitsPerFoot && cur.locked===knownHere.locked) return prev;
      if (knownHere.locked) return { ...prev, [activeTab]: knownHere };
      /* Only an offer. It does not displace a scale somebody locked, unless
         that scale was locked on a different sheet. */
      if (cur.locked && (cur.page===undefined || cur.page===currentPageNo)) return prev;
      return { ...prev, [activeTab]: knownHere };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [knownKey]);

  /* The sheet's true size, to tell a full-size sheet from a reduced print. */
  useEffect(() => {
    let cancelled = false;
    if (!pdfDoc || !currentPageNo) { setPageInches(null); return; }
    (async () => {
      try {
        const page = await pdfDoc.getPage(currentPageNo);
        const view = page.getViewport({ scale: 1 });
        if (!cancelled) setPageInches({ w: view.width / 72, h: view.height / 72 });
      } catch { if (!cancelled) setPageInches(null); }
    })();
    return () => { cancelled = true; };
  }, [pdfDoc, currentPageNo]);

  /* A check belongs to the sheet it was started on. */
  useEffect(() => { endScaleCheck(); }, [currentPageNo, activeTab]);

  /** What is written to the job: one figure for the pages that read one, and the detail behind it. */
  function scaleRecord(primary: number | null | undefined) {
    if (!primary || primary <= 0) return null;
    const slim = (s: ScaleState) => s.locked && (s.pageUnitsPerFoot ?? 0) > 0
      ? { pageUnitsPerFoot: s.pageUnitsPerFoot, label: s.label, source: s.source, checked: s.checked, page: s.page, stale: s.stale }
      : null;
    const kept = (tab: "floor" | "elevation") => {
      const held = sectionScales[tab];
      return held
        ? { pageUnitsPerFoot: held.pageUnitsPerFoot, label: held.label, source: held.source, checked: held.checked, page: held.page }
        : slim(tabScales[tab]);
    };
    return { pageUnitsPerFoot: primary, v: 2, tabs: { floor: kept("floor"), elevation: kept("elevation") }, pages: pageScales };
  }

  /**
   * Screen position to page position.
   *
   * Measured against the sheet's actual rendered size rather than against a
   * zoom number, so it stays correct however the panel is sized and whatever
   * else changes on screen. A scale locked at one zoom holds at every other.
   */
  /**
   * Pulls a picked point onto something already on the drawing.
   *
   * Hitting the exact centre of a reference point set two levels ago is
   * neither pleasant nor necessary - a column is a column. Two kinds of
   * target, drawn differently so it is always clear which one caught:
   * a reference point on another level, or a corner of a trace.
   */
  /*
   * Ortho, the way a drafter expects it.
   *
   * Buildings are square. A wall drawn by hand across a plan almost never is -
   * it lands a degree or two off, and from then on every leg, every bay and
   * every corner inherits the lean. Nothing downstream can tell a deliberate
   * three degree splay from a shaky mouse, so it builds the splay.
   *
   * Within five degrees of square the line is taken as square and projected
   * onto the axis, exactly as AutoCAD does with ortho on. Past five degrees
   * the estimator plainly means it - a real skewed wall - and the line is
   * left alone.
   *
   * Projected rather than rotated: the point drops onto the axis, so the run
   * is its horizontal or vertical component. Rotating it would keep a length
   * the estimator never drew.
   */
  const ORTHO_TOLERANCE_DEGREES = 5;

  function orthoSnap(from: Pt, to: Pt): { pt: Pt; snapped: boolean } {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (dx === 0 && dy === 0) return { pt: to, snapped: false };

    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const square = Math.round(angle / 90) * 90;
    if (Math.abs(angle - square) > ORTHO_TOLERANCE_DEGREES) return { pt: to, snapped: false };

    // 0 and 180 are across; 90 and -90 are down and up.
    const horizontal = square === 0 || Math.abs(square) === 180;
    return {
      pt: horizontal ? { ...to, y: from.y } : { ...to, x: from.x },
      snapped: true,
    };
  }

  /*
   * Where a traced click lands.
   *
   * It used to be squared to the last point whenever it fell within five
   * degrees of level or plumb, with no limit on how far that moved it - on a
   * long wall that is several feet, and on a wall that really does run a few
   * degrees off square it was simply wrong. The point went somewhere other
   * than the click, and nothing showed it beforehand.
   *
   * Now, in order: a corner or reference point the marker is showing wins;
   * otherwise the click is squared only when it is within two degrees AND
   * the correction is a few pixels on screen - a hand's wobble, not a wall's
   * angle; otherwise it lands exactly where it was clicked. Alt held down
   * turns all of it off.
   */
  const TRACE_SQUARE_DEGREES = 2;
  const TRACE_SQUARE_PIXELS = 8;

  function placeTracePoint(raw: Pt, previous: Pt | undefined, free: boolean): Pt {
    if (free) return raw;
    const caught = snapPoint(raw);
    if (caught.kind) return caught.pt;
    if (!previous) return raw;
    const dx = raw.x - previous.x, dy = raw.y - previous.y;
    if (dx === 0 && dy === 0) return raw;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const square = Math.round(angle / 90) * 90;
    if (Math.abs(angle - square) > TRACE_SQUARE_DEGREES) return raw;
    const horizontal = square === 0 || Math.abs(square) === 180;
    const shift = horizontal ? Math.abs(dy) : Math.abs(dx);
    if (shift > TRACE_SQUARE_PIXELS / Math.max(viewerZoom, 0.05)) return raw;
    return horizontal ? { ...raw, y: previous.y } : { ...raw, x: previous.x };
  }

  function snapPoint(pt: Pt, excludeLevelId?: string): { pt: Pt; kind: "ref" | "corner" | null } {
    const radius = 8 / Math.max(viewerZoom, 0.05); // constant on screen
    let best: { pt: Pt; kind: "ref" | "corner"; dist: number } | null = null;

    const consider = (candidate: Pt, kind: "ref" | "corner") => {
      const dist = Math.hypot(candidate.x - pt.x, candidate.y - pt.y);
      if (dist > radius) return;
      // A reference point wins a tie - it is the thing being lined up.
      if (!best || dist < best.dist || (dist === best.dist && kind === "ref")) {
        best = { pt: candidate, kind, dist };
      }
    };

    /* Nothing snaps to a level that has been hidden: a point jumping to a
       corner that is not on the sheet reads as the page misbehaving. */
    const seen = (lvl: FloorLevel) => !levelHidden(lvl.id);
    floorLevels.forEach((lvl) => {
      if (lvl.id === excludeLevelId || !seen(lvl)) return;
      if (lvl.refPoint) consider(lvl.refPoint, "ref");
    });
    floorLevels.forEach((lvl) => { if (seen(lvl) && drawnInPlace(lvl, lvl.tracePage)) lvl.tracePoints.forEach((p) => consider(p, "corner")); });
    floorLevels.forEach((lvl) => lvl.portions.forEach((part, k) => { if (seen(lvl) && drawnInPlace(lvl, lvl.portionPages?.[k])) part.forEach((p) => consider(p, "corner")); }));

    return best ? { pt: best.pt, kind: best.kind } : { pt, kind: null };
  }

  function getImgPt(e:React.MouseEvent): Pt|null {
    const img = imgRef.current;
    if (!img) return null;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const natW = img.naturalWidth || r.width;
    const natH = img.naturalHeight || r.height;
    return {
      x: (e.clientX - r.left) * (natW / r.width),
      y: (e.clientY - r.top) * (natH / r.height),
    };
  }

  function lockScale() {
    if (!scale.point1||!scale.point2||!scale.measurementInput) return;
    const dx=scale.point2.x-scale.point1.x, dy=scale.point2.y-scale.point1.y;
    const px=Math.sqrt(dx*dx+dy*dy);
    const ft=parseFeetInches(scale.measurementInput);
    if (!ft||ft<=0) return;
    commitScale(px/ft, scale.measurementInput, "points", true);
    /*
     * The scale belongs to the sheet it was measured on.
     *
     * In Full Bid the plans and the elevations share one tab, and an
     * elevation is rarely drawn at the plan's scale - so carrying one scale
     * across both would measure a wall height against a floor plan and never
     * say so. Written back onto the page it was taken from, and picked up
     * again whenever that page is reopened.
     */
  }

  // -- Elevation grip helpers -------------------------------------------------
  /**
   * Derives how high off the ground a run tagged "From: <level>" starts,
   * by summing the measured heights of grips that cover the levels below
   * it. This is the whole point of the From/To tagging: the grips already
   * measure heights, the tags say which floors those measurements cover,
   * so a podium wall tagged From: Level 4 learns it starts 32' up from
   * the Level 1-4 grip's own measurement - no height typed anywhere.
   *
   * Returns 0 for untagged grips or anything starting at the lowest
   * level, which preserves today's behaviour (ground to top of grip).
   * Returns null when a level below is referenced but never gripped -
   * per the "no grip, no coverage" rule, that's surfaced to the user
   * rather than guessed at.
   */
  function deriveRunBaseFt(area: ElevGripArea, areas: ElevGripArea[]): number | null {
    if (!area.fromLevelId) return 0;
    const startIdx = floorLevels.findIndex(l => l.id === area.fromLevelId);
    if (startIdx <= 0) return 0; // lowest level (or unknown) starts at grade
    const levelsBelow = floorLevels.slice(0, startIdx).map(l => l.id);
    let base = 0;
    for (const levelId of levelsBelow) {
      // Find a gripped area whose tagged range covers this level.
      const covering = areas.find(a => {
        if (!a.fromLevelId || !a.toLevelId || !areaMeasured(a)) return false;
        const f = floorLevels.findIndex(l => l.id === a.fromLevelId);
        const t = floorLevels.findIndex(l => l.id === a.toLevelId);
        const i = floorLevels.findIndex(l => l.id === levelId);
        return f >= 0 && t >= 0 && i >= f && i < t;
      });
      if (!covering) return null; // no grip covering that level - can't know
      const span = Math.max(1,
        floorLevels.findIndex(l => l.id === covering.toLevelId) -
        floorLevels.findIndex(l => l.id === covering.fromLevelId));
      base += covering.heightFt / span; // even split across the levels it spans
    }
    return parseFloat(base.toFixed(2));
  }

  function calcGripArea(w:number, h:number, puf:number): Partial<ElevGripArea> {
    const lf=parseFloat((w/puf).toFixed(1));
    const heightFt=parseFloat((h/puf).toFixed(1));
    const reach=backendSettings?.scaffold?.workerReachHeight??6;
    const jackMax=backendSettings?.scaffold?.screwJackMaxExtension??12;
    const bayLen=backendSettings?.scaffold?.defaultBayLength??10;
    // Same frame engine the rest of the app uses, so a grip can't disagree
    // with Set Scaffold about how many frames a leg takes.
    const makeup=computeFrameMakeup(Math.max(0, heightFt-reach), jackMax);
    const frameTall=Math.max(1, makeup.frameTall);
    const bayCount=Math.ceil(lf/bayLen);
    const legs=bayCount+1;
    return { lf, heightFt, frameTall, legs, bayCount };
  }

  /**
   * Copies a traced outline onto another level.
   *
   * Floors repeat far more often than they differ, and re-tracing a shape you
   * have already drawn is both slow and a chance to draw it slightly wrong.
   * The copy is taken once and is editable afterwards - a live link would mean
   * changing one floor silently changed another.
   */
  /** One outline's wall, in feet: its edges at its own sheet's scale, match lines left out. */
  function outlineFeet(pts: Pt[], marks: Record<number, string> | undefined, page: number | undefined): number {
    const puf = pufOfPage(page ?? 0);
    if (!puf || pts.length < 3) return 0;
    let px = 0;
    pts.forEach((p, i) => { if (!marks?.[i]) { const q = pts[(i + 1) % pts.length]; px += Math.hypot(q.x - p.x, q.y - p.y); } });
    return Math.round(px / puf);
  }

  /** A sheet's scale: its own if it has one locked, otherwise the one in hand. */
  const pufOfPage = (page: number) =>
    (page ? pageScales[page]?.pageUnitsPerFoot : 0) || sectionScales.floor?.pageUnitsPerFoot || tabScales.floor.pageUnitsPerFoot || 0;

  /** A level's closed outlines as the pieces a match line joins: portions first, then the one being worked. */
  function sectorsOf(l: FloorLevel): MatchSector[] {
    const list: MatchSector[] = l.portions.map((points, k) => ({
      points, page: l.portionPages?.[k] ?? 0, matches: l.portionMatches?.[k] ?? {},
    }));
    if (l.traceClosed && l.tracePoints.length >= 3) {
      list.push({ points: l.tracePoints, page: l.tracePage ?? 0, matches: l.traceMatches ?? {} });
    }
    return list;
  }

  /**
   * A level's footage.
   *
   * Every closed outline, less every match line - a match line is a cut in
   * the drawing, not a wall. Each piece is measured at its own sheet's scale.
   */
  function feetOfLevel(l: FloorLevel): number {
    const sectors = sectorsOf(l);
    if (sectors.length === 0 || !sectors.every(sector => pufOfPage(sector.page) > 0)) return 0;
    return joinSectors(sectors, pufOfPage).feet;
  }

  /**
   * Whether an outline is drawn where it was traced.
   *
   * A level that was never split draws on every sheet, as it always has, so
   * the floor below shows through while the floor above is traced. A piece of
   * a split level is another matter: on a sheet that holds a different piece
   * of the same level it would land on top of it, so it floats beside it on
   * its match line instead.
   */
  function drawnInPlace(l: FloorLevel, page: number | undefined): boolean {
    if (!page || page === currentPageNo) return true;
    const pages = [...(l.portionPages ?? []), ...(l.tracePoints.length > 0 ? [l.tracePage ?? 0] : [])];
    return !pages.some(p => p === currentPageNo);
  }

  /** Sets the closed outline aside as a finished portion and starts another on the same level. */
  function addPortion(levelId: string) {
    setActiveLevel(levelId);
    setMatchAsk(null);
    setFloorLevels(prev=>prev.map(l=>{
      if (l.id!==levelId || !l.traceClosed || l.tracePoints.length<3) return l;
      const next: FloorLevel = {
        ...l,
        portions: [...l.portions, l.tracePoints],
        portionPages: [...l.portions.map((_, k)=>l.portionPages?.[k] ?? 0), l.tracePage ?? 0],
        portionMatches: [...l.portions.map((_, k)=>l.portionMatches?.[k] ?? {}), l.traceMatches ?? {}],
        tracePoints: [], traceClosed: false, traceMode: true, stored: false,
        tracePage: undefined, traceMatches: {},
      };
      return { ...next, linealFeet: feetOfLevel(next) };
    }));
  }

  function removePortion(levelId: string, index: number) {
    setMatchAsk(null);
    setFloorLevels(prev=>prev.map(l=>{
      if (l.id!==levelId) return l;
      const keep = (_: unknown, i: number) => i !== index;
      const next: FloorLevel = {
        ...l,
        portions: l.portions.filter(keep),
        portionPages: l.portions.map((_, k)=>l.portionPages?.[k] ?? 0).filter(keep),
        portionMatches: l.portions.map((_, k)=>l.portionMatches?.[k] ?? {}).filter(keep),
        stored: false,
      };
      return { ...next, linealFeet: feetOfLevel(next) };
    }));
  }

  /** The letter on an edge, if it has been marked a match line. */
  function matchLetterAt(l: FloorLevel, part: number, edge: number): string | undefined {
    return (part < 0 ? l.traceMatches : l.portionMatches?.[part])?.[edge];
  }

  /** Marks an edge a match line with a letter, or clears it with null. */
  function setMatchLetter(levelId: string, part: number, edge: number, letter: string | null) {
    setFloorLevels(prev=>prev.map(l=>{
      if (l.id!==levelId) return l;
      const next: FloorLevel = { ...l, stored: false };
      if (part < 0) {
        const marks = { ...(l.traceMatches ?? {}) };
        if (letter) marks[edge] = letter; else delete marks[edge];
        next.traceMatches = marks;
      } else {
        const all = l.portions.map((_, k)=>({ ...(l.portionMatches?.[k] ?? {}) }));
        if (letter) all[part][edge] = letter; else delete all[part][edge];
        next.portionMatches = all;
      }
      return { ...next, linealFeet: feetOfLevel(next) };
    }));
  }

  /** Marks a highlight a match line with a letter, or turns it back into a wall with null. */
  function setStrokeMatch(id: string, letter: string | null) {
    setHighlights(prev=>prev.map(row=>{
      if (row.id!==id) return row;
      if (letter) return { ...row, matchLetter: letter, lf: 0, heightFt: 0, face: "" };
      const puf = pufOfPage(row.page ?? 0);
      const lf = puf > 0 ? parseFloat((Math.hypot(row.b.x-row.a.x, row.b.y-row.a.y)/puf).toFixed(1)) : 0;
      return { ...row, matchLetter: undefined, lf };
    }));
  }

  /**
   * What the match-line question is being asked about.
   *
   * An edge of a traced outline, or a highlight. Either way the question and
   * its answers are the same, so the pop-up talks to this rather than to
   * whichever kind it happens to be.
   */
  function matchTarget(): { key: string; letter?: string; waiting: string[]; used: string[]; set: (letter: string | null) => void } | null {
    if (!matchAsk) return null;
    if (matchAsk.strokeId) {
      const stroke = highlights.find(h=>h.id===matchAsk.strokeId);
      if (!stroke) return null;
      return {
        key: `stroke|${stroke.id}`,
        letter: stroke.matchLetter,
        waiting: openStrokeLetters(highlights, stroke.id),
        used: highlights.flatMap(h=>h.matchLetter ? [h.matchLetter] : []),
        set: (letter) => setStrokeMatch(stroke.id, letter),
      };
    }
    const level = floorLevels.find(l=>l.id===matchAsk.levelId);
    if (!level) return null;
    const sectors = sectorsOf(level);
    return {
      key: `${matchAsk.levelId}|${matchAsk.part}|${matchAsk.edge}`,
      letter: matchLetterAt(level, matchAsk.part, matchAsk.edge),
      waiting: openMatchLetters(sectors, matchAsk.part < 0 ? level.portions.length : matchAsk.part),
      used: sectors.flatMap(sector=>Object.values(sector.matches)),
      set: (letter) => setMatchLetter(level.id, matchAsk.part, matchAsk.edge, letter),
    };
  }

  /**
   * "Match line? Yes."
   *
   * If a letter elsewhere is still waiting for its other side, the question
   * becomes which one this meets. Otherwise it takes the next letter and is done.
   */
  function answerMatchYes() {
    const target = matchTarget();
    if (!matchAsk || !target) { setMatchAsk(null); return; }
    if (target.waiting.length > 0) { setMatchAsk({ ...matchAsk, linking: true }); return; }
    target.set(nextMatchLetter(target.used));
    setMatchAsk(null);
  }

  /** How the sheets that carry match highlights sit against each other. */
  const strokeJoin = joinStrokePages(highlights, pufOfPage);

  /**
   * Where a highlight is drawn on the sheet in view.
   *
   * On its own sheet, where it was swiped. On a sheet joined to its own by a
   * match line, carried across so it sits where the building continues.
   * Otherwise where it always was.
   */
  function placeStroke<T extends StoredHighlight>(h: T): T {
    if (!h.page || h.page === currentPageNo) return h;
    const carried = carryStroke(strokeJoin, h, currentPageNo, pufOfPage);
    return carried ? { ...h, a: carried.a, b: carried.b } : h;
  }

  /** The highlight under a point on the sheet in view: a swiped wall, or a match line. */
  function strokeUnder(pt: Pt): string | null {
    const reach = 8 / Math.max(viewerZoom, 0.05);
    for (const h of highlights) {
      if (!(h.lf > 0 || h.matchLetter)) continue;
      if (h.page && h.page !== currentPageNo) continue;
      const dx = h.b.x - h.a.x, dy = h.b.y - h.a.y, len2 = dx*dx + dy*dy;
      if (len2 === 0) continue;
      const t = Math.max(0, Math.min(1, ((pt.x - h.a.x)*dx + (pt.y - h.a.y)*dy) / len2));
      if (Math.hypot(pt.x - (h.a.x + t*dx), pt.y - (h.a.y + t*dy)) <= reach) return h.id;
    }
    return null;
  }

  /** The closed outline edge under a point on the sheet in view, if any. */
  function matchEdgeUnder(pt: Pt): { levelId: string; part: number; edge: number } | null {
    const reach = 6 / Math.max(viewerZoom, 0.05);
    const near = (a: Pt, b: Pt) => {
      const dx = b.x - a.x, dy = b.y - a.y, len2 = dx*dx + dy*dy;
      if (len2 === 0) return false;
      const t = Math.max(0, Math.min(1, ((pt.x - a.x)*dx + (pt.y - a.y)*dy) / len2));
      return Math.hypot(pt.x - (a.x + t*dx), pt.y - (a.y + t*dy)) <= reach;
    };
    const ordered = [...floorLevels].sort((a, b) => (a.id === activeLevel ? -1 : 0) - (b.id === activeLevel ? -1 : 0));
    for (const l of ordered) {
      if (levelHidden(l.id)) continue;
      const outlines: { part: number; pts: Pt[]; page: number | undefined }[] = [
        ...l.portions.map((pts, k) => ({ part: k, pts, page: l.portionPages?.[k] })),
        ...(l.traceClosed && l.tracePoints.length >= 3 ? [{ part: -1, pts: l.tracePoints, page: l.tracePage }] : []),
      ];
      for (const outline of outlines) {
        if (outline.page && outline.page !== currentPageNo) continue;
        for (let i = 0; i < outline.pts.length; i++) {
          if (near(outline.pts[i], outline.pts[(i + 1) % outline.pts.length])) return { levelId: l.id, part: outline.part, edge: i };
        }
      }
    }
    return null;
  }

  /**
   * What a level draws besides the outline in hand: its other portions, its
   * match lines, and any piece on another sheet floated to where it joins.
   */
  function levelExtras(l: FloorLevel, mk: number): React.ReactNode[] | null {
    const out: React.ReactNode[] = [];
    /* A match line: thick and dashed, the way a drafter draws one, over a
       pale band that hides the thin wall line underneath it. */
    const matchLine = (a: Pt, b: Pt, letter: string, key: string) => {
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const label = `MATCH ${letter}`;
      return (
        <g key={key}>
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#ffffff" strokeWidth={7*mk} opacity="0.92"/>
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={l.color} strokeWidth={5*mk}
            strokeDasharray={`${13*mk},${8*mk}`} strokeLinecap="butt"/>
          <rect x={mx - (label.length*3.4 + 6)*mk} y={my + 7*mk} width={(label.length*6.8 + 12)*mk} height={15*mk}
            fill="#0b0907" stroke={l.color} strokeWidth={0.9*mk}/>
          <text x={mx} y={my + 18*mk} textAnchor="middle" fontSize={10*mk} fill={l.color}
            fontFamily="monospace" fontWeight="bold">{label}</text>
        </g>
      );
    };
    const marksOn = (pts: Pt[], marks: Record<number, string> | undefined, key: string) =>
      Object.entries(marks ?? {}).forEach(([edge, letter]) => {
        const i = Number(edge);
        if (pts[i] && pts.length >= 3) out.push(matchLine(pts[i], pts[(i + 1) % pts.length], letter, `${key}-${edge}`));
      });

    l.portions.forEach((part, k) => {
      if (!drawnInPlace(l, l.portionPages?.[k]) || part.length === 0) return;
      const cx = part.reduce((n,p)=>n+p.x,0)/part.length, cy = part.reduce((n,p)=>n+p.y,0)/part.length;
      out.push(
        <g key={`part-${k}`}>
          <polygon points={part.map(p=>`${p.x},${p.y}`).join(" ")}
            fill={l.fromRoofPlan?"none":"rgba(249,115,22,0.08)"}
            stroke={l.color} strokeWidth={1.5*mk}
            strokeDasharray={l.fromRoofPlan?`${9*mk},${5*mk}`:"none"}/>
          <text x={cx} y={cy} textAnchor="middle" fontSize={10*mk} fill={l.color}
            fontFamily="monospace" fontWeight="bold" opacity="0.8">{String.fromCharCode(65+k)}</text>
        </g>
      );
      marksOn(part, l.portionMatches?.[k], `pm-${k}`);
    });
    if (l.traceClosed && drawnInPlace(l, l.tracePage)) marksOn(l.tracePoints, l.traceMatches, "tm");

    /* Pieces of this level drawn on other sheets, floated to where their
       match lines put them beside the piece on this sheet. */
    const sectors = sectorsOf(l);
    const elsewhere = sectors.map(sector => !drawnInPlace(l, sector.page));
    if (elsewhere.some(Boolean) && sectors.every(sector => pufOfPage(sector.page) > 0)) {
      const view = sectors.findIndex(sector => sector.page === currentPageNo);
      const joined = view >= 0 ? joinSectors(sectors, pufOfPage) : null;
      if (joined) elsewhere.forEach((away, index) => {
        if (!away) return;
        const pts = floatSector(sectors, joined, view, index, pufOfPage);
        if (!pts || pts.length < 3) return;
        const cx = pts.reduce((n,p)=>n+p.x,0)/pts.length, cy = pts.reduce((n,p)=>n+p.y,0)/pts.length;
        out.push(
          <g key={`float-${index}`} opacity="0.6">
            <polygon points={pts.map(p=>`${p.x},${p.y}`).join(" ")} fill="rgba(249,115,22,0.05)"
              stroke={l.color} strokeWidth={1.2*mk} strokeDasharray={`${5*mk},${4*mk}`}/>
            <text x={cx} y={cy} textAnchor="middle" fontSize={10*mk} fill={l.color}
              fontFamily="monospace" fontWeight="bold">SHEET {sectors[index].page}</text>
          </g>
        );
      });
    }
    return out.length > 0 ? out : null;
  }

  /**
   * The rows a set of levels is saved as.
   *
   * One row per level, as before, and one more for each further run of wall.
   * A level in one piece is one row. A level in portions is its largest
   * outline and a row for each other. A level cut by match lines is first
   * joined on them: the row carries the building as it stands, not the
   * pieces it was drawn in, so everything downstream reads one outline and
   * never learns the floor was split. The pieces themselves ride along on
   * the level's row, to be traced again when the job reopens.
   */
  function overlayRowsFor(levels: FloorLevel[]) {
    const floorPuf = tabScales.floor.pageUnitsPerFoot;
    return levels.flatMap((level, i) => {
      const base = {
        /* A level left unnamed is written down by its place in the list, so
           two of them are never mistaken for one further along. */
        isKeyFloor: level.isKeyFloor, overlayType: "Level",
        level: level.levelName.trim().toLowerCase() === "level" || !level.levelName.trim() ? `Level ${i + 1}` : level.levelName,
        color: level.color, pageNumber: currentPageNo,
        fromRoofPlan: Boolean(level.fromRoofPlan), refPoint: level.refPoint,
      };
      const sectors = sectorsOf(level);
      const marked = sectors.some(sector => Object.keys(sector.matches).length > 0);
      if (sectors.length === 0 || (level.portions.length === 0 && !marked) || !sectors.every(sector => pufOfPage(sector.page) > 0)) {
        return [{ ...base, id: i+1, points: level.tracePoints, closed: level.traceClosed,
                  linealFeet: level.linealFeet, alignedPoints: level.tracePoints, portionOf: null as number | null }];
      }
      const joined = joinSectors(sectors, pufOfPage);
      /* The join comes back in its first piece's sheet units. Everything
         saved is read at the one scale saved with it, so it is put there. */
      const anchorPuf = pufOfPage(sectors[0].page);
      const k0 = floorPuf && anchorPuf ? floorPuf / anchorPuf : 1;
      const scaled = (pts: Pt[]) => (k0 === 1 ? pts : pts.map(p => ({ x: p.x * k0, y: p.y * k0 })));
      /* The reference point is carried from the sheet it was picked on to where that sheet's piece landed. */
      let refPoint = level.refPoint;
      if (refPoint) {
        const from = sectors.findIndex(sector => sector.page && sector.page === level.refPage);
        const moved = from > 0 ? floatPoint(sectors, joined, 0, from, pufOfPage, refPoint) : refPoint;
        if (moved) refPoint = { x: moved.x * k0, y: moved.y * k0 };
      }
      const pieces = {
        sectors: sectors.map(sector => ({ points: sector.points, page: sector.page, matches: sector.matches })),
        sectorRef: level.refPoint ? { point: level.refPoint, page: level.refPage ?? 0 } : null,
      };
      /* A piece with corners goes first, so the outline the level is known by
         is never a lone straight wall while a fuller piece exists. */
      const chains = [...joined.chains].sort((x, y) => Number(y.points.length >= 3) - Number(x.points.length >= 3));
      return chains.map((chain, k) => {
        const pts = scaled(chain.points);
        const shape = { points: pts, alignedPoints: pts, closed: !chain.open, openOutline: chain.open, insideOutline: chain.inside };
        return k === 0
          ? { ...base, ...shape, ...pieces, refPoint, id: i+1, linealFeet: level.linealFeet, portionOf: null as number | null }
          : { ...base, ...shape, refPoint, id: (i+1)*1000 + k, isKeyFloor: false, linealFeet: chain.feet, portionOf: (i+1) as number | null };
      });
    });
  }

  function duplicateOutline(fromId: string, toId: string) {
    const src = floorLevels.find(l => l.id === fromId);
    if (!src || src.tracePoints.length < 3) return;
    setFloorLevels(prev => prev.map(l => l.id === toId ? {
      ...l,
      tracePoints: src.tracePoints.map(p => ({ ...p })),
      portions: src.portions.map(part => part.map(p => ({ ...p }))),
      portionPages: src.portionPages ? [...src.portionPages] : undefined,
      portionMatches: src.portionMatches ? src.portionMatches.map(marks => ({ ...marks })) : undefined,
      tracePage: src.tracePage,
      traceMatches: src.traceMatches ? { ...src.traceMatches } : undefined,
      refPage: src.refPage,
      traceClosed: src.traceClosed,
      traceMode: false,
      refPoint: src.refPoint ? { ...src.refPoint } : l.refPoint,
      linealFeet: src.linealFeet,
      stored: false,
    } : l));
  }

  function duplicateElevation(from:string, to:string) {
    const src=elevData.find(e=>e.direction===from);
    if (!src) return;
    // A duplicate is a copy of something already gripped, so it arrives
    // stored. Making the estimator click Store on work they did not redo was
    // busywork.
    const next=elevData.map(ed=>ed.direction===to?{ ...ed, areas:src.areas.map(a=>({...a,id:`${to}-${a.areaIndex}-${Date.now()}`,stored:true})) }:ed);
    setElevData(next);
    // Persist immediately with the fresh array - duplicating and then
    // needing a separate Store click afterward (which could read stale
    // state) was the "have to click Store twice" bug.
    storeElevations(next);
  }

  // -- Section auto-populate inventory ----------------------------------------
  /**
   * Quantities for one section, counted the way the material audit
   * established: braces, planks, guardrails and coupling pins all repeat at
   * every jump. Counting them once at ground level - which is what this did
   * before - understated each by roughly the jump count.
   *
   * Jumps come from the same frame-makeup engine Set Scaffold and Estimate
   * Review use, so a section can never disagree with them about how tall the
   * run is. Rules come from Backend so each company can set its own standard.
   */
  function autoPopulateSectionInventory(secId:string, wallPts:Pt[], puf:number|null) {
    if (!puf||wallPts.length<2) return;
    let totalLF=0;
    for (let i=0;i<wallPts.length-1;i++) {
      totalLF+=Math.sqrt((wallPts[i+1].x-wallPts[i].x)**2+(wallPts[i+1].y-wallPts[i].y)**2)/puf;
    }
    const sec=sections.find(s=>s.id===secId); if(!sec) return;

    const bayLen=backendSettings?.scaffold?.defaultBayLength??10;
    const reach=backendSettings?.scaffold?.workerReachHeight??6;
    const jackMax=backendSettings?.scaffold?.screwJackMaxExtension??12;

    const rules=backendSettings?.material?.rules;
    const bracesPerBayPerJump=rules?.crossBracesPerBayPerJump??2;
    const railTop=rules?.guardrailTopPerBay??4;
    const railMid=rules?.guardrailIntermediatePerBay??2;
    const pinsPerFrame=rules?.couplingPinsPerFrame??2;

    const bayCount=Math.max(1,Math.ceil(totalLF/bayLen));
    const legs=bayCount+1;

    // Planks per deck follow scaffold width, not a hardcoded 3.
    const plankPB=planksPerBayForWidth(parseFt(sec.frameWidth));

    // Top of Wall is the wall height; the top deck sits a worker's reach below.
    const wallHeight=sec.topOfWallDistance||0;
    const makeup=computeFrameMakeup(Math.max(0, wallHeight-reach), jackMax);
    const frameTall=Math.max(1, makeup.frameTall);

    const totalFrames=legs*frameTall;
    const totalPlanks=bayCount*plankPB*frameTall;
    const totalBraces=bayCount*frameTall*bracesPerBayPerJump;
    // Top jump gets the full set; every jump below gets the intermediate rail.
    const totalRails=bayCount*(railTop+Math.max(0,frameTall-1)*railMid);
    // Every frame joint takes pins except the topmost - guardrail posts
    // occupy those sockets instead.
    const totalPins=legs*Math.max(0,frameTall-1)*pinsPerFrame;

    setSections(prev=>prev.map(s=>s.id===secId?{
      ...s,
      totalLF:parseFloat(totalLF.toFixed(1)),
      totalLegs:legs, totalFrames, totalPlanks,
      frameMakeup:s.frameMakeup.map((f,i)=>{
        if(i===0) return {...f,qty:totalFrames};
        if(f.partNo==="AL1S") return {...f,qty:legs};
        if(f.partNo==="BP1")  return {...f,qty:legs};
        if(f.partNo==="B82")  return {...f,qty:totalBraces};
        if(f.partNo==="GR8")  return {...f,qty:totalRails};
        if(f.partNo==="CPS")  return {...f,qty:totalPins};
        if(f.partNo==="WP10") return {...f,qty:totalPlanks};
        return f;
      }),
    }:s));
  }

  // -- Viewer mouse handlers --------------------------------------------------
  function handleViewerMouseDown(e:React.MouseEvent<HTMLDivElement>) {
    /* The scroll bars belong to the viewer, not to the drawing. */
    if (onScrollBar(e)) return;
    /* Space and drag, or the middle button: slide the sheet, place nothing. */
    if (e.button === 1 || (e.button === 0 && spaceHeld.current)) {
      const box = viewerRef.current;
      if (box) {
        e.preventDefault();
        panFrom.current = { x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.scrollTop };
        setPanning(true);
      }
      return;
    }
    if (e.button !== 0) return;
    const pt=getImgPt(e); if(!pt) return;

    // Measuring is a read, not an edit, so it takes the click before any
    // mode that would change the drawing.
    if (checkMode) {
      if (checkSpan) return;
      const snapped = snapPoint(pt).pt;
      if (!checkFrom) { setCheckFrom(snapped); setCheckTo(null); return; }
      setCheckSpan({ a: checkFrom, b: orthoSnap(checkFrom, snapped).pt });
      setCheckFrom(null); setCheckTo(null);
      return;
    }
    if (measureMode) {
      const snapped = snapPoint(pt).pt;
      if (!measureFrom) { setMeasureFrom(snapped); setMeasureTo(null); return; }
      const puf = scale.pageUnitsPerFoot;
      const squared = orthoSnap(measureFrom, snapped).pt;
      const ft = puf > 0 ? Math.hypot(squared.x-measureFrom.x, squared.y-measureFrom.y)/puf : 0;
      const rounded = parseFloat(ft.toFixed(2));
      setMeasurements(prev => [...prev, { a: measureFrom, b: squared, ft: rounded }]);
      /*
       * In Full Bid a measurement is almost always a wall height.
       *
       * Ground to top of wall on an elevation sheet, for the stroke the
       * estimator has selected - so it goes straight into that stroke's
       * height rather than onto a list he then has to copy from.
       */
      if (depthTab === "full-bid" && rounded > 0 && activeStroke) {
        setHighlights(prev=>prev.map(row=>row.id===activeStroke.id?{ ...row, heightFt: rounded }:row));
        setHeightDrafts(prev=>({ ...prev, [activeStroke.id]: String(rounded) }));
      }
      setMeasureFrom(null); setMeasureTo(null);
      return;
    }

    if (highlightMode) {
      if (!scale.locked) return;   // nothing measured without a scale
      setStrokeFrom(pt); setStrokeTo(pt);
      return;
    }

    // Reference-point pick takes priority over every other mode - one
    // click sets the anchor for that level and exits pick mode.
    /*
     * A reference point can be picked up and moved.
     *
     * Only with nothing else in hand, so a click near one while tracing or
     * measuring still does what that tool does.
     */
    if (activeTab==="floor" && !refPickLevelId && !scale.pickingPoint && !gripMode
        && !floorLevels.some(l=>l.traceMode&&!l.traceClosed)) {
      const grab = 10 / Math.max(viewerZoom, 0.05);
      const held = floorLevels.find(l=>l.refPoint && Math.hypot(l.refPoint.x-pt.x, l.refPoint.y-pt.y) <= grab);
      if (held && (!held.refPage || held.refPage === currentPageNo || drawnInPlace(held, held.refPage))) {
        e.preventDefault(); setActiveLevel(held.id); setRefDragLevelId(held.id);
        refDragKind.current = { alone: e.altKey, last: pt };
        return;
      }
      /* A click on a closed outline's edge always asks the match-line
         question, even where passing over it was answered "no" before. */
      const edge = matchEdgeUnder(pt);
      if (edge) {
        matchDeclined.current.delete(`${edge.levelId}|${edge.part}|${edge.edge}`);
        setMatchAsk({ ...edge, at: pt, linking: false });
        return;
      }
      const swiped = depthTab === "full-bid" ? strokeUnder(pt) : null;
      if (swiped) {
        matchDeclined.current.delete(`stroke|${swiped}`);
        setMatchAsk({ levelId: "", part: -1, edge: -1, strokeId: swiped, at: pt, linking: false });
        return;
      }
      if (matchAsk) setMatchAsk(null);
    }
    if (refPickLevelId) {
      const snapped = snapPoint(pt, refPickLevelId ?? undefined);
      setFloorLevels(prev=>prev.map(l=>l.id===refPickLevelId?{...l,refPoint:snapped.pt,refPage:currentPageNo,stored:false}:l));
      setRefPickLevelId(null);
      return;
    }
    if (scale.pickingPoint&&!scale.locked) {
      if(scale.pickingPoint===1) setScale({point1:pt,pickingPoint:2});
      else setScale({point2:pt,pickingPoint:null});
      return;
    }
    const lvl=floorLevels.find(l=>l.id===activeLevel);
    if (lvl?.traceMode&&!lvl.traceClosed) {
      /* Square to the point before it, which is the wall being followed. The
         first point of an outline has nothing to be square to. */
      const previous = lvl.tracePoints[lvl.tracePoints.length - 1];
      const placed = placeTracePoint(pt, previous, e.altKey);
      setFloorLevels(prev=>prev.map(l=>l.id===activeLevel?{...l,tracePoints:[...l.tracePoints,placed],
        tracePage:l.tracePoints.length===0?currentPageNo:l.tracePage}:l));
      setTracePreview(null);
      return;
    }
    if (gripMode) { setGripStart(pt); setGripCurrent(pt); return; }
    const sec=sections.find(s=>s.id===activeSection);
    if (wallOutlineMode&&sec&&!sec.wallComplete) {
      /* Square to the point before it, same as the plan trace. A wall profile
         is mostly plumb and level - and where it genuinely is not, a parapet
         batter or a sloped soffit, it is past five degrees and left alone. */
      const previous = sec.wallOutline[sec.wallOutline.length - 1];
      const placed = previous ? orthoSnap(previous, pt).pt : pt;
      setSections(prev=>prev.map(s=>s.id===activeSection?{...s,wallOutline:[...s.wallOutline,placed]}:s));
    }
  }

  function handleViewerMouseMove(e:React.MouseEvent<HTMLDivElement>) {
    if (panFrom.current) {
      const box = viewerRef.current;
      if (box) {
        box.scrollLeft = panFrom.current.left - (e.clientX - panFrom.current.x);
        box.scrollTop = panFrom.current.top - (e.clientY - panFrom.current.y);
      }
      return;
    }
    /*
     * Tracing gets the snap marker too.
     *
     * The point it will grab was only ever shown while picking a reference
     * point or measuring - so while tracing, the one job where you are
     * constantly trying to land on a corner, nothing told you it was about
     * to snap. You found out after the click.
     */
    /*
     * Passing over a closed outline's edge asks whether it is a match line.
     *
     * Only with nothing in hand. The question stays put once asked, so it can
     * be reached and answered, and goes away when the cursor leaves the area.
     */
    if (activeTab==="floor" && !highlightMode && !refDragLevelId && !refPickLevelId && !measureMode && !checkMode && !scale.pickingPoint && !gripMode
        && !floorLevels.some(l=>l.traceMode&&!l.traceClosed)) {
      const raw = getImgPt(e);
      if (raw) {
        if (matchAsk) {
          const away = Math.hypot(raw.x - matchAsk.at.x, raw.y - matchAsk.at.y) * viewerZoom;
          if (away > 140 && !(e.target as HTMLElement | null)?.closest?.("[data-match-ask]")) setMatchAsk(null);
        } else {
          const edge = matchEdgeUnder(raw);
          const swiped = !edge && depthTab === "full-bid" ? strokeUnder(raw) : null;
          if (edge && !matchDeclined.current.has(`${edge.levelId}|${edge.part}|${edge.edge}`)) {
            setMatchAsk({ ...edge, at: raw, linking: false });
          } else if (swiped && !matchDeclined.current.has(`stroke|${swiped}`)) {
            setMatchAsk({ levelId: "", part: -1, edge: -1, strokeId: swiped, at: raw, linking: false });
          }
        }
      }
    } else if (matchAsk) {
      setMatchAsk(null);
    }
    if (refDragLevelId) {
      const raw = getImgPt(e);
      if (raw && refDragKind.current?.alone) {
        const snapped = snapPoint(raw, refDragLevelId);
        setSnapPreview(snapped.kind ? { pt: snapped.pt, kind: snapped.kind } : null);
        setFloorLevels(prev=>prev.map(l=>l.id===refDragLevelId?{...l,refPoint:snapped.pt,refPage:currentPageNo,stored:false}:l));
      } else if (raw && refDragKind.current) {
        /* Everything drawn on this sheet moves by what the cursor moved. A
           piece of a split level that lives on another sheet is left where
           it was traced; it follows on its match line by itself. */
        const dx = raw.x - refDragKind.current.last.x, dy = raw.y - refDragKind.current.last.y;
        refDragKind.current.last = raw;
        if (dx !== 0 || dy !== 0) {
          const shift = (p: Pt) => ({ ...p, x: p.x + dx, y: p.y + dy });
          setFloorLevels(prev=>prev.map(l=>({
            ...l,
            stored: false,
            tracePoints: drawnInPlace(l, l.tracePage) ? l.tracePoints.map(shift) : l.tracePoints,
            portions: l.portions.map((part, k)=>drawnInPlace(l, l.portionPages?.[k]) ? part.map(shift) : part),
            refPoint: l.refPoint && (!l.refPage || l.refPage === currentPageNo || drawnInPlace(l, l.refPage)) ? shift(l.refPoint) : l.refPoint,
          })));
        }
      }
      return;
    }
    if (refPickLevelId || measureMode || checkMode || floorLevels.some(l=>l.traceMode)) {
      const raw = getImgPt(e);
      if (raw) {
        const snapped = snapPoint(raw, refPickLevelId ?? undefined);
        setSnapPreview(snapped.kind ? { pt: snapped.pt, kind: snapped.kind } : null);
        /* Ground to top of wall is a plumb line, so the second point
           straightens itself the same way drawn work does. */
        if (measureMode && measureFrom) setMeasureTo(orthoSnap(measureFrom, snapped.pt).pt);
        if (checkMode && checkFrom && !checkSpan) setCheckTo(orthoSnap(checkFrom, snapped.pt).pt);
        const tracing = floorLevels.find(l=>l.id===activeLevel&&l.traceMode&&!l.traceClosed);
        if (tracing && !refPickLevelId && !measureMode && !checkMode) {
          setTracePreview(placeTracePoint(raw, tracing.tracePoints[tracing.tracePoints.length - 1], e.altKey));
          if (e.altKey) setSnapPreview(null);
        } else if (tracePreview) setTracePreview(null);
      }
    } else {
      if (snapPreview) setSnapPreview(null);
      if (tracePreview) setTracePreview(null);
    }
    if (!gripMode||!gripStart) return;
    const pt=getImgPt(e); if(pt) setGripCurrent(pt);
  }

  function handleHighlightMove(e:React.MouseEvent<HTMLDivElement>) {
    if (!highlightMode || !strokeFrom) return;
    const pt = getImgPt(e);
    if (!pt) return;
    /* Snapped live, so the line visibly straightens under the hand rather
       than jumping at release. */
    const ortho = orthoSnap(strokeFrom, pt);
    setStrokeTo(ortho.pt);
    setOrthoActive(ortho.snapped);
  }

  function handleHighlightUp() {
    setOrthoActive(false);
    if (!highlightMode || !strokeFrom || !strokeTo) return;
    const puf = tabScales.floor.pageUnitsPerFoot;
    const lf = puf > 0 ? Math.hypot(strokeTo.x-strokeFrom.x, strokeTo.y-strokeFrom.y)/puf : 0;
    // A stroke is a run, not a scribble - straight from press to release, so a
    // shaky hand cannot add lineal feet.
    if (lf >= 1) {
      // Fills the tile that is selected, rather than making a new one - the
      // tiles are the faces of the job and the stroke is how one is measured.
      const target = activeHighlight ?? highlights[0]?.id;
      setHighlights(prev => prev.map(h => h.id === target ? {
        ...h,
        a: { x: strokeFrom.x, y: strokeFrom.y },
        b: { x: strokeTo.x, y: strokeTo.y },
        lf: parseFloat(lf.toFixed(1)),
        page: currentPageNo,
        matchLetter: undefined,
      } : h));
      setHighlightMode(false);
    }
    setStrokeFrom(null); setStrokeTo(null);
  }

  function handleViewerMouseUp(e:React.MouseEvent<HTMLDivElement>) {
    if (panFrom.current) { panFrom.current = null; setPanning(false); return; }
    if (refDragLevelId) { setRefDragLevelId(null); refDragKind.current = null; setSnapPreview(null); return; }
    if (!gripMode||!gripStart||!gripCurrent) return;
    const puf=tabScales.elevation.pageUnitsPerFoot;
    if (!puf||puf<=0) { setGripStart(null); setGripCurrent(null); return; }
    const x=Math.min(gripStart.x,gripCurrent.x), y=Math.min(gripStart.y,gripCurrent.y);
    const w=Math.abs(gripCurrent.x-gripStart.x), h=Math.abs(gripCurrent.y-gripStart.y);
    if(w<5||h<5) { setGripStart(null); setGripCurrent(null); return; }
    /*
     * On a highlight, the grip is for height only. The stroke already claimed
     * the footage on the plan, and a grip box drawn on an elevation photo has
     * no business overruling it.
     */
    const stroke = usingHighlights ? highlights.find(row=>row.label===selectedElev) : undefined;
    const calc=calcGripArea(stroke ? stroke.lf*puf : w, h, puf);
    updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev?{
      ...ed,
      areas:ed.areas.map(a=>a.areaIndex===selectedArea?{ ...a, rect:{x,y,w,h}, ...calc }:a),
    }:ed));
    /*
     * The height goes onto the highlight itself, now.
     *
     * It used to live only on the elevation tile until Store Elevations copied
     * it across - so a grip that was never followed by a store left the stroke
     * with no height, and every page reading the strokes showed nothing. The
     * stroke is what the rest of the app reads; write it where it is read.
     */
    /*
     * One grip, the whole face.
     *
     * Three swipes along the north wall are one elevation drawing, and
     * gripping the same height three times off the same sheet is work that
     * exists only because the strokes were never grouped. So a grip taken
     * with a face selected lands on every stroke in that face; drill into a
     * single stroke and it lands on that one alone, which is what a stepped
     * wall needs.
     */
    if (stroke && calc.heightFt > 0) {
      const face = selectedFace;
      setHighlights(prev=>prev.map(h=>
        h.id===stroke.id || (face && h.face===face && h.lf>0)
          ? { ...h, heightFt: calc.heightFt }
          : h));
      if (face) {
        updateActiveFaces(prev=>prev.map(ed=>{
          const row=highlights.find(h=>h.label===ed.direction);
          return row && row.face===face && row.lf>0
            ? { ...ed, areas: ed.areas.map(a=>a.areaIndex===1
                ? { ...a, ...calcGripArea(row.lf*puf, h, puf) }
                : a) }
            : ed;
        }));
      }
    }
    setGripStart(null); setGripCurrent(null); setGripMode(false);
  }

  function handleViewerDblClick(e:React.MouseEvent) {
    const lvl=floorLevels.find(l=>l.id===activeLevel);
    if(lvl?.traceMode&&lvl.tracePoints.length>=3) {
      e.preventDefault();
      const lf=feetOfLevel({ ...lvl, traceClosed: true });
      /* Marked at the moment it closes, from the sheet it was drawn over. */
      const roof=currentPageIsRoofPlan();
      setFloorLevels(prev=>prev.map(l=>l.id===activeLevel?{...l,traceClosed:true,traceMode:false,linealFeet:lf,fromRoofPlan:roof}:l));
    }
  }

  // -- Store ------------------------------------------------------------------
  /**
   * Makes sure there is a project to store into.
   *
   * This used to replace the entire project store with one hardcoded record
   * whenever the storage key was missing - destroying every other bid, and
   * leaving the active project id pointing at something that no longer
   * existed. A page would then show the name it had loaded earlier while the
   * store handed everyone else a blank project.
   *
   * It now only creates a project when there genuinely is not one, and never
   * touches any that already exist.
   */
  function ensureBase() {
    try {
      const existing = getActiveProject();
      if (existing?.projectId) return;
    } catch { /* nothing readable yet, fall through and make one */ }
    createProject(projectName || "New Project");
  }

  function storeOverlay() {
    try {
      ensureBase();
      const elev=getActiveElevation();
      const key=floorLevels.find(l=>l.isKeyFloor);
      const lf=key?.linealFeet||0;
      const rawRows=overlayRowsFor(floorLevels);
      // Shift every level so its reference point coincides with the
      // anchor level's - this is what makes floors traced on different
      // pages stack into one correct building.
      const rows = alignOverlayRows(rawRows);
      const keyRow = rows.find(r=>r.isKeyFloor) ?? rows[0];
      const keyPts = keyRow?.alignedPoints ?? [];
      const puf=tabScales.floor.pageUnitsPerFoot;
      saveActiveElevation({ ...elev, linearFeet:lf,
        scale:scaleRecord(puf) ?? elev.scale,
        overlayGeometry:{ ...(elev.overlayGeometry??{ elevationName:elev.elevationName, levelName:"Main Level", tracedPerimeter:[], overlayPoints:[], wallSegments:[], referencePoints:[], elevationPoints:[], elevationRefs:[], elevationHeights:[], scale:null }), fullOverlayRows:rows, tracedPerimeter:keyPts, overlayPoints:keyPts, scale:scaleRecord(puf) },
      });
      setOverlayStored(true);
      setFloorLevels(prev=>prev.map(l=>({...l,stored:true})));
      setTimeout(()=>setOverlayStored(false),3000);
    } catch(e) { console.error(e); }
  }

  function storeElevations(sourceElevData?: typeof elevData) {
    // Guard: this is sometimes wired straight to onClick, which would
    // pass React's click event in as the first argument. Only accept a
    // real array; anything else falls back to current state.
    const src = Array.isArray(sourceElevData) ? sourceElevData : elevData;
    try {
      ensureBase();
      const elev=getActiveElevation();
      // Build elevation heights from grips - each area contributes
      const elevationHeights=src.map(ed=>{
        const filled=ed.areas.filter(areaMeasured);
        const avgH=filled.length?filled.reduce((s,a)=>s+a.heightFt,0)/filled.length:0;
        const totalLF=filled.reduce((s,a)=>s+a.lf,0);
        const totalLegs=filled.reduce((s,a)=>s+a.legs,0);
        const avgFrameTall=filled.length?Math.round(filled.reduce((s,a)=>s+a.frameTall,0)/filled.length):7;
        return {
          elevation:ed.direction,
          overallHeightInput:avgH?`${avgH.toFixed(1)}'`:"",
          belowGradeEnabled:false, belowGradeInput:"",
          multipleHeights:filled.length>1,
          totalLF, totalLegs, avgFrameTall,
          areas:filled.map(a=>({ areaIndex:a.areaIndex, lf:a.lf, heightFt:a.heightFt, frameTall:a.frameTall, legs:a.legs, bayCount:a.bayCount, fromLevelId:a.fromLevelId, toLevelId:a.toLevelId, baseElevationFt:deriveRunBaseFt(a, ed.areas) })),
        };
      });
      // Also update quantityEngine from elevation data
      const northData=src.find(e=>e.direction==="North");
      const totalBays=northData?.areas.reduce((s,a)=>s+(a.bayCount||0),0)||elev.quantityEngine.bayCount;
      const totalLegs=(totalBays||0)+1;
      const maxFrameTall=Math.max(...src.flatMap(e=>e.areas.map(a=>a.frameTall||7)),7);
      const puf=tabScales.elevation.pageUnitsPerFoot;
      const existing=elev.overlayGeometry??{ elevationName:elev.elevationName, levelName:"Main Level", tracedPerimeter:[], overlayPoints:[], wallSegments:[], referencePoints:[], elevationPoints:[], fullOverlayRows:[], elevationRefs:[], scale:null };
      // Courtyards - same per-face summary as building elevations, but
      // stored under their own key so totals can include or exclude them.
      const storedCourtyards = courtyards.map(cy=>({
        id: cy.id,
        name: cy.name,
        faces: cy.faces.map(face=>{
          const filled=face.areas.filter(areaMeasured);
          return {
            face: face.direction,
            totalLF: parseFloat(filled.reduce((s,a)=>s+a.lf,0).toFixed(1)),
            totalLegs: filled.reduce((s,a)=>s+a.legs,0),
            avgFrameTall: filled.length?Math.round(filled.reduce((s,a)=>s+a.frameTall,0)/filled.length):0,
            areas: filled.map(a=>({ areaIndex:a.areaIndex, lf:a.lf, heightFt:a.heightFt, frameTall:a.frameTall, legs:a.legs, bayCount:a.bayCount, fromLevelId:a.fromLevelId, toLevelId:a.toLevelId })),
          };
        }).filter(f=>f.totalLF>0),
      })).filter(cy=>cy.faces.length>0);

      // The strokes, with whatever height each was given.
      // The tier actually worked in, committed on every store - not only when
      // the handoff button happens to be the way out of the page.
      try{ setEstimateDepth(depthTab as EstimateDepth); setEstimateDepthState(depthTab as EstimateDepth); }catch{}

      /*
       * The stroke's own height wins.
       *
       * This took the elevation tile's figure whenever the tile existed - and
       * an untouched tile holds zero, which is not nullish, so a height typed
       * on the stroke was overwritten with nothing on the way to storage. Now
       * that the height is typed on the stroke, the stroke is the record and
       * the old tile is only a fallback for work gripped before this changed.
       */
      const storedHighlights = highlights.map(h => ({
        ...h,
        heightFt: h.heightFt > 0
          ? h.heightFt
          : highlightElev.find(row => row.direction === h.label)?.areas[0]?.heightFt ?? 0,
      }));

      /*
       * What the strokes come to.
       *
       * Each one is a run of known length at its own gripped height, so it goes
       * through the same engine as any other face - Full Bid gets real counts
       * off a few swipes, not a division sum.
       */
      const highlightTotals = storedHighlights.reduce((acc, h) => {
        if (h.lf <= 0 || h.heightFt <= 0) return acc;
        const engine = calculateQuantityEngine({
          linearFeet: h.lf,
          wallHeight: h.heightFt,
          standardBayLength: elev.scaffoldInput.standardBayLength,
          scaffoldWidth: elev.scaffoldInput.scaffoldWidth,
          frameHeight: elev.scaffoldInput.frameHeight,
          plankCountPerBay: elev.scaffoldInput.plankCountPerBay,
          bracePattern: elev.scaffoldInput.bracePattern,
          wallOffset: elev.scaffoldInput.wallOffset,
        });
        acc.lf += h.lf;
        acc.bayCount += engine.bayCount;
        acc.legCount += engine.legCount;
        acc.frameCount += engine.frameCount;
        acc.plankCount += engine.plankCount;
        acc.crossBraceCount += engine.crossBraceCount;
        acc.guardrailCount += engine.guardrailCount;
        acc.basePlateCount += engine.basePlateCount;
        acc.screwJackCount += engine.screwJackCount;
        acc.couplingPinCount += engine.couplingPinCount ?? 0;
        acc.frameTall = Math.max(acc.frameTall, engine.frameTall);
        acc.heightSum += h.heightFt * h.lf;
        return acc;
      }, { lf:0, bayCount:0, legCount:0, frameCount:0, plankCount:0, crossBraceCount:0,
           guardrailCount:0, basePlateCount:0, screwJackCount:0, couplingPinCount:0,
           frameTall:0, heightSum:0 });
      const hasHighlights = highlightTotals.lf > 0;

      const courtyardQty = courtyardQuantities({
        ...elev, courtyards: storedCourtyards, includeCourtyards,
      } as typeof elev);

      saveActiveElevation({
        ...elev,
        highlights: storedHighlights,
        // Coverage and height from the strokes when there are any - the
        // highlighter is the takeoff in Full Bid.
        ...(hasHighlights ? { linearFeet: parseFloat(highlightTotals.lf.toFixed(1)) } : {}),
        // Weighted by length, so a long face counts for more than a short one.
        wallHeight:hasHighlights
          ? parseFloat((highlightTotals.heightSum / highlightTotals.lf).toFixed(1))
          : src.find(e=>e.direction==="North")?.areas.filter(a=>a.heightFt>0).reduce((s,a,_,arr)=>s+a.heightFt/arr.length,0)||elev.wallHeight,
        overlayGeometry:{ ...existing, elevationHeights, projectNorthDeg, scale:scaleRecord(tabScales.floor.pageUnitsPerFoot || puf) ?? existing.scale },
        /*
         * Courtyards counted in with the rest. They are gripped like any other
         * face, and leaving them out priced a building with a light well short
         * by the whole of it. Set Scaffold recomputes this from the real layout
         * later and counts them the same way, so they are never counted twice.
         */
        quantityEngine: hasHighlights ? {
          ...elev.quantityEngine,
          bayCount: highlightTotals.bayCount + courtyardQty.bayCount,
          legCount: highlightTotals.legCount + courtyardQty.legCount,
          frameTall: Math.max(highlightTotals.frameTall, courtyardQty.frameTall),
          frameCount: highlightTotals.frameCount + courtyardQty.frameCount,
          plankCount: highlightTotals.plankCount + courtyardQty.plankCount,
          crossBraceCount: highlightTotals.crossBraceCount + courtyardQty.crossBraceCount,
          guardrailCount: highlightTotals.guardrailCount + courtyardQty.guardrailCount,
          basePlateCount: highlightTotals.basePlateCount + courtyardQty.basePlateCount,
          screwJackCount: highlightTotals.screwJackCount + courtyardQty.screwJackCount,
          couplingPinCount: highlightTotals.couplingPinCount + courtyardQty.couplingPinCount,
        } : {
          ...elev.quantityEngine,
          bayCount: totalBays + courtyardQty.bayCount,
          legCount: totalLegs + courtyardQty.legCount,
          frameTall: Math.max(maxFrameTall, courtyardQty.frameTall),
          frameCount: totalLegs * maxFrameTall + courtyardQty.frameCount,
          plankCount: (elev.quantityEngine.plankCount ?? 0) + courtyardQty.plankCount,
        },
        courtyards: storedCourtyards,
        includeCourtyards,
      });
      setElevStored(true); setTimeout(()=>setElevStored(false),3000);
    } catch(e) { console.error(e); }
  }

  // Converts a traced wall outline from raw page/image pixels into
  // feet-space points - x = linear footage along the wall, y = height in
  // feet, both relative to the outline's own lowest-left point. Doing the
  // conversion once here (using whichever scale was actually active when
  // the trace was made) means Set Scaffold V2 never has to guess which
  // scale applies to a given section's wall trace.
  function wallOutlineToFeet(pts: Pt[], puf: number): Pt[] {
    const baselineY = Math.max(...pts.map(p => p.y));
    const minX = Math.min(...pts.map(p => p.x));
    return pts.map(p => ({ x: (p.x - minX) / puf, y: (baselineY - p.y) / puf }));
  }

  function storeSection() {
    try {
      ensureBase();
      const elev=getActiveElevation();
      const sec=sections.find(s=>s.id===activeSection)??sections[0];
      if(!sec) return;
      const makeupStr=sec.frameMakeup.filter(f=>f.qty>0).map(f=>`${f.qty} x ${f.description}`).join("\n");

      // Use whichever scale was actually used to trace this section's
      // wall outline - the Section tab's own scale if set, otherwise
      // fall back to the Floor Plan scale (matches autoPopulateSectionInventory).
      /*
       * The section sheet's own scale, or none.
       *
       * It used to borrow the floor plan's scale when the section had not been
       * locked - silently, so a profile traced on a sheet drawn at a different
       * scale measured a building several times the real size and nothing said
       * why. A section without its own scale is not measured at all.
       */
      const tracePuf = tabScales.section.locked ? tabScales.section.pageUnitsPerFoot : null;
      const wallOutlineFt = (sec.wallOutline.length >= 2 && tracePuf && tracePuf > 0)
        ? wallOutlineToFeet(sec.wallOutline, tracePuf)
        : elev.sectionView.wallOutline;

      /*
       * Every section, each with its own everything.
       *
       * A job can carry several cuts and they share nothing - not the profile,
       * not the scale, not the drawing. Saving only the active one meant
       * switching tabs quietly discarded the others.
       *
       * Profiles are kept in the sheet's own page units rather than converted
       * to feet here. Set Scaffold lays the drawing out against the section's
       * own scale, and converting twice is how a wall ends up the wrong size.
       */
      const sectionPuf = tabScales.section.locked ? tabScales.section.pageUnitsPerFoot : null;
      const existing = elev.sectionViews ?? [];
      const sectionViews = sections
        .filter(row => row.wallOutline.length >= 2)
        .map(row => {
          const prior = existing.find(e => e.id === row.id);
          return {
            id: row.id,
            label: row.label,
            wallOutline: row.wallOutline.map(p => ({ x: p.x, y: p.y })),
            // The scale that was locked when this one was traced, kept.
            pageUnitsPerFoot: row.id === activeSection
              ? sectionPuf
              : prior?.pageUnitsPerFoot ?? sectionPuf,
            scaleLabel: row.id === activeSection
              ? tabScales.section.label
              : prior?.scaleLabel ?? "",
            scaffoldSide: row.scaffoldSide,
            wallOffset: row.wallOffset,
            // The gripped height, saved with every section - one height per job.
            topOfWallDistance: (elev.wallHeight ?? 0) > 0 ? elev.wallHeight : row.topOfWallDistance,
            frameWidth: row.frameWidth,
            // Korban redraws its own pieces; anything hand-placed survives.
            draftingAdditions: prior?.draftingAdditions ?? [],
          };
        });

      saveActiveElevation({
        ...elev,
        sectionViews,
        sectionView: {
          ...elev.sectionView,
          frameMakeup: makeupStr,
          selectedRun: "Run N-01",
          wallOffset: sec.wallOffset,
          sectionType: sec.label,
          wallOutline: wallOutlineFt,
          scaffoldSide: sec.scaffoldSide,
          pageUnitsPerFoot: sectionPuf,
          scaleLabel: tabScales.section.label,
        },
      });
      setSectionStored(true); setTimeout(()=>setSectionStored(false),3000);
    } catch(e) { console.error(e); }
  }

  function storeAll() { storeOverlay(); storeElevations(); storeSection(); }

  /**
   * Saves whatever has been done so far.
   *
   * Store All is the end of a stage; this is for the middle of one. A takeoff
   * abandoned halfway through a phone call should still be there afterwards,
   * and waiting until a stage is complete to write anything down is how an
   * afternoon gets lost.
   *
   * Same write as Store All - there is no second kind of save, and a partial
   * one that behaved differently would be a trap.
   */
  /**
   * Throws this project's takeoff away and starts it again.
   *
   * A takeoff belongs to its project and is always continued - which is right,
   * until the thing being continued is wrong. A trace taken before the scale
   * was locked, or levels added by mistake, then follows the job forever with
   * no way to be rid of it short of starting a new bid.
   *
   * Clears the geometry, the grips, the stored sheet and the part ledger.
   * Leaves the project, its name and everything priced on it alone.
   */
  function clearTakeoff() {
    const sure = window.confirm(
      "Clear this takeoff?\n\nEvery traced level, reference point, grip and the plan sheet go with it. The project itself stays.",
    );
    if (!sure) return;
    try {
      const project = getActiveProject();
      const elev = getActiveElevation();
      saveActiveElevation({
        ...elev,
        linearFeet: 0,
        wallHeight: 0,
        overlayGeometry: null,
        elevationBreakdown: [],
        partLedger: [],
        courtyards: [],
      });
      if (project?.projectId) void clearPlanSheet(project.projectId);
    } catch { /* nothing stored to clear */ }

    setFloorLevels([{
      id: "lvl-1", levelName: "Level", isKeyFloor: true, linealFeet: 0,
      color: LEVEL_COLORS[0], tracePoints: [], traceClosed: false,
      traceMode: false, stored: false, refPoint: null, portions: [],
    }]);
    setElevData(makeElevData(ELEVATION_DIRS));
    setHighlights([]); setHighlightElev([]); setHighlightMode(false);
    setTabScales({ floor: DEFAULT_SCALE, elevation: DEFAULT_SCALE, section: DEFAULT_SCALE });
    setViewerUrl(""); setPdfDoc(null); setImageSource(null);
    setExtractedPages([]); setActiveExtracted(null);
    setOverlayStored(false); setElevStored(false); setLastSaved(null);
  }

  function saveWork() {
    storeAll();
    setLastSaved(new Date());
    /*
     * Touch the project so everything downstream knows the job moved.
     *
     * Plan Desk, the Bid Room and the Bid/Job Log all sort and report on when
     * a project was last worked. A takeoff that saves without updating that is
     * a job that looks abandoned while someone is sitting in it.
     */
    try { updateActiveProject({}); } catch { /* nothing to touch yet */ }
  }

  function addSection() {
    if(sections.length>=4) return;
    const label=SECTION_LABELS[sections.length];
    const id=label.replace("-","").toLowerCase();
    const wallOff=backendSettings?.scaffold?.wallOffset??1;
    // Wall height, not worker reach - see the note on SectionView.
    const topOfWall=getActiveElevation()?.wallHeight??0;
    const fw:ScaffoldWidth="3'";
    setSections(prev=>[...prev,{ id, label, wallOffset:wallOff, topOfWallDistance:topOfWall, frameWidth:fw, wallOutline:[], wallComplete:false, scaffoldSide:"left", frameMakeup:getFrameParts(fw), totalLF:0, totalLegs:0, totalFrames:0, totalPlanks:0 }]);
    setActiveSection(id);
  }

  /**
   * Which control the walkthrough is currently talking about. The step text
   * says what to do; this makes the thing itself glow, so an estimator does
   * not have to hunt the screen for the button being described.
   */
  /**
   * Which control the walkthrough is pointing at.
   *
   * This ran one path for both tiers - and that path was Korban Bid's. A Full
   * Bid never traces a floor and never sets a reference point, so the pointer
   * stopped on "trace" and stayed there: it glowed on a control that tier does
   * not use, and never advanced to the highlighter, the grip or the store
   * button. The tiers measure differently, so they are walked differently.
   */
  const currentGuide = (() => {
    if (depthTab === "quick-bid" || guideHidden || walkthroughHidden) return null;
    if (!viewerUrl) return "upload";
    if (!scale.locked) return "scale";

    if (depthTab === "full-bid") {
      if (!highlights.some(h => h.lf > 0)) return "highlight";
      /* The marker comes first. Heights are the second pass, and the guide
         does not ask for one until the estimator says he is done swiping. */
      if (!highlightsComplete) return "highlight";
      if (highlights.some(h => h.lf > 0 && h.heightFt <= 0)) return "grip";
      if (!elevStored) return "store";
      return null;
    }

    if (!floorLevels.every(l=>l.refPoint)) return "reference-point";
    if (!floorLevels.some(l=>l.tracePoints.length>=3)) return "trace";
    if (!elevData.some(ed=>ed.areas.some(areaMeasured))) return "grip";
    if (!overlayStored && !elevStored) return "store";
    if (!sections.some(sec => sec.wallComplete)) return "section";
    return null;
  })();

  /**
   * What Korban has noticed, as opposed to what it is telling you to do next.
   * Built here rather than inline so the walkthrough row can sit it alongside
   * - two voices, side by side, in different colours so an observation never
   * reads as an instruction.
   */
  const drawingArmed =
    highlightMode ||
    measureMode ||
    checkMode ||
    gripMode ||
    refPickLevelId !== null ||
    Boolean(scale.pickingPoint) ||
    floorLevels.some(level => level.traceMode) ||
    wallOutlineMode;

  /*
   * A sheet that prints a different scale than its sub section is set to.
   *
   * The sub section's scale holds silently from sheet to sheet - which is
   * wrong on the one sheet drawn at another scale, and wrong without a sign.
   * Korban Thinks says so, in red, and the scale bar offers that sheet its own.
   */
  const scaleMismatch = (() => {
    if (!viewerUrl || depthTab === "quick-bid") return null;
    const held = sectionScales[activeTab];
    if (!held || pageScales[currentPageNo]) return null;
    const guess = sheetGuesses.find(g=>g.pageNumber===currentPageNo&&g.pageUnitsPerFootHint);
    if (!guess?.pageUnitsPerFootHint) return null;
    const printed = guess.pageUnitsPerFootHint * RENDER_SCALE;
    if (Math.abs(printed / held.pageUnitsPerFoot - 1) <= SCALE_CHECK_TOLERANCE) return null;
    return {
      printed, label: guess.scaleLabel,
      text: `Sheet prints ${guess.scaleLabel}, not ${held.label ? `the ${held.label}` : "the scale"} set here. Use this sheet's scale if that is right.`,
    };
  })();

  const korbanReadsIt = (() => {
    /*
     * Full Bid gets an opinion too.
     *
     * This was Korban Bid only, written when Korban Bid was the tier with
     * anything to notice. Full Bid now has faces, heights it may be missing
     * and a scale it may have taken off a title block without anyone looking
     * at it - which is exactly the sort of thing this box exists to say out
     * loud. Quick Bid has its own flags on its own form.
     */
    const flags: KorbanGuidanceFlag[] = [];
    if (depthTab === "quick-bid") return flags;
    if (scaleMismatch) flags.push({ tone: "alert", text: scaleMismatch.text });

    /*
     * A sheet that says Match or Matchline is a piece of a plan, not all of it.
     *
     * Asked once per sheet, and only until a match line has been marked on
     * it - after that the estimator has answered.
     */
    if (activeTab === "floor" && viewerUrl && matchPages.has(currentPageNo)) {
      const markedHere = depthTab === "full-bid"
        ? highlights.some(h => h.matchLetter && (!h.page || h.page === currentPageNo))
        : floorLevels.some(l => sectorsOf(l).some(sector => (!sector.page || sector.page === currentPageNo) && Object.keys(sector.matches).length > 0));
      if (!markedHere) {
        flags.push({ tone: "note", text: depthTab === "full-bid"
          ? "Match line on this sheet. Is the plan split across sheets? Swipe the match line, hover it, answer Yes."
          : "Match line on this sheet. Is the plan split across sheets? Trace this piece, hover its edge on the match line, answer Yes." });
      }
    }
    if (strokeJoin.warnings.length > 0 && depthTab === "full-bid") {
      strokeJoin.warnings.forEach(text => flags.push({ tone: "warn", text }));
    }

    if (scale.locked && scale.stale) {
      flags.push({ tone:"warn", text:"This job's scale was read off the sheet before a correction and measures long. Set it again, and re-check lengths taken with it." });
    } else if (scale.locked && scale.source==="sheet" && !scale.checked) {
      flags.push({ tone:"note", text:"Scale is the sheet's printed one, not checked. One known dimension proves it." });
    }
    if (!scale.locked && scale.fromSheet && reducedSheet && viewerUrl) {
      flags.push({ tone:"warn", text:`Sheet is ${sheetSizeLabel} - looks like a reduced print. Its printed scale will not hold. Pick two points.` });
    }

    if (depthTab === "full-bid") {
      const swiped = highlights.filter(h=>h.lf>0);
      const ungripped = swiped.filter(h=>h.heightFt<=0);
      const faceGroups = groupStrokesByFace(highlights);

      if (scale.fromSheet && !scale.locked && viewerUrl && !reducedSheet) {
        flags.push({ tone:"warn", text:`Scale came off the sheet - ${scale.label}. Confirm it, or measure a wall you know.` });
      } else if (!scale.locked && viewerUrl) {
        flags.push({ tone:"warn", text:"Scale not locked. Nothing measured counts yet." });
      }
      if (ungripped.length > 0 && highlightsComplete) {
        flags.push({ tone:"warn", text:`${ungripped.length} face${ungripped.length===1?"":"s"} still need a height: ${ungripped.map(strokeDisplayName).join(", ")}.` });
      }
      if (swiped.length > 0 && !highlightsComplete) {
        flags.push({ tone:"note", text:`${swiped.length} face${swiped.length===1?"":"s"} swiped, ${Math.round(swiped.reduce((sum,h)=>sum+h.lf,0))}'. Heights come after.` });
      }
      const sheetHere = extractedPages.find(pg=>pg.pageNumber===currentPageNo);
      if (measurements.length > 0 && sheetHere && isPlanTag(sheetHere.tag)) {
        flags.push({ tone:"warn", text:"That measurement was taken on a plan, not an elevation. Heights come off an elevation sheet." });
      }
      if (swiped.length > 0 && swiped.some(h=>!h.face)) {
        flags.push({ tone:"note", text:"Some strokes have no face. Set project north." });
      }
      const stepped = faceGroups.filter(g=>g.stepped);
      if (stepped.length > 0) {
        flags.push({ tone:"note", text:`${stepped.map(g=>g.face).join(" and ")} has two heights. That is two runs, not an average.` });
      }
      if (swiped.length > 0 && ungripped.length === 0 && !elevStored) {
        flags.push({ tone:"note", text:"Every face has a height. Store it." });
      }
      const levels = new Set(swiped.map(h=>h.level ?? 1));
      if (levels.size > 1) {
        flags.push({ tone:"note", text:`${levels.size} levels, counted as separate runs.` });
      }
      if (flags.length === 0) {
        flags.push({ tone:"note", text: viewerUrl
          ? (swiped.length === 0
              ? "Plans open, nothing swiped yet."
              : "Everything lines up.")
          : "No plans yet. Drop the set in." });
      }

      return flags;
    }

        const traced = floorLevels.filter(l=>l.tracePoints.length>=3);
        const grippedFaces = elevData.filter(ed=>ed.areas.some(areaMeasured));
        const sectioned = sections.filter(s=>s.wallComplete);

        if (!scale.locked && viewerUrl) {
          flags.push({ tone:"warn", text:"Scale not locked. Nothing measured counts yet." });
        }
        if (activeTab === "section" && !tabScales.section.locked && (sections.find(row => row.id === activeSection)?.wallOutline.length ?? 0) > 0) {
          // Sections are drawn larger than the plan they were cut from. Borrowing
          // the plan's scale measured a building several times the real size.
          flags.push({ tone:"warn", text:"Section sheets need their own scale. Lock one here." });
        }
        if (traced.length>0 && traced.some(l=>!l.refPoint)) {
          const missing = traced.filter(l=>!l.refPoint).length;
          flags.push({ tone:"warn", text:`${missing} level${missing===1?"":"s"} with no reference point. I cannot stack them.` });
        }
        if (grippedFaces.length>0 && sectioned.length===0) {
          flags.push({ tone:"note", text:"No section drawn. One pins the frame to the wall." });
        }
        if (traced.length>1 && grippedFaces.length===0) {
          flags.push({ tone:"note", text:"Floors traced, nothing gripped yet." });
        }
        if (sectioned.length>0 && sectioned.some(s=>s.topOfWallDistance<=0)) {
          flags.push({ tone:"warn", text:"No wall height - one frame per leg. Grip an elevation." });
        }
        if (floorLevels.some(l=>l.fromRoofPlan&&l.tracePoints.length>=3)) {
          flags.push({ tone:"note", text:"Outline came off a roof plan, drawn dashed - that line carries the overhang." });
        }
        if (courtyards.length>0 && !includeCourtyards) {
          flags.push({ tone:"note", text:`${courtyards.length} courtyard${courtyards.length===1?"":"s"} left out of totals. Make sure that is yours.` });
        }
        if (flags.length===0 && grippedFaces.length>0) {
          flags.push({ tone:"note", text:"Everything lines up." });
        }
        // An empty job still deserves an answer. Silence reads as broken.
        if (flags.length===0) {
          flags.push({ tone:"note", text: viewerUrl
            ? "Plans open, nothing measured."
            : "No plans yet." });
        }

    return flags;
  })();

  /*
   * The walkthrough's steps and what Korban has noticed, as one-line prompts.
   *
   * Both used to be cards laid across the top of the sheet. They are two
   * triangles on the bid type row now; this is what each has to say.
   */
  const walkSteps: KorbanGuidanceStep[] = (() => {
    if (depthTab === "quick-bid") return [];
    const anyTraced = floorLevels.some(l=>l.tracePoints.length>=3);
    const allRefs   = floorLevels.length>0 && floorLevels.every(l=>l.refPoint);
    const anyGrip   = elevData.some(ed=>ed.areas.some(areaMeasured));
    const steps: KorbanGuidanceStep[] = [
      { id:"upload", title:"Load the plans",
        body:"Drop the PDF in. I'll sort the sheets into their tabs; anything I'm unsure of waits in Sheet index.",
        // Restored work counts as done even before the sheet finishes
        // loading, or the walkthrough tells a full takeoff to start over.
        done: Boolean(viewerUrl) || floorLevels.some(l => l.stored && l.tracePoints.length >= 3) },
      { id:"scale", title:"Confirm the scale",
        body:"If the sheet printed one, Confirm it. Otherwise pick two points you know and type the distance.",
        why:"A printed scale only holds if the PDF is full size.",
        done: scale.locked },
      ...(depthTab === "full-bid" ? [
        { id:"highlight", title:"Swipe every face",
          body:"Press Highlight, then press, drag, release along each wall. Add a level if the building steps. Heights come after.",
          why:"A stroke takes everything inside its length - setbacks, pop-outs, the lot.",
          done: highlights.some(h => h.lf > 0) },
        { id:"grip", title:"Now the heights",
          body:"Back at the top of the list. Open an elevation sheet, pick a highlight, then Measure ground to top of wall - it lands in that highlight's box. Or type it.",
          why:"No height, no run.",
          done: highlights.some(h => h.lf > 0) && !highlights.some(h => h.lf > 0 && h.heightFt <= 0) },
      ] : [
        /* The anchor first. Picking it after the trace means going back
           over every level you already drew. */
        { id:"ref", title:"Pick the reference point",
          body:"Same fixed feature on every level - a column, a grid intersection. It glows when you are close enough to snap.",
          why:"It's what stacks the floors, so it comes before they are drawn.",
          done: allRefs },
        { id:"trace", title:"Trace the outline",
          body:"Click corner to corner, then Close. Near-square lines snap straight.",
          why:"Off a roof plan it draws dashed - that is the overhang.",
          done: anyTraced },
        { id:"grip", title:"Grip the elevations",
          body:"On Elevations, type each face's height, or set the scale there and drag a box over it.",
          why:"Height sets frames per leg.",
          done: anyGrip },
      ]),
      { id:"store", title:"Store the work",
        body: depthTab === "full-bid"
          ? "Nothing to press. Heights save as you type them."
          : "Store Overlay on the plan, Store Elevations on the elevations.",
        done: depthTab === "full-bid" ? elevStored : (overlayStored || elevStored) },
    ];

    /*
     * Korban Bid does everything Full Bid does and then draws sections
     * against the wall. Same walkthrough, one step longer - withholding
     * the pointer from someone who chose the deeper tier made no sense.
     */
    if (depthTab === "korban-bid") {
      steps.push({
        id: "section",
        title: "Draw the sections",
        body: "Start Section View and trace the wall profile where you need one.",
        why: "Pins the frame to the wall. Difference between 8% and 3%.",
        done: sections.some(sec => sec.wallComplete),
      });
    }
    return steps;
  })();
  const walkStep = walkSteps.find(step => !step.done) ?? null;
  const walkPrompts: KorbanTrianglePrompt[] = walkStep
    ? [{ id: `${depthTab}:${walkStep.id}`, text: `${walkStep.title}. ${walkStep.body}`, detail: walkStep.why }]
    : [];
  const thinksPrompts: KorbanTrianglePrompt[] = korbanReadsIt.map(flag => ({ id: flag.text, text: flag.text, tone: flag.tone }));

  const tabPages=extractedPages
    .filter(p=>tabAccepts(activeTab,p.tag,depthTab as EstimateDepth))
    .sort((a,b)=>
      SHEET_STRIP_ORDER.indexOf(a.tag) - SHEET_STRIP_ORDER.indexOf(b.tag) ||
      a.pageNumber - b.pageNumber);
  const activeSec=sections.find(s=>s.id===activeSection)??sections[0];
  // Zone-aware face list: either the building's elevations or the active
  // courtyard's faces. Everything downstream (grips, tagging, rendering)
  // works off this, so courtyards reuse the identical UI and logic.
  /*
   * Full Bid always has a tile waiting.
   *
   * A highlight is a face of the job, not a by-product of a gesture - so the
   * first one is there before anything is drawn, and the swipe fills it in.
   */
  useEffect(() => {
    if (depthTab !== "full-bid") return;
    setHighlights(prev => prev.length > 0 ? prev
      : [{ id:`hl-${Date.now().toString(36)}`, label:"Highlight 1", a:{x:0,y:0}, b:{x:0,y:0}, lf:0, heightFt:0, note:"", level:1 }]);
  }, [depthTab]);

  useEffect(() => {
    if (!activeHighlight && highlights.length > 0) setActiveHighlight(highlights[0].id);
  }, [highlights, activeHighlight]);

  /*
   * Heights write themselves down.
   *
   * With the second Store button gone there is nothing left to press after a
   * height is typed, so a typed height has to persist on its own or it would
   * live in React state until something else happened to save. Settled for a
   * moment first, so a number is written once rather than once per keystroke.
   */
  useEffect(() => {
    if (depthTab !== "full-bid" || !highlightsComplete) return;
    if (!highlights.some(h => h.lf > 0 && h.heightFt > 0)) return;
    const id = window.setTimeout(() => { try { storeElevations(); } catch {} }, 700);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlights, highlightsComplete, depthTab]);

  /*
   * Each tab offers its own sheets, without being asked.
   *
   * The index was there on every tab all along - but it only ever opened
   * itself once, after the scan, and from then on it was a button somebody
   * had to know to press. Moving to Elevations therefore looked like the
   * index had gone. It now opens on arrival whenever that tab has sheets
   * waiting, and only for sheets not already filed, so it stops appearing
   * once there is nothing left to place.
   */
  useEffect(() => {
    if (sheetGuesses.length === 0) return;
    const waiting = usefulSheets(sheetGuesses).filter(
      g => tabAccepts(activeTab, g.tag, depthTab as EstimateDepth) &&
           !extractedPages.some(pg => pg.pageNumber === g.pageNumber && pg.tag === g.tag),
    );
    if (waiting.length > 0) setSheetIndexOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, sheetGuesses, depthTab]);

  /*
   * Full Bid has one tab, so it cannot be left standing on another.
   *
   * Switching tiers while the Elevations tab was open would otherwise leave
   * the estimator looking at a panel with no tab to leave by.
   */
  useEffect(() => {
    if (depthTab === "full-bid" && activeTab !== "floor") setActiveTab("floor");
  }, [depthTab, activeTab]);

  /* Each face folds back up on arrival - the one before it stepping is no
     reason to expect this one to. */
  useEffect(() => { setShowExtraAreas(false); }, [selectedElev, activeZone]);

  /*
   * Faces follow the strokes.
   *
   * Which side of a wall is outside is judged against where the rest of the
   * job sits, so moving one wall can change the answer for another. Derived
   * from the whole set every time any of it changes, rather than fixed at the
   * moment a stroke happened to be drawn.
   *
   * A face the estimator corrected by hand is left alone - assignStrokeFaces
   * skips anything locked.
   */
  useEffect(() => {
    setHighlights(prev => {
      const next = assignStrokeFaces(prev, projectNorthDeg);
      return next.some((row, i) => row.face !== prev[i]?.face) ? next : prev;
    });
  }, [projectNorthDeg, highlights]);

  /*
   * In Full Bid the selected face is a highlight, not a compass point. Left on
   * "North" the tiles read "North Elevation" over a highlight's numbers.
   */
  useEffect(() => {
    if (depthTab !== "full-bid" || activeZone !== "building" || highlights.length === 0) return;
    if (!highlights.some(h => h.label === selectedElev)) setSelectedElev(highlights[0].label);
  }, [depthTab, activeZone, highlights, selectedElev]);

  useEffect(() => {
    setHighlightElev(prev => highlights.map(h =>
      prev.find(row => row.direction === h.label)
      ?? { direction: h.label, areas: [newElevArea(1, h.label)] },
    ));
  }, [highlights]);

  const activeCourtyard = courtyards.find(c=>c.id===activeZone) ?? null;
  /*
   * In Full Bid the elevation tiles are the highlighter strokes, not the four
   * compass faces - one tile per swipe, carrying the footage it claimed, with
   * its height typed or gripped underneath.
   */
  // Full Bid is highlights, always - there is a tile before anything is drawn.
  const usingHighlights = depthTab === "full-bid";
  const activeFaces: ElevationData[] = activeCourtyard
    ? activeCourtyard.faces
    : usingHighlights ? highlightElev : elevData;

  /** Routes a face-list update to the building or the active courtyard. */
  function updateActiveFaces(updater:(faces:ElevationData[])=>ElevationData[]) {
    if (activeCourtyard) {
      setCourtyards(prev=>prev.map(c=>c.id===activeCourtyard.id?{...c,faces:updater(c.faces)}:c));
    } else if (usingHighlights) {
      setHighlightElev(prev=>updater(prev));
    } else {
      setElevData(prev=>updater(prev));
    }
  }

  /*
   * There is always a face to render, even for the instant before there is.
   *
   * activeFaces is the highlight list on a Full Bid, and a job arriving from
   * Quick Bid has no strokes - so the list is empty, find() misses, and the
   * fallback to activeFaces[0] lands on undefined. Reading .areas off that is
   * what crashed the page on switching tabs.
   *
   * The effect that seeds the first highlight runs AFTER render, so it cannot
   * help the render that does the switching: for one frame the page holds the
   * new tier and the old tier's empty data. An estimator changing their mind
   * about how to bid a job is the most ordinary thing there is, and it has to
   * survive the frame in between.
   *
   * A stable id on the placeholder, so React does not remount it each render
   * in the rare case the list stays empty.
   */
  const currentElevData =
    activeFaces.find(e => e.direction === selectedElev)
    ?? activeFaces[0]
    ?? { direction: selectedElev, areas: [{ ...newElevArea(1, selectedElev), id: `pending-${selectedElev}` }] };
  const liveGrip=gripStart&&gripCurrent?{ x:Math.min(gripStart.x,gripCurrent.x), y:Math.min(gripStart.y,gripCurrent.y), w:Math.abs(gripCurrent.x-gripStart.x), h:Math.abs(gripCurrent.y-gripStart.y) }:null;
  const allLevelPoints=floorLevels.filter(l=>l.tracePoints.length>=2);
  const activeLvl=floorLevels.find(l=>l.id===activeLevel);

  // Cursor logic
  const isCapturing=scale.pickingPoint||gripMode||activeLvl?.traceMode||wallOutlineMode||Boolean(refPickLevelId);

  return (
    <main className="flex h-screen flex-col overflow-hidden bg-[#080604] text-white">
      <style>{`
        /* A strong pulse on whatever the walkthrough is pointing at - plain
           enough that the prompt need not be opened to see what it means. */
        @keyframes korbanGuideGlow {
          0%, 100% { box-shadow: 0 0 0 1px rgba(249,115,22,0.35), 0 0 0 0 rgba(249,115,22,0); border-color: rgba(249,115,22,0.6); }
          50% { box-shadow: 0 0 0 3px rgba(249,115,22,0.6), 0 0 24px 7px rgba(249,115,22,0.5); border-color: rgba(249,115,22,1); }
        }
        .korban-guide-glow {
          animation: korbanGuideGlow 1.3s ease-in-out infinite;
          position: relative;
        }
        @media (prefers-reduced-motion: reduce) {
          .korban-guide-glow { animation: none; border-color: rgba(249,115,22,1); box-shadow: 0 0 0 3px rgba(249,115,22,0.55); }
        }
      `}</style>
      <KorbanHeader
        title="Takeoff Workspace"
        subtitle={projectName||"Advanced Takeoff"}
        menuLinks={menuLinks}
        actionsAlwaysVisible
        actions={
          <>
            {/* Where the takeoff stands, so restored work is not mistaken for
                a fresh start - and unsaved work is not mistaken for saved. */}
            <span className="hidden items-center gap-1.5 pr-1 font-mono text-[10px] text-zinc-500 sm:flex">
              <span className={`h-1.5 w-1.5 rounded-full ${lastSaved ? "bg-emerald-400" : "bg-zinc-600"}`} />
              {lastSaved
                ? `Saved ${lastSaved.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                : "Not saved"}
            </span>
            {/*
              * Save Work only. Store All did the same write from the same
              * corner, which made two buttons for one action - and the stage
              * buttons at the bottom of each panel already handle finishing.
              * This one is for stopping mid-job.
              */}
            <button onClick={saveWork} className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20">+ Save Work</button>
            <span className="relative">
              <button
                onClick={()=>{ try{ setEstimateDepth(depthTab as EstimateDepth); }catch{} window.location.href="/set-scaffold-v2"; }}
                className="rounded-xl bg-orange-500 px-4 py-2.5 text-xs font-bold text-black hover:bg-orange-400">Scaffold Layout &rarr;</button>
              {/* Which triangle the cursor is on. One faint line, nothing by the cursor itself. */}
              {triangleName&&(
                <span aria-hidden="true" className="pointer-events-none absolute right-0 top-full mt-1.5 whitespace-nowrap text-[9px] tracking-[0.06em] text-zinc-500/70">
                  {triangleName.replace(/^korban/i, "KORBAN")}
                </span>
              )}
            </span>
          </>
        }
      />

      {/* Depth tabs - the bid type you're working at. All three are always
          visible; a depth you haven't worked yet simply opens with its
          inputs blank. Work carries forward to deeper tiers, never back. */}
      <div className="flex items-end gap-1 border-b border-zinc-900 bg-[#0b0b0b] px-6 pt-2">
        {([
          {id:"quick-bid",  label:"Quick Bid",  tools:["elevation"] as ActiveTab[]},
          {id:"full-bid",   label:"Full Bid",   tools:["floor","elevation"] as ActiveTab[]},
          {id:"korban-bid", label:"Korban Bid", tools:["floor","elevation","section"] as ActiveTab[]},
        ] as {id:DepthTab;label:string;tools:ActiveTab[]}[]).map(d=>{
          const active = depthTab===d.id;
          return (
          <button key={d.id} onClick={()=>{
              /*
               * Changing tier puts this tier's work away and brings out the
               * other's.
               *
               * The three tiers measure the same building three ways and they
               * do not mix - a traced outline underneath a set of highlighter
               * strokes drew a second scaffold and counted it. Nothing is
               * destroyed, so a job can be tried three ways and compared.
               */
              try{
                const current = getActiveElevation();
                const moved = switchElevationTier(current, d.id as EstimateDepth);
                saveActiveElevation(moved);
                setEstimateDepth(d.id as EstimateDepth);
                setEstimateDepthState(d.id as EstimateDepth);
              }catch{}
              setDepthTab(d.id);
              if(!d.tools.includes(activeTab)) setActiveTab(d.tools[0]);
              // Everything measured belongs to the tier that measured it, so
              // the page starts from the incoming tier's work.
              setTimeout(()=>window.location.reload(), 0);
            }}
            className={`relative flex items-center gap-2 rounded-t-lg border border-b-0 px-6 pt-2.5 pb-3 text-[11px] font-bold uppercase tracking-[0.15em] transition ${active?"text-white border-zinc-700":"text-zinc-600 hover:text-zinc-400 border-zinc-800"}`}
            style={{ background: active ? "#1a1a1a" : "#0b0b0b" }}>
            {d.label}
            {active && (
              <span className="absolute left-1/2 -translate-x-1/2 bottom-0 h-[2px] w-6 rounded-full bg-white/80 shadow-[0_0_4px_1px_rgba(255,255,255,0.35)]" />
            )}
          </button>
          );
        })}
        <div className="ml-auto flex items-center gap-3 self-center pb-2 text-[10px]">
          {depthTab!=="quick-bid" && !guideHidden && (
            <div className="flex items-center gap-0.5">
              <KorbanTriangle label="Korban Walkthrough" color="orange" prompts={walkPrompts}
                storageKey={`walk:${promptScope}`} idleText="Every step is done." onHover={setTriangleName} />
              <KorbanTriangle label="Korban Thinks" color="amber" prompts={thinksPrompts}
                storageKey={`thinks:${promptScope}`} onHover={setTriangleName} sweepDelay={0.7} />
            </div>
          )}
          {/*
            * What the scale resolved to, not just what was typed. A storey is
            * a few hundred page units on a normal sheet - if this reads a
            * couple of units per foot, the two points picked were nowhere near
            * the distance entered, and everything measured after will be wrong
            * by exactly that ratio.
            */}
          {scale.locked&&(
            <span className="font-mono text-orange-400 opacity-70">
              [lock]{scale.label ? ` ${scale.label}` : ""}
            </span>
          )}
        </div>
      </div>

      {/* Tools available at this depth - Quick Bid is a form, so it has none.
          Sub-tabs carry a light grey tint to sit below the depth tabs
          without competing with the orange accent. */}
      {depthTab!=="quick-bid" && (
      <div className="flex items-center gap-1.5 border-b border-zinc-900 bg-[#0f0f0f] px-6 py-1.5">
        {([{id:"floor",label:depthTab==="full-bid"?"Project Plans":"Floor Plan",icon:"\u229e"},{id:"elevation",label:"Elevations",icon:"\u2195"},{id:"section",label:"Section View",icon:"\u2702"}] as {id:ActiveTab;label:string;icon:string}[])
          /*
           * Full Bid is one surface.
           *
           * It used to send the estimator to an Elevations tab to grip a
           * height off a second sheet - which meant finding that sheet,
           * scaling it, and matching its drawings back to strokes on a
           * different tab. For a tier whose whole premise is a few swipes
           * down a plan, that was the heaviest part of the job and the part
           * everyone skipped. The height is typed on the stroke now, so
           * there is nothing on another tab to go to.
           */
          .filter(tool=>{
            if(depthTab==="full-bid")   return tool.id==="floor";
            return true;
          })
          .map(tool=>{
          const active = activeTab===tool.id;
          const count = extractedPages.filter(p=>tabAccepts(tool.id,p.tag,depthTab as EstimateDepth)).length;
          return (
          <button key={tool.id} onClick={()=>setActiveTab(tool.id)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1 text-[10px] font-bold transition ${active?"border-orange-500 bg-orange-500 text-black":"border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-orange-500/40"}`}>
            <span>{tool.icon}</span>{tool.label}
            {count>0&&(
              <span className={`rounded-full px-1.5 text-[8px] font-bold ${active?"bg-black/20":"bg-white/15"}`}>{count}</span>
            )}
          </button>
          );
        })}
        <span className="ml-auto text-[9.5px] text-zinc-600">
          {depthTab==="full-bid"   && "Guided capture - Korban traces, you confirm."}
          {depthTab==="korban-bid" && "Full manual control, plus section views."}
        </span>
      </div>
      )}


      {/*
        * Korban Bid earns the most from advice and had none. What it flags is
        * different from Full Bid's checklist: not "do this next" but "what you
        * have does not agree with itself yet".
        */}

      {depthTab==="quick-bid" ? <QuickBidForm /> : (
      <div className="flex flex-1 overflow-hidden">

        {/* Left panel */}
        <aside className="flex w-[140px] flex-shrink-0 flex-col border-r border-zinc-900 bg-[#080604]">
          <div className="border-b border-zinc-900 px-3 py-2.5">
            <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-500">
              {depthTab==="full-bid"&&activeTab==="floor" ? "Project Plans" : TAB_TAGS[activeTab]}
            </p>
            {tabPages.length>1&&(
              <button
                onClick={()=>{
                  const gone = new Set(tabPages.map(pg=>pg.id));
                  writeDroppedSheets(getActiveProject()?.projectId, prev=>[...prev, ...tabPages.map(pg=>sheetKey(pg.tag, pg.pageNumber))]);
                  setExtractedPages(prev=>prev.filter(pg=>!gone.has(pg.id)));
                  if (sheetGuesses.length>0) setSheetIndexOpen(true);
                }}
                title="Drop every sheet on this tab. They stay in the sheet list to take back."
                className="mt-1 font-mono text-[8px] uppercase tracking-[0.12em] text-zinc-600 hover:text-red-400">
                Clear all
              </button>
            )}
          </div>
          {tabPages.length===0?(
            <div className="flex-1 flex items-center justify-center p-3">
              <p className="text-[8px] text-zinc-700 text-center leading-relaxed">Extract pages<br/>using toolbar</p>
            </div>
          ):(
            <div className="flex-1 overflow-y-auto py-2 space-y-1.5 px-2">
              {tabPages.map(pg=>(
                <div key={pg.id} className="relative group">
                  <div onClick={()=>loadExtracted(pg)} className={`w-full rounded-xl border p-1 cursor-pointer transition ${activeExtracted?.id===pg.id?"border-orange-500/60 bg-orange-500/5":"border-zinc-800 bg-black hover:border-zinc-700"}`}>
                    <div className="overflow-hidden rounded-lg bg-zinc-900" style={{aspectRatio:"8.5/11"}}>
                      {pg.thumbnail&&<img src={pg.thumbnail} alt="" className="w-full h-full object-cover"/>}
                    </div>
                    <div className="flex items-center justify-between mt-1 px-0.5">
                      <p className="text-[8px] font-mono text-zinc-600">Pg {pg.pageNumber}</p>
                      {pg.scale.locked&&<span className="text-[7px] text-orange-400">[lock]</span>}
                    </div>
                  </div>
                  <button
                    onClick={()=>{
                      writeDroppedSheets(getActiveProject()?.projectId, prev=>[...prev, sheetKey(pg.tag, pg.pageNumber)]);
                      setExtractedPages(prev=>prev.filter(p=>p.id!==pg.id));
                    }}
                    title="Drop this sheet. It stays in the sheet list to take back."
                    className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-[10px] leading-none text-zinc-400 hover:border-red-400/60 hover:text-red-400">&times;</button>
                </div>
              ))}
            </div>
          )}
        </aside>

        {/* Center viewer */}
        <section className="relative flex flex-1 flex-col overflow-hidden">

          {/*
            * The sheet index.
            *
            * What the set says about itself, read out of the title blocks when
            * the PDF was opened. Offered, never applied - every row says what
            * it read and why it landed where it did, so the glance is quick
            * and a wrong one is a click to fix. A sheet filed wrong silently
            * is the fault this is trying to avoid, not commit.
            */}
          {/*
            * The index belongs to whichever tab you are on.
            *
            * It only ever rendered over the floor plan, so on Korban Bid the
            * Elevations and Section View tabs had no way to pull their own
            * sheets out of the set - the one tier that needs all three.
            * tabAccepts already keeps each tab to its own kind, so the panel
            * simply has to be available from all of them.
            */}
          {sheetIndexOpen&&sheetGuesses.length>0&&(() => {
            /*
             * Only this tab's sheets.
             *
             * A single list of everything made the estimator do the sorting
             * the index was supposed to do for him. The Floor Plan tab offers
             * plans and roof plans, Elevations offers elevations, Section View
             * offers sections - what you are looking at is what you can take.
             */
            const rows = usefulSheets(sheetGuesses).filter(g=>tabAccepts(activeTab,g.tag,depthTab as EstimateDepth));
            return (
              <div className="absolute left-3 top-14 z-30 w-[380px] max-h-[70%] overflow-y-auto rounded-xl border border-zinc-800 bg-[#0b0b0b]/95 p-3 shadow-2xl backdrop-blur">
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-orange-300">
                      Sheet index
                    </p>
                    <p className="mt-0.5 font-mono text-[8px] uppercase tracking-[0.12em] text-zinc-600">
                      {activeTab==="floor"
                        ? (depthTab==="full-bid" ? "floor plans + roof + elevations" : "floor plans + roof")
                        : TAB_TAGS[activeTab].toLowerCase()}
                    </p>
                    <p className="mt-1 text-[9px] leading-4 text-zinc-500">
                      Read from the title blocks. What the set named clearly is already filed;
                      these were less certain.
                    </p>
                  </div>
                  <button onClick={()=>setSheetIndexOpen(false)}
                    className="text-[11px] text-zinc-600 hover:text-zinc-300">&times;</button>
                </div>

                {rows.length===0 ? (
                  <p className="py-3 text-[10px] leading-4 text-zinc-500">
                    {usefulSheets(sheetGuesses).length>0
                      ? `Nothing left to confirm for this tab \u2014 what the set named clearly is already filed. Switch tabs to see the rest.`
                      : `Nothing readable in this set's title blocks. That usually means scanned sheets rather than vector \u2014 tag the pages by hand with Extract.`}
                  </p>
                ) : (
                  <>
                    <button
                      /* Taking them all is the end of the job this panel
                         exists for, so it gets out of the way. */
                      onClick={()=>{ void (async()=>{
                        for(const row of rows) await acceptSheet(row);
                        setSheetIndexOpen(false);
                      })(); }}
                      className="mb-2 w-full rounded-lg border border-orange-500/50 bg-orange-500/10 py-1.5 font-mono text-[9px] font-bold uppercase tracking-[0.1em] text-orange-300 hover:bg-orange-500/20">
                      Take all {rows.length}
                    </button>
                    <div className="space-y-1">
                      {rows.map(row=>{
                        const taken = extractedPages.some(pg=>pg.pageNumber===row.pageNumber&&pg.tag===row.tag);
                        return (
                          <div key={`${row.tag}-${row.pageNumber}`}
                            className="rounded-lg border border-zinc-800 bg-black px-2 py-1.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[9px] text-zinc-600">p{row.pageNumber}</span>
                              <span className="font-mono text-[10px] font-bold text-zinc-300">
                                {row.sheetNumber||"\u2014"}
                              </span>
                              <span className={`flex-1 truncate font-mono text-[9px] uppercase tracking-[0.06em] ${
                                row.confidence==="high"?"text-zinc-400":"text-zinc-600"}`}>
                                {row.title||row.reason}
                              </span>
                              <button
                                onClick={()=>{ if(!taken) void acceptSheet(row); }}
                                disabled={taken}
                                className={`rounded border px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase tracking-[0.08em] transition ${
                                  taken
                                    ? "border-zinc-900 text-zinc-700"
                                    : "border-zinc-700 text-zinc-400 hover:border-orange-500/50 hover:text-orange-300"}`}>
                                {taken?"taken":"take"}
                              </button>
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 pl-7">
                              <span className={`font-mono text-[8px] uppercase tracking-[0.1em] ${
                                row.tag==="Roof Plan"?"text-sky-400/80":"text-orange-400/70"}`}>
                                {row.tag}
                              </span>
                              {row.face&&<span className="font-mono text-[8px] text-zinc-600">{row.face.toUpperCase()}</span>}
                              {row.scaleLabel&&<span className="font-mono text-[8px] text-zinc-600">{row.scaleLabel}</span>}
                              <span className="font-mono text-[8px] text-zinc-700">
                                {row.confidence==="high"?"\u2713 "+row.reason:row.reason}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <p className="mt-2 text-[8px] leading-4 text-zinc-600">
                      A printed scale is a proposal, not a lock &mdash; it only holds if the PDF is
                      at the size it was drawn to. Check it against a known dimension before counting
                      off it.
                    </p>
                  </>
                )}

                {/*
                  * What it could not read.
                  *
                  * Some sheets have no text to read - a scan, or a CAD export
                  * whose font carries no character map. That is a normal thing
                  * for a set to contain and not a failure worth hiding: say
                  * which pages, say why, and point at the manual route.
                  */}
                {(() => {
                  const unread = sheetGuesses.filter(
                    g => g.reason.includes("could not be decoded") || g.reason.includes("no text on this sheet"),
                  );
                  if (unread.length === 0) return null;
                  return (
                    <p className="mt-2 border-t border-zinc-900 pt-2 text-[9px] leading-4 text-zinc-500">
                      <span className="font-mono text-zinc-400">{unread.length} sheet{unread.length===1?"":"s"} unreadable</span>
                      {" \u2014 "}
                      {unread.length===1?"page":"pages"} {unread.map(g=>g.pageNumber).join(", ")}.
                      {" "}No text Korban can follow, usually a scan or a CAD font without a
                      character map. Page to them and use Extract.
                    </p>
                  );
                })()}
              </div>
            );
          })()}

          {/* Toolbar */}
          <div className="flex items-center gap-1.5 border-b border-zinc-900 bg-[#0b0b0b] px-3 py-2 flex-wrap">
            <button data-guide="upload" onClick={()=>fileRef.current?.click()} className={`rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[10px] font-bold text-zinc-300 hover:border-white/30 hover:text-white ${currentGuide==="upload"?"korban-guide-glow":""}`}>{pdfLoading?"Loading...":"Upload Plans"}</button>
            <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png" className="hidden" onChange={e=>{const f=e.target.files?.[0];if(f)handleFile(f);e.target.value="";}}/>

            {/* The set's own index, once it has been read. */}
            {/* Always on the toolbar once a set has been read, on every tab,
                counting what that tab still has to place. */}
            {(scanningSheets||sheetGuesses.length>0)&&(
              <button onClick={()=>setSheetIndexOpen(open=>!open)}
                className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition ${
                  sheetIndexOpen?"border-orange-500 bg-orange-500/15 text-orange-300":"border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-white/30"}`}>
                {scanningSheets
                  ? "Reading sheets..."
                  : `Sheet index (${usefulSheets(sheetGuesses).filter(g=>tabAccepts(activeTab,g.tag,depthTab as EstimateDepth)).length})`}
              </button>
            )}

            {totalPages>1&&(
              <div className="flex items-center gap-1">
                <button onClick={()=>goToPage(currentPageNo-1)} disabled={currentPageNo<=1||renderingPage} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white disabled:opacity-30 text-xs">&lsaquo;</button>
                <input
                  type="text" inputMode="numeric"
                  value={pageNoInput}
                  onChange={e=>{
                    const v=e.target.value.replace(/[^0-9]/g,"");
                    setPageNoInput(v);
                    if (v) { const n=parseInt(v); if(n>=1&&n<=totalPages) goToPage(n); }
                  }}
                  onBlur={()=>{ if(!pageNoInput) setPageNoInput(String(currentPageNo)); }}
                  onKeyDown={e=>{ if(e.key==="Enter") (e.target as HTMLInputElement).blur(); }}
                  className="w-10 rounded border border-zinc-800 bg-zinc-900 text-center text-[10px] font-mono text-zinc-300 outline-none focus:border-orange-500/50 py-0.5"
                />
                <span className="text-[10px] font-mono text-zinc-600">/ {totalPages}</span>
                <button onClick={()=>goToPage(currentPageNo+1)} disabled={currentPageNo>=totalPages||renderingPage} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white disabled:opacity-30 text-xs">&rsaquo;</button>
              </div>
            )}

            <div className="flex items-center gap-1">
              <button onClick={()=>setViewerZoom(z=>Math.max(0.1,z-0.1))} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white text-xs font-bold">&minus;</button>
              <span className="text-[9px] font-mono text-zinc-600 w-8 text-center">{Math.round(viewerZoom*100)}%</span>
              <button onClick={()=>setViewerZoom(z=>Math.min(4,z+0.1))} className="rounded border border-zinc-800 w-6 h-6 text-zinc-400 hover:text-white text-xs font-bold">+</button>
              <button onClick={fitToViewer} className="rounded border border-zinc-800 px-1.5 h-6 text-[9px] text-zinc-500 hover:text-white">Fit</button>
              {viewerUrl && (
                <button
                  onClick={rotateSheet}
                  title="Rotate the page a quarter turn. Clears any points already picked on it."
                  className="flex h-6 items-center gap-1 rounded border border-zinc-800 px-1.5 text-[9px] text-zinc-500 hover:border-zinc-600 hover:text-white"
                >
                  <svg width="9" height="9" viewBox="0 0 12 12" fill="none" aria-hidden>
                    <path d="M9.5 4.5A4 4 0 1 0 10 7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                    <path d="M9.8 1.6v3h-3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {rotationFor(currentPageNo) ? `${rotationFor(currentPageNo)}\u00b0` : "Rotate"}
                </button>
              )}
            </div>

            {viewerUrl&&<div className="h-4 w-px bg-zinc-800"/>}
            {viewerUrl&&(
              <button onClick={extractCurrentPage} className="rounded-lg border border-white/20 bg-white/5 px-2.5 py-1.5 text-[10px] font-bold text-white hover:bg-white/10">
                + Extract as {TAB_TAGS[activeTab]}
              </button>
            )}

            {viewerUrl&&<div className="h-4 w-px bg-zinc-800"/>}

            {/*
              * Measure, wherever the scale stands.
              *
              * This sat inside the branch that renders while the scale is
              * UNLOCKED, and was disabled unless it was locked - so it showed
              * only when it could not be used and vanished the moment it
              * could. It belongs outside that branch, which is also where an
              * estimator reaches for it: on an elevation sheet, ground to top
              * of wall, to get the height he is about to type.
              */}
            <button
              onClick={()=>{ endScaleCheck(); setMeasureMode(m=>!m); setMeasureFrom(null); setMeasureTo(null); }}
              disabled={!scale.locked}
              title={scale.locked
                ? (activeStroke ? `Measure, and it fills ${strokeDisplayName(activeStroke)}` : "Measure between two points")
                : "Lock a scale first"}
              className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition disabled:opacity-30 ${measureMode?"border-cyan-400/60 bg-cyan-400/15 text-cyan-300":"border-zinc-700 text-zinc-400 hover:border-cyan-400/40"}`}
            >
              {measureMode
                ? (measureFrom ? "Measure \u2014 second point" : "Measure \u2014 first point")
                : "Measure"}
            </button>
            {measurements.length>0&&(
              <button onClick={()=>setMeasurements([])}
                className="rounded-lg border border-zinc-800 px-2 py-1.5 text-[9px] text-zinc-500 hover:text-white">
                Clear {measurements.length}
              </button>
            )}

            {/* Scale */}
            {!scale.locked?(
              <>
                {/*
                  * The sheet already said what the scale is.
                  *
                  * Picking two points and typing a dimension is how you
                  * establish a scale that was never printed. When the title
                  * block printed one, making an estimator do it anyway is
                  * work for nothing - so it is offered for a nod instead.
                  *
                  * Confirmed rather than assumed, because a printed scale
                  * only holds if the PDF is at the size it was drawn to, and
                  * half-size prints and fit-to-page exports are common. The
                  * two-point pick is still right there for when it looks
                  * wrong.
                  */}
                {scale.fromSheet&&!scale.locked&&scale.pageUnitsPerFoot&&!scale.pickingPoint&&reducedSheet&&(
                  <div className="flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/[0.07] px-2 py-1"
                    title="A printed scale only holds on a sheet at the size it was drawn. This one looks reduced.">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-red-300/90">
                      {sheetSizeLabel} sheet &mdash; reduced, {scale.label} will not hold
                    </span>
                    <button
                      onClick={()=>setScale({...DEFAULT_SCALE,pickingPoint:1})}
                      className="rounded border border-red-500/50 bg-red-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-red-200 hover:bg-red-500/25">
                      PICK TWO POINTS
                    </button>
                  </div>
                )}
                {scale.fromSheet&&!scale.locked&&scale.pageUnitsPerFoot&&!scale.pickingPoint&&!reducedSheet&&(
                  <div className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/[0.07] px-2 py-1">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-amber-300/80">
                      sheet reads
                    </span>
                    <span className="font-mono text-[10px] font-bold text-amber-200">{scale.label}</span>
                    <button
                      onClick={()=>{
                        if (!scale.pageUnitsPerFoot) return;
                        commitScale(scale.pageUnitsPerFoot, scale.label, "sheet", false);
                        /* Straight into the check: one dimension proves it. */
                        setMeasureMode(false); setMeasureFrom(null); setMeasureTo(null);
                        setCheckMode(true);
                      }}
                      className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-200 hover:bg-amber-500/25">
                      CONFIRM
                    </button>
                    <button
                      onClick={()=>setScale({...DEFAULT_SCALE,pickingPoint:1})}
                      title="Measure a known dimension instead"
                      className="rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500 hover:text-zinc-200">
                      MEASURE
                    </button>
                  </div>
                )}
                <button data-guide="scale" onClick={()=>setScale({pickingPoint:scale.pickingPoint?null:1,point1:null,point2:null})}
                  className={`flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition ${scale.pickingPoint?"border-orange-500 bg-orange-500/20 text-orange-300":"border-zinc-700 text-zinc-400 hover:border-orange-500/40"} ${currentGuide==="scale"&&!scale.pickingPoint?"korban-guide-glow":""}`}>
                  &#10231; Scale {scale.pickingPoint?`- pt ${scale.pickingPoint}`:""}
                </button>
                {scale.point1&&scale.point2&&(
                  <div className="flex items-center gap-1">
                    <input value={scale.measurementInput} onChange={e=>setScale({measurementInput:e.target.value})} onKeyDown={e=>e.key==="Enter"&&lockScale()}
                      placeholder="e.g. 20'" className="w-16 rounded-lg border border-orange-500/50 bg-zinc-900 px-2 py-1.5 text-[10px] font-mono text-orange-300 outline-none focus:border-orange-500"/>
                    <button onClick={lockScale} className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[10px] font-bold text-white hover:bg-zinc-800">Lock</button>
                  </div>
                )}
              </>
            ):(
              <div className="flex items-center gap-1.5">
                <div className="flex items-center gap-1 rounded-lg border border-orange-500/40 bg-orange-500/5 px-2.5 py-1.5" style={{boxShadow:"0 0 10px rgba(249,115,22,0.2)"}}>
                  <span className="text-[10px] text-orange-500">[lock]</span>
                  <span className="text-[10px] font-mono text-orange-300 font-bold">{scale.label}</span>
                  {scale.checked&&!scale.stale&&(
                    <span className="font-mono text-[8px] uppercase tracking-[0.1em] text-emerald-400/90"
                      title={scale.source==="sheet"?"Printed scale, proven against a dimension on the sheet":"Set from a measured dimension"}>checked</span>
                  )}
                </div>
                {scaleMismatch&&(
                  <div className="flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/[0.07] px-2 py-1"
                    title="This sheet prints a different scale than the one set for this sub section.">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-red-300/90">sheet prints {scaleMismatch.label}</span>
                    <button
                      onClick={()=>setPageScales(prev=>({ ...prev, [currentPageNo]: { pageUnitsPerFoot: scaleMismatch.printed, label: scaleMismatch.label, source: "sheet", checked: false } }))}
                      className="rounded border border-red-500/50 bg-red-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-red-200 hover:bg-red-500/25">
                      USE THIS SHEET&apos;S
                    </button>
                  </div>
                )}
                {scale.stale&&(
                  <div className="flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/[0.07] px-2 py-1"
                    title="Saved before a correction to printed scales. It measures long.">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-red-300/90">re-confirm scale</span>
                    <button onClick={releaseScale}
                      className="rounded border border-red-500/50 bg-red-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-red-200 hover:bg-red-500/25">
                      SET AGAIN
                    </button>
                  </div>
                )}
                {!scale.stale&&scale.source==="sheet"&&!scale.checked&&!checkMode&&(
                  <div className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/[0.07] px-2 py-1">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-amber-300/80">not checked</span>
                    <button
                      onClick={()=>{ setMeasureMode(false); setMeasureFrom(null); setMeasureTo(null); setCheckMode(true); }}
                      title="Click both ends of a dimension you can read on the sheet"
                      className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-200 hover:bg-amber-500/25">
                      CHECK
                    </button>
                  </div>
                )}
                {checkMode&&!checkSpan&&(
                  <div className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/[0.07] px-2 py-1">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-amber-200">
                      {checkFrom ? "check \u2014 other end of the dimension" : "check \u2014 click one end of a known dimension"}
                    </span>
                    <button onClick={endScaleCheck}
                      className="rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500 hover:text-zinc-200">
                      SKIP
                    </button>
                  </div>
                )}
                {checkMode&&checkSpan&&!checkFail&&(
                  <div className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/[0.07] px-2 py-1">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-amber-300/80">sheet says</span>
                    <input autoFocus value={checkInput} onChange={e=>setCheckInput(e.target.value)}
                      onKeyDown={e=>{ if(e.key==="Enter") judgeScaleCheck(); }}
                      placeholder="e.g. 48'"
                      className="w-16 rounded border border-amber-500/50 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-amber-200 outline-none focus:border-amber-400"/>
                    <button onClick={judgeScaleCheck}
                      className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-200 hover:bg-amber-500/25">
                      CHECK
                    </button>
                    <button onClick={endScaleCheck}
                      className="rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500 hover:text-zinc-200">
                      CANCEL
                    </button>
                  </div>
                )}
                {checkMode&&checkSpan&&checkFail&&(
                  <div className="flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/[0.07] px-2 py-1">
                    <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-red-300/90">
                      Korban reads {checkFail.reads.toFixed(2)}&apos;, sheet says {checkFail.says.toFixed(2)}&apos;
                    </span>
                    <button onClick={adoptCheckAsScale}
                      title="Set the scale from the dimension you just measured"
                      className="rounded border border-red-500/50 bg-red-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-red-200 hover:bg-red-500/25">
                      USE THIS DIMENSION
                    </button>
                    <button onClick={()=>{ setCheckSpan(null); setCheckFail(null); setCheckInput(""); }}
                      className="rounded border border-zinc-700 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500 hover:text-zinc-200">
                      RE-PICK
                    </button>
                  </div>
                )}
                <button onClick={releaseScale} className="rounded-lg border border-zinc-700 px-2 py-1.5 text-[9px] text-zinc-500 hover:text-white">Unlock</button>
              </div>
            )}

            {/*
              * The highlighter, on the floor plan in Full Bid. Korban Bid
              * traces instead - that is the difference between the two.
              *
              * It sits outside the scale block on purpose: it used to live in
              * the branch that only renders while the scale is UNLOCKED, so
              * locking the scale made the button disappear and leaving it
              * unlocked left it unable to measure. It had no working state.
              */}
            {depthTab==="full-bid"&&activeTab==="floor"&&viewerUrl&&(
              <button onClick={()=>{setHighlightMode(v=>!v);setStrokeFrom(null);setStrokeTo(null);}}
                title={scale.locked?"Swipe along a face to claim it":"Set the scale on this sheet first"}
                className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition ${highlightMode?"border-yellow-400 bg-yellow-400/20 text-yellow-300":"border-zinc-700 text-zinc-400 hover:border-yellow-400/40"}`}>
                {highlightMode?"Highlighting...":"Highlight"}
              </button>
            )}

            {/* Elevation grip tools */}
            {activeTab==="elevation"&&viewerUrl&&scale.locked&&(
              <>
                <div className="h-4 w-px bg-zinc-800"/>
                <button onClick={()=>setGripMode(m=>!m)}
                  className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition ${gripMode?"border-orange-500 bg-orange-500/20 text-orange-300":"border-zinc-700 text-zinc-400 hover:border-orange-500/40"} ${currentGuide==="grip"&&!gripMode?"korban-guide-glow":""}`}>
                  {gripMode
                    ? (usingHighlights ? `Drag top to bottom for ${selectedElev}` : `Drag Area ${selectedArea} on ${selectedElev}`)
                    : usingHighlights ? "Grip height" : "Add Grip"}
                </button>
              </>
            )}
            {activeTab==="elevation"&&viewerUrl&&!scale.locked&&(
              <span className="text-[9px] text-yellow-600">Set scale first to capture areas</span>
            )}

            {/* Section wall outline */}
            {/*
              * No outline, no section.
              *
              * A section is a cut through a building, and with nothing traced
              * there is no building to cut - so it was drawing a profile
              * against geometry nobody had given it.
              */}
            {activeTab==="section"&&viewerUrl&&floorLevels.some(l=>l.tracePoints.length>=3)&&(
              <>
                <div className="h-4 w-px bg-zinc-800"/>
                <button onClick={()=>setWallOutlineMode(m=>!m)}
                  className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-bold transition ${wallOutlineMode?"border-blue-500 bg-blue-500/15 text-blue-300":"border-zinc-700 text-zinc-400 hover:border-blue-500/40"}`}>
                  {wallOutlineMode?"Wall Outline":"Start Wall Outline"}
                </button>
                {activeSec?.wallOutline?.length>0&&!activeSec.wallComplete&&(
                  <button onClick={()=>{setSections(prev=>prev.map(s=>s.id===activeSection?{...s,wallComplete:true}:s));setWallOutlineMode(false);autoPopulateSectionInventory(activeSection,activeSec.wallOutline,tabScales.section.locked?tabScales.section.pageUnitsPerFoot:null);}}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/20">
                    Complete
                  </button>
                )}
              </>
            )}
          </div>

          {/*
            * Scale warning. It used to float over the drawing, bright enough
            * to compete with the thing it was warning about. It sits in the
            * dark above the sheet now - still first thing you see, no longer
            * covering the plan.
            */}
          {viewerUrl && !scale.locked && (
            <div className="flex items-center gap-3 border-b border-yellow-500/20 bg-yellow-500/[0.06] px-3 py-2">
              <span className="text-[13px] leading-none text-yellow-500/80">&#9888;</span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold text-yellow-300/90">
                  Set scale before measuring
                </p>
                <p className="text-[10px] text-yellow-600/80">
                  Click Scale, pick two points a known distance apart, then enter that distance.
                </p>
              </div>
              <button
                onClick={()=>setScale({pickingPoint:1,point1:null,point2:null})}
                className="shrink-0 rounded-lg border border-yellow-500/40 bg-yellow-500/10 px-3 py-1.5 text-[10px] font-bold text-yellow-300 transition hover:bg-yellow-500/20"
              >
                Set Scale
              </button>
            </div>
          )}

          {/*
            * The highlighter, armed. A tool that is on and says nothing is a
            * tool that looks broken - and one that cannot measure yet should
            * say why rather than sit there disabled.
            */}
          {highlightMode&&activeTab==="floor"&&(
            <div className={`flex items-center gap-2 border-b px-4 py-2 ${scale.locked?"border-yellow-500/30 bg-yellow-500/[0.07]":"border-red-500/30 bg-red-500/[0.07]"}`}>
              <span className={`h-2 w-2 rounded-full ${scale.locked?"bg-yellow-400":"bg-red-400"}`} />
              <p className={`text-[11px] ${scale.locked?"text-yellow-200":"text-red-300"}`}>
                {scale.locked
                  ? <>Swipe along a face for <span className="font-bold">{highlights.find(h=>h.id===(activeHighlight??highlights[0]?.id))?.label ?? "Highlight 1"}</span> &mdash; press at one end, drag, release.</>
                  : <>This sheet has no scale yet. Set the scale on the floor plan and the highlighter can measure.</>}
              </p>
              <button onClick={()=>{setHighlightMode(false);setStrokeFrom(null);setStrokeTo(null);}}
                className="ml-auto text-[10px] text-zinc-500 hover:text-white">cancel</button>
            </div>
          )}

          {/* PDF Canvas */}
          <div ref={viewerRef}
            className="relative flex-1 overflow-auto bg-zinc-950 p-6"
            /*
             * Crosshairs whenever Korban is waiting for a mark.
             *
             * Swipe, trace, grip, reference point, measure, scale pick - they
             * all want a click on the drawing, and only the highlighter said
             * so. There has to be a difference between "draw here" and "you
             * are just moving the mouse".
             */
            onDragStart={(e)=>{ if (highlightMode) e.preventDefault(); }}
            onMouseDown={handleViewerMouseDown}
            onMouseMove={(e)=>{handleHighlightMove(e);handleViewerMouseMove(e);}}
            onMouseUp={(e)=>{handleHighlightUp();handleViewerMouseUp(e);}}
            onMouseLeave={()=>{ handleHighlightUp(); if (panFrom.current) { panFrom.current = null; setPanning(false); } }}
            onDoubleClick={(e)=>{ if (!onScrollBar(e) && !spaceHeld.current) handleViewerDblClick(e); }}
            onAuxClick={(e)=>{ if (e.button === 1) e.preventDefault(); }}
            /*
             * One style, not two.
             *
             * The crosshair used to be set in a second style prop further up -
             * and React keeps the last one, so this line quietly overrode it
             * and forced the plain arrow back on every drawing mode. A tool
             * that is armed has to look armed.
             */
            style={{
              cursor: drawingArmed || isCapturing ? KORBAN_CROSSHAIR : "default",
              ...(drawingArmed ? { userSelect: "none" as const } : {}),
            }}>

            {!viewerUrl&&!pdfLoading&&(
              <div onClick={()=>fileRef.current?.click()} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();const f=e.dataTransfer.files[0];if(f)handleFile(f);}}
                className="flex h-full w-full flex-col items-center justify-center gap-3 cursor-pointer">
                <span className="text-5xl opacity-15">&#128208;</span>
                <p className="text-sm font-bold text-zinc-500">Upload Plans to begin</p>
                <p className="text-xs text-zinc-700">PDF, JPG or PNG &middot; Click or drag</p>
              </div>
            )}
            {pdfLoading&&<div className="flex h-full items-center justify-center"><p className="text-xs text-zinc-600">Opening...</p></div>}

            {viewerUrl&&(
              /*
               * One number drives the whole sheet.
               *
               * The wrapper is given a width; the image fills it and the
               * overlay matches it. Nothing here waits on the image reporting
               * its own size, because a cached image never fires onLoad and
               * the zoom then had nothing to act on - which is exactly how it
               * came to do nothing at all.
               *
               * The fallback width keeps zoom working from the first frame,
               * before any measurement has arrived.
               */
              <div
                className="relative mx-auto"
                style={{
                  userSelect: "none",
                  width: (naturalSize.w || 1700) * viewerZoom,
                }}
              >
                <img ref={imgRef} src={viewerUrl} alt="" draggable={false} onLoad={handleImgLoad}
                  className="block w-full rounded-lg shadow-2xl border border-zinc-800 select-none"
                  style={{ height: "auto", opacity: renderingPage ? 0.5 : 1, transition: "opacity 0.15s" }}/>

                {/*
                  * Overlay draws in page units; the viewBox does the scaling.
                  *
                  * Pinned top-left rather than inset-0. Pinning all four edges
                  * and then giving it a width makes the browser stretch it to
                  * the parent instead, which skews the viewBox and puts every
                  * click a long way from where it was made.
                  */}
                <svg className="pointer-events-none absolute left-0 top-0 h-full w-full overflow-visible"
                  viewBox={naturalSize.w ? `0 0 ${naturalSize.w} ${naturalSize.h}` : undefined}>

                  {/*
                    * Elevation markers, the way a drawing set keys them.
                    *
                    * A circle with a letter and an arrow pointing the way you
                    * are looking. Nobody has to learn it - it is the
                    * convention already printed on every set - and it is what
                    * ties the face on screen to the sheet on the table.
                    *
                    * One per face rather than one per stroke, because one
                    * elevation drawing covers the whole face however many
                    * swipes it took.
                    */}
                  {activeTab==="floor"&&!(depthTab==="full-bid"&&highlightsComplete)&&groupStrokesByFace(highlights).map(group=>{
                    const drawn=group.strokes;
                    if(drawn.length===0) return null;
                    // Out from the middle of the face, along its outward side.
                    const mid=drawn.reduce((acc,h)=>({
                      x: acc.x+(h.a.x+h.b.x)/2/drawn.length,
                      y: acc.y+(h.a.y+h.b.y)/2/drawn.length,
                    }),{x:0,y:0});
                    const centre=highlights.filter(h=>h.lf>0).reduce((acc,h,_,arr)=>({
                      x: acc.x+(h.a.x+h.b.x)/2/arr.length,
                      y: acc.y+(h.a.y+h.b.y)/2/arr.length,
                    }),{x:0,y:0});
                    let ox=mid.x-centre.x, oy=mid.y-centre.y;
                    const len=Math.hypot(ox,oy)||1;
                    ox/=len; oy/=len;
                    const mk=1/viewerZoom;
                    const at={ x: mid.x+ox*46*mk, y: mid.y+oy*46*mk };
                    const tip={ x: at.x-ox*14*mk, y: at.y-oy*14*mk };
                    const lit=selectedFace===group.face;
                    const ink=lit?"#f97316":group.gripped===group.strokes.length?"#52525b":"#a16207";
                    return (
                      <g key={`mk-${group.face}`} opacity={lit?1:0.75}>
                        <line x1={at.x} y1={at.y} x2={tip.x} y2={tip.y} stroke={ink} strokeWidth={1.4*mk}/>
                        <polygon
                          points={`${tip.x},${tip.y} ${tip.x+oy*4*mk-ox*6*mk},${tip.y-ox*4*mk-oy*6*mk} ${tip.x-oy*4*mk-ox*6*mk},${tip.y+ox*4*mk-oy*6*mk}`}
                          fill={ink}/>
                        <circle cx={at.x} cy={at.y} r={11*mk} fill="#0a0a0a" stroke={ink} strokeWidth={1.4*mk}/>
                        <text x={at.x} y={at.y+4*mk} textAnchor="middle" fontSize={12*mk} fill={ink}
                          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fontWeight="bold">
                          {group.letter}
                        </text>
                      </g>
                    );
                  })}

                  {/* Floor traces */}
                  {/*
                    * Highlighter strokes. They stay lit, labelled with what
                    * they cover, so the plan reads like a marked-up set.
                    */}
                  {/*
                    * The strokes come off the sheet once the swiping is done.
                    *
                    * They are marks on the floor plan, and the second pass is
                    * spent on elevation sheets in the same viewer - where a
                    * set of plan strokes laid over a building elevation is
                    * just something in the way of the wall being gripped.
                    * They stay on the key plan, which is where they are
                    * useful from here.
                    */}
                  {/* Match lines among the highlights: thick, dashed, lettered. */}
                  {activeTab==="floor"&&highlights.filter(h=>h.matchLetter&&(h.a.x!==h.b.x||h.a.y!==h.b.y)).map(marked=>{
                    const h = placeStroke(marked);
                    if (h === marked && marked.page && marked.page !== currentPageNo) return null;
                    const mk=1/viewerZoom, mx=(h.a.x+h.b.x)/2, my=(h.a.y+h.b.y)/2;
                    const label=`MATCH ${marked.matchLetter}`;
                    return (
                      <g key={`match-${marked.id}`} opacity={marked.page && marked.page !== currentPageNo ? 0.55 : 1}>
                        <line x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y} stroke="#ffffff" strokeWidth={7*mk} opacity="0.92"/>
                        <line x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y} stroke="#f97316" strokeWidth={5*mk}
                          strokeDasharray={`${13*mk},${8*mk}`}/>
                        <rect x={mx-(label.length*3.4+6)*mk} y={my+7*mk} width={(label.length*6.8+12)*mk} height={15*mk}
                          fill="#0b0907" stroke="#f97316" strokeWidth={0.9*mk}/>
                        <text x={mx} y={my+18*mk} textAnchor="middle" fontSize={10*mk} fill="#f97316"
                          fontFamily="monospace" fontWeight="bold">{label}</text>
                      </g>
                    );
                  })}
                  {activeTab==="floor"&&!(depthTab==="full-bid"&&highlightsComplete)&&highlights.filter(h=>h.lf>0).map((swiped,i)=>{
                    /* A stroke from a sheet joined to this one by a match
                       line is drawn where the building continues. */
                    const h = placeStroke(swiped);
                    /* With a face selected, the rest go quiet. Same idea as
                       the key plan: you can see what you are working on. */
                    const dim = selectedFace !== "" && h.face !== selectedFace;
                    return (
                    <g key={h.id} opacity={dim?0.28:1}>
                      <line x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y}
                        stroke={strokeLevelColor(h.level)} strokeWidth={14/viewerZoom} strokeLinecap="round"
                        opacity={h.heightFt>0?0.32:0.18} />
                      <line x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y}
                        stroke={strokeLevelColor(h.level)} strokeWidth={2/viewerZoom} strokeLinecap="round"
                        strokeDasharray={h.heightFt>0?undefined:`${6/viewerZoom},${4/viewerZoom}`}
                        opacity="0.9" />
                      {(() => {
                        // Along its own line, off to one side, in the same
                        // drawing type the layout uses.
                        const mx=(h.a.x+h.b.x)/2, my=(h.a.y+h.b.y)/2;
                        const dx=h.b.x-h.a.x, dy=h.b.y-h.a.y;
                        const len=Math.hypot(dx,dy)||1;
                        const off=14/viewerZoom;
                        const at={ x: mx + (-dy/len)*off, y: my + (dx/len)*off };
                        let ang=Math.atan2(dy,dx)*180/Math.PI;
                        if (ang>90||ang<-90) ang+=180;
                        // Orange, no outline, lighter weight - it sits on a
                        // white sheet and does not need shouting.
                        return (
                          <text x={at.x} y={at.y}
                            textAnchor="middle" fontSize={12/viewerZoom} fill="#f97316"
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                            fontWeight="500" letterSpacing={0.6/viewerZoom}
                            transform={`rotate(${ang} ${at.x} ${at.y})`}>
                            {strokeDisplayName(h)}
                            {h.heightFt > 0 ? ` \u00b7 ${h.heightFt}' TALL` : " \u00b7 NO HEIGHT"}
                            {highlights.some(row=>(row.level ?? 1) !== 1) ? ` \u00b7 LVL ${h.level ?? 1}` : ""}
                            {h.note ? ` \u00b7 ${h.note.toUpperCase()}` : ""}
                          </text>
                        );
                      })()}
                    </g>
                    );
                  })}
                  {activeTab==="floor"&&strokeFrom&&strokeTo&&(
                    <line x1={strokeFrom.x} y1={strokeFrom.y} x2={strokeTo.x} y2={strokeTo.y}
                      stroke="#fbbf24" strokeWidth={14/viewerZoom} strokeLinecap="round" opacity="0.45" />
                  )}
                  {activeTab==="floor"&&floorLevels.map(whole=>{
                    const mk=1/viewerZoom; // markers are in page units, so counter-scale to stay a constant on-screen size
                    /* A piece of a split level traced on another sheet is not
                       drawn here as the outline in hand; it floats on its
                       match line with the other pieces, below. */
                    if (levelHidden(whole.id)) return null;
                    const lvl: FloorLevel = drawnInPlace(whole, whole.tracePage) ? whole : { ...whole, tracePoints: [], traceClosed: false };
                    const extras = levelExtras(whole, mk);
                    if(lvl.tracePoints.length<1) return extras ? <g key={whole.id}>{extras}</g> : null;
                    const pts=[...lvl.tracePoints,...(lvl.traceClosed?[lvl.tracePoints[0]]:[])];
                    return (
                      <g key={lvl.id}>
                        {/* A roof plan's perimeter is the line above - it
                            carries the overhang, not the wall at grade - so it
                            draws dashed wherever it is drawn, the way a
                            drafter would put it on paper. */}
                        {extras}
                        {lvl.tracePoints.length>=2&&(
                          <polyline points={pts.map(p=>`${p.x},${p.y}`).join(" ")}
                            fill={lvl.traceClosed&&!lvl.fromRoofPlan?"rgba(249,115,22,0.08)":"none"}
                            stroke={lvl.color} strokeWidth={1.5*mk}
                            strokeDasharray={lvl.fromRoofPlan?`${9*mk},${5*mk}`:lvl.traceClosed?"none":`${4*mk},${3*mk}`}/>
                        )}
                        {/* The next point, before it is clicked: a line from the
                            last one to exactly where this one will land. */}
                        {lvl.id===activeLevel&&lvl.traceMode&&!lvl.traceClosed&&tracePreview&&(()=>{
                          const last = lvl.tracePoints[lvl.tracePoints.length-1];
                          return (
                            <g key="next" pointerEvents="none">
                              {last&&<line x1={last.x} y1={last.y} x2={tracePreview.x} y2={tracePreview.y}
                                stroke={lvl.color} strokeWidth={1*mk} strokeDasharray={`${3*mk},${3*mk}`} opacity="0.7"/>}
                              <circle cx={tracePreview.x} cy={tracePreview.y} r={2.5*mk} fill="none" stroke={lvl.color} strokeWidth={1*mk}/>
                            </g>
                          );
                        })()}
                        {lvl.id===activeLevel&&lvl.tracePoints.map((pt,i)=>(
                          <g key={i}>
                            <circle cx={pt.x} cy={pt.y} r={2.5*mk} fill={lvl.color} opacity="0.9"/>
                            <text x={pt.x+6*mk} y={pt.y-5*mk} fontSize={8*mk} fill={lvl.color} fontFamily="monospace" fontWeight="bold">{i+1}</text>
                          </g>
                        ))}
                      </g>
                    );
                  })}

                  {/* Per-level reference points - the anchors that make
                      levels stack correctly. Drawn as a distinct yellow
                      crosshair so they're never confused with trace points. */}
                  {activeTab==="floor"&&floorLevels.map(lvl=>{
                    if(!lvl.refPoint) return null;
                    if(levelHidden(lvl.id)) return null;
                    if(lvl.refPage && !drawnInPlace(lvl, lvl.refPage)) return null;
                    const mk=1/viewerZoom;
                    const {x,y}=lvl.refPoint;
                    const isActive=lvl.id===activeLevel;
                    return (
                      <g key={`ref-${lvl.id}`} opacity={isActive?1:0.5}>
                        <line x1={x-9*mk} y1={y} x2={x+9*mk} y2={y} stroke="#facc15" strokeWidth={1.4*mk}/>
                        <line x1={x} y1={y-9*mk} x2={x} y2={y+9*mk} stroke="#facc15" strokeWidth={1.4*mk}/>
                        <circle cx={x} cy={y} r={3.5*mk} fill="none" stroke="#facc15" strokeWidth={1.2*mk}/>
                        <text x={x+11*mk} y={y-6*mk} fontSize={7*mk} fill="#facc15" fontFamily="monospace" fontWeight="bold">REF</text>
                      </g>
                    );
                  })}

                  {/* Section wall + scaffold dots */}
                  {activeTab==="section"&&activeSec&&activeSec.wallOutline.length>=1&&(() => {
                    const mk=1/viewerZoom;
                    return (
                    <g>
                      {activeSec.wallOutline.length>=2&&(
                        <polyline points={activeSec.wallOutline.map(p=>`${p.x},${p.y}`).join(" ")} fill="none" stroke="#2563eb" strokeWidth={2*mk} strokeDasharray={activeSec.wallComplete?"none":`${4*mk},${3*mk}`}/>
                      )}
                      {activeSec.wallOutline.map((pt,i)=>(
                        <circle key={`pt-${i}`} cx={pt.x} cy={pt.y} r={2.5*mk} fill="#2563eb" opacity="0.9"/>
                      ))}
                      {activeSec.wallComplete&&scale.pageUnitsPerFoot&&activeSec.wallOutline.map((pt,i,arr)=>{
                        if(i>=arr.length-1) return null;
                        const next=arr[i+1];
                        const dx=next.x-pt.x,dy=next.y-pt.y,len=Math.sqrt(dx*dx+dy*dy);
                        const nx=-dy/len,ny=dx/len;
                        const off=1*scale.pageUnitsPerFoot!;
                        const mid={x:(pt.x+next.x)/2+nx*off,y:(pt.y+next.y)/2+ny*off};
                        return <circle key={i} cx={mid.x} cy={mid.y} r={2.5*mk} fill="#f97316" opacity="0.8"/>;
                      })}
                    </g>
                    );
                  })()}

                  {/* Scale crosshairs */}
                  {scale.point1&&(() => {
                    const mk=1/viewerZoom;
                    return (
                    <g>
                      <line x1={scale.point1.x-12*mk} y1={scale.point1.y} x2={scale.point1.x+12*mk} y2={scale.point1.y} stroke="#f97316" strokeWidth={1.5*mk}/>
                      <line x1={scale.point1.x} y1={scale.point1.y-12*mk} x2={scale.point1.x} y2={scale.point1.y+12*mk} stroke="#f97316" strokeWidth={1.5*mk}/>
                      <circle cx={scale.point1.x} cy={scale.point1.y} r={4*mk} fill="#f97316"/>
                      <circle cx={scale.point1.x} cy={scale.point1.y} r={9*mk} fill="none" stroke="#f97316" strokeWidth={0.8*mk} opacity="0.4"/>
                      <text x={scale.point1.x+12*mk} y={scale.point1.y-10*mk} fontSize={9*mk} fill="#f97316" fontFamily="monospace" fontWeight="bold">1</text>
                    </g>
                    );
                  })()}
                  {scale.point2&&(() => {
                    const mk=1/viewerZoom;
                    return (
                    <g>
                      <line x1={scale.point2.x-12*mk} y1={scale.point2.y} x2={scale.point2.x+12*mk} y2={scale.point2.y} stroke="#f97316" strokeWidth={1.5*mk}/>
                      <line x1={scale.point2.x} y1={scale.point2.y-12*mk} x2={scale.point2.x} y2={scale.point2.y+12*mk} stroke="#f97316" strokeWidth={1.5*mk}/>
                      <circle cx={scale.point2.x} cy={scale.point2.y} r={4*mk} fill="#f97316"/>
                      <circle cx={scale.point2.x} cy={scale.point2.y} r={9*mk} fill="none" stroke="#f97316" strokeWidth={0.8*mk} opacity="0.4"/>
                      <text x={scale.point2.x+12*mk} y={scale.point2.y-10*mk} fontSize={9*mk} fill="#f97316" fontFamily="monospace" fontWeight="bold">2</text>
                    </g>
                    );
                  })()}
                  {/* Snap target. A reference point reads as a ring, a trace
                      corner as a square, so it is never ambiguous which one
                      caught the cursor. */}
                  {snapPreview&&(refPickLevelId||refDragLevelId||measureMode||floorLevels.some(l=>l.traceMode))&&(()=>{ const mk=1/viewerZoom; const {x,y}=snapPreview.pt; return snapPreview.kind==="ref"?(
                    <g key="snap">
                      {/* A ring that breathes, so the snap reads as live
                          rather than as one more mark on a busy sheet. */}
                      <circle cx={x} cy={y} r={7*mk} fill="none" stroke="#fbbf24" strokeWidth={1.6*mk}>
                        <animate attributeName="r" values={`${7*mk};${12*mk};${7*mk}`} dur="1.1s" repeatCount="indefinite"/>
                        <animate attributeName="opacity" values="1;0.35;1" dur="1.1s" repeatCount="indefinite"/>
                      </circle>
                      <circle cx={x} cy={y} r={7*mk} fill="none" stroke="#fbbf24" strokeWidth={1.2*mk} opacity={0.5}/>
                      <circle cx={x} cy={y} r={2*mk} fill="#fbbf24"/>
                    </g>
                  ):(
                    <g key="snap">
                      <rect x={x-5*mk} y={y-5*mk} width={10*mk} height={10*mk} fill="none" stroke="#22d3ee" strokeWidth={1.6*mk}/>
                      <rect x={x-1.2*mk} y={y-1.2*mk} width={2.4*mk} height={2.4*mk} fill="#22d3ee"/>
                    </g>
                  );})()}

                  {/* Measurements. Read-only, and they stay put while you work. */}
                  {measurements.map((m,i)=>{ const mk=1/viewerZoom; return (
                    <g key={`m${i}`}>
                      <line x1={m.a.x} y1={m.a.y} x2={m.b.x} y2={m.b.y} stroke="#22d3ee" strokeWidth={1.4*mk}/>
                      <circle cx={m.a.x} cy={m.a.y} r={2.5*mk} fill="#22d3ee"/>
                      <circle cx={m.b.x} cy={m.b.y} r={2.5*mk} fill="#22d3ee"/>
                      <text x={(m.a.x+m.b.x)/2} y={(m.a.y+m.b.y)/2-6*mk} textAnchor="middle"
                        fontSize={11*mk} fill="#22d3ee" fontFamily="monospace" fontWeight="bold"
                        stroke="#000" strokeWidth={3*mk} paintOrder="stroke">{m.ft}&apos;</text>
                    </g>
                  );})}

                  {measureMode&&measureFrom&&measureTo&&(()=>{ const mk=1/viewerZoom;
                    const ft=scale.pageUnitsPerFoot>0?Math.hypot(measureTo.x-measureFrom.x,measureTo.y-measureFrom.y)/scale.pageUnitsPerFoot:0;
                    return (
                      <g key="mlive">
                        <line x1={measureFrom.x} y1={measureFrom.y} x2={measureTo.x} y2={measureTo.y}
                          stroke="#22d3ee" strokeWidth={1.4*mk} strokeDasharray={`${4*mk},${3*mk}`}/>
                        <text x={(measureFrom.x+measureTo.x)/2} y={(measureFrom.y+measureTo.y)/2-6*mk} textAnchor="middle"
                          fontSize={11*mk} fill="#22d3ee" fontFamily="monospace" fontWeight="bold"
                          stroke="#000" strokeWidth={3*mk} paintOrder="stroke">{ft.toFixed(2)}&apos;</text>
                      </g>
                    );})()}

                  {checkMode&&(()=>{ const mk=1/viewerZoom;
                    const a = checkSpan?.a ?? checkFrom, b = checkSpan?.b ?? checkTo;
                    if (!a) return null;
                    const ft = b && scale.pageUnitsPerFoot ? Math.hypot(b.x-a.x,b.y-a.y)/scale.pageUnitsPerFoot : 0;
                    return (
                      <g key="scale-check">
                        <circle cx={a.x} cy={a.y} r={3*mk} fill="#fbbf24"/>
                        {b&&<>
                          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#fbbf24" strokeWidth={1.4*mk} strokeDasharray={`${4*mk},${3*mk}`}/>
                          <circle cx={b.x} cy={b.y} r={3*mk} fill="#fbbf24"/>
                          <text x={(a.x+b.x)/2} y={(a.y+b.y)/2-6*mk} textAnchor="middle"
                            fontSize={11*mk} fill="#fbbf24" fontFamily="monospace" fontWeight="bold"
                            stroke="#000" strokeWidth={3*mk} paintOrder="stroke">{ft.toFixed(2)}&apos;</text>
                        </>}
                      </g>
                    );})()}

                  {scale.point1&&scale.point2&&<line x1={scale.point1.x} y1={scale.point1.y} x2={scale.point2.x} y2={scale.point2.y} stroke="#f97316" strokeWidth={1/viewerZoom} strokeDasharray={`${4/viewerZoom},${3/viewerZoom}`} opacity="0.5"/>}

                  {/* Elevation grips */}
                  {activeTab==="elevation"&&elevData.map(ed=>ed.areas.map(a=>{
                    if(!a.rect) return null;
                    const isActiveElev=ed.direction===selectedElev;
                    return (
                      <g key={a.id}>
                        <rect x={a.rect.x} y={a.rect.y} width={a.rect.w} height={a.rect.h} fill="rgba(249,115,22,0.10)" stroke={isActiveElev?"#f97316":"#71717a"} strokeWidth={isActiveElev?"1.5":"1"}/>
                        <text x={a.rect.x+4} y={a.rect.y+13} fontSize="8.5" fill="#f97316" fontFamily="monospace" fontWeight="bold">{ed.direction} A{a.areaIndex}: {a.lf}LF x {a.heightFt}&apos;</text>
                        <text x={a.rect.x+4} y={a.rect.y+24} fontSize="7.5" fill="#fb923c" fontFamily="monospace">{a.legs} legs &middot; {a.frameTall} frames per leg</text>
                      </g>
                    );
                  }))}
                  {/* Live grip */}
                  {liveGrip&&liveGrip.w>3&&liveGrip.h>3&&(
                    <g>
                      <rect x={liveGrip.x} y={liveGrip.y} width={liveGrip.w} height={liveGrip.h} fill="rgba(249,115,22,0.08)" stroke="#f97316" strokeWidth="1.5" strokeDasharray="5,3"/>
                      {scale.locked&&tabScales.elevation.pageUnitsPerFoot&&(()=>{
                        const puf=tabScales.elevation.pageUnitsPerFoot!;
                        const lf=(liveGrip.w/puf).toFixed(1), ht=(liveGrip.h/puf).toFixed(1);
                        return <text x={liveGrip.x+4} y={liveGrip.y+14} fontSize="9" fill="#f97316" fontFamily="monospace" fontWeight="bold">{lf}LF x {ht}&apos;</text>;
                      })()}
                    </g>
                  )}
                </svg>

                {/*
                  * The match-line question.
                  *
                  * Asked on the edge itself, where the cursor is, in three
                  * words. Yes marks the edge: no scaffold, a thick dashed
                  * line, and a letter the other sheet's piece is joined on.
                  */}
                {matchAsk&&activeTab==="floor"&&(()=>{
                  const target = matchTarget();
                  if (!target) return null;
                  const btn = "rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.08em] transition";
                  const yes = `${btn} border-orange-500 bg-orange-500 text-black hover:bg-orange-400`;
                  const plain = `${btn} border-zinc-600 text-zinc-300 hover:border-zinc-400 hover:text-white`;
                  const heading = "whitespace-nowrap font-mono text-[10px] font-bold uppercase tracking-[0.1em]";
                  const leave = () => { matchDeclined.current.add(target.key); setMatchAsk(null); };
                  return (
                    <div data-match-ask
                      className="absolute z-20 rounded-[3px] border border-zinc-600 bg-[#0e0d0c] px-2.5 py-2 shadow-xl"
                      style={{ left: matchAsk.at.x*viewerZoom + 14, top: matchAsk.at.y*viewerZoom - 62 }}
                      onMouseDown={e=>e.stopPropagation()} onMouseUp={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()}>
                      {target.letter ? (<>
                        <p className={`${heading} text-orange-400`}>Match {target.letter}</p>
                        <div className="mt-1.5 flex gap-1.5">
                          <button className={plain} onClick={()=>{ target.set(null); leave(); }}>Remove</button>
                          <button className={plain} onClick={leave}>Keep</button>
                        </div>
                      </>) : matchAsk.linking ? (<>
                        <p className={`${heading} text-zinc-200`}>Connects to</p>
                        <div className="mt-1.5 flex gap-1.5">
                          {target.waiting.map(open=>(
                            <button key={open} className={yes} onClick={()=>{ target.set(open); setMatchAsk(null); }}>Match {open}</button>
                          ))}
                          <button className={plain} onClick={()=>{ target.set(nextMatchLetter(target.used)); setMatchAsk(null); }}>New</button>
                        </div>
                      </>) : (<>
                        <p className={`${heading} text-zinc-200`}>Match line?</p>
                        <div className="mt-1.5 flex gap-1.5">
                          <button className={yes} onClick={answerMatchYes}>Yes</button>
                          <button className={plain} onClick={leave}>No</button>
                        </div>
                      </>)}
                    </div>
                  );
                })()}
                {renderingPage&&<div className="absolute inset-0 flex items-center justify-center"><p className="text-xs text-zinc-500 bg-black/60 px-3 py-1.5 rounded-lg">Loading...</p></div>}
              </div>
            )}
          </div>
        </section>

        {/* Right panel */}
        <aside className="flex w-[250px] flex-shrink-0 flex-col border-l border-zinc-900 bg-[#080604] overflow-y-auto">

          {/* -- FLOOR PLAN -- */}
          {/*
            * What the highlighter has claimed so far. Full Bid's whole
            * takeoff on the plan side: a few strokes and their footage.
            */}
          {depthTab==="full-bid"&&activeTab==="floor"&&(
            <div className="border-b border-zinc-900 px-4 py-3">
              <div ref={highlightsTopRef} className="mb-2 flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-yellow-300">Highlights</p>
                <span className="font-mono text-[10px] text-zinc-400">
                  {highlights.reduce((sum,h)=>sum+h.lf,0).toFixed(1)} LF
                </span>
              </div>

              {/*
                * The takeoff so far, as one drawing.
                *
                * Every stroke on the job drawn together at the top of the
                * list, so the shape of the building shows up out of a set of
                * separate swipes - and the one you have selected glows, so
                * the tile in your hand and the wall on the plan are never in
                * doubt. This lived on the Elevations tab and went with it
                * when Full Bid lost that tab; it belongs with the strokes.
                */}
              {(() => {
                /* A plan cut across sheets is drawn as the one building it
                   is: each sheet's strokes carried into place on their match
                   lines, the same way Set Scaffold lays them out. */
                const swiped = joinedStrokes(highlights, pufOfPage).filter(h=>h.lf>0);
                if (swiped.length === 0) return null;
                const xs = swiped.flatMap(h=>[h.a.x,h.b.x]);
                const ys = swiped.flatMap(h=>[h.a.y,h.b.y]);
                const pad = Math.max(12, (Math.max(...xs)-Math.min(...xs))*0.08);
                const vb = `${Math.min(...xs)-pad} ${Math.min(...ys)-pad} ${Math.max(...xs)-Math.min(...xs)+pad*2} ${Math.max(...ys)-Math.min(...ys)+pad*2}`;
                const lf = swiped.reduce((sum,h)=>sum+h.lf,0);
                return (
                  <div className="mb-2 rounded-lg border border-zinc-800 bg-black p-2">
                    <div className="mb-1 flex items-baseline justify-between">
                      <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-zinc-600">Takeoff so far</span>
                      <span className="font-mono text-[9px] text-yellow-300">{Math.round(lf*10)/10}&apos;</span>
                    </div>
                    {/*
                      * Hairlines, not ribbons.
                      *
                      * Stroke width was being scaled off the building's own
                      * size, so a small job drew fat rounded bars - closer to
                      * a child's drawing than a key plan. non-scaling-stroke
                      * pins every line to real screen pixels instead, so it
                      * stays a one-pixel line whatever the building measures,
                      * and square ends read as drafting rather than marker.
                      */}
                    <svg viewBox={vb} className="h-28 w-full" shapeRendering="geometricPrecision">
                      {swiped.map(h=>{
                        const lit = h.id === activeStroke?.id;
                        const ink = lit ? strokeLevelColor(h.level) : "#52525b";
                        return (
                          <g key={h.id} style={{ cursor:"pointer" }} onClick={()=>setActiveHighlight(h.id)}>
                            {lit&&(
                              <line x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y}
                                stroke={ink} strokeWidth={5} opacity={0.18}
                                vectorEffect="non-scaling-stroke" />
                            )}
                            <line x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y}
                              stroke={ink}
                              strokeWidth={lit ? 1.5 : 1}
                              strokeDasharray={h.heightFt>0 ? undefined : "4 3"}
                              vectorEffect="non-scaling-stroke" />
                            {/* A tick at each end, the way a run is terminated
                                on a drawing. */}
                            {[h.a, h.b].map((pt,i)=>{
                              const dx=h.b.x-h.a.x, dy=h.b.y-h.a.y;
                              const len=Math.hypot(dx,dy)||1;
                              const nx=(-dy/len), ny=(dx/len);
                              const t=len*0.02;
                              return (
                                <line key={i}
                                  x1={pt.x-nx*t} y1={pt.y-ny*t} x2={pt.x+nx*t} y2={pt.y+ny*t}
                                  stroke={ink} strokeWidth={lit ? 1.5 : 1}
                                  vectorEffect="non-scaling-stroke" opacity={0.8} />
                              );
                            })}
                          </g>
                        );
                      })}
                    </svg>
                    <p className="mt-1 font-mono text-[8px] uppercase tracking-[0.1em] text-zinc-700">
                      {highlightsComplete ? "Dashed \u2014 still needs a height" : "Click a wall to select it"}
                    </p>
                  </div>
                );
              })()}

              {/*
                * Store, where the work is.
                *
                * Full Bid's store button lived on the Elevations tab, which
                * this tier no longer opens. It belongs with the strokes.
                */}
              {depthTab==="full-bid"&&highlights.some(h=>h.lf>0)&&(() => {
                const swiped = highlights.filter(h=>h.lf>0);
                const owed = swiped.filter(h=>h.heightFt<=0).length;

                /*
                 * The first pass needs no banner - the Complete Overlay
                 * button sits at the end of the strokes, which is where the
                 * swiping finishes. This is the second pass's progress line.
                 */
                if (!highlightsComplete) return null;

                return (
                  <div className="mb-2 space-y-1">
                    <div className={`rounded-lg border px-3 py-2 text-center ${
                      owed>0 ? "border-amber-500/30 bg-amber-500/[0.06]" : "border-emerald-500/30 bg-emerald-500/[0.06]"}`}>
                      <span className={`font-mono text-[10px] uppercase tracking-[0.12em] ${
                        owed>0 ? "text-amber-300/90" : "text-emerald-300/90"}`}>
                        {owed>0
                          ? `${owed} of ${swiped.length} still need a height`
                          : `All ${swiped.length} heights in`}
                      </span>
                    </div>

                    {/*
                      * The way out of the second pass.
                      *
                      * The heights are the last thing Takeoff asks for, so
                      * when they are all in the next place is the layout.
                      * Shown only once nothing is owed - it is a door, not a
                      * nag.
                      */}
                    {owed===0&&(
                      <a
                        href="/set-scaffold-v2"
                        onClick={()=>{ storeElevations(); try{ setEstimateDepth(depthTab as EstimateDepth); }catch{} }}
                        className="korban-guide-glow block w-full rounded-lg bg-orange-500 px-3 py-2 text-center text-black transition hover:bg-orange-400">
                        <span className="block text-[11px] font-bold">Set Scaffold &rarr;</span>
                        <span className="block font-mono text-[9px] uppercase tracking-[0.1em] text-black/90">
                          (heights done &mdash; next step)
                        </span>
                      </a>
                    )}

                    <button
                      onClick={()=>setHighlightsComplete(false)}
                      className="w-full rounded border border-zinc-800 py-1 font-mono text-[9px] text-zinc-600 transition hover:border-zinc-600 hover:text-zinc-400">
                      &larr; MORE HIGHLIGHTS
                    </button>
                  </div>
                );
              })()}

              {/*
                * Levels, when a building steps.
                *
                * One is the ordinary case and says nothing. A second appears
                * only when somebody adds it, and from then on each level has
                * its own colour on the plan - so a podium at twenty feet and
                * a tower at ninety are told apart by looking rather than by
                * remembering which stroke was which.
                */}
              {(() => {
                const levels = Array.from(
                  new Set([1, activeStrokeLevel, ...highlights.map(h=>h.level ?? 1)]),
                ).sort((a,b)=>a-b);
                if (levels.length === 1 && highlights.every(h=>(h.level ?? 1) === 1)) {
                  return (
                    <button
                      onClick={()=>setActiveStrokeLevel(2)}
                      className="mb-2 w-full rounded-lg border border-dashed border-zinc-800 py-1 font-mono text-[9px] text-zinc-600 transition hover:border-sky-400/40 hover:text-sky-300">
                      + LEVEL &mdash; FOR A BUILDING THAT STEPS
                    </button>
                  );
                }
                return (
                  <div className="mb-2 flex flex-wrap items-center gap-1">
                    {levels.map(level=>(
                      <button key={level}
                        onClick={()=>setActiveStrokeLevel(level)}
                        className={`flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[9px] transition ${
                          activeStrokeLevel===level
                            ? "border-zinc-500 bg-zinc-800 text-zinc-100"
                            : "border-zinc-800 text-zinc-500 hover:text-zinc-300"}`}>
                        <span className="h-2 w-2 rounded-full" style={{ background: strokeLevelColor(level) }} />
                        LEVEL {level}
                      </button>
                    ))}
                    <button
                      onClick={()=>setActiveStrokeLevel(Math.max(...levels)+1)}
                      className="rounded-lg border border-dashed border-zinc-800 px-2 py-1 font-mono text-[9px] text-zinc-600 hover:border-zinc-600 hover:text-zinc-400">
                      +
                    </button>
                  </div>
                );
              })()}

              {/*
                * Project north, set once per sheet.
                *
                * Not true north - a set is drawn to project north and its
                * elevations are named from it, so this is the only north
                * Korban needs. Every stroke's face hangs off this number, so
                * it sits at the top of the strokes rather than buried in a
                * toolbar.
                */}
              <div className="mb-2 flex items-center gap-2 rounded-lg border border-zinc-800 bg-black px-2 py-1.5">
                <svg viewBox="0 0 24 24" className="h-5 w-5 flex-shrink-0"
                  style={{ transform:`rotate(${projectNorthDeg}deg)` }}>
                  <path d="M12 3 L15 13 L12 11 L9 13 Z" fill="#fbbf24" />
                  <circle cx="12" cy="12" r="9" fill="none" stroke="#3f3f46" strokeWidth="1" />
                </svg>
                <span className="flex-1 font-mono text-[9px] uppercase tracking-[0.1em] text-zinc-500">
                  Project north {projectNorthDeg === 0 ? "up the sheet" : `${projectNorthDeg}\u00b0`}
                </span>
                <button
                  onClick={()=>setProjectNorthDeg(deg=>(deg+90)%360)}
                  title="Rotate project north a quarter turn"
                  className="rounded border border-zinc-800 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500 transition hover:border-yellow-400/40 hover:text-yellow-300">
                  ROTATE
                </button>
              </div>
              <div className="space-y-1">
                {highlights.map(h=>{
                  const selected = (activeHighlight ?? highlights[0]?.id) === h.id;
                  return (
                  <div key={h.id}
                    onClick={()=>setActiveHighlight(h.id)}
                    className={`cursor-pointer rounded-lg border px-2 py-1.5 transition ${selected?"border-yellow-500/60 bg-yellow-500/5":"border-zinc-800 bg-black hover:border-zinc-700"}`}>
                    <div className="flex items-center gap-2">
                      <span className="h-2 w-2 flex-shrink-0 rounded-full"
                        style={h.lf>0
                          ? { background: strokeLevelColor(h.level) }
                          : { border:"1px solid #3f3f46" }} />
                      {/*
                        * Named for where it is, not when it was drawn.
                        *
                        * "HIGHLIGHT 6" records only the order somebody
                        * happened to swipe in; "NORTH 46'" can be matched
                        * against the sheet on the table without thinking,
                        * which is the whole of the problem this solves.
                        */}
                      <span className="flex-1 truncate font-mono text-[10px] uppercase tracking-[0.08em] text-zinc-300">
                        {h.matchLetter ? `Match ${h.matchLetter}` : h.lf>0 ? strokeDisplayName(h) : h.label}
                      </span>
                      <span className={`font-mono text-[10px] ${h.matchLetter?"text-orange-400":h.lf>0?"text-yellow-300":"text-zinc-600"}`}>
                        {h.matchLetter ? "no scaffold" : h.lf>0?`${h.lf}'`:"\u2014"}
                      </span>
                      {/*
                        * Flip the face.
                        *
                        * Which side of a wall is outside is inferred from
                        * where the rest of the job sits. That is right on an
                        * ordinary building and backwards on a courtyard, so
                        * one click turns it round - and locks it, because a
                        * correction the estimator made should not be quietly
                        * re-derived away the next time he moves a wall.
                        */}
                      {h.lf>0&&h.face&&(
                        <button onClick={(e)=>{
                          e.stopPropagation();
                          const i=FACE_ORDER.indexOf(h.face as typeof FACE_ORDER[number]);
                          const flipped=FACE_ORDER[(i+2)%4];
                          setHighlights(prev=>prev.map(row=>row.id===h.id?{...row,face:flipped,faceLocked:true}:row));
                        }}
                          title={`Faces ${h.face} - click to flip`}
                          className={`font-mono text-[9px] transition ${h.faceLocked?"text-yellow-400":"text-zinc-600 hover:text-yellow-300"}`}>
                          {h.faceLocked ? "\u21bb SET" : "\u21bb"}
                        </button>
                      )}
                      {highlights.length>1&&(
                        <button onClick={(e)=>{e.stopPropagation();setHighlights(prev=>prev.filter(row=>row.id!==h.id));}}
                          title="Remove this highlight"
                          className="text-[10px] text-zinc-600 hover:text-red-400">&times;</button>
                      )}
                    </div>
                    {/*
                      * Arm the highlighter from the tile itself. A tool button
                      * buried in the sheet toolbar is a tool nobody finds -
                      * this is where the work is being done.
                      */}
                    <button
                      onClick={(e)=>{e.stopPropagation();setActiveHighlight(h.id);setHighlightMode(true);setStrokeFrom(null);setStrokeTo(null);}}
                      className={`mt-1 w-full rounded border px-2 py-1 font-mono text-[9px] font-bold tracking-[0.08em] transition ${
                        highlightMode&&selected
                          ? "border-yellow-400 bg-yellow-400/20 text-yellow-300"
                          : "border-zinc-800 text-zinc-500 hover:border-yellow-400/40 hover:text-yellow-300"
                      }`}>
                      {highlightMode&&selected ? "SWIPING \u2014 PRESS AND DRAG" : (h.lf>0 || h.matchLetter) ? "RE-SWIPE" : "SWIPE TO MEASURE"}
                    </button>
                    {/*
                      * The height, typed here.
                      *
                      * It used to be gripped off an elevation sheet on
                      * another tab, which meant finding that sheet, scaling
                      * it and matching its drawings back to this stroke. An
                      * estimator reading a set already knows the wall height;
                      * asking him to measure it twice was work for nothing.
                      *
                      * Takes feet and inches as they are written - 47, 47'6",
                      * 47'-6" all land the same.
                      */}
                    {h.lf>0&&!h.matchLetter&&(
                      <div className="mt-1" onClick={e=>e.stopPropagation()}>
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-zinc-600">Ht</span>
                          <input
                            value={heightDrafts[h.id] ?? (h.heightFt>0 ? feetInches(h.heightFt) : "")}
                            onChange={e=>{
                              const typed=e.target.value;
                              const ft=parseFeetInches(typed);
                              const height=Number.isFinite(ft)&&ft>0 ? Math.round(ft*12)/12 : 0;
                              /* With "apply to all" ticked on this swipe, its height is every swipe's. */
                              const all=applyAllFrom===h.id;
                              setHeightDrafts(prev=>all ? { [h.id]: typed } : { ...prev, [h.id]: typed });
                              setHighlights(prev=>prev.map(row=>row.id===h.id || (all&&row.lf>0&&!row.matchLetter)
                                ? { ...row, heightFt: height }
                                : row));
                            }}
                            onBlur={()=>setHeightDrafts(prev=>{ const next={...prev}; delete next[h.id]; return next; })}
                            placeholder={"47'-6\""}
                            aria-label={`${strokeDisplayName(h)} height`}
                            className={`w-full rounded border bg-zinc-950 px-1.5 py-1 font-mono text-[10px] outline-none placeholder:text-zinc-700 ${
                              h.heightFt>0
                                ? "border-zinc-800 text-emerald-300 focus:border-emerald-500/50"
                                : "border-amber-500/40 text-amber-200 focus:border-amber-400"} ${
                              heightsPulse&&h.heightFt<=0 ? "korban-guide-glow" : ""}`}/>
                        </div>
                        {/*
                          * Apply to all, under the box it applies from.
                          *
                          * This was a second control above the list that only
                          * appeared after the swiping was called finished. It
                          * belongs with the height it copies: tick it and this
                          * swipe's height goes on every swipe, and keeps going
                          * on as it is typed, until it is unticked.
                          */}
                        <label className="mt-0.5 flex cursor-pointer items-center gap-1 pl-[18px] font-mono text-[8px] text-zinc-600 hover:text-zinc-300">
                          <input type="checkbox" checked={applyAllFrom===h.id}
                            onChange={e=>{
                              if (!e.target.checked) { setApplyAllFrom(null); return; }
                              setApplyAllFrom(h.id);
                              if (h.heightFt>0) {
                                setHeightDrafts({});
                                setHighlights(prev=>prev.map(row=>row.lf>0&&!row.matchLetter ? { ...row, heightFt: h.heightFt } : row));
                              }
                            }}
                            className="h-2.5 w-2.5 cursor-pointer accent-orange-500"/>
                          apply to all
                        </label>
                      </div>
                    )}
                    {/* Somewhere to say which face this is, in the estimator's
                        own words - "back alley", "over the canopy". */}
                    <input value={h.note} placeholder="NOTE"
                      onChange={e=>setHighlights(prev=>prev.map(row=>row.id===h.id?{...row,note:e.target.value}:row))}
                      onClick={(e)=>e.stopPropagation()}
                      className="mt-1 w-full rounded border border-zinc-900 bg-zinc-950 px-1.5 py-1 font-mono text-[9px] uppercase tracking-[0.06em] text-zinc-400 outline-none placeholder:text-zinc-700 focus:border-yellow-500/40"/>
                  </div>
                  );
                })}
                <button
                  onClick={()=>{
                    const id=`hl-${Date.now().toString(36)}`;
                    setHighlights(prev=>[...prev,{ id, label:`Highlight ${prev.length+1}`, a:{x:0,y:0}, b:{x:0,y:0}, lf:0, heightFt:0, note:"", level:activeStrokeLevel }]);
                    setActiveHighlight(id);
                    /* Asking for a new highlight is asking to draw one, so
                       the marker is already in hand. Pressing Add and then
                       pressing Swipe was two clicks saying the same thing.
                       Not before there is a scale, though - a swipe without
                       one measures nothing and the cursor just goes dead. */
                    setHighlightMode(scale.locked);
                    setStrokeFrom(null);
                    setStrokeTo(null);
                  }}
                  className="w-full rounded-lg border border-dashed border-zinc-800 py-2 text-[10px] text-zinc-600 transition hover:border-yellow-500/40 hover:text-yellow-300">
                  + Add Highlight
                </button>

                {/*
                  * Complete Overlay, at the end of the list.
                  *
                  * The swiping finishes at the bottom of the strokes, so this
                  * is where the estimator's hand already is. It writes the
                  * strokes down, opens the height boxes, and puts him back at
                  * the top of the list with those boxes lit - the second pass
                  * starts at the first face, not wherever the first pass
                  * happened to end.
                  */}
                {highlights.some(h=>h.lf>0)&&!highlightsComplete&&(
                  <button
                    onClick={()=>{
                      storeElevations();
                      setHighlightsComplete(true);
                      setHeightsPulse(true);
                      window.setTimeout(()=>setHeightsPulse(false), 4000);
                      highlightsTopRef.current?.scrollIntoView({ behavior:"smooth", block:"start" });
                    }}
                    className={`mt-2 w-full rounded-lg bg-orange-500 px-3 py-2 text-black transition hover:bg-orange-400 ${currentGuide==="store"?"korban-guide-glow":""}`}>
                    {/* Nothing follows in brackets: there is no second pass to
                        grip elevations any more. Heights are typed on each swipe. */}
                    <span className="block text-[11px] font-bold">Complete Overlay</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {activeTab==="floor"&&(
            <div className="flex flex-col h-full">
              <div className="p-4 flex-1 space-y-3 overflow-y-auto">
                {/* Reference point - its own step. It's an anchor shared
                    across levels, not a property of any one outline, so it
                    sits above the level list rather than inside a tile. */}
                {/*
                  * A reference point anchors traced levels to each other. Full
                  * Bid traces nothing and stacks nothing, so it has no use for
                  * one - and no floor levels or key floor either.
                  */}
                {depthTab!=="full-bid"&&(
                <div data-guide="reference-point" className={`rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 ${currentGuide==="reference-point"?"korban-guide-glow":""}`}>
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-white">Reference Point</p>
                    <span className="text-[9px] text-zinc-600">
                      {floorLevels.filter(l=>l.refPoint).length}/{floorLevels.length} set
                    </span>
                  </div>
                  <p className="mb-2 text-[10px] leading-relaxed text-zinc-500">
                    Same fixed feature on every level. It lines the floors up.{" "}
                    <button onClick={()=>setRefMore(v=>!v)} className="text-zinc-400 underline decoration-zinc-700 underline-offset-2 hover:text-white">
                      {refMore ? "less" : "more"}
                    </button>
                  </p>
                  {refMore&&(
                    <div className="mb-2 space-y-1.5 text-[10px] leading-relaxed text-zinc-500">
                      <p>A column, a grid intersection or a corner works - anything that shows in the same spot on each floor.</p>
                      <p>Drag a point on the sheet and every outline moves with it. Alt + drag, or Move, shifts the point alone.</p>
                    </div>
                  )}
                  <div className="space-y-1">
                    {floorLevels.map(level=>(
                      <div key={level.id}>
                      <div className="flex items-center gap-1.5">
                        <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{background:level.color}} />
                        <span className="min-w-0 flex-1 truncate text-[10px] text-zinc-400">{level.levelName}</span>
                        <span className={`text-[8px] font-mono ${level.refPoint?"text-yellow-400":"text-zinc-700"}`}>
                          {level.refPoint?"set":"-"}
                        </span>
                        <button onClick={()=>{setActiveLevel(level.id);setRefPickLevelId(refPickLevelId===level.id?null:level.id);}}
                          className={`rounded-lg border px-2 py-0.5 text-[9px] font-bold transition ${refPickLevelId===level.id?"animate-pulse border-yellow-400/60 bg-yellow-400/10 text-yellow-300":"border-zinc-700 text-zinc-500 hover:border-yellow-400/40 hover:text-yellow-300"}`}>
                          {refPickLevelId===level.id?"Click plan...":level.refPoint?"Move":"Pick"}
                        </button>
                        {level.refPoint&&(
                          <button onClick={()=>setFloorLevels(prev=>prev.map(l=>l.id===level.id?{...l,refPoint:null}:l))}
                            className="text-[9px] text-zinc-700 hover:text-red-400">&times;</button>
                        )}
                      </div>
                      {/*
                        * Apply to all, directly under the first level that has
                        * its point.
                        *
                        * Levels traced on the same sheet share the same fixed
                        * feature at the same spot, so picking it again on each
                        * one is the same click made over and over. Ticked here,
                        * this level's point is every level's - the ones already
                        * listed and any drawn afterwards - without the user
                        * setting it again.
                        */}
                      {refSource?.id===level.id&&(
                        <label className="mb-0.5 mt-0.5 flex cursor-pointer items-center gap-1 pl-3.5 font-mono text-[8px] text-zinc-600 hover:text-zinc-300">
                          <input type="checkbox" checked={refApplyAll} onChange={e=>setRefApplyAll(e.target.checked)}
                            className="h-2.5 w-2.5 cursor-pointer accent-orange-500"/>
                          apply to all
                        </label>
                      )}
                      </div>
                    ))}
                  </div>
                </div>

                )}

                {depthTab!=="full-bid"&&(
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-white">Floor Levels</p>
                )}
                {depthTab!=="full-bid"&&floorLevels.map((level,i)=>{
                  const isActive=level.id===activeLevel;
                  const isWorking=isActive&&(level.traceMode||level.tracePoints.length>0)&&!level.stored;
                  return (
                    <div key={level.id} onClick={()=>setActiveLevel(level.id)}
                      className={`rounded-xl border p-3 space-y-2.5 cursor-pointer transition ${level.stored?"border-emerald-500/30 bg-emerald-500/5":isWorking?"border-orange-500/60 bg-orange-500/5 shadow-[0_0_14px_rgba(249,115,22,0.18)]":isActive?"border-orange-500/40 bg-orange-500/5":"border-zinc-800 bg-black hover:border-zinc-700"}`}>
                      <div className="relative flex items-center gap-2">
                        {/* The dot is the control. Click it to recolour this level. */}
                        <button
                          onClick={e=>{e.stopPropagation();setColorPickerFor(c=>c===level.id?null:level.id);}}
                          title="Change this level's colour"
                          className="h-3 w-3 flex-shrink-0 rounded-full ring-1 ring-white/20 transition hover:ring-white/60"
                          style={{background:level.color}}
                        />
                        {colorPickerFor===level.id&&(
                          <div onClick={e=>e.stopPropagation()}
                            className="absolute left-0 top-5 z-50 grid grid-cols-6 gap-1 rounded-lg border border-zinc-700 bg-zinc-950 p-2 shadow-2xl">
                            {LEVEL_PALETTE.map(c=>(
                              <button key={c}
                                onClick={()=>{setFloorLevels(prev=>prev.map((l,j)=>j===i?{...l,color:c}:l));setColorPickerFor(null);}}
                                className={`h-4 w-4 rounded-full transition hover:scale-110 ${level.color===c?"ring-2 ring-white":"ring-1 ring-white/20"}`}
                                style={{background:c}}
                              />
                            ))}
                          </div>
                        )}
                        {/* Just the word, and a box for whatever this one is called:
                            a number, "Roof", "Podium". Nothing is filled in ahead of time. */}
                        <span className="flex-shrink-0 text-[10px] font-bold text-zinc-200">Level</span>
                        <input value={level.levelName.replace(/^level\s*/i, "")} onClick={e=>e.stopPropagation()}
                          onChange={e=>setFloorLevels(prev=>prev.map((l,j)=>j===i?{...l,levelName:e.target.value ? `Level ${e.target.value}` : "Level"}:l))}
                          placeholder="name or number"
                          aria-label="Level name or number"
                          className="flex-1 min-w-0 bg-transparent text-[10px] font-bold text-zinc-200 outline-none border-b border-zinc-700 pb-0.5 placeholder:font-normal placeholder:text-zinc-700"/>
                        {(level.tracePoints.length>0||level.portions.length>0)&&(
                          <button
                            onClick={e=>{e.stopPropagation();setMatchAsk(null);setHiddenLevels(prev=>prev.includes(level.id)?prev.filter(id=>id!==level.id):[...prev,level.id]);}}
                            title={levelHidden(level.id) ? "Put this level's outline back on the sheet" : "Take this level's outline off the sheet"}
                            className={`flex-shrink-0 rounded border px-1.5 py-0.5 text-[8.5px] font-bold uppercase tracking-[0.12em] transition ${levelHidden(level.id)?"border-orange-500/60 bg-orange-500/15 text-orange-300":"border-zinc-700 text-zinc-500 hover:border-zinc-500 hover:text-white"}`}
                          >
                            {levelHidden(level.id) ? "Show" : "Hide"}
                          </button>
                        )}
                        {!level.isKeyFloor&&<button onClick={e=>{e.stopPropagation();setFloorLevels(prev=>prev.filter((_,j)=>j!==i));}} className="text-[9px] text-zinc-700 hover:text-red-400">&times;</button>}
                      </div>

                      {/* Floors repeat far more often than they differ. */}
                      {(() => {
                        const sources = floorLevels.filter(l => l.id !== level.id && l.tracePoints.length >= 3);
                        if (sources.length === 0) return null;
                        const hasOwn = level.tracePoints.length >= 3;
                        return (
                          <div onClick={e=>e.stopPropagation()} className="flex items-center gap-2">
                            <label className="flex-shrink-0 text-[9px] text-zinc-600">
                              {hasOwn ? "Replace with" : "Same as"}
                            </label>
                            <select
                              defaultValue=""
                              onChange={e=>{
                                if (!e.target.value) return;
                                if (hasOwn && !window.confirm(`Replace ${level.levelName}'s outline with ${floorLevels.find(l=>l.id===e.target.value)?.levelName}'s?`)) { e.target.value=""; return; }
                                duplicateOutline(e.target.value, level.id);
                                e.target.value="";
                              }}
                              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[10px] text-zinc-300 outline-none focus:border-orange-500/50"
                            >
                              <option value="">Copy an outline...</option>
                              {sources.map(src => (
                                <option key={src.id} value={src.id}>{src.levelName}</option>
                              ))}
                            </select>
                          </div>
                        );
                      })()}

                      {/* LF - auto-calculated, condensed to one inline row */}
                      <div onClick={e=>e.stopPropagation()} className="flex items-center gap-2">
                        <label className="text-[9px] text-zinc-600 flex-shrink-0">Lineal Feet</label>
                        {level.traceClosed&&level.linealFeet>0
                          ? <span className="text-[8px] text-emerald-400 flex-shrink-0">Auto</span>
                          : <span className="text-[8px] text-zinc-700 flex-shrink-0 whitespace-nowrap">Trace to calc</span>}
                        <input value={level.linealFeet||""} placeholder="--"
                          readOnly={level.traceClosed&&level.linealFeet>0}
                          onChange={e=>setFloorLevels(prev=>prev.map((l,j)=>j===i?{...l,linealFeet:parseFloat(e.target.value)||0}:l))}
                          className={`flex-1 min-w-0 rounded-lg border px-2 py-1 text-right text-[10px] font-mono outline-none ${level.traceClosed&&level.linealFeet>0?"border-emerald-500/30 bg-emerald-500/5 text-emerald-300":"border-zinc-800 bg-zinc-900 text-orange-300 focus:border-orange-500/50"}`}/>
                      </div>

                      {/* Key floor - an explicit choice on every level, rather
                          than implied by one being named "Main". This is the
                          floor whose outline drives linear feet/quantities. */}
                      <button onClick={e=>{e.stopPropagation();setFloorLevels(prev=>prev.map(l=>({...l,isKeyFloor:l.id===level.id})));}}
                        className={`flex w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition ${level.isKeyFloor?"border-orange-500/40 bg-orange-500/5":"border-zinc-800 hover:border-zinc-700"}`}>
                        <span className={`flex h-3 w-3 flex-shrink-0 items-center justify-center rounded-full border ${level.isKeyFloor?"border-orange-500":"border-zinc-600"}`}>
                          {level.isKeyFloor&&<span className="h-1.5 w-1.5 rounded-full bg-orange-500" />}
                        </span>
                        <span className={`text-[9px] ${level.isKeyFloor?"text-orange-300":"text-zinc-500"}`}>
                          {level.isKeyFloor?"Key floor - drives quantities":"Use as key floor"}
                        </span>
                      </button>

                      {/* Start / Close / Store per level */}
                      <div className="flex gap-1.5" onClick={e=>e.stopPropagation()}>
                        <button onClick={()=>{setActiveLevel(level.id);setFloorLevels(prev=>prev.map(l=>l.id===level.id?{...l,traceMode:true,tracePoints:[],traceClosed:false,stored:false,tracePage:undefined,traceMatches:{},linealFeet:feetOfLevel({...l,tracePoints:[],traceClosed:false})}:l));}}
                          className={`flex-1 rounded-lg border px-2 py-1.5 text-[9px] font-bold transition ${level.traceMode&&!level.traceClosed?"border-blue-500 bg-blue-500/15 text-blue-300":"border-zinc-700 text-zinc-500 hover:border-blue-500/40 hover:text-blue-300"}`}>
                          Start
                        </button>
                        <button onClick={()=>{
                          if(level.tracePoints.length>=3){
                            const lf=feetOfLevel({ ...level, traceClosed: true });
                            setFloorLevels(prev=>prev.map(l=>l.id===level.id?{...l,traceClosed:true,traceMode:false,linealFeet:lf}:l));
                          }
                        }}
                          disabled={level.tracePoints.length<3||level.traceClosed}
                          className={`flex-1 rounded-lg border px-2 py-1.5 text-[9px] font-bold transition ${level.traceClosed?"border-emerald-500/40 text-emerald-300":"border-zinc-700 text-zinc-500 hover:border-zinc-500"} disabled:opacity-30`}>
                          {level.traceClosed?"Done":"Close"}
                        </button>
                        <button onClick={()=>setFloorLevels(prev=>prev.map(l=>l.id===level.id?{...l,stored:true,traceMode:false}:l))}
                          disabled={!level.traceClosed&&level.tracePoints.length===0}
                          className={`flex-1 rounded-lg border px-2 py-1.5 text-[9px] font-bold transition ${level.stored?"border-emerald-500/40 bg-emerald-500/10 text-emerald-300":"border-zinc-700 text-zinc-500 hover:border-orange-500/40 hover:text-orange-300"} disabled:opacity-30`}>
                          {level.stored?"Stored":"Store"}
                        </button>
                      </div>

                      {/*
                        * Portions.
                        *
                        * A breezeway splits a floor into separate outlines
                        * that are still one level. Each closes on its own;
                        * the level's footage is all of them together.
                        */}
                      {(level.portions.length>0||level.traceClosed)&&(
                        <div className="grid gap-1" onClick={e=>e.stopPropagation()}>
                          {level.portions.length>0&&(<>
                            {level.portions.map((part,k)=>(
                              <div key={k} className="flex items-center justify-between gap-2 font-mono text-[9px] text-zinc-500">
                                <span>Portion {String.fromCharCode(65+k)}</span>
                                <span className="flex items-center gap-2">
                                  <span className="text-zinc-400">{outlineFeet(part, level.portionMatches?.[k], level.portionPages?.[k])} LF{level.portionPages?.[k] ? ` \u00b7 sht ${level.portionPages[k]}` : ""}</span>
                                  <button onClick={()=>removePortion(level.id,k)} title="Remove this portion only"
                                    className="text-zinc-600 hover:text-red-400">&times;</button>
                                </span>
                              </div>
                            ))}
                            <div className="flex items-center justify-between gap-2 font-mono text-[9px] text-zinc-500">
                              <span>Portion {String.fromCharCode(65+level.portions.length)}</span>
                              <span className="text-zinc-400">
                                {level.traceClosed&&level.tracePoints.length>=3 ? `${outlineFeet(level.tracePoints, level.traceMatches, level.tracePage)} LF${level.tracePage ? ` \u00b7 sht ${level.tracePage}` : ""}` : level.traceMode ? "tracing..." : "not traced"}
                              </span>
                            </div>
                          </>)}
                          <button onClick={()=>addPortion(level.id)}
                            disabled={!level.traceClosed||level.tracePoints.length<3}
                            title="This level has another separate outline, such as past a breezeway"
                            className="w-full rounded-lg border border-zinc-700 px-2 py-1.5 text-[9px] font-bold text-zinc-400 transition hover:border-orange-500/40 hover:text-orange-300 disabled:opacity-30">
                            + Add portion
                          </button>
                          {/* Match lines on this level: which are joined, which
                              still wait for their other side, and anything
                              about a join that looks off. */}
                          {(()=>{
                            const sectors = sectorsOf(level);
                            if (!sectors.some(sector=>Object.keys(sector.matches).length>0)) return null;
                            if (!sectors.every(sector=>pufOfPage(sector.page)>0)) return null;
                            const joined = joinSectors(sectors, pufOfPage);
                            const letters = Array.from(new Set(sectors.flatMap(sector=>Object.values(sector.matches)))).sort();
                            return (
                              <div className="grid gap-0.5 font-mono text-[9px]">
                                {letters.map(letter=>(
                                  <div key={letter} className="flex items-center justify-between gap-2">
                                    <span className="text-orange-400">Match {letter}</span>
                                    <span className={joined.unpaired.includes(letter) ? "text-amber-300/80" : "text-emerald-400/90"}>
                                      {joined.unpaired.includes(letter) ? "no other side yet" : "joined"}
                                    </span>
                                  </div>
                                ))}
                                {joined.warnings.map((warning, w)=>(
                                  <p key={w} className="font-sans text-[10px] leading-snug text-amber-300/90">{warning}</p>
                                ))}
                              </div>
                            );
                          })()}
                        </div>
                      )}

                      {/* Undo Point - only while actively tracing this level */}
                      {level.traceMode&&!level.traceClosed&&level.tracePoints.length>0&&(
                        <button onClick={e=>{e.stopPropagation();setFloorLevels(prev=>prev.map(l=>l.id===level.id?{...l,tracePoints:l.tracePoints.slice(0,-1)}:l));}}
                          className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-[9px] font-bold text-zinc-400 transition hover:border-orange-500/40 hover:text-orange-300">
                          Undo Point ({level.tracePoints.length} placed)
                        </button>
                      )}
                      {level.traceMode&&!level.traceClosed&&(
                        <p className="font-mono text-[8px] uppercase tracking-[0.1em] leading-relaxed text-zinc-600">Hold Alt to place a point with no snap<br/>Hold Space and drag to slide the sheet</p>
                      )}
                    </div>
                  );
                })}

                {depthTab!=="full-bid"&&(
                <button onClick={()=>setFloorLevels(prev=>[...prev,{id:`lvl-${Date.now()}`,levelName:"Level",isKeyFloor:false,linealFeet:0,color:LEVEL_COLORS[prev.length%LEVEL_COLORS.length],tracePoints:[],traceClosed:false,traceMode:false,stored:false,refPoint:null,portions:[]}])}
                  className="w-full rounded-xl border border-dashed border-zinc-800 py-2 text-[10px] text-zinc-600 hover:border-zinc-600 hover:text-zinc-400 transition">
                  + Add Level
                </button>
                )}

                {/* Destructive, so it sits away from anything routine and says
                    plainly what goes. */}
                {(floorLevels.some(l => l.tracePoints.length > 0) || viewerUrl) && (
                  <button onClick={clearTakeoff}
                    className="w-full py-1.5 text-[9.5px] text-zinc-700 transition hover:text-red-400">
                    Clear this takeoff and start over
                  </button>
                )}

                {/* Overlay preview */}
                {allLevelPoints.length>0&&(() => {
                  // Preview the ACTUAL aligned stacking, not raw traces -
                  // this is the visual confirmation that reference points
                  // are lining the floors up correctly.
                  const previewRows = alignOverlayRows(overlayRowsFor(floorLevels)).filter(r=>r.alignedPoints.length>=2);
                  if(!previewRows.length) return null;
                  const all = previewRows.flatMap(r=>r.alignedPoints);
                  const minX=Math.min(...all.map(p=>p.x)), maxX=Math.max(...all.map(p=>p.x));
                  const minY=Math.min(...all.map(p=>p.y)), maxY=Math.max(...all.map(p=>p.y));
                  const gw=Math.max(1,maxX-minX), gh=Math.max(1,maxY-minY);
                  const s=Math.min(180/gw,130/gh);
                  const ox=10+(180-gw*s)/2, oy=10+(130-gh*s)/2;
                  const missingRef = floorLevels.filter(l=>l.tracePoints.length>=2&&!l.refPoint);
                  return (
                  <div className="rounded-xl border border-zinc-800 bg-black overflow-hidden">
                    <p className="text-[9px] text-zinc-500 uppercase tracking-wider px-3 pt-3 pb-1.5">Overlay Preview &middot; Aligned Stack</p>
                    <div className="px-3 pb-3">
                      <svg viewBox="0 0 200 150" className="w-full rounded-lg bg-zinc-950">
                        {previewRows.map(r=>{
                          const pts=[...r.alignedPoints,...(r.closed?[r.alignedPoints[0]]:[])]
                            .map(p=>`${ox+(p.x-minX)*s},${oy+(p.y-minY)*s}`).join(" ");
                          return <polyline key={r.id} points={pts} fill={r.closed?"rgba(249,115,22,0.06)":"none"} stroke={r.color} strokeWidth="1.4"/>;
                        })}
                      </svg>
                      {missingRef.length>0&&(
                        <p className="mt-2 rounded-lg border border-yellow-500/25 bg-yellow-500/5 px-2 py-1.5 text-[8px] leading-relaxed text-yellow-400">
                          {missingRef.length} level{missingRef.length>1?"s":""} missing a reference point - {missingRef.length>1?"they":"it"} can&apos;t be stacked accurately until one is picked.
                        </p>
                      )}
                      {floorLevels.filter(l=>l.linealFeet>0).map(l=>(
                        <div key={l.id} className="flex justify-between text-[9px] mt-1">
                          <span style={{color:l.color}}>{l.levelName}</span>
                          <span className="font-mono text-zinc-400">{l.linealFeet} LF</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  );
                })()}
              </div>
              {/* An overlay is a traced thing. Full Bid has no trace to
                  store, and its own button already did the storing. */}
              {depthTab!=="full-bid"&&(
              <div className="p-4 border-t border-zinc-900">
                <button data-guide="store" onClick={storeOverlay} className={`w-full rounded-xl px-4 py-2.5 text-xs font-bold transition ${overlayStored?"bg-emerald-500 text-black":"bg-orange-500 text-black hover:bg-orange-400"} ${currentGuide==="store"&&!overlayStored?"korban-guide-glow":""}`}>{overlayStored?"Overlay Stored":"Store Overlay"}</button>

                {/* The plan is done; the heights are not. Say where to go. */}
                <button
                  onClick={()=>{ if(!overlayStored) storeOverlay(); setActiveTab("elevation"); }}
                  className="mt-2 w-full rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-[11px] font-bold text-zinc-300 transition hover:border-orange-500/50 hover:text-orange-300"
                >
                  Complete Overlay &rarr; Elevations
                </button>
              </div>
              )}
            </div>
          )}

          {/* -- ELEVATIONS -- */}
          {activeTab==="elevation"&&(
            <div className="flex flex-col h-full">
              <div className="p-4 flex-1 space-y-3 overflow-y-auto">
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-white">
                  {activeCourtyard ? `${activeCourtyard.name} Heights` : "Elevation Heights"}
                </p>

                {/* Zone - the building itself, or a courtyard. Courtyards are
                    gripped exactly like elevations but stored separately so
                    their quantities can be toggled in or out of totals. */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-2 space-y-2">
                  <div className="flex gap-1 flex-wrap">
                    <button onClick={()=>{setActiveZone("building");setSelectedElev(depthTab==="full-bid"&&highlights[0]?highlights[0].label:"North");setSelectedArea(1);setGripMode(false);}}
                      className={`rounded-lg px-2.5 py-1 text-[9px] font-bold border transition ${activeZone==="building"?"border-orange-500 bg-orange-500 text-black":"border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-orange-500/40"}`}>
                      Exterior
                    </button>
                    {courtyards.map(cy=>(
                      <button key={cy.id} onClick={()=>{setActiveZone(cy.id);setSelectedElev("North");setSelectedArea(1);setGripMode(false);}}
                        className={`rounded-lg px-2.5 py-1 text-[9px] font-bold border transition ${activeZone===cy.id?"border-emerald-500 bg-emerald-500 text-black":"border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-emerald-500/40"}`}>
                        {cy.name}
                      </button>
                    ))}
                    <button onClick={()=>{const c=makeCourtyard(courtyards.length+1);setCourtyards(prev=>[...prev,c]);setActiveZone(c.id);setSelectedElev("North");setSelectedArea(1);setGripMode(false);}}
                      className="rounded-lg border border-dashed border-zinc-700 px-2 py-1 text-[9px] text-zinc-500 hover:border-emerald-500/40 hover:text-emerald-300">
                      + Courtyard
                    </button>
                  </div>
                  {activeCourtyard&&(
                    <div className="flex items-center gap-1.5">
                      <input value={activeCourtyard.name}
                        onChange={e=>setCourtyards(prev=>prev.map(c=>c.id===activeCourtyard.id?{...c,name:e.target.value}:c))}
                        className="flex-1 min-w-0 rounded border border-zinc-800 bg-black px-2 py-1 text-[9px] text-emerald-300 outline-none focus:border-emerald-500/50"/>
                      <button onClick={()=>{setCourtyards(prev=>prev.filter(c=>c.id!==activeCourtyard.id));setActiveZone("building");}}
                        className="rounded border border-zinc-800 px-2 py-1 text-[9px] text-zinc-600 hover:border-red-500/40 hover:text-red-400">
                        Remove
                      </button>
                    </div>
                  )}
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={includeCourtyards}
                      onChange={e=>setIncludeCourtyards(e.target.checked)}
                      className="h-3 w-3 accent-emerald-500"/>
                    <span className="text-[9px] text-zinc-500">Include courtyards in project totals</span>
                  </label>
                </div>

                {/*
                  * Full Bid grips faces, not strokes.
                  *
                  * The list used to be every stroke in the order it was drawn
                  * - HIGHLIGHT 1 through 8 - and matching one of those to the
                  * elevation sheet on the table was a thing the estimator did
                  * in his head, repeatedly, across two tabs. Strokes gather
                  * into the four faces a set is drawn to, each carrying the
                  * footage swiped and whether it still owes a height. Drill
                  * into a face to grip one stroke of it on a stepped wall.
                  */}
                {usingHighlights&&activeZone==="building" ? (() => {
                  const faces = groupStrokesByFace(highlights);
                  const swiped = highlights.filter(h=>h.lf>0);
                  const gripped = swiped.filter(h=>h.heightFt>0).length;
                  return (
                    <div className="space-y-1">
                      {/*
                        * The key plan.
                        *
                        * An elevation sheet carries one in its corner for
                        * exactly this reason: you are looking at a wall and
                        * you need to know which wall. Drawn from the strokes
                        * themselves, so it needs no sheet and no scale - the
                        * face being gripped is lit and the rest go quiet,
                        * which is the whole of "which one am I on".
                        */}
                      {swiped.length>0&&(() => {
                        const xs=swiped.flatMap(h=>[h.a.x,h.b.x]);
                        const ys=swiped.flatMap(h=>[h.a.y,h.b.y]);
                        const pad=Math.max(12,(Math.max(...xs)-Math.min(...xs))*0.08);
                        const vb=`${Math.min(...xs)-pad} ${Math.min(...ys)-pad} ${Math.max(...xs)-Math.min(...xs)+pad*2} ${Math.max(...ys)-Math.min(...ys)+pad*2}`;
                        const span=Math.max(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys))||1;
                        const w=span/70;
                        return (
                          <div className="rounded-lg border border-zinc-800 bg-black p-2">
                            <div className="mb-1 flex items-center justify-between">
                              <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-zinc-600">Key plan</span>
                              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5"
                                style={{ transform:`rotate(${projectNorthDeg}deg)` }}>
                                <path d="M12 4 L15 14 L12 12 L9 14 Z" fill="#52525b" />
                              </svg>
                            </div>
                            <svg viewBox={vb} className="h-28 w-full">
                              {swiped.map(h=>{
                                const lit=h.face===selectedFace;
                                return (
                                  <line key={h.id} x1={h.a.x} y1={h.a.y} x2={h.b.x} y2={h.b.y}
                                    stroke={lit?"#f97316":h.heightFt>0?"#3f3f46":"#78350f"}
                                    strokeWidth={lit?w*3:w*1.6}
                                    strokeLinecap="round"
                                    style={{ cursor:"pointer" }}
                                    onClick={()=>{
                                      if(!h.face) return;
                                      setSelectedFace(h.face);
                                      setSelectedElev(highlights.find(row=>row.face===h.face&&row.lf>0)?.label ?? h.label);
                                      setSelectedArea(1);
                                      setGripMode(false);
                                    }}/>
                                );
                              })}
                            </svg>
                            <p className="mt-1 font-mono text-[8px] uppercase tracking-[0.1em] text-zinc-700">
                              Amber &mdash; no height yet &middot; click a wall to grip it
                            </p>
                          </div>
                        );
                      })()}

                      {/* The standing prompt. On screen the whole time, rather
                          than a message fired once and dismissed. */}
                      <div className={`rounded-lg border px-2.5 py-1.5 ${
                        swiped.length>0&&gripped===swiped.length
                          ? "border-emerald-500/30 bg-emerald-500/[0.06]"
                          : "border-amber-500/30 bg-amber-500/[0.06]"}`}>
                        <p className={`font-mono text-[9px] uppercase tracking-[0.14em] ${
                          swiped.length>0&&gripped===swiped.length ? "text-emerald-300/80" : "text-amber-300/80"}`}>
                          {swiped.length===0
                            ? "Nothing swiped yet"
                            : gripped===swiped.length
                              ? `All ${swiped.length} swiped faces have a height`
                              : `${gripped} of ${swiped.length} swiped faces have a height`}
                        </p>
                        {swiped.length>0&&gripped<swiped.length&&(
                          <p className="mt-0.5 text-[9px] leading-4 text-zinc-500">
                            A face with no height is no run and no material. It will not reach Set
                            Scaffold until it has one.
                          </p>
                        )}
                      </div>

                      {faces.map(group=>{
                        const open = selectedFace===group.face;
                        return (
                        <div key={group.face} className={`rounded-lg border ${open?"border-orange-500/50 bg-orange-500/[0.05]":"border-zinc-800 bg-black"}`}>
                          <button
                            onClick={()=>{
                              setSelectedFace(group.face);
                              setSelectedElev(group.strokes[0]?.label ?? "");
                              setSelectedArea(1);
                              setGripMode(false);
                            }}
                            className="flex w-full items-center gap-2 px-2 py-1.5 text-left">
                            {/* The drafting bubble, same letter as the marker
                                drawn on the plan. */}
                            <span className={`grid h-5 w-5 flex-shrink-0 place-items-center rounded-full border font-mono text-[9px] font-bold ${
                              open?"border-orange-400 text-orange-300":"border-zinc-700 text-zinc-500"}`}>
                              {group.letter}
                            </span>
                            <span className="flex-1 font-mono text-[10px] uppercase tracking-[0.08em] text-zinc-300">
                              {group.face}
                              <span className="ml-1.5 text-zinc-600">
                                {group.strokes.length} stroke{group.strokes.length===1?"":"s"}
                              </span>
                            </span>
                            <span className="font-mono text-[10px] text-yellow-300">{group.linearFeet}&apos;</span>
                            <span className={`font-mono text-[10px] ${
                              group.gripped===0 ? "text-zinc-600"
                                : group.gripped<group.strokes.length ? "text-amber-300"
                                : "text-emerald-300"}`}>
                              {group.gripped===0 ? "\u2014" : `${group.heightFt}'`}
                            </span>
                          </button>

                          {open&&(
                            <div className="border-t border-zinc-900 px-2 py-1.5 space-y-1">
                              {group.stepped&&(
                                <p className="text-[9px] leading-4 text-amber-300/80">
                                  This face carries two heights. That is two runs, not an average
                                  &mdash; grip each stroke on its own below.
                                </p>
                              )}
                              <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-zinc-600">
                                {selectedFace ? "Gripping the whole face" : "Gripping one stroke"}
                              </p>
                              {group.strokes.map(stroke=>(
                                <button key={stroke.id}
                                  onClick={()=>{
                                    setSelectedFace("");
                                    setSelectedElev(stroke.label);
                                    setSelectedArea(1);
                                    setGripMode(false);
                                  }}
                                  className={`flex w-full items-center justify-between rounded px-1.5 py-1 text-left font-mono text-[9px] transition ${
                                    !selectedFace&&selectedElev===stroke.label
                                      ? "bg-zinc-800 text-zinc-100"
                                      : "text-zinc-500 hover:text-zinc-300"}`}>
                                  <span>{stroke.lf}&apos; {stroke.note ? `\u00b7 ${stroke.note.toUpperCase()}` : ""}</span>
                                  <span className={stroke.heightFt>0?"text-emerald-300":"text-zinc-700"}>
                                    {stroke.heightFt>0?`${stroke.heightFt}'`:"no height"}
                                  </span>
                                </button>
                              ))}
                              {selectedFace===""&&(
                                <button onClick={()=>{setSelectedFace(group.face);setSelectedElev(group.strokes[0]?.label ?? "");}}
                                  className="w-full rounded border border-zinc-800 py-1 font-mono text-[9px] text-zinc-500 hover:border-orange-500/40 hover:text-orange-300">
                                  BACK TO WHOLE FACE
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        );
                      })}

                      {/* Swiped but with no face - nothing to group it under. */}
                      {swiped.some(h=>!h.face)&&(
                        <p className="px-1 text-[9px] leading-4 text-zinc-600">
                          {swiped.filter(h=>!h.face).length} stroke(s) have no face yet. Set project
                          north on the Floor Plan tab.
                        </p>
                      )}
                    </div>
                  );
                })() : (
                <div className="grid grid-cols-4 gap-1">
                  {/* Compass faces: courtyards, and the tiers that do not swipe. All four on one line. */}
                  {ELEVATION_DIRS.map(dir=>{
                    // A face counts as "in use" once something's gripped on
                    // it - courtyards often have an open side that never is.
                    const face=activeFaces.find(f=>f.direction===dir);
                    const used=face?.areas.some(areaMeasured);
                    const stroke=highlights.find(h=>h.label===dir);
                    return (
                    <button key={dir} onClick={()=>{setSelectedElev(dir);setSelectedArea(1);setGripMode(false);setDupOpen(false);}}
                      className={stroke
                        ? `flex w-full items-center justify-between rounded px-2 py-1 text-left text-[10px] transition ${selectedElev===dir?"bg-zinc-900 text-zinc-200":"text-zinc-500 hover:text-zinc-300"}`
                        : `min-w-0 truncate rounded-lg px-1 py-1 text-center text-[9px] font-bold border transition ${selectedElev===dir?"border-orange-500 bg-orange-500 text-black":used?"border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-orange-500/40":"border-zinc-800 bg-zinc-900 text-zinc-600 hover:border-orange-500/40"}`}>
                      {stroke
                        ? <><span className="font-mono uppercase tracking-[0.08em]">{dir}</span><span className={`font-mono ${stroke.lf>0?"text-yellow-300":"text-zinc-600"}`}>{stroke.lf>0?`${stroke.lf}'`:"\u2014"}</span></>
                        : <>{dir}{used&&selectedElev!==dir?" \u00b7":""}</>}
                    </button>
                    );
                  })}
                </div>
                )}

                {/* Boolean(), so the old Full Bid tiles kept below still read as written. */}
                {Boolean(usingHighlights) ? (<>
                {/* What the grip is about to land on, said plainly. */}
                <p className="text-[9px] text-zinc-500 uppercase tracking-wider">
                  {usingHighlights
                    ? (() => {
                        const stroke=highlights.find(h=>h.label===selectedElev);
                        return selectedFace
                          ? `${selectedFace} \u2014 all ${highlights.filter(h=>h.face===selectedFace&&h.lf>0).length} strokes, height only`
                          : stroke
                            ? `${strokeDisplayName(stroke)} \u2014 this stroke only, height only`
                            : "Swipe a face first";
                      })()
                    : `${selectedElev}${depthTab==="korban-bid" ? " - Coverage Areas" : " Elevation"}`}
                </p>

                {/*
                  * Area one, then the rest only when they are wanted.
                  *
                  * Every face carries three coverage areas, and most faces
                  * use one. Three full cards stacked down the panel made a
                  * simple elevation look like a form to fill in, and pushed
                  * the grip controls off the bottom of the screen. Two and
                  * three are a single line until something is in them or the
                  * estimator asks for them.
                  */}
                {(() => {
                  const areas = depthTab==="full-bid"
                    ? currentElevData.areas.slice(0,1)
                    : currentElevData.areas;
                  const extras = areas.slice(1);
                  const extrasInUse = extras.some(a=>areaMeasured(a) || selectedArea===a.areaIndex);
                  if (extras.length === 0 || extrasInUse || showExtraAreas) return areas;
                  return areas.slice(0,1);
                })().map((area,aIdx)=>{
                  const hasData=areaMeasured(area);
                  const isSelected=selectedArea===area.areaIndex;
                  return (
                    <div key={area.id} onClick={()=>setSelectedArea(area.areaIndex)}
                      className={`rounded-xl border p-3 cursor-pointer transition ${hasData?"border-orange-500/40 bg-orange-500/5":isSelected?"border-zinc-600 bg-zinc-900":"border-zinc-800 bg-black hover:border-zinc-700"}`}>
                      <div className="flex items-center justify-between mb-2">
                        <span className={`text-[10px] font-bold ${isSelected?"text-orange-300":"text-zinc-400"}`}>
                          {depthTab==="korban-bid" ? `Area ${area.areaIndex}` : usingHighlights ? (selectedFace || selectedElev) : `${selectedElev} Elevation`}
                          {usingHighlights&&(()=>{
                            const lf = selectedFace
                              ? highlights.filter(h=>h.face===selectedFace&&h.lf>0).reduce((sum,h)=>sum+h.lf,0)
                              : highlights.find(h=>h.label===selectedElev)?.lf ?? 0;
                            return lf > 0 ? <span className="ml-2 font-mono text-[10px] font-normal text-yellow-300">{Math.round(lf*10)/10}&apos; lineal</span> : null;
                          })()}
                        </span>
                        {hasData&&<button onClick={e=>{e.stopPropagation();updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev?{...ed,areas:ed.areas.map(a=>a.areaIndex===area.areaIndex?{...a,rect:null,lf:0,heightFt:0,frameTall:0,legs:0,bayCount:0}:a)}:ed));}} className="text-[9px] text-zinc-600 hover:text-red-400">Clear</button>}
                      </div>

                      {hasData?(
                        <div className="grid grid-cols-3 gap-1 mb-2">
                          <div className="text-center rounded-lg border border-zinc-800 bg-black p-1.5">
                            <p className="text-[7px] text-zinc-600 uppercase">LF</p>
                            <p className="font-mono text-[11px] text-orange-300 font-bold">{area.lf}</p>
                          </div>
                          <div className="text-center rounded-lg border border-zinc-800 bg-black p-1.5">
                            <p className="text-[7px] text-zinc-600 uppercase">Height</p>
                            <p className="font-mono text-[11px] text-orange-300 font-bold">{area.heightFt}&apos;</p>
                          </div>
                          <div className="text-center rounded-lg border border-zinc-800 bg-black p-1.5">
                            <p className="text-[7px] text-zinc-600 uppercase">Frames/leg</p>
                            <p className="font-mono text-[11px] text-orange-300 font-bold">{area.frameTall}</p>
                          </div>
                          <div className="text-center rounded-lg border border-zinc-800 bg-black p-1.5">
                            <p className="text-[7px] text-zinc-600 uppercase">Bays</p>
                            <p className="font-mono text-[11px] text-orange-300 font-bold">{area.bayCount}</p>
                          </div>
                          <div className="text-center rounded-lg border border-zinc-800 bg-black p-1.5 col-span-2">
                            <p className="text-[7px] text-zinc-600 uppercase">Legs</p>
                            <p className="font-mono text-[11px] text-orange-300 font-bold">{area.legs}</p>
                          </div>
                        </div>
                      ):(
                        <p className="text-[9px] text-zinc-600 mb-2">{isSelected?"Select Start then drag on drawing":"Click to select area"}</p>
                      )}

                      {/* Level range - optional, and only where levels exist.
                          Full Bid traces none, so a highlight has none. */}
                      {!usingHighlights&&(
                      <div onClick={e=>e.stopPropagation()} className="mb-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-2">
                        <label className="text-[8px] uppercase tracking-wider text-zinc-600 block mb-1">Level Range (optional)</label>
                        <div className="flex items-center gap-1">
                          <select value={area.fromLevelId ?? ""}
                            onChange={e=>{const v=e.target.value||null;updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev?{...ed,areas:ed.areas.map(a=>a.areaIndex===area.areaIndex?{...a,fromLevelId:v}:a)}:ed));}}
                            className="flex-1 min-w-0 rounded border border-zinc-800 bg-black px-1 py-1 text-[8px] font-mono text-orange-300 outline-none focus:border-orange-500/50">
                            <option value="">From...</option>
                            {floorLevels.map(l=><option key={l.id} value={l.id}>{l.levelName}</option>)}
                          </select>
                          <span className="text-[8px] text-zinc-600">&rarr;</span>
                          <select value={area.toLevelId ?? ""}
                            onChange={e=>{const v=e.target.value||null;updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev?{...ed,areas:ed.areas.map(a=>a.areaIndex===area.areaIndex?{...a,toLevelId:v}:a)}:ed));}}
                            className="flex-1 min-w-0 rounded border border-zinc-800 bg-black px-1 py-1 text-[8px] font-mono text-orange-300 outline-none focus:border-orange-500/50">
                            <option value="">To...</option>
                            {floorLevels.map(l=><option key={l.id} value={l.id}>{l.levelName}</option>)}
                          </select>
                        </div>
                        {(() => {
                          if (!area.fromLevelId) return null;
                          const base = deriveRunBaseFt(area, currentElevData.areas);
                          if (base === null) return (
                            <p className="mt-1 text-[8px] leading-tight text-yellow-500">A level below this isn&apos;t gripped - base height unknown.</p>
                          );
                          return (
                            <p className="mt-1 text-[8px] font-mono text-emerald-400">
                              Starts at {Math.floor(base)}&apos;-{Math.round((base % 1) * 12)}&quot; {base === 0 ? "(grade)" : "above grade"}
                            </p>
                          );
                        })()}
                      </div>
                      )}

                      {/* Start / Close / Store per area */}
                      <div className="flex gap-1" onClick={e=>e.stopPropagation()}>
                        <button onClick={()=>{setSelectedArea(area.areaIndex);setGripMode(true);}}
                          className={`flex-1 rounded-lg border px-1.5 py-1.5 text-[8px] font-bold transition ${isSelected&&gripMode?"border-orange-500 bg-orange-500/20 text-orange-300":"border-zinc-700 text-zinc-500 hover:border-orange-500/40"}`}>
                          Start
                        </button>
                        <button onClick={()=>setGripMode(false)} disabled={!gripMode||!isSelected}
                          className="flex-1 rounded-lg border border-zinc-700 px-1.5 py-1.5 text-[8px] font-bold text-zinc-500 hover:border-zinc-500 disabled:opacity-30">
                          Close
                        </button>
                        <button onClick={()=>updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev?{...ed,areas:ed.areas.map(a=>a.areaIndex===area.areaIndex?{...a,stored:true}:a)}:ed))}
                          disabled={!hasData}
                          className={`flex-1 rounded-lg border px-1.5 py-1.5 text-[8px] font-bold transition ${area.stored?"border-emerald-500/40 text-emerald-300":"border-zinc-700 text-zinc-500 hover:border-orange-500/40"} disabled:opacity-30`}>
                          {area.stored?"Stored":"Store"}
                        </button>
                      </div>

                      {/* The estimator's own words, at the foot of the tile. */}
                      {usingHighlights&&(()=>{
                        const stroke=highlights.find(h=>h.label===selectedElev);
                        if(!stroke) return null;
                        return (
                          <input value={stroke.note} placeholder="NOTE"
                            onClick={e=>e.stopPropagation()}
                            onChange={e=>setHighlights(prev=>prev.map(row=>row.id===stroke.id?{...row,note:e.target.value}:row))}
                            className="mt-2 w-full rounded border border-zinc-800 bg-black px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.06em] text-zinc-400 outline-none placeholder:text-zinc-700 focus:border-yellow-500/40"/>
                        );
                      })()}
                    </div>
                  );
                })}

                {/* The rest of the coverage areas, one line until asked for. */}
                {depthTab!=="full-bid"&&!showExtraAreas&&
                 currentElevData.areas.length>1&&
                 !currentElevData.areas.slice(1).some(a=>areaMeasured(a)||selectedArea===a.areaIndex)&&(
                  <button
                    onClick={()=>setShowExtraAreas(true)}
                    className="w-full rounded-lg border border-dashed border-zinc-800 py-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-zinc-600 transition hover:border-orange-500/40 hover:text-orange-300">
                    + {currentElevData.areas.length-1} more coverage area{currentElevData.areas.length-1===1?"":"s"} &mdash; for a face at two heights
                  </button>
                )}

                {/* Multiple areas per elevation are a Korban Bid capability.
                    Full Bid keeps it to one grip per elevation. */}
                {depthTab==="korban-bid" ? (
                <button onClick={()=>updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev?{
                  ...ed,
                  areas:[...ed.areas,newElevArea(ed.areas.length+1,selectedElev)],
                }:ed))}
                  className="w-full rounded-xl border border-dashed border-zinc-800 py-2 text-[10px] text-zinc-600 hover:border-zinc-600 hover:text-zinc-400 transition">
                  + Add Area
                </button>
                ) : (
                <p className="rounded-xl border border-dashed border-zinc-900 py-2 text-center text-[9.5px] text-zinc-700">
                  One grip per elevation at this depth. Korban Bid adds multiple areas.
                </p>
                )}

                </>) : (() => {
                  /*
                   * One face, one tile.
                   *
                   * This was three coverage areas stacked down the panel, each
                   * with its own level range, on every face - for a building
                   * where most faces are a single height. The face now asks
                   * for that height, typed or gripped, and nothing more. A
                   * face that steps switches to Mult. heights and gets its
                   * areas back, one at a time as they are asked for.
                   */
                  const faceKey = `${activeZone}:${selectedElev}`;
                  const areas = currentElevData.areas;
                  const first = areas[0];
                  const extrasMeasured = areas.slice(1).some(areaMeasured);
                  const multi = extrasMeasured || (multiHeights[faceKey] ?? false);
                  const complete = areas.some(areaMeasured);
                  const setArea = (areaIndex: number, patch: Partial<ElevGripArea>) => {
                    updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev
                      ? { ...ed, areas: ed.areas.map(a=>a.areaIndex===areaIndex ? { ...a, ...patch } : a) } : ed));
                    /* A height changed after storing is not stored yet. */
                    if (!("stored" in patch) || patch.stored === false) setElevStored(false);
                  };
                  const clearArea = (areaIndex: number) =>
                    setArea(areaIndex, { rect:null, lf:0, heightFt:0, frameTall:0, legs:0, bayCount:0, stored:false, manual:false });
                  const typeHeight = (areaIndex: number, key: string, text: string, lf: number) => {
                    setElevDrafts(prev=>({ ...prev, [key]: text }));
                    if (text.trim()==="") { clearArea(areaIndex); return; }
                    const ft = parseFeetInches(text);
                    if (!Number.isFinite(ft) || !(ft > 0)) return;
                    /* Same frame engine as a grip, so a typed height and a gripped one agree. */
                    const calc = calcGripArea(lf, ft, 1);
                    /* No length was gripped, so there are no bays or legs to claim - only the height. */
                    /* Kept to the inch as typed; a tenth of a foot would turn 32'-9" into 32'-10". */
                    setArea(areaIndex, { ...calc, heightFt: Math.round(ft * 12) / 12, ...(lf > 0 ? {} : { legs: 0, bayCount: 0 }), manual: true, stored: false });
                  };
                  const heightBox = (area: ElevGripArea) => {
                    const key = `${faceKey}:${area.areaIndex}`;
                    return (
                      <input
                        value={elevDrafts[key] ?? (area.heightFt>0 ? feetInches(area.heightFt) : "")}
                        onChange={e=>typeHeight(area.areaIndex, key, e.target.value, area.lf)}
                        onBlur={()=>setElevDrafts(prev=>{ const next={...prev}; delete next[key]; return next; })}
                        onClick={e=>e.stopPropagation()}
                        placeholder={"e.g. 32'-6\""}
                        aria-label={`${selectedElev} height`}
                        className="w-full rounded-lg border border-zinc-700 bg-black px-2 py-1.5 font-mono text-[11px] font-bold text-orange-300 outline-none placeholder:font-normal placeholder:text-zinc-700 focus:border-orange-500/60"/>
                    );
                  };
                  const gripButtons = (area: ElevGripArea) => {
                    const on = selectedArea===area.areaIndex;
                    return (
                      <div className="flex gap-1" onClick={e=>e.stopPropagation()}>
                        <button onClick={()=>{setSelectedArea(area.areaIndex);setGripMode(true);}}
                          title="Drag a box on the sheet, ground to top of wall"
                          className={`flex-1 rounded-lg border px-1.5 py-1.5 text-[9px] font-bold transition ${on&&gripMode?"border-orange-500 bg-orange-500/20 text-orange-300":"border-zinc-700 text-zinc-400 hover:border-orange-500/40"}`}>
                          Start
                        </button>
                        <button onClick={()=>setGripMode(false)} disabled={!gripMode||!on}
                          className="flex-1 rounded-lg border border-zinc-700 px-1.5 py-1.5 text-[9px] font-bold text-zinc-400 hover:border-zinc-500 disabled:opacity-30">
                          Close
                        </button>
                        <button onClick={()=>setArea(area.areaIndex,{stored:true})} disabled={!areaMeasured(area)}
                          className={`flex-1 rounded-lg border px-1.5 py-1.5 text-[9px] font-bold transition ${area.stored?"border-emerald-500/40 text-emerald-300":"border-zinc-700 text-zinc-400 hover:border-orange-500/40"} disabled:opacity-30`}>
                          {area.stored?"Stored":"Store"}
                        </button>
                      </div>
                    );
                  };
                  const lastUsed = areas.reduce((n,a,i)=>areaMeasured(a)?i+1:n, 1);
                  const shown = Math.min(areas.length, Math.max(lastUsed, areasShown[faceKey] ?? 1));
                  const others = ELEVATION_DIRS.filter(dir=>dir!==selectedElev);
                  return (
                    <div className={`rounded-xl border p-3 ${complete?"border-orange-500/40 bg-orange-500/5":"border-zinc-700 bg-zinc-900/60"}`}>
                      <p className="mb-2 text-[11px] font-bold text-white">{selectedElev} Elevation</p>

                      <div className="mb-2 grid grid-cols-2 gap-1">
                        <button
                          onClick={()=>{ if(!extrasMeasured){ setMultiHeights(prev=>({ ...prev, [faceKey]: false })); setSelectedArea(first.areaIndex); } }}
                          title={extrasMeasured ? "Clear the extra areas to go back to one height" : undefined}
                          className={`rounded-lg border px-2 py-1.5 text-[10px] font-bold transition ${!multi?"border-orange-500 bg-orange-500 text-black":"border-zinc-700 text-zinc-400 hover:border-orange-500/40"} ${extrasMeasured?"cursor-not-allowed opacity-40":""}`}>
                          One height
                        </button>
                        <button
                          onClick={()=>setMultiHeights(prev=>({ ...prev, [faceKey]: true }))}
                          className={`rounded-lg border px-2 py-1.5 text-[10px] font-bold transition ${multi?"border-orange-500 bg-orange-500 text-black":"border-zinc-700 text-zinc-400 hover:border-orange-500/40"}`}>
                          Mult. heights
                        </button>
                      </div>

                      {!multi ? (
                        <div className="space-y-2">
                          {heightBox(first)}
                          {areaMeasured(first)&&(
                            <p className="font-mono text-[9px] text-zinc-500">
                              {first.frameTall} frame{first.frameTall===1?"":"s"} per leg{first.lf>0?` \u00b7 ${feetInches(first.lf)} gripped`:""}
                            </p>
                          )}
                          {gripButtons(first)}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {areas.slice(0, shown).map(area=>{
                            const has = areaMeasured(area);
                            const on = selectedArea===area.areaIndex;
                            const ranged = Boolean(area.fromLevelId || area.toLevelId) || rangeOpen[area.id];
                            return (
                              <div key={area.id} onClick={()=>setSelectedArea(area.areaIndex)}
                                className={`cursor-pointer rounded-lg border p-2 transition ${on?"border-zinc-500 bg-black":"border-zinc-800 bg-black/60 hover:border-zinc-700"}`}>
                                <div className="mb-1.5 flex items-center justify-between">
                                  <span className={`text-[10px] font-bold ${on?"text-orange-300":"text-zinc-400"}`}>Area {area.areaIndex}</span>
                                  {has&&(
                                    <button onClick={e=>{e.stopPropagation();clearArea(area.areaIndex);}}
                                      className="text-[9px] text-zinc-600 hover:text-red-400" aria-label={`Clear area ${area.areaIndex}`}>clear</button>
                                  )}
                                </div>
                                <div className="mb-1.5">{heightBox(area)}</div>
                                {has&&(
                                  <p className="mb-1.5 font-mono text-[9px] text-zinc-500">
                                    {area.frameTall} frame{area.frameTall===1?"":"s"} per leg{area.lf>0?` \u00b7 ${feetInches(area.lf)} \u00b7 ${area.bayCount} bays \u00b7 ${area.legs} legs`:""}
                                  </p>
                                )}
                                {!ranged ? (
                                  <button onClick={e=>{e.stopPropagation();setRangeOpen(prev=>({ ...prev, [area.id]: true }));}}
                                    className="mb-1.5 block text-[9px] text-zinc-600 underline decoration-zinc-800 underline-offset-2 hover:text-zinc-300">
                                    add level range (optional)
                                  </button>
                                ) : (
                                  <div onClick={e=>e.stopPropagation()} className="mb-1.5">
                                    <div className="flex items-center gap-1">
                                      <select value={area.fromLevelId ?? ""} aria-label="From level"
                                        onChange={e=>setArea(area.areaIndex,{ fromLevelId: e.target.value||null })}
                                        className="min-w-0 flex-1 rounded border border-zinc-800 bg-black px-1 py-1 font-mono text-[8px] text-orange-300 outline-none focus:border-orange-500/50">
                                        <option value="">From...</option>
                                        {floorLevels.map(l=><option key={l.id} value={l.id}>{l.levelName}</option>)}
                                      </select>
                                      <span className="text-[8px] text-zinc-600">&rarr;</span>
                                      <select value={area.toLevelId ?? ""} aria-label="To level"
                                        onChange={e=>setArea(area.areaIndex,{ toLevelId: e.target.value||null })}
                                        className="min-w-0 flex-1 rounded border border-zinc-800 bg-black px-1 py-1 font-mono text-[8px] text-orange-300 outline-none focus:border-orange-500/50">
                                        <option value="">To...</option>
                                        {floorLevels.map(l=><option key={l.id} value={l.id}>{l.levelName}</option>)}
                                      </select>
                                    </div>
                                    {(() => {
                                      if (!area.fromLevelId) return null;
                                      const base = deriveRunBaseFt(area, areas);
                                      if (base === null) return (
                                        <p className="mt-1 text-[8px] leading-tight text-yellow-500">A level below this isn&apos;t measured - base height unknown.</p>
                                      );
                                      return (
                                        <p className="mt-1 font-mono text-[8px] text-emerald-400">
                                          Starts at {Math.floor(base)}&apos;-{Math.round((base % 1) * 12)}&quot; {base === 0 ? "(grade)" : "above grade"}
                                        </p>
                                      );
                                    })()}
                                  </div>
                                )}
                                {gripButtons(area)}
                              </div>
                            );
                          })}
                          <button
                            onClick={()=>{
                              const next = shown + 1;
                              if (next > areas.length) {
                                updateActiveFaces(prev=>prev.map(ed=>ed.direction===selectedElev
                                  ? { ...ed, areas: [...ed.areas, newElevArea(ed.areas.length+1, selectedElev)] } : ed));
                              }
                              setAreasShown(prev=>({ ...prev, [faceKey]: next }));
                              setSelectedArea(next);
                            }}
                            className="w-full rounded-lg border border-dashed border-zinc-700 py-1.5 text-[10px] text-zinc-500 transition hover:border-zinc-500 hover:text-zinc-300">
                            + Add area
                          </button>
                        </div>
                      )}

                      {/*
                        * Duplicate: once this face is measured, copy it to any of
                        * the other three. One faint line, the size of the note
                        * under the height. Click it and the other faces appear
                        * beside it, just as faint; click a face and it is copied
                        * then and there, and its name turns orange.
                        */}
                      {complete&&activeZone==="building"&&depthTab==="korban-bid"&&(
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[9px]">
                          <button onClick={()=>setDupOpen(v=>!v)} aria-expanded={dupOpen}
                            className={`transition hover:text-zinc-200 ${dupOpen?"text-zinc-300":"text-zinc-500"}`}>
                            Duplicate
                          </button>
                          {dupOpen&&others.map(dir=>{
                            const done = (dupDone[faceKey] ?? []).includes(dir);
                            return (
                              <button key={dir}
                                onClick={()=>{
                                  duplicateElevation(selectedElev, dir);
                                  setMultiHeights(prev=>({ ...prev, [`${activeZone}:${dir}`]: multi }));
                                  setAreasShown(prev=>({ ...prev, [`${activeZone}:${dir}`]: shown }));
                                  setDupDone(prev=>({ ...prev, [faceKey]: Array.from(new Set([...(prev[faceKey] ?? []), dir])) }));
                                }}
                                title={done ? `Copied to ${dir}` : `Copy this elevation to ${dir}`}
                                className={`transition ${done?"text-orange-400":"text-zinc-600 hover:text-zinc-300"}`}>
                                {dir}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Summary */}
                <div className="rounded-xl border border-zinc-800 bg-black p-3">
                  {/*
                    * The summary mirrors the tiles: highlights in Full Bid,
                    * compass faces otherwise. Listing North, East, South and
                    * West under a set of highlights described a building the
                    * estimator never measured.
                    */}
                  <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-2">
                    {usingHighlights ? "All Highlights to Set Scaffold" : "All Elevations to Set Scaffold"}
                  </p>
                  {(usingHighlights ? highlights.filter(h=>h.lf>0).map(h=>h.label) : ELEVATION_DIRS).map(dir=>{
                    const ed=activeFaces.find(e=>e.direction===dir);
                    const stroke=highlights.find(h=>h.label===dir);
                    const filled=ed?.areas.filter(areaMeasured)??[];
                    const totalLF=stroke ? stroke.lf : filled.reduce((s,a)=>s+a.lf,0);
                    const totalLegs=filled.reduce((s,a)=>s+a.legs,0);
                    const avgFT=filled.length?Math.round(filled.reduce((s,a)=>s+a.frameTall,0)/filled.length):0;
                    return (
                      <div key={dir} className={`py-1 border-b border-zinc-900 last:border-0 ${filled.length||(stroke?.lf??0)>0?"":"opacity-40"}`}>
                        <div className="flex justify-between text-[9px]">
                          <span className="text-zinc-500 font-bold">{dir}</span>
                          <span className={`font-mono ${totalLF>0?"text-orange-300":"text-zinc-700"}`}>{totalLF>0?`${totalLF.toFixed(0)}LF`:"-"}</span>
                        </div>
                        {filled.length>0&&<p className="text-[8px] text-zinc-600">{totalLegs>0?`${totalLegs} legs \u00b7 `:""}{avgFT} frames per leg</p>}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="p-4 border-t border-zinc-900">
                <button data-guide="store" onClick={()=>storeElevations()} className={`w-full rounded-xl px-4 py-2.5 text-xs font-bold transition ${elevStored?"bg-emerald-500 text-black":"bg-orange-500 text-black hover:bg-orange-400"} ${currentGuide==="store"&&!elevStored?"korban-guide-glow":""}`}>{elevStored?"All elevations stored":"Store all elevations"}</button>

                {/*
                  * Where the takeoff ends depends on the tier. Korban Bid can
                  * draw a section against the wall, which is what buys its
                  * accuracy - offered, not required, and said plainly either
                  * way so nobody wonders whether they skipped something.
                  */}
                {depthTab === "korban-bid" && (
                  <div className="mt-2">
                    <button
                      onClick={()=>{ if(!elevStored) storeElevations(); window.location.href="/set-scaffold-v2#section"; }}
                      className={`w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-1.5 text-zinc-300 transition hover:border-zinc-500 hover:text-white ${currentGuide==="section"?"korban-guide-glow":""}`}
                    >
                      <span className="block text-[11px] font-semibold leading-tight">Start section view</span>
                      <span className="block text-[8.5px] leading-tight text-zinc-500">(optional)</span>
                    </button>
                  </div>
                )}

                <button
                  onClick={()=>{
                    if(!elevStored) storeElevations();
                    /*
                     * Hand over at the tier actually worked in.
                     *
                     * Opening a deeper tab promotes the job, but dropping back
                     * to a shallower one never demoted it - so a job once taken
                     * to Korban Bid still arrived at Set Scaffold asking for
                     * sections, showing an old one from a different takeoff.
                     */
                    try{ setEstimateDepth(depthTab as EstimateDepth); }catch{}
                    window.location.href="/set-scaffold-v2";
                  }}
                  /* Not orange: orange stores work on this page. This one leaves it for the next phase. */
                  className="mt-2 w-full rounded-xl bg-zinc-100 px-4 py-2.5 text-xs font-bold text-black transition hover:bg-white"
                >
                  Complete takeoff &rarr;
                </button>
              </div>
            </div>
          )}

          {/* -- SECTION VIEW -- */}
          {/* A section is a cut through something. With nothing traced there
              is nothing to cut, so the tools stay away rather than offering to
              draw against geometry that does not exist. */}
          {activeTab==="section"&&!floorLevels.some(l=>l.tracePoints.length>=3)&&(
            <div className="flex h-full items-center justify-center p-6">
              <p className="max-w-[220px] text-center text-[11px] leading-5 text-zinc-600">
                Nothing traced yet. A section cuts through the building, so trace an outline on the
                Floor Plan tab first.
              </p>
            </div>
          )}
          {activeTab==="section"&&floorLevels.some(l=>l.tracePoints.length>=3)&&(
            <div className="flex flex-col h-full">
              <div className="p-4 flex-1 space-y-3 overflow-y-auto">
                <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-white">Section Views</p>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {sections.map(sec=>(
                    <button key={sec.id} onClick={()=>setActiveSection(sec.id)}
                      className={`rounded-lg px-2.5 py-1 text-[10px] font-bold border transition ${activeSection===sec.id?"border-orange-500 bg-orange-500 text-black":"border-zinc-800 text-zinc-400 hover:border-orange-500/40"}`}>
                      {sec.label}
                    </button>
                  ))}
                  {sections.length<4&&<button onClick={addSection} className="rounded-lg border border-dashed border-zinc-700 px-2 py-1 text-[10px] text-zinc-600 hover:border-zinc-500">+ Add</button>}
                </div>

                {activeSec&&(
                  <>
                    {/* Frame width */}
                    <div>
                      <label className="text-[9px] text-zinc-500 block mb-1.5">Frame Width</label>
                      <div className="flex gap-1">
                        {(["3'","3'-6\"","5'"] as ScaffoldWidth[]).map(w=>(
                          <button key={w} onClick={()=>setSections(prev=>prev.map(s=>s.id===activeSection?{...s,frameWidth:w,frameMakeup:getFrameParts(w).map((f,i)=>({...f,qty:s.frameMakeup[i]?.qty??0}))}:s))}
                            className={`flex-1 rounded-lg border px-1.5 py-1.5 text-[9px] font-bold transition ${activeSec.frameWidth===w?"border-orange-500 bg-orange-500 text-black":"border-zinc-800 text-zinc-400 hover:border-orange-500/40"}`}>
                            {w}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Wall offset + top of wall height */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[9px] text-zinc-500 block mb-1">Wall Offset</label>
                        <input value={activeSec.wallOffset} type="number" step="0.5" min="0"
                          onChange={e=>setSections(prev=>prev.map(s=>s.id===activeSection?{...s,wallOffset:parseFloat(e.target.value)||1}:s))}
                          className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs font-mono text-orange-300 outline-none focus:border-orange-500/50"/>
                      </div>
                      {/*
                        * Shown, not typed.
                        *
                        * The grip measured this wall already, and worker reach
                        * comes from Backend. A second field invited a number
                        * that disagreed with the grip, on the same job.
                        */}
                      <div>
                        <label className="text-[9px] text-zinc-500 block mb-1">Top of Wall Ht.</label>
                        <div className="w-full rounded-xl border border-zinc-800 bg-black px-2 py-1.5 text-xs font-mono text-zinc-300">
                          {activeSec.topOfWallDistance > 0
                            ? `${activeSec.topOfWallDistance.toFixed(1)}'`
                            : "from grip"}
                        </div>
                      </div>
                    </div>
                    <p className="text-[8px] leading-relaxed text-zinc-600">
                      Wall height comes from the elevation grip. The top working deck lands a
                      worker&apos;s reach below it &mdash; {backendSettings?.scaffold?.workerReachHeight ?? 6}&apos;,
                      set in Backend &gt; Scaffold Defaults, and used everywhere working height is figured.
                    </p>

                    {/* Wall outline status */}
                    {activeSec.wallOutline.length>0&&(
                      <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-2.5 flex items-center justify-between">
                        <span className="text-[9px] text-blue-300">{activeSec.wallComplete?"Wall complete":"Wall outline in progress..."}</span>
                        <button onClick={()=>setSections(prev=>prev.map(s=>s.id===activeSection?{...s,wallOutline:[],wallComplete:false,totalLF:0,totalLegs:0,totalFrames:0,totalPlanks:0}:s))}
                          className="text-[9px] text-zinc-600 hover:text-red-400">Clear</button>
                      </div>
                    )}

                    {/* Scaffold side toggle - appears once wall outline is complete */}
                    {activeSec.wallComplete&&(
                      <div>
                        <label className="text-[9px] text-zinc-500 block mb-1.5">Scaffold Side (relative to wall)</label>
                        <div className="flex gap-1">
                          <button onClick={()=>setSections(prev=>prev.map(s=>s.id===activeSection?{...s,scaffoldSide:"left"}:s))}
                            className={`flex-1 rounded-lg border px-2 py-1.5 text-[9px] font-bold transition ${activeSec.scaffoldSide==="left"?"border-orange-500 bg-orange-500 text-black":"border-zinc-800 text-zinc-400 hover:border-orange-500/40"}`}>
                            Scaffold Left
                          </button>
                          <button onClick={()=>setSections(prev=>prev.map(s=>s.id===activeSection?{...s,scaffoldSide:"right"}:s))}
                            className={`flex-1 rounded-lg border px-2 py-1.5 text-[9px] font-bold transition ${activeSec.scaffoldSide==="right"?"border-orange-500 bg-orange-500 text-black":"border-zinc-800 text-zinc-400 hover:border-orange-500/40"}`}>
                            Scaffold Right
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Quantities this section produced. Shown here so the
                        per-jump counts are visible without leaving the tab. */}
                    {activeSec.wallComplete&&activeSec.totalLF>0&&(
                      <div className="rounded-xl border border-zinc-800 bg-black p-2.5">
                        <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1.5">Section Quantities</p>
                        {activeSec.frameMakeup.filter(f=>f.qty>0).map(f=>(
                          <div key={f.partNo} className="flex items-center gap-2 py-0.5">
                            <span className="w-11 shrink-0 font-mono text-[8px] text-orange-400">{f.partNo}</span>
                            <span className="flex-1 truncate text-[9px] text-zinc-500">{f.description}</span>
                            <span className="font-mono text-[10px] font-bold text-orange-300">{f.qty.toLocaleString()}</span>
                          </div>
                        ))}
                        <p className="mt-1.5 border-t border-zinc-900 pt-1.5 font-mono text-[8px] text-zinc-600">
                          {activeSec.totalLF} LF &middot; {activeSec.totalLegs} legs &middot; {activeSec.totalLegs>0?Math.round(activeSec.totalFrames/activeSec.totalLegs):0} frames per leg
                        </p>
                      </div>
                    )}

                    {/* Start / Complete / Store */}
                    <div className="flex gap-1.5">
                      <button onClick={()=>setWallOutlineMode(true)}
                        className={`flex-1 rounded-lg border px-2 py-2 text-[9px] font-bold transition ${wallOutlineMode?"border-blue-500 bg-blue-500/15 text-blue-300":"border-zinc-700 text-zinc-500 hover:border-blue-500/40"}`}>
                        Start
                      </button>
                      <button onClick={()=>{setSections(prev=>prev.map(s=>s.id===activeSection?{...s,wallComplete:true}:s));setWallOutlineMode(false);autoPopulateSectionInventory(activeSection,activeSec.wallOutline,tabScales.section.locked?tabScales.section.pageUnitsPerFoot:null);}}
                        disabled={!activeSec.wallOutline||activeSec.wallOutline.length<2||activeSec.wallComplete}
                        className={`flex-1 rounded-lg border px-2 py-2 text-[9px] font-bold transition ${activeSec.wallComplete?"border-emerald-500/40 text-emerald-300":"border-zinc-700 text-zinc-500 hover:border-emerald-500/40"} disabled:opacity-30`}>
                        {activeSec.wallComplete?"Done":"Complete"}
                      </button>
                      <button onClick={storeSection}
                        className={`flex-1 rounded-lg border px-2 py-2 text-[9px] font-bold transition ${sectionStored?"border-emerald-500/40 bg-emerald-500/10 text-emerald-300":"border-zinc-700 text-zinc-500 hover:border-orange-500/40 hover:text-orange-300"}`}>
                        {sectionStored?"Stored":"Store"}
                      </button>
                    </div>
                  </>
                )}
              </div>
              <div className="p-4 border-t border-zinc-900">
                <button onClick={storeSection} className={`w-full rounded-xl px-4 py-2.5 text-xs font-bold transition ${sectionStored?"bg-emerald-500 text-black":"bg-orange-500 text-black hover:bg-orange-400"}`}>{sectionStored?"Stored":"Store Section"}</button>
              </div>
            </div>
          )}
        </aside>
      </div>
      )}
    </main>
  );
}
