import { layoutCurve, type CurveSide } from "@/lib/scaffoldSetOut";
import { normalizeScrubRecord, type ScopeScrubRecord } from "@/lib/scopeScrub";

export type ScaffoldInput = {
  scaffoldWidth: number;
  standardBayLength: number;
  frameHeight: number;
  plankCountPerBay: number;
  bracePattern: string;
  wallOffset: number;
  /** Once read as a per-job jack travel; the jack is a Backend rule now and nothing reads this. Kept so old records load. */
  screwJackMaxExtension?: number;
};

export type QuantityEngineInput = {
  linearFeet: number;
  wallHeight: number;
  standardBayLength: number;
  scaffoldWidth: number;
  frameHeight: number;
  plankCountPerBay: number;
  bracePattern: string;
  wallOffset: number;
  /**
   * Lift count per leg, in order along the run. When supplied, every
   * quantity is computed per bay from the real lift counts rather than
   * assuming a uniform run — which is what makes per-tick height edits
   * flow through to material counts. A bay spans two legs and is
   * governed by the SHORTER of them: you can't brace, deck, or rail to
   * a frame that isn't there.
   *
   * When omitted, the run is treated as uniform at the height derived
   * from wallHeight.
   */
  legLifts?: number[];
  /**
   * Material rules — normally supplied from backend settings so each
   * company can encode its own standard. Defaults match common practice
   * and are documented on MATERIAL_RULE_DEFAULTS below.
   */
  crossBracesPerBayPerLift?: number;
  guardrailTopPerBay?: number;
  guardrailIntermediatePerBay?: number;
  couplingPinsPerFrame?: number;
  /**
   * Standard worker reach height from the top deck (default 6'). The top
   * scaffold deck doesn't need to reach the full wall height — frame
   * stack height is calculated from (wallHeight - workerReachHeight).
   * Optional for backward compatibility with older saved data; defaults
   * to 6' when not provided.
   */
  workerReachHeight?: number;
  /**
   * Screw jack max travel in inches, used for final fine adjustment when
   * stacking frames. 12" of exposed thread is the limit; Backend holds the
   * number and DEFAULT_SCREW_JACK_MAX_IN stands in when it is not passed.
   */
  screwJackMaxExtensionIn?: number;
};

export type QuantityEngineOutput = {
  bayCount: number;
  legCount: number;
  jumps: number;
  frameTall: number;
  frameCount: number;
  plankCount: number;
  crossBraceCount: number;
  guardrailCount: number;
  basePlateCount: number;
  screwJackCount: number;
  /** Frame-to-frame joints. Top frame carries none — guardrail posts take those sockets. */
  couplingPinCount: number;
  /** Realistic physical frame stack (6'-4"/5'/3' pieces) for the optimal option — see computeFrameMakeup. */
  frameMakeup: FrameMakeupPiece[];
  /** Screw jack extension used for final fine adjustment, in inches, within the Backend limit. */
  screwJackExtensionIn: number;
};

/**
 * How a leg's stack is figured, when nothing better is known.
 *
 * The stack is the wall height less how far down the deck sits (the worker's
 * reach), filled with frames, with the screw jack making up the last inches.
 * Both numbers belong to Backend - these are only what stands in when a
 * caller has no settings in hand, and they match Backend's own defaults. Every
 * figure used to carry its own 18" of jack, so the Quick Bid and Set Scaffold
 * could put a different frame on top of the same wall.
 */
export const DEFAULT_WORKER_REACH_FT = 6;
export const DEFAULT_SCREW_JACK_MAX_IN = 12;

export type FrameMakeupPiece = { size: number; label: string; qty: number };

export type FrameMakeupResult = {
  pieces: FrameMakeupPiece[];
  /** Screw jack extension used for final fine adjustment, in inches, within the Backend limit. */
  screwJackExtensionIn: number;
  /** Total number of frame pieces stacked — this is what "frames tall" / level count means downstream. */
  frameTall: number;
};

export type StoredPoint = { x: number; y: number };

export type StoredFullOverlayRow = {
  id: number;
  isKeyFloor: boolean;
  overlayType: string;
  level: string;
  points: StoredPoint[];
  closed: boolean;
  linealFeet: number;
  color: string;
  pageNumber: number;
  /**
   * Traced from a roof plan rather than a floor plan.
   *
   * A roof plan's perimeter is the line ABOVE - it carries the overhang, not
   * the wall at grade. Useful, because the roof plan is often the cleanest
   * outline in the set, and dangerous for the same reason: read as a wall
   * line it puts the scaffold out past the building by whatever the eave
   * projects.
   *
   * So an outline taken from one draws dashed, everywhere it is drawn. That
   * is what a drafter would put on paper for a line above, and it means
   * nobody has to remember which sheet it came off.
   */
  fromRoofPlan?: boolean;
  /**
   * Per-level reference/anchor point picked on the plan — a fixed
   * feature (column, corner, grid intersection) that appears on every
   * level's sheet. All levels' outlines are shifted so their reference
   * points coincide, which is what allows floors traced from different
   * pages to stack correctly into one building. Null until picked.
   */
  refPoint: StoredPoint | null;
  /**
   * This level's outline after reference-point alignment — i.e. in the
   * shared building coordinate system rather than raw page pixels.
   * Downstream consumers (overlap detection, Set Scaffold, 3D) should
   * use these, not `points`, whenever comparing levels to each other.
   * Falls back to a copy of `points` when no reference point is set.
   */
  alignedPoints: StoredPoint[];
  /**
   * Set on a row that is one more outline of another row's level - the far
   * side of a breezeway, say. Holds that row's id. The level's own row has
   * null, carries the level's largest outline and its whole footage.
   */
  portionOf?: number | null;
  /**
   * Match lines. A floor cut across sheets is saved joined: this row's points
   * are the building as it stands. `openOutline` says the last point does not
   * run back to the first - a match line with nothing on its other side was
   * taken out there, and carries no scaffold. `insideOutline` says the
   * scaffold stands inside this run's own closure, as round a courtyard the
   * join enclosed. `sectors` are the pieces as they were traced, sheet by
   * sheet, kept so the takeoff can open them again.
   */
  openOutline?: boolean;
  insideOutline?: boolean;
  sectors?: { points: StoredPoint[]; page: number; matches: Record<number, string> }[];
  sectorRef?: { point: StoredPoint; page: number } | null;
};

export type StoredElevationReference = {
  elevation: string;
  points: StoredPoint[];
  closed: boolean;
  linealFeet: number;
  manualLinealFeetInput: string;
  source: string;
};

export type StoredElevationHeight = {
  elevation: string;
  overallHeightInput: string;
  belowGradeEnabled: boolean;
  belowGradeInput: string;
  multipleHeights: boolean;
  areas: unknown[];
};

/**
 * A courtyard — an interior void with its own set of faces, gripped the
 * same way building elevations are but stored separately so its
 * quantities can be included in or excluded from project totals on
 * demand. Faces reuse the N/E/S/W naming, but a courtyard may only use
 * some of them (three walls and an open side is common), so which faces
 * exist is up to the estimator rather than fixed at four.
 */
/**
 * One swipe of the highlighter across a floor plan.
 *
 * Full Bid's answer to tracing an outline point by point. The estimator runs a
 * stroke along a face the way a project manager marks up a set of plans - and
 * like a highlighter, it owns everything inside its length: setbacks, pop-outs,
 * every in and out. It is not a description of the wall, it is a claim on the
 * run.
 *
 * Height comes from the elevation grip for that stroke, not from the plan.
 */
export type StoredHighlight = {
  id: string;
  label: string;
  /** Where the stroke started and ended, in the floor sheet's page units. */
  a: StoredPoint;
  b: StoredPoint;
  /** Its length, measured at the floor plan's scale. */
  lf: number;
  /** Set on the Elevations tab - typed, or gripped top to bottom. */
  heightFt: number;
  /** The estimator's own words - "back alley", "over the canopy". */
  note: string;
  /**
   * Which way this stroke faces: "North", "East", "South", "West".
   *
   * Worked out from the stroke's own bearing against project north, not
   * assigned by hand. Blank until the stroke has been swiped, since a stroke
   * with no length has no direction.
   */
  face?: string;
  /**
   * Which level of the building this stroke covers.
   *
   * A podium at twenty feet and a tower at ninety are two runs, not one
   * building at an average height - so they are two strokes, told apart by
   * their level and drawn in that level's colour. One level is the ordinary
   * case and needs no thought; the second only appears when somebody adds it.
   */
  level?: number;
  /**
   * Set when the estimator corrects the face by hand.
   *
   * The outward side is inferred from where the rest of the strokes sit, which
   * is right on an ordinary building and can be wrong on a courtyard or a
   * re-entrant corner. One click flips it, and this says so - so a later
   * re-derivation does not quietly undo him.
   */
  faceLocked?: boolean;
  /** The sheet it was swiped on. */
  page?: number;
  /**
   * Set when this stroke is a match line, not a wall.
   *
   * A plan cut across sheets is swiped on each, and the cut itself is swiped
   * and marked with a letter. It carries no scaffold - its length is held at
   * zero, which is what everything that counts strokes already skips - and
   * the stroke with the same letter on the other sheet says how the two
   * sheets sit together.
   */
  matchLetter?: string;
};

export type StoredCourtyardFace = {
  face: string;
  totalLF: number;
  totalLegs: number;
  avgFrameTall: number;
  areas: unknown[];
};

export type StoredCourtyard = {
  id: string;
  name: string;
  faces: StoredCourtyardFace[];
};

/**
 * Elevation Breakdown — optional, manual, purely supplementary data.
 * Entered directly by the estimator in Takeoff Workspace's "Elevation
 * Breakdown (Optional)" section. This NEVER feeds linearFeet, ticks, or
 * the quantity engine — it exists only to support the "Complete Exterior
 * Cost" vs. "Partial Exterior Cost" breakdown shown in Estimate Review.
 * Deliberately isolated from the main takeoff machine.
 */
export type StoredElevationBreakdownRow = {
  elevation: string;
  approxLinearFeet: number;
};

/**
 * A single hand-placed frame or bracket added on top of the auto-drawn
 * Section View, for cases where Korban didn't (or couldn't) correctly
 * assess/apply scaffold against the traced wall outline. Adding one of
 * these updates the live material counts automatically.
 */
/**
 * One thing on a section drawing.
 *
 * Korban lays a section out from the traced wall and the material the plan
 * already established, then every piece becomes an object in its own right -
 * grabbable, movable, deletable. A project manager looking at a section will
 * always want to nudge something, and a drawing you cannot correct is a
 * drawing nobody trusts.
 *
 * Positions are in section-view units, the same space the traced profile is
 * in, so a piece stays where it was put at any zoom.
 */
export type SectionDraftingItem = {
  id: string;
  kind: "frame" | "bracket" | "plank" | "guardrail" | "tube" | "jack" | "dimension" | "note";
  /** Part number for material. For a dimension, how it was drawn. */
  variant: string;
  /** 0-indexed level this piece sits at (0 = ground level). */
  level: number;
  /** Where it sits. Absent on older records, which were level-indexed only. */
  x?: number;
  y?: number;
  /** Dimensions and notes carry a second point. */
  x2?: number;
  y2?: number;
  /** What a dimension reads, or what a note says. */
  label?: string;
  /**
   * Who put it there. Korban's own pieces are replaced when the section is
   * laid out again; anything the estimator added survives that.
   */
  source?: "korban" | "user";
};

/**
 * One section through the building.
 *
 * An architect cuts a section wherever it is worth cutting, and a job can have
 * several - a typical bay, an awkward return, a spot where the wall does
 * something the rest of it does not. Each carries its own traced profile, its
 * own scale, and its own drawing, because none of those are shared.
 */
export type SectionViewRecord = {
  id: string;
  /** A-A, B-B, and so on, as the plan set labels them. */
  label: string;
  /** The traced outer profile, in that sheet's page units. */
  wallOutline: StoredPoint[];
  /**
   * Page units per foot on this sheet. Its own, not the plan's - sections are
   * drawn larger than the plan they were cut from, and measuring one against
   * the other produces a building several times the real size.
   */
  pageUnitsPerFoot: number | null;
  scaleLabel: string;
  /** Which side of the profile the scaffold stands on. */
  scaffoldSide: "left" | "right";
  wallOffset: number;
  /** The wall's own height. The top deck lands a worker's reach below it. */
  topOfWallDistance: number;
  frameWidth: string;
  /** Everything on the drawing - Korban's pieces and the estimator's. */
  draftingAdditions: SectionDraftingItem[];
};

export type TakeoffOverlayGeometry = {
  elevationName: string;
  levelName: string;
  tracedPerimeter: StoredPoint[];
  overlayPoints: StoredPoint[];
  wallSegments: StoredPoint[][];
  referencePoints: StoredPoint[];
  elevationPoints: StoredPoint[];
  fullOverlayRows: StoredFullOverlayRow[];
  elevationRefs: StoredElevationReference[];
  elevationHeights: StoredElevationHeight[];
  scale: unknown;
  /**
   * Project north, in degrees clockwise from the top of the sheet.
   *
   * The plan's own north arrow, not true north - a set is drawn to project
   * north and the elevations are named from it, so that is the only north
   * Korban should ever know about.
   *
   * Sits here beside the scale because it is a fact about the drawing rather
   * than a measurement: every round reads the same sheet, so every round reads
   * the same north, and switching rounds must not disturb it.
   */
  projectNorthDeg?: number;
};

/**
 * Everything one bid tier measured.
 *
 * The three tiers are three ways of measuring the same building, and they do
 * not mix: a Korban Bid's traced outline has no business appearing under a
 * Full Bid's highlighter strokes, and a stale section belongs to the takeoff it
 * came from. Kept apart, a tier can only ever draw and count its own work.
 *
 * What stays shared is what is not a measurement - the plan sheets, the locked
 * scales, the scaffold configuration and the job header. Re-uploading a plan
 * set to try another tier would be a punishment, not a feature.
 */
export type TierSnapshot = {
  linearFeet: number;
  wallHeight: number;
  overlayGeometry: TakeoffOverlayGeometry | null;
  quantityEngine: QuantityEngineOutput;
  sectionView: ProjectElevation["sectionView"];
  sectionViews: SectionViewRecord[];
  elevationBreakdown: StoredElevationBreakdownRow[];
  partLedger: LedgerEntry[];
  courtyards: StoredCourtyard[];
  highlights: StoredHighlight[];
  includeCourtyards: boolean;
  /** Walls this tier set interior - see ProjectElevation.interiorWalls. */
  interiorWalls: number[];
  /** The Quick Bid form as typed - this tier's takeoff, in its own words. */
  quickBid?: Record<string, unknown> | null;
  /** Hours added for obstructions on the site this round was measured on. */
  obstruction?: ObstructionLabor | null;
  /** Can the truck get to this elevation? False means the material is hand-carried in and out. */
  truckAccess?: boolean;
  turnaroundBays?: boolean;
  ladderHatchMode?: "per100" | "perElevation";
  curveBayFt?: number;
  curveSides?: "outside" | "inside" | "both";
  tunnelBayKeys?: string[];
};

/** What each tier offers, in one place rather than scattered through the pages. */
export const TIER_CAPABILITIES: Record<EstimateDepth, {
  overlayFrom: "none" | "highlights" | "traced";
  materialList: boolean;
  model3d: boolean;
  sectionView: boolean;
}> = {
  /*
   * Quick Bid draws too.
   *
   * "none" meant Set Scaffold never even looked for an outline at this tier,
   * so a job typed side by side arrived at the layout with nothing to lay out
   * - counts on the left, blank canvas on the right. Four lengths describe a
   * rectangle, and the form now writes that rectangle as a real outline, so
   * the tier reads it the same way a traced one is read.
   *
   * 3D and the section view stay off. Those need a building measured off a
   * drawing, not four numbers, and Korban Bid is where they belong.
   */
  "quick-bid":  { overlayFrom: "traced",     materialList: false, model3d: false, sectionView: false },
  "full-bid":   { overlayFrom: "highlights", materialList: true,  model3d: false, sectionView: false },
  "korban-bid": { overlayFrom: "traced",     materialList: true,  model3d: true,  sectionView: true  },
};

export type ProjectElevation = {
  elevationId: string;
  elevationName: string;
  levelName?: string;
  linearFeet: number;
  wallHeight: number;
  phase: string;
  mobilization: string;
  overlayGeometry: TakeoffOverlayGeometry | null;
  scale: unknown;
  scaffoldInput: ScaffoldInput;
  quantityEngine: QuantityEngineOutput;
  sectionView: {
    frameMakeup: string;
    selectedRun: string;
    wallOffset: number;
    sectionType: string;
    /**
     * Traced wall outline points from the Takeoff Workspace's Section
     * View tab, in raw page/image coordinates (same space as
     * overlayGeometry points). Converted to feet at render time using
     * scale.pageUnitsPerFoot. Empty until the estimator traces a wall.
     */
    wallOutline: StoredPoint[];
    /**
     * Which side of the traced wall outline the scaffold sits on.
     * Chosen via the toggle that appears once a wall outline exists.
     */
    scaffoldSide: "left" | "right";
    /**
     * Page units per foot on the section sheet.
     *
     * Its own, not the floor plan's. An architect cuts a section at whatever
     * scale suits it, usually larger than the plan it was cut from, so a
     * profile traced against the plan's scale measures a building several
     * times the size of the real one.
     */
    pageUnitsPerFoot: number | null;
    /** What was typed when the scale was set, for the drawing to print. */
    scaleLabel: string;
    /**
     * Hand-placed frames/brackets added on top of the auto-drawn
     * section (see SectionDraftingItem). Feeds material counts.
     */
    draftingAdditions: SectionDraftingItem[];
  };
  /**
   * Every section cut on this elevation.
   *
   * sectionView above is the one being worked on, kept as it was so nothing
   * that reads it has to change. This is the set.
   */
  sectionViews: SectionViewRecord[];
  /**
   * Optional manual elevation breakdown (see StoredElevationBreakdownRow).
   * Defaults to an empty array — purely additive, never required.
   */
  elevationBreakdown: StoredElevationBreakdownRow[];
  /** Parts this elevation takes, by number. Written by whoever knows them. */
  partLedger: LedgerEntry[];
  /**
   * Courtyards captured for this elevation — see StoredCourtyard. Kept
   * separate from the building's own elevations so their quantities can
   * be toggled in or out of project totals.
   */
  courtyards: StoredCourtyard[];
  /** Full Bid's highlighter strokes. Empty on a traced job. */
  highlights: StoredHighlight[];
  /**
   * Walls where the scaffold sits interior - legs inside the wall line.
   *
   * Every wall is exterior unless it is named here. Scaffold goes outside a
   * building until it does not: a light well, a stair core, a wall worked from
   * within. This used to be one switch for the whole job, which is no use when
   * a job has both, so each wall says it for itself by its index on the
   * traced outline.
   */
  interiorWalls: number[];
  /** Whether courtyard quantities roll into project totals. */
  includeCourtyards: boolean;
  /**
   * The trades that will work off this scaffold.
   *
   * A property of the job rather than of how it was measured, so it sits on
   * the elevation and survives a tier switch: the mason is still the mason
   * whether the job was typed, highlighted or traced. Several at once is
   * normal - the scaffold gets built to the most demanding of them.
   */
  finishes?: string[];
  /**
   * The freestanding plan, when this scaffold stands on its own.
   *
   * Null on a tied job, which is most of them. Set Scaffold reads the parts
   * off this and writes them to the ledger under their own source, so they
   * reach the material list and the load list as their own lines.
   */
  freestanding?: FreestandingPlan | null;
  /** Canopy frames under a pedestrian tunnel. Null when there is none. */
  tunnel?: TunnelPlan | null;
  /** Hours added for working around obstructions. Null when the site is clear. */
  obstruction?: ObstructionLabor | null;
  /**
   * Can the truck get to this elevation? When it can't, the crew hand-carries
   * the material in and back out - see STOCKING. True unless the estimator
   * says otherwise.
   */
  truckAccess: boolean;
  /**
   * Turnaround bays on every corner - the corner leg's mirror one frame
   * width into the run, so the deck turns on a braced bay. Job wide.
   */
  turnaroundBays: boolean;
  /**
   * Ladder hatch bays: one per 100' of run, or one per elevation when the
   * project won't allow 100'. Every lift, alternating ends.
   */
  ladderHatchMode: "per100" | "perElevation";
  /** Bay length on a curve or a tank shell, feet. 5 unless the estimator says. */
  curveBayFt: number;
  /** Which faces of a tank get a ring. */
  curveSides: "outside" | "inside" | "both";
  /**
   * Bays picked on the plan as running under a pedestrian tunnel, keyed
   * "segIndex-bayIndex". The canopy frames, the stack above them and the
   * ledger come from these; tunnel above is what they add up to.
   */
  tunnelBayKeys: string[];
  /**
   * The Quick Bid form exactly as it was typed.
   *
   * The form kept its answers in component state and wrote out only what it
   * worked out from them, so reopening the page - or reloading it, or coming
   * back from Set Scaffold - showed a blank form on a job that had been fully
   * bid. The numbers were saved; the questions were not, and nobody could see
   * what had been answered.
   *
   * Kept as an opaque bag on purpose. These are one screen's inputs, and
   * restating their shape here would mean two definitions of one form drifting
   * apart. The form validates it on the way back in, where the shape lives.
   */
  quickBid?: Record<string, unknown> | null;
  /*
   * The tiers, declared where they live.
   *
   * These two were declared on TierSnapshot and set on the elevation, which
   * ran correctly only because switchElevationTier writes them explicitly -
   * three type errors waiting for the day type checking goes back on, and a
   * misleading pair for anyone reading either type.
   *
   * A snapshot is what one tier measured. The elevation is what is on screen,
   * so it is the elevation that knows which tier that is and holds the others.
   */
  /** What the other tiers measured, so switching back finds the work. */
  tierSnapshots: Partial<Record<EstimateDepth, TierSnapshot>>;
  /** Which tier the fields above belong to. */
  activeTier: EstimateDepth;
};

export type ProjectLevel = {
  levelId: string;
  levelName: string;
  elevations: ProjectElevation[];
};

/**
 * How deep an estimate goes. These are stages of one process, not
 * separate modes — each builds on the one below, and moving up never
 * discards work already entered.
 *
 * - quick-bid:     elevations only. Budgetary/preliminary pricing.
 * - straight-cost: adds floor plans, so plan geometry and layout exist.
 * - complex:       everything — 3D, section views, recommendations.
 */
export type EstimateDepth = "quick-bid" | "full-bid" | "korban-bid";

export const DEPTH_ORDER: EstimateDepth[] = ["quick-bid", "full-bid", "korban-bid"];

/** True when the project's depth includes the required tier or higher. */
export function depthAtLeast(current: EstimateDepth, required: EstimateDepth): boolean {
  return DEPTH_ORDER.indexOf(current) >= DEPTH_ORDER.indexOf(required);
}

export type ProjectRecord = {
  projectId: string;
  projectName: string;
  projectAddress: string;
  customer: string;
  estimator: string;
  /**
   * The estimator's own bid number. Every company numbers bids differently,
   * so this is entered, never generated - KORBAN has no business deciding
   * what a contractor calls their own proposal.
   */
  proposalNumber: string;
  /** GC on the job. Often the same as customer, sometimes not. */
  generalContractor: string;
  /** Who the proposal is addressed to. Printed on page one. */
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  /**
   * Who is on site once the job is won.
   *
   * A bid is addressed to whoever asked for it; a load is delivered to whoever
   * is standing at the gate. They are rarely the same person, so the load list
   * shows this one instead of the bid contact.
   */
  onSiteContactName: string;
  onSiteContactPhone: string;
  /** When the bid is due. Printed in the proposal's project block as "Bid due". */
  bidDueDate: string;
  /**
   * The day the proposal went out, as yyyy-mm-dd. Stamped the first time it
   * is printed, shared or sent, and editable after; empty until then, which
   * is what makes a proposal a draft. Printed under the proposal number.
   */
  proposalIssuedDate: string;
  /** Union or non-union for this job. Defaults from Backend, overridable here. */
  unionStatus: string;
  /**
   * Where the bid stands with the customer. Set by the estimator - this is
   * outcome, not progress. Progress (has takeoff work happened) derives from
   * the elevation itself and is never stored, so it can't fall out of step.
   */
  bidStatus: BidStatus;
  /**
   * Which bid round this job is bidding. Part of the job from the day it is
   * set up - Budget, Bid Round 1, GMP, or whatever the GC calls it - and
   * printed beside the proposal number. Empty until the estimator picks one.
   */
  bidRound: string;
  /**
   * The rounds this job has already been through. When a new round is
   * released and the estimator revises, the round that went out is frozen
   * here with its number and its figures, and the job carries on under the
   * new one. Oldest first.
   */
  bidRoundHistory: BidRoundRecord[];
  /**
   * The proposal number as the estimator entered it, without the revision
   * letter. Revising adds a letter in order - 2041, 2041A, 2041B - and this
   * is what the letter is added to.
   */
  proposalNumberBase: string;
  /**
   * The figures the estimate currently stands at, kept here by Estimate
   * Review so a revision can freeze them without the estimate page open.
   */
  currentFigures: BidRoundFigures | null;
  /**
   * Scope Scrubs run against this job - a Scope of Work, a Subcontract, or
   * both - with every hit, mark and answer. Newest first. The PDFs are not
   * kept; the hits are.
   */
  scopeScrubs: ScopeScrubRecord[];
  updatedAt: string;
  schemaVersion: number;
  /**
   * Estimate depth - see EstimateDepth.
   *
   * Optional, because "no tier chosen" is a real state and there was no way
   * to say it. A reset clears everything the tier was decided from, so the
   * tier itself has to go too - otherwise the job still claims to be a Full
   * Bid with nothing measured behind it. Absent reads as korban-bid through
   * getEstimateDepth(), so every consumer keeps a usable tier; only the
   * question "did anyone actually choose?" can now be answered honestly.
   */
  estimateDepth?: EstimateDepth;
  takeoff: {
    levels: ProjectLevel[];
  };
};

export const BID_STATUSES = [
  "Draft",
  "Internal Review",
  "Ready To Send",
  "Submitted",
  "Won",
  "Lost",
  "Still Chasing",
  "No Response",
] as const;
export type BidStatus = (typeof BID_STATUSES)[number];

/**
 * The rounds a GC puts a job through. Picked at setup; anything else is typed
 * in as its own title. No "Rebid" - a new round is a rebid by definition.
 */
export const BID_ROUND_OPTIONS = [
  "Budget",
  "Preliminary",
  "Bid Round 1",
  "Bid Round 2",
  "Bid Round 3",
  "Best & Final",
  "GMP",
  "VE Round",
] as const;

/**
 * Stocking - hand-carrying material where the truck can't get to.
 *
 * Two men for a day per 40 frames or part of 40, on the way in; the same
 * again on the way out at dismantle. 16 hours per 40 frames, each way.
 */
export const STOCKING = { men: 2, hoursPerMan: 8, framesPerCrew: 40 } as const;

/** Hours to stock an elevation one way - in, or out - for this many frames. */
export function stockingHours(frames: number): number {
  if (frames <= 0) return 0;
  return Math.ceil(frames / STOCKING.framesPerCrew) * STOCKING.men * STOCKING.hoursPerMan;
}

/** What a round stood at when it went out - enough to compare rounds, not to rebuild one. */
export type BidRoundFigures = {
  finalBid: number;
  baseBid: number;
  linearFeet: number;
  pricePerLf: number;
  laborHours: number;
  laborRevenue: number;
  rentalsRevenue: number;
  alternates: string[];
  bidLevel: string;
};

export type BidRoundRecord = {
  /** The round's title - from the list or the estimator's own. */
  title: string;
  /** The number it went out under, letter and all. */
  proposalNumber: string;
  /** yyyy-mm-dd it was issued, or empty if it never went out. */
  issuedDate: string;
  /** When it was frozen, ISO. */
  closedAt: string;
  figures: BidRoundFigures | null;
};

/** A, B, ... Z, AA, AB ... for the nth revision (1-based). */
export function revisionLetter(n: number): string {
  if (n <= 0) return "";
  let s = "";
  let k = n;
  while (k > 0) {
    const r = (k - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    k = Math.floor((k - 1) / 26);
  }
  return s;
}

/**
 * Freeze the round that went out and move the job to the next one.
 *
 * The current round, number and figures go into the history; the number
 * gets its next letter; the new round is a draft again until it is issued.
 * The takeoff and the estimate are untouched - this is bookkeeping, not a
 * copy of the job.
 */
export function reviseBidRound(project: ProjectRecord, newRound: string): ProjectRecord {
  const history = [
    ...project.bidRoundHistory,
    {
      title: project.bidRound || "Original",
      proposalNumber: project.proposalNumber,
      issuedDate: project.proposalIssuedDate,
      closedAt: nowIso(),
      figures: project.currentFigures,
    },
  ];
  const base = project.proposalNumberBase || project.proposalNumber;
  const letter = revisionLetter(history.length);
  return {
    ...project,
    bidRound: newRound,
    bidRoundHistory: history,
    proposalNumberBase: base,
    proposalNumber: base ? `${base}${letter}` : "",
    proposalIssuedDate: "",
    bidStatus: "Draft",
  };
}

/** Submitted or later means the bid has left the building. */
export const SUBMITTED_STATUSES: BidStatus[] = [
  "Submitted", "Won", "Lost", "Still Chasing", "No Response",
];

export type ProjectProgress = "Not started" | "In process" | "Complete";

/**
 * How far a bid has actually come. Derived, never stored - a project is in
 * process the moment real takeoff work exists, and complete once the bid has
 * been submitted. Nothing to keep in sync.
 */
export function getProjectProgress(
  project: ProjectRecord,
  elevation: ProjectElevation | null,
): ProjectProgress {
  if (SUBMITTED_STATUSES.includes(project.bidStatus)) return "Complete";
  const hasScale = Boolean(elevation?.scale);
  const hasGeometry = (elevation?.overlayGeometry?.fullOverlayRows ?? []).some(
    (row) => row.points.length >= 3
  );
  const hasCoverage = (elevation?.linearFeet ?? 0) > 0;
  return hasScale || hasGeometry || hasCoverage ? "In process" : "Not started";
}

/**
 * What this elevation actually takes, by part number.
 *
 * The quantity engine counts categories - frames, planks, braces. A yard
 * pulls part numbers. Everything downstream used to bridge that gap by
 * guessing: the load list inferred a frame size from scaffold width, which
 * is right until a job mixes widths and then quietly wrong.
 *
 * The ledger closes it. Set Scaffold knows the width, the plank length, the
 * brace span and the bracket, so Set Scaffold writes the parts down. Load
 * lists, inventory and pricing read them. Nothing infers a part number from
 * another page's data again.
 *
 * Entries are grouped by source so a writer can replace its own without
 * touching anyone else's - the same discipline Estimate Review and Margin
 * Review use on the shared estimate record.
 */
export type LedgerEntry = {
  partNo: string;
  /** What produced this line. "scaffold", "section", "alternate:stair-tower". */
  source: string;
  qty: number;
  /** Optional note for anything a part number alone doesn't explain. */
  note?: string;
};

/**
 * A freestanding run, and what it costs in steel.
 *
 * A scaffold with nothing to tie to has to hold itself up, and the rule is
 * unforgiving: the base must be a third of the height. Below ten feet of base
 * that is extra runs shoulder to shoulder; above it the runs stand apart and
 * tubes tie them together. Either way it is a second structure standing behind
 * the first, and it was being worked out, displayed, and then forgotten - the
 * Quick Bid panel listed every piece of it and not one reached the yard.
 *
 * The parts are resolved where the plan is worked out rather than re-derived
 * downstream. An adjacent base can be several different frame widths at once,
 * and two places deriving part numbers from the same geometry is how a load
 * list and a panel come to disagree.
 */
export type FreestandingPlan = {
  /** "none", "adjacent", "spaced", or "unreachable" - nothing on the yard reaches. */
  mode: string;
  /** Total runs including the face one. */
  runs: number;
  /** How tall the rear runs stand, as a buttress. */
  rearHeightFt: number;
  /** Base the height demands, front face to back face. */
  requiredBaseFt: number;
  /** Space between runs when they stand apart. Zero when shoulder to shoulder. */
  gapFt: number;
  /** Everything the rear runs need, ready for the ledger. No planks - nobody works off them. */
  parts: { partNo: string; qty: number; note?: string }[];
};

/**
 * A pedestrian tunnel running under the scaffold.
 *
 * Where a walkway has to stay open, the base of every leg it passes is a
 * canopy frame - 6' wide to span the path, 7'-6" tall to clear a person -
 * in place of the bottom standard frame. The canopy is 6' wide against a 3'
 * scaffold, so it hangs three feet past the outer leg, out over the walkway;
 * the stack above is re-figured from 7'-6" up to reach the same height - one
 * 6'-4" fewer, usually a 5' and a couple of inches of jack - and sits on
 * saddle pins on the canopy's top ledger. Every canopy bay takes a double
 * cross and a rail on each side, and the top is planked right out.
 */
export type TunnelPlan = {
  /** Legs the tunnel passes, which is how many canopy frames it takes. */
  legs: number;
  /** Bays between those legs: braced and planked at the canopy lift. */
  bays: number;
  /** "lineal", "elevation" or "full" - how the run was described. */
  coverage: string;
  /** The standard frames above the canopy on a tunnel leg. */
  makeup: FrameMakeupPiece[];
  frameTall: number;
  screwJackExtensionIn: number;
  parts: { partNo: string; qty: number; note?: string }[];
};

/** The pedestrian canopy frame and what goes with it. */
export const CANOPY = {
  partNo: "FO7CF",
  heightFt: 7.5,
  widthFt: 6,
  /** Double pins: two crosses a side, every bay, at the canopy lift. Same brace the bay already uses. */
  bracesPerBay: 4,
  /** One rail a side as well, tying the canopy lift at the walkway. */
  railsPerBay: 2,
  /** The canopy is planked out on top, over and above the decking of the lifts. */
  planksPerBay: 8,
  /** Saddle pins, two a leg. The frames above sit on these, so that joint takes no coupling pins. */
  saddlePinPartNo: "BP3/CBP",
  saddlePinsPerLeg: 2,
} as const;

/** The stack above a canopy frame: the same height, re-figured from 7'-6" up. */
export function canopyStack(effectiveStackHeightFt: number, screwJackMaxExtensionIn = DEFAULT_SCREW_JACK_MAX_IN): FrameMakeupResult {
  return computeFrameMakeup(Math.max(0, effectiveStackHeightFt - CANOPY.heightFt), screwJackMaxExtensionIn);
}

/** What a tunnel adds, as parts. The frames it takes away come off the scaffold's own frame line. */
export function tunnelParts(legs: number, bays: number, bayLengthFt: number, scaffoldWidthFt: number) {
  if (legs <= 0) return [];
  const parts = partsForConfiguration(scaffoldWidthFt, bayLengthFt);
  const out: { partNo: string; qty: number; note?: string }[] = [
    { partNo: CANOPY.partNo, qty: legs, note: `Canopy frame, 6'-0" x 7'-6" - one per leg under the tunnel, in place of the bottom frame` },
    { partNo: CANOPY.saddlePinPartNo, qty: legs * CANOPY.saddlePinsPerLeg, note: "Saddle pins, two a leg - the frames above sit on these" },
  ];
  if (bays > 0) {
    out.push({ partNo: parts.brace, qty: bays * CANOPY.bracesPerBay, note: "Canopy lift - double pins, two crosses a side" });
    out.push({ partNo: parts.guardrail, qty: bays * CANOPY.railsPerBay, note: "Canopy lift - one rail a side" });
    out.push({ partNo: parts.plank, qty: bays * CANOPY.planksPerBay, note: "Canopy planked out, 8 a bay" });
  }
  return out;
}

/**
 * What working around obstructions costs - carried, not buried.
 *
 * Trees, canopies, utilities, anything a crew has to build around. This used
 * to be two wrongs. The material uplift was multiplied straight into the part
 * counts, so the load list asked the yard for 246 frames on a job that needs
 * 224 and nobody could say which 22 were the allowance. The labor factor was
 * calculated, returned, and dropped on the floor, while the screen claimed
 * both were "already in these counts".
 *
 * Both halves now travel as themselves. The counts stay the true geometric
 * counts, the two figures here reach the Estimate as a contingency an
 * estimator can keep or strike, and a project manager who finds a way around
 * the trees can see exactly what he saved.
 *
 * Hours are counted per elevation and rounded up, because a crew mobilising
 * to an awkward face pays the setup whether that face is forty feet or a
 * hundred.
 */
export type ObstructionLabor = {
  /** "none", "moderate" or "heavy". */
  level: string;
  /** Additional man-hours, on top of the production rate. */
  hours: number;
  /**
   * Percentage to add to the material allowance - 10 on moderate, 15 on
   * heavy, from the company's own settings. A percentage and not a count,
   * because the counts are the counts.
   */
  materialPercent?: number;
};

export type ProjectData = Record<string, ProjectRecord>;

export const ACTIVE_PROJECT_KEY = "korbanActiveProjectId";
export const ACTIVE_ELEVATION_KEY = "korbanActiveElevationId";
export const PROJECT_DATA_KEY = "korbanProjectData_v1";
export const DEMO_PROJECT_ID = "demo-project";
export const DEMO_LEVEL_ID = "main-level";
export const DEMO_ELEVATION_ID = "north-elevation";

const defaultScaffoldInput: ScaffoldInput = {
  scaffoldWidth: 3,
  standardBayLength: 10,
  frameHeight: 6 + 4 / 12,
  plankCountPerBay: 0,
  bracePattern: "Every Bay",
  wallOffset: 1,
};

function canUseStorage() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = "") {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function asNumber(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function firstValidNumber(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return value;
    }

    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }

      const leadingNumber = Number.parseFloat(value);
      if (Number.isFinite(leadingNumber) && leadingNumber > 0) {
        return leadingNumber;
      }
    }
  }

  return null;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function normalizePoint(value: unknown): StoredPoint | null {
  if (!isRecord(value)) return null;
  const x = asNumber(value.x, Number.NaN);
  const y = asNumber(value.y, Number.NaN);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function normalizePoints(value: unknown): StoredPoint[] {
  return asArray<unknown>(value)
    .map(normalizePoint)
    .filter((point): point is StoredPoint => Boolean(point));
}

function normalizeFullOverlayRow(value: unknown): StoredFullOverlayRow | null {
  if (!isRecord(value)) return null;
  const points = normalizePoints(value.points);
  const alignedPoints = normalizePoints(value.alignedPoints);
  return {
    id: asNumber(value.id, Date.now()),
    isKeyFloor: Boolean(value.isKeyFloor),
    overlayType: asString(value.overlayType, "Level"),
    level: asString(value.level, "Main Level"),
    points,
    closed: Boolean(value.closed),
    linealFeet: asNumber(value.linealFeet, 0),
    color: asString(value.color, "#2563eb"),
    pageNumber: asNumber(value.pageNumber, 1),
    refPoint: normalizePoint(value.refPoint),
    // Older saved rows predate alignment — fall back to the raw outline
    // so nothing breaks; it just means that level isn't yet stackable.
    alignedPoints: alignedPoints.length ? alignedPoints : points,
    portionOf: typeof value.portionOf === "number" ? value.portionOf : null,
    ...(value.openOutline ? { openOutline: true } : {}),
    ...(value.insideOutline ? { insideOutline: true } : {}),
    ...(Array.isArray(value.sectors) && value.sectors.length > 0 ? {
      sectors: value.sectors.filter(isRecord).map((piece) => ({
        points: Array.isArray(piece.points) ? piece.points.map(normalizePoint).filter((point): point is StoredPoint => point !== null) : [],
        page: asNumber(piece.page, 0),
        matches: isRecord(piece.matches)
          ? Object.fromEntries(Object.entries(piece.matches).filter(([, letter]) => typeof letter === "string" && letter)) as Record<number, string>
          : {},
      })),
      sectorRef: isRecord(value.sectorRef) && normalizePoint(value.sectorRef.point)
        ? { point: normalizePoint(value.sectorRef.point) as StoredPoint, page: asNumber(value.sectorRef.page, 0) }
        : null,
    } : {}),
  };
}

/**
 * Shifts every level's outline so all reference points coincide at a
 * common origin, producing one shared building coordinate system.
 *
 * The anchor is the first row that actually has a reference point — its
 * own coordinates are left untouched, and every other row is translated
 * by the difference between its reference point and the anchor's. Rows
 * without a reference point can't be aligned, so their outline passes
 * through unchanged (they simply won't stack correctly until one is
 * picked — the UI should surface that rather than silently guessing).
 *
 * Translation only, never rotation: levels are assumed to be traced at
 * the same orientation, which matches how plan sheets are drawn.
 */
export function alignOverlayRows(rows: StoredFullOverlayRow[]): StoredFullOverlayRow[] {
  const anchor = rows.find((r) => r.refPoint);
  if (!anchor?.refPoint) {
    return rows.map((r) => ({ ...r, alignedPoints: r.points }));
  }
  const ax = anchor.refPoint.x, ay = anchor.refPoint.y;
  return rows.map((row) => {
    if (!row.refPoint) return { ...row, alignedPoints: row.points };
    const dx = ax - row.refPoint.x, dy = ay - row.refPoint.y;
    return { ...row, alignedPoints: row.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  });
}

function normalizeElevationReference(value: unknown): StoredElevationReference | null {
  if (!isRecord(value)) return null;
  return {
    elevation: asString(value.elevation, "North"),
    points: normalizePoints(value.points),
    closed: Boolean(value.closed),
    linealFeet: asNumber(value.linealFeet, 0),
    manualLinealFeetInput: asString(value.manualLinealFeetInput, "--"),
    source: asString(value.source, "Not Set"),
  };
}

function normalizeElevationHeight(value: unknown): StoredElevationHeight | null {
  if (!isRecord(value)) return null;
  return {
    elevation: asString(value.elevation, "North"),
    overallHeightInput: asString(value.overallHeightInput, "0'"),
    belowGradeEnabled: Boolean(value.belowGradeEnabled),
    belowGradeInput: asString(value.belowGradeInput, "0'"),
    multipleHeights: Boolean(value.multipleHeights),
    areas: asArray<unknown>(value.areas),
  };
}

function normalizeElevationBreakdownRow(value: unknown): StoredElevationBreakdownRow | null {
  if (!isRecord(value)) return null;
  return {
    elevation: asString(value.elevation, "North"),
    approxLinearFeet: asNumber(value.approxLinearFeet, 0),
  };
}

function normalizeCourtyardFace(value: unknown): StoredCourtyardFace | null {
  if (!isRecord(value)) return null;
  return {
    face: asString(value.face, "North"),
    totalLF: asNumber(value.totalLF, 0),
    totalLegs: asNumber(value.totalLegs, 0),
    avgFrameTall: asNumber(value.avgFrameTall, 0),
    areas: asArray<unknown>(value.areas),
  };
}

function normalizeCourtyards(value: unknown): StoredCourtyard[] {
  return asArray<unknown>(value)
    .map((cy, i): StoredCourtyard | null => {
      if (!isRecord(cy)) return null;
      return {
        id: asString(cy.id, `courtyard-${i + 1}`),
        name: asString(cy.name, `Courtyard ${i + 1}`),
        faces: asArray<unknown>(cy.faces)
          .map(normalizeCourtyardFace)
          .filter((f): f is StoredCourtyardFace => Boolean(f)),
      };
    })
    .filter((cy): cy is StoredCourtyard => Boolean(cy));
}

function normalizeLedger(value: unknown): LedgerEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .map((row) => ({
      partNo: asString(row.partNo, ""),
      source: asString(row.source, "scaffold"),
      qty: asNumber(row.qty, 0),
      note: typeof row.note === "string" ? row.note : undefined,
    }))
    .filter((row) => row.partNo !== "" && row.qty > 0);
}

function normalizeElevationBreakdown(value: unknown): StoredElevationBreakdownRow[] {
  return asArray<unknown>(value)
    .map(normalizeElevationBreakdownRow)
    .filter((row): row is StoredElevationBreakdownRow => Boolean(row));
}

const DRAFTING_KINDS = [
  "frame", "bracket", "plank", "guardrail", "tube", "jack", "dimension", "note",
] as const;

function normalizeSectionDraftingItem(value: unknown): SectionDraftingItem | null {
  if (!isRecord(value)) return null;
  const kind = (DRAFTING_KINDS as readonly string[]).includes(value.kind as string)
    ? (value.kind as SectionDraftingItem["kind"])
    : "frame";
  const point = (key: string) => {
    const n = asNumber(value[key], NaN);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    id: asString(value.id, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
    kind,
    variant: asString(value.variant, kind === "frame" ? "Standard" : "24\""),
    level: Math.max(0, Math.round(asNumber(value.level, 0))),
    x: point("x"), y: point("y"), x2: point("x2"), y2: point("y2"),
    label: typeof value.label === "string" ? value.label : undefined,
    // Older records predate the distinction; treat them as the estimator's,
    // so a re-layout never quietly deletes work somebody did by hand.
    source: value.source === "korban" ? "korban" : "user",
  };
}

function normalizeSectionView(value: unknown, index: number): SectionViewRecord {
  const v = isRecord(value) ? value : {};
  const label = asString(v.label, ["A-A", "B-B", "C-C", "D-D"][index] ?? `Section ${index + 1}`);
  const puf = asNumber(v.pageUnitsPerFoot, NaN);
  return {
    id: asString(v.id, label.replace("-", "").toLowerCase()),
    label,
    wallOutline: asArray<unknown>(v.wallOutline).map(normalizePoint).filter((p): p is StoredPoint => Boolean(p)),
    pageUnitsPerFoot: Number.isFinite(puf) && puf > 0 ? puf : null,
    scaleLabel: asString(v.scaleLabel, ""),
    scaffoldSide: v.scaffoldSide === "right" ? "right" : "left",
    wallOffset: asNumber(v.wallOffset, 1),
    topOfWallDistance: asNumber(v.topOfWallDistance, 0),
    frameWidth: asString(v.frameWidth, "3'"),
    draftingAdditions: normalizeSectionDraftingItems(v.draftingAdditions),
  };
}

function normalizeSectionViews(value: unknown): SectionViewRecord[] {
  return asArray<unknown>(value).map(normalizeSectionView);
}

function normalizeSectionDraftingItems(value: unknown): SectionDraftingItem[] {
  return asArray<unknown>(value)
    .map(normalizeSectionDraftingItem)
    .filter((row): row is SectionDraftingItem => Boolean(row));
}

function normalizeOverlayGeometry(
  value: unknown,
  fallbackElevationName: string,
  fallbackLevelName: string,
  fallbackScale: unknown,
): TakeoffOverlayGeometry | null {
  if (!isRecord(value)) return null;

  const fullOverlayRows = asArray<unknown>(value.fullOverlayRows)
    .map(normalizeFullOverlayRow)
    .filter((row): row is StoredFullOverlayRow => Boolean(row));
  const elevationRefs = asArray<unknown>(value.elevationRefs)
    .map(normalizeElevationReference)
    .filter((row): row is StoredElevationReference => Boolean(row));
  const elevationHeights = asArray<unknown>(value.elevationHeights)
    .map(normalizeElevationHeight)
    .filter((row): row is StoredElevationHeight => Boolean(row));
  const wallSegments = asArray<unknown>(value.wallSegments)
    .map(normalizePoints)
    .filter((segment) => segment.length >= 2);

  return {
    elevationName: asString(value.elevationName, fallbackElevationName),
    levelName: asString(value.levelName, fallbackLevelName),
    tracedPerimeter: normalizePoints(value.tracedPerimeter),
    overlayPoints: normalizePoints(value.overlayPoints),
    wallSegments,
    referencePoints: normalizePoints(value.referencePoints),
    elevationPoints: normalizePoints(value.elevationPoints),
    fullOverlayRows,
    elevationRefs,
    elevationHeights,
    scale: value.scale ?? fallbackScale,
  };
}

function nowIso() {
  return new Date().toISOString();
}

const FRAME_SIZES: { size: number; label: string }[] = [
  { size: 6 + 4 / 12, label: "6'-4\"" },
  { size: 5, label: "5'-0\"" },
  { size: 3, label: "3'-0\"" },
];

/**
 * Finds realistic physical frame stacks (combinations of 6'-4", 5', and
 * 3' frames, fine-tuned by a screw jack within its allowed travel) that reach a
 * given effective height. Returns up to `maxOptions` distinct valid
 * combinations, ranked by fewest total pieces first (most practical to
 * assemble), so callers can offer the optimal stack plus real
 * alternates — never an invented frame size that doesn't exist in
 * inventory. If a height is short enough that only one combination is
 * physically sensible, fewer than `maxOptions` results come back; the
 * caller should treat that as "no further recommendations" rather than
 * padding with duplicates.
 *
 * This is a first-pass estimator, not a substitute for an engineer's
 * judgment on unusual heights — it doesn't know site-specific assembly
 * constraints, only arithmetic.
 */
export function findFrameMakeupOptions(
  effectiveHeightFt: number,
  screwJackMaxExtensionIn = DEFAULT_SCREW_JACK_MAX_IN,
  maxOptions = 3,
): FrameMakeupResult[] {
  const jackMaxFt = Math.max(0, screwJackMaxExtensionIn) / 12;
  const target = Math.max(0, effectiveHeightFt);
  const [SIX, FIVE, THREE] = FRAME_SIZES.map((f) => f.size);

  const maxSix = Math.ceil(target / SIX) + 1;
  // Never more than one 5' and one 3' frame in a stack — if a combination
  // would need two of either, another 6'-4" frame should be used instead.
  // This maximizes use of the standard tall frame rather than stacking
  // multiple short pieces, which is how scaffold is actually assembled.
  const maxFive = 1;
  const maxThree = 1;

  type Candidate = { a: number; b: number; c: number; total: number; pieceCount: number; extra: number };
  const candidates: Candidate[] = [];

  for (let a = 0; a <= maxSix; a++) {
    const aHeight = a * SIX;
    if (aHeight > target + jackMaxFt) break;
    for (let b = 0; b <= maxFive; b++) {
      const baseHeight = aHeight + b * FIVE;
      if (baseHeight > target + jackMaxFt) break;
      for (let c = 0; c <= maxThree; c++) {
        const total = baseHeight + c * THREE;
        if (total > target + jackMaxFt) break;
        if (total < target - jackMaxFt) continue;
        const pieceCount = a + b + c;
        if (pieceCount === 0) continue;
        candidates.push({ a, b, c, total, pieceCount, extra: Math.abs(total - target) });
      }
    }
  }

  // Fewest pieces first (most practical to assemble); ties broken by
  // whichever combination lands closest to the actual target height.
  candidates.sort((x, y) => x.pieceCount - y.pieceCount || x.extra - y.extra);

  const seen = new Set<string>();
  const results: FrameMakeupResult[] = [];
  for (const cand of candidates) {
    const key = `${cand.a}-${cand.b}-${cand.c}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const pieces: FrameMakeupPiece[] = [];
    if (cand.a > 0) pieces.push({ ...FRAME_SIZES[0], qty: cand.a });
    if (cand.b > 0) pieces.push({ ...FRAME_SIZES[1], qty: cand.b });
    if (cand.c > 0) pieces.push({ ...FRAME_SIZES[2], qty: cand.c });
    const screwJackExtensionIn = Math.max(0, Math.min(jackMaxFt, target - cand.total)) * 12;
    results.push({ pieces, screwJackExtensionIn, frameTall: cand.pieceCount });
    if (results.length >= maxOptions) break;
  }

  if (results.length === 0) {
    // Degenerate case (e.g. target is 0) — fall back to a single tall
    // frame so callers always get at least one usable result.
    results.push({ pieces: [{ ...FRAME_SIZES[0], qty: 1 }], screwJackExtensionIn: 0, frameTall: 1 });
  }

  return results;
}

/** Convenience wrapper — just the single best (fewest-piece) frame makeup. */
export function computeFrameMakeup(effectiveHeightFt: number, screwJackMaxExtensionIn = DEFAULT_SCREW_JACK_MAX_IN): FrameMakeupResult {
  return findFrameMakeupOptions(effectiveHeightFt, screwJackMaxExtensionIn, 1)[0];
}

/**
 * Material rules, in one place. Backend settings override these per
 * company; the defaults encode standard practice:
 *
 * - Cross braces go in at every lift, both sides — 2 per bay per lift.
 * - Guardrails: the top lift gets 4 per bay (two front, two back). Every
 *   intermediate lift gets 2 (one mid front, one mid back).
 * - Coupling pins: 2 per frame joint. The top frame has none, because
 *   guardrail posts occupy those sockets — the same physical connection.
 * - Planks: every lift gets decked, counted by scaffold width.
 * - Base plates and screw jacks are ground-only: one per leg.
 */
export const MATERIAL_RULE_DEFAULTS = {
  crossBracesPerBayPerLift: 2,
  guardrailTopPerBay: 4,
  guardrailIntermediatePerBay: 2,
  couplingPinsPerFrame: 2,
} as const;

/**
 * Planks required to deck one bay, by scaffold width. Two different
 * wrong values for this previously existed in the codebase — a stored
 * default of 2, and a UI helper returning 3/4/6. Both are corrected here
 * to the single source of truth.
 */
/**
 * Plank a level by frame width: 3 on a 3', 4 on a 3'-6", 6 on a 5'. The
 * frame width comes from the frame type selected or from what the finish
 * rule picks, so the plank count follows the frame automatically. The 5'
 * figure was 5 here and 6 on the page; 6 is the yard's number.
 */
export function planksPerBayForWidth(scaffoldWidthFt: number): number {
  if (scaffoldWidthFt >= 5) return 6;
  if (scaffoldWidthFt >= 3.5) return 4;
  return 3;
}

export function calculateQuantityEngine(input: QuantityEngineInput): QuantityEngineOutput {
  const linearFeet = Math.max(0, asNumber(input.linearFeet, 0));
  const wallHeight = Math.max(0, asNumber(input.wallHeight, 0));
  const standardBayLength = Math.max(1, asNumber(input.standardBayLength, defaultScaffoldInput.standardBayLength));
  const scaffoldWidth = Math.max(0, asNumber(input.scaffoldWidth, defaultScaffoldInput.scaffoldWidth));
  const workerReachHeight = Math.max(0, asNumber(input.workerReachHeight, DEFAULT_WORKER_REACH_FT));
  const screwJackMaxExtensionIn = Math.max(0, asNumber(input.screwJackMaxExtensionIn, DEFAULT_SCREW_JACK_MAX_IN));

  const bracesPerBayPerLift = Math.max(0, asNumber(input.crossBracesPerBayPerLift, MATERIAL_RULE_DEFAULTS.crossBracesPerBayPerLift));
  const railTop = Math.max(0, asNumber(input.guardrailTopPerBay, MATERIAL_RULE_DEFAULTS.guardrailTopPerBay));
  const railMid = Math.max(0, asNumber(input.guardrailIntermediatePerBay, MATERIAL_RULE_DEFAULTS.guardrailIntermediatePerBay));
  const pinsPerFrame = Math.max(0, asNumber(input.couplingPinsPerFrame, MATERIAL_RULE_DEFAULTS.couplingPinsPerFrame));

  // Planks are a function of width, not a stored scalar. An explicit
  // plankCountPerBay is still honoured when passed deliberately.
  const planksPerBay = input.plankCountPerBay > 0
    ? Math.ceil(asNumber(input.plankCountPerBay, 0))
    : planksPerBayForWidth(scaffoldWidth);

  // Height drives everything: building height → deck height → material.
  const effectiveStackHeight = Math.max(0, wallHeight - workerReachHeight);
  const makeup = computeFrameMakeup(effectiveStackHeight, screwJackMaxExtensionIn);
  const uniformLifts = Math.max(1, makeup.frameTall);

  const bayCount = Math.ceil(linearFeet / standardBayLength);
  const legCount = bayCount > 0 ? bayCount + 1 : 0;

  // Per-leg lift counts. Supplied by callers that know real per-tick
  // heights; otherwise the run is uniform.
  const legLifts = (input.legLifts && input.legLifts.length >= 2)
    ? input.legLifts.map(n => Math.max(1, Math.round(n)))
    : Array.from({ length: legCount }, () => uniformLifts);

  let frameCount = 0, couplingPinCount = 0;
  for (const lifts of legLifts) {
    frameCount += lifts;
    // Every frame joint takes pins except the topmost — guardrail posts
    // occupy those sockets instead.
    couplingPinCount += Math.max(0, lifts - 1) * pinsPerFrame;
  }

  // Bays span two legs and are governed by the shorter of them: you
  // can't brace, deck, or rail to a frame that isn't there.
  let crossBraceCount = 0, guardrailCount = 0, plankCount = 0;
  for (let i = 0; i < legLifts.length - 1; i++) {
    const bayLifts = Math.min(legLifts[i], legLifts[i + 1]);
    crossBraceCount += bayLifts * bracesPerBayPerLift;
    plankCount += bayLifts * planksPerBay;
    guardrailCount += railTop + Math.max(0, bayLifts - 1) * railMid;
  }

  const frameTall = Math.max(...legLifts, 1);

  return {
    bayCount,
    legCount,
    jumps: frameTall,
    frameTall,
    frameCount,
    plankCount,
    crossBraceCount,
    guardrailCount,
    // Ground-only: one each per leg.
    basePlateCount: legCount,
    screwJackCount: legCount,
    couplingPinCount,
    frameMakeup: makeup.pieces,
    screwJackExtensionIn: makeup.screwJackExtensionIn,
  };
}

/**
 * A tank, by the curve rule.
 *
 * Square bays round the shell - each with its own two frames, set square to
 * its own chord - and the wedge between one bay and the next planked across.
 * Neighbouring frames never closer than a foot at their nearest point. 5'
 * bays unless the estimator says otherwise. Outside, inside or both; the
 * inside is its own ring on its own radius. Every bay buys braces and plank;
 * every wedge buys plank and two rails a level and nothing else.
 */
export function calculateTankQuantityEngine(input: QuantityEngineInput & {
  outsideRadiusFt: number;
  insideRadiusFt?: number;
  sides: CurveSide | "both";
  curveBayFt?: number;
}): QuantityEngineOutput & { wedgeCount: number; bayFt: number; faces: { side: CurveSide; bays: number; wedges: number; radiusFt: number }[] } {
  const wallHeight = Math.max(0, asNumber(input.wallHeight, 0));
  const scaffoldWidth = Math.max(0, asNumber(input.scaffoldWidth, defaultScaffoldInput.scaffoldWidth));
  const workerReachHeight = Math.max(0, asNumber(input.workerReachHeight, DEFAULT_WORKER_REACH_FT));
  const screwJackMaxExtensionIn = Math.max(0, asNumber(input.screwJackMaxExtensionIn, DEFAULT_SCREW_JACK_MAX_IN));
  const bracesPerBayPerLift = Math.max(0, asNumber(input.crossBracesPerBayPerLift, MATERIAL_RULE_DEFAULTS.crossBracesPerBayPerLift));
  const railTop = Math.max(0, asNumber(input.guardrailTopPerBay, MATERIAL_RULE_DEFAULTS.guardrailTopPerBay));
  const railMid = Math.max(0, asNumber(input.guardrailIntermediatePerBay, MATERIAL_RULE_DEFAULTS.guardrailIntermediatePerBay));
  const pinsPerFrame = Math.max(0, asNumber(input.couplingPinsPerFrame, MATERIAL_RULE_DEFAULTS.couplingPinsPerFrame));
  const planksPerBay = input.plankCountPerBay > 0 ? Math.ceil(asNumber(input.plankCountPerBay, 0)) : planksPerBayForWidth(scaffoldWidth);
  const bayFt = Math.max(1, input.curveBayFt ?? 5);
  const standoff = Math.max(0, asNumber(input.wallOffset, 1));

  const makeup = computeFrameMakeup(Math.max(0, wallHeight - workerReachHeight), screwJackMaxExtensionIn);
  const lifts = Math.max(1, makeup.frameTall);

  const sides: CurveSide[] = input.sides === "both" ? ["outside", "inside"] : [input.sides];
  const faces: { side: CurveSide; bays: number; wedges: number; radiusFt: number }[] = [];
  let bayCount = 0, wedgeCount = 0;
  for (const side of sides) {
    const r = side === "inside" ? (input.insideRadiusFt ?? input.outsideRadiusFt) : input.outsideRadiusFt;
    if (!(r > 0)) continue;
    const layout = layoutCurve({ cx: 0, cy: 0, r, a0: 0, sweep: 2 * Math.PI, closed: true }, side, {
      puf: 1, bayFt, frameWidthFt: scaffoldWidth, standoffFt: standoff, clearanceFt: 1,
    });
    faces.push({ side, bays: layout.bays.length, wedges: layout.wedges.length, radiusFt: r });
    bayCount += layout.bays.length; wedgeCount += layout.wedges.length;
  }
  const legCount = bayCount * 2;                                   // two frames a bay, none shared
  const frameCount = legCount * lifts;
  const couplingPinCount = legCount * Math.max(0, lifts - 1) * pinsPerFrame;
  const crossBraceCount = bayCount * lifts * bracesPerBayPerLift;
  const plankCount = (bayCount + wedgeCount) * lifts * planksPerBay;
  const guardrailCount = bayCount * (railTop + Math.max(0, lifts - 1) * railMid) + wedgeCount * lifts * 2;
  return {
    bayCount, legCount, jumps: lifts, frameTall: lifts, frameCount, plankCount, crossBraceCount, guardrailCount,
    basePlateCount: legCount, screwJackCount: legCount, couplingPinCount,
    frameMakeup: makeup.pieces, screwJackExtensionIn: makeup.screwJackExtensionIn,
    wedgeCount, bayFt, faces,
  };
}

/** A new elevation. No coverage, no height, no quantities until measured. */
function createEmptyElevation(): ProjectElevation {
  return {
    elevationId: DEMO_ELEVATION_ID,
    elevationName: "North",
    levelName: "Main Level",
    linearFeet: 0,
    wallHeight: 0,
    phase: "Main",
    mobilization: "Base Bid",
    overlayGeometry: null,
    scale: null,
    scaffoldInput: defaultScaffoldInput,
    quantityEngine: calculateQuantityEngine({
      linearFeet: 0,
      wallHeight: 0,
      ...defaultScaffoldInput,
    }),
    sectionView: {
      frameMakeup: "",
      selectedRun: "",
      wallOffset: defaultScaffoldInput.wallOffset,
      sectionType: "A-A",
      wallOutline: [],
      scaffoldSide: "left",
      pageUnitsPerFoot: null,
      scaleLabel: "",
      draftingAdditions: [],
    },
    sectionViews: [],
    elevationBreakdown: [],
    partLedger: [],
    courtyards: [],
    highlights: [],
    interiorWalls: [],
    includeCourtyards: true,
    finishes: [],
    freestanding: null,
    tunnel: null,
    obstruction: null,
    truckAccess: true,
    turnaroundBays: false,
    ladderHatchMode: "per100",
    curveBayFt: 5,
    curveSides: "outside",
    tunnelBayKeys: [],
    quickBid: null,
    tierSnapshots: {},
    /*
     * A new elevation starts where a new project starts.
     *
     * This said korban-bid while createEmptyProject said quick-bid, so every
     * job was born with its two records of one decision disagreeing - and
     * since activeTier only moves when a depth tab is CLICKED, a job worked
     * at the tab it already opened on never reconciled. The work went into
     * the live fields labelled korban-bid: Review found Korban holding a
     * Quick Bid and Quick Bid holding nothing, and the Estimate priced the
     * wrong one.
     */
    activeTier: "quick-bid",
  };
}

function createDemoElevation(): ProjectElevation {
  const linearFeet = 540;
  const wallHeight = 44 + 4 / 12;
  const quantityEngine = calculateQuantityEngine({
    linearFeet,
    wallHeight,
    ...defaultScaffoldInput,
  });

  return {
    elevationId: DEMO_ELEVATION_ID,
    elevationName: "North",
    levelName: "Main Level",
    linearFeet,
    wallHeight,
    phase: "Main",
    mobilization: "Base Bid",
    overlayGeometry: null,
    scale: null,
    scaffoldInput: defaultScaffoldInput,
    quantityEngine,
    sectionView: {
      frameMakeup: "5 x 6'-4\" + 1 x 5'-0\" + 1 x 3'-0\"",
      selectedRun: "Run N-01",
      wallOffset: defaultScaffoldInput.wallOffset,
      sectionType: "A-A",
      wallOutline: [],
      scaffoldSide: "left",
      pageUnitsPerFoot: null,
      scaleLabel: "",
      draftingAdditions: [],
    },
    sectionViews: [],
    elevationBreakdown: [],
    partLedger: [],
    courtyards: [],
    highlights: [],
    interiorWalls: [],
    includeCourtyards: true,
    finishes: [],
    freestanding: null,
    tunnel: null,
    obstruction: null,
    truckAccess: true,
    turnaroundBays: false,
    ladderHatchMode: "per100",
    curveBayFt: 5,
    curveSides: "outside",
    tunnelBayKeys: [],
    quickBid: null,
    tierSnapshots: {},
    activeTier: "korban-bid",
  };
}

/**
 * A new project. Everything blank, because nothing has been entered yet.
 *
 * This used to be createDemoProject, and normalizeProject fell back to its
 * values field by field - so any project missing a name inherited "Mare
 * Island Apartments" and Turner Construction, and there was no way to tell a
 * real entry from a leftover. The demo still exists below, but it has to be
 * asked for by name now; it can no longer leak into a real bid.
 */
export function createEmptyProject(
  projectId: string,
  projectName = "",
): ProjectRecord {
  return {
    projectId,
    projectName,
    projectAddress: "",
    customer: "",
    estimator: "",
    proposalNumber: "",
    generalContractor: "",
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    onSiteContactName: "",
    onSiteContactPhone: "",
    bidDueDate: "",
    proposalIssuedDate: "",
    unionStatus: "",
    bidStatus: "Draft",
    bidRound: "",
    bidRoundHistory: [],
    proposalNumberBase: "",
    currentFigures: null,
    scopeScrubs: [],
    updatedAt: nowIso(),
    schemaVersion: 2,
    estimateDepth: "quick-bid",
    takeoff: {
      levels: [
        {
          levelId: DEMO_LEVEL_ID,
          levelName: "Main Level",
          elevations: [createEmptyElevation()],
        },
      ],
    },
  };
}

/**
 * The Mare Island job, kept for demos and screenshots. Nothing falls back to
 * it - it only exists when seedDemoProject() is called deliberately.
 */
function createDemoProject(): ProjectRecord {
  return {
    ...createEmptyProject(DEMO_PROJECT_ID, "Mare Island Apartments"),
    projectAddress: "Mare Island, Vallejo, CA",
    customer: "Turner Construction",
    generalContractor: "Turner Construction",
    estimator: "H. Pierre",
    proposalNumber: "KRB-260614-001",
    contactName: "Marcus Lee",
    contactEmail: "estimating@turner.com",
    contactPhone: "(510) 555-0138",
    bidDueDate: "06/14/26",
    proposalIssuedDate: "",
    unionStatus: "Union",
    bidStatus: "Ready To Send",
    bidRound: "Bid Round 1",
    bidRoundHistory: [],
    proposalNumberBase: "",
    currentFigures: null,
    scopeScrubs: [],
    estimateDepth: "korban-bid",
    takeoff: {
      levels: [
        {
          levelId: DEMO_LEVEL_ID,
          levelName: "Main Level",
          elevations: [createDemoElevation()],
        },
      ],
    },
  };
}

function normalizeScaffoldInput(value: unknown): ScaffoldInput {
  const record = isRecord(value) ? value : {};
  return {
    scaffoldWidth: asNumber(record.scaffoldWidth, defaultScaffoldInput.scaffoldWidth),
    standardBayLength: asNumber(record.standardBayLength, defaultScaffoldInput.standardBayLength),
    frameHeight: asNumber(record.frameHeight, defaultScaffoldInput.frameHeight),
    plankCountPerBay: asNumber(record.plankCountPerBay, defaultScaffoldInput.plankCountPerBay),
    bracePattern: asString(record.bracePattern, defaultScaffoldInput.bracePattern),
    wallOffset: asNumber(record.wallOffset, defaultScaffoldInput.wallOffset),
  };
}

function normalizeElevation(value: unknown): ProjectElevation {
  /*
   * A job with no coverage has no coverage.
   *
   * This used to fall back to the Mare Island demo elevation, so any elevation
   * that had not been measured yet read back as 540 lineal feet of wall at
   * 44'-4" - on a brand new job, on every tier that had not been worked in, and
   * on anything cleared and started over. The quantity engine then built
   * material for a building nobody had traced, the ledger billed a perimeter
   * that did not exist, and the tiles and the load list disagreed because one
   * counted the drawing and the other counted the phantom.
   *
   * Nothing measured now means nothing measured.
   */
  const fallback = createEmptyElevation();
  const record = isRecord(value) ? value : {};
  const scaffoldInput = normalizeScaffoldInput(record.scaffoldInput);
  const normalizedLinearFeet = firstValidNumber(
    record.linearFeet,
    record.totalLinearFeet,
    record.linealFeet,
    record.linearFootage,
    record.totalLf,
    record.lf,
  );
  const linearFeet = normalizedLinearFeet ?? fallback.linearFeet;
  const wallHeight = asNumber(record.wallHeight, fallback.wallHeight);
  const elevationName = asString(record.elevationName, fallback.elevationName);
  const levelName = asString(record.levelName, fallback.levelName ?? "Main Level");
  const sectionRecord = isRecord(record.sectionView) ? record.sectionView : {};
  const calculatedQuantityEngine = calculateQuantityEngine({
    linearFeet,
    wallHeight,
    ...scaffoldInput,
  });

  return {
    elevationId: asString(record.elevationId, fallback.elevationId),
    elevationName,
    levelName,
    linearFeet,
    wallHeight,
    phase: asString(record.phase, fallback.phase),
    mobilization: asString(record.mobilization, fallback.mobilization),
    overlayGeometry: normalizeOverlayGeometry(record.overlayGeometry, elevationName, levelName, record.scale ?? fallback.scale),
    scale: record.scale ?? fallback.scale,
    scaffoldInput,
    quantityEngine: calculatedQuantityEngine,
    sectionView: {
      frameMakeup: asString(sectionRecord.frameMakeup, fallback.sectionView.frameMakeup),
      selectedRun: asString(sectionRecord.selectedRun, fallback.sectionView.selectedRun),
      wallOffset: asNumber(sectionRecord.wallOffset, scaffoldInput.wallOffset),
      sectionType: asString(sectionRecord.sectionType, fallback.sectionView.sectionType),
      wallOutline: normalizePoints(sectionRecord.wallOutline),
      scaffoldSide: sectionRecord.scaffoldSide === "right" ? "right" : "left",
      pageUnitsPerFoot: (() => {
        const n = asNumber(sectionRecord.pageUnitsPerFoot, NaN);
        return Number.isFinite(n) && n > 0 ? n : null;
      })(),
      scaleLabel: asString(sectionRecord.scaleLabel, ""),
      draftingAdditions: normalizeSectionDraftingItems(sectionRecord.draftingAdditions),
    },
    /*
     * A job with one section predates the set, so it becomes the first entry
     * rather than being dropped - nobody should lose a traced profile because
     * the shape of the record changed underneath them.
     */
    sectionViews: (() => {
      const stored = normalizeSectionViews(record.sectionViews);
      if (stored.length > 0) return stored;
      const outline = asArray<unknown>(sectionRecord.wallOutline)
        .map(normalizePoint).filter((p): p is StoredPoint => Boolean(p));
      if (outline.length < 2) return [];
      return [normalizeSectionView({
        id: "aa", label: asString(sectionRecord.sectionType, "A-A"),
        wallOutline: outline,
        pageUnitsPerFoot: sectionRecord.pageUnitsPerFoot,
        scaleLabel: sectionRecord.scaleLabel,
        scaffoldSide: sectionRecord.scaffoldSide,
        wallOffset: sectionRecord.wallOffset,
        draftingAdditions: sectionRecord.draftingAdditions,
      }, 0)];
    })(),
    elevationBreakdown: normalizeElevationBreakdown(record.elevationBreakdown),
    partLedger: normalizeLedger(record.partLedger),
    courtyards: normalizeCourtyards(record.courtyards),
    // Default to including courtyards in totals — they're real scaffold
    // on the job; the toggle exists to break them out, not hide them.
    includeCourtyards: record.includeCourtyards === false ? false : true,
    /*
     * The trades, kept. Everything not named in this object is dropped on
     * every read, so a field the form writes and the normalizer forgets is a
     * field that lasts until the next page load and no longer.
     */
    finishes: asArray<unknown>(record.finishes).filter(
      (name): name is string => typeof name === "string" && name.trim() !== ""
    ),
    quickBid: isRecord(record.quickBid) ? record.quickBid : null,
    truckAccess: record.truckAccess !== false,
    turnaroundBays: record.turnaroundBays === true,
    ladderHatchMode: record.ladderHatchMode === "perElevation" ? "perElevation" : "per100",
    curveBayFt: Math.max(1, asNumber(record.curveBayFt, 5)),
    curveSides: record.curveSides === "inside" || record.curveSides === "both" ? record.curveSides : "outside",
    tunnelBayKeys: asArray<unknown>(record.tunnelBayKeys).filter((k): k is string => typeof k === "string"),
    obstruction: (() => {
      const o = record.obstruction;
      if (!isRecord(o)) return null;
      const hours = asNumber(o.hours, 0);
      const materialPercent = Math.max(0, asNumber(o.materialPercent, 0));
      if (hours <= 0 && materialPercent <= 0) return null;
      return { level: asString(o.level, "none"), hours, materialPercent };
    })(),
    tunnel: (() => {
      const t = record.tunnel;
      if (!isRecord(t)) return null;
      const parts = asArray<unknown>(t.parts)
        .map((row) => {
          if (!isRecord(row)) return null;
          const partNo = asString(row.partNo, "");
          const qty = asNumber(row.qty, 0);
          if (!partNo || qty <= 0) return null;
          return { partNo, qty, note: typeof row.note === "string" ? row.note : undefined };
        })
        .flatMap((row) => (row ? [row] : []));
      const makeup = asArray<unknown>(t.makeup)
        .map((row) => (isRecord(row) ? { size: asNumber(row.size, 0), label: asString(row.label, ""), qty: asNumber(row.qty, 0) } : null))
        .filter((row): row is FrameMakeupPiece => Boolean(row && row.qty > 0));
      return {
        legs: asNumber(t.legs, 0),
        bays: asNumber(t.bays, 0),
        coverage: asString(t.coverage, "full"),
        makeup,
        frameTall: asNumber(t.frameTall, makeup.reduce((sum, piece) => sum + piece.qty, 0)),
        screwJackExtensionIn: asNumber(t.screwJackExtensionIn, 0),
        parts,
      };
    })(),
    freestanding: (() => {
      const fs = record.freestanding;
      if (!isRecord(fs)) return null;
      const parts = asArray<unknown>(fs.parts)
        .map((row) => {
          if (!isRecord(row)) return null;
          const partNo = asString(row.partNo, "");
          const qty = asNumber(row.qty, 0);
          if (!partNo || qty <= 0) return null;
          return { partNo, qty, note: typeof row.note === "string" ? row.note : undefined };
        })
        .flatMap((row) => (row ? [row] : []));
      return {
        mode: asString(fs.mode, "none"),
        runs: asNumber(fs.runs, 0),
        rearHeightFt: asNumber(fs.rearHeightFt, 0),
        requiredBaseFt: asNumber(fs.requiredBaseFt, 0),
        gapFt: asNumber(fs.gapFt, 0),
        parts,
      };
    })(),
    /*
     * Which tier this record belongs to.
     *
     * Jobs made before the tiers were kept apart hold whatever was measured,
     * in whatever order - a traced outline and a set of highlighter strokes in
     * the same record. Those are two takeoffs, not one, so an untagged record
     * is read by what is in it: strokes mean Full Bid, a trace means Korban
     * Bid. Guessing wrong here is what put one tier's work under another's.
     */
    interiorWalls: asArray<unknown>(record.interiorWalls ?? record.flippedWalls)
      .map((n) => Math.round(asNumber(n, -1)))
      .filter((n) => n >= 0),
    activeTier: (["quick-bid","full-bid","korban-bid"] as const).includes(record.activeTier as EstimateDepth)
      ? (record.activeTier as EstimateDepth)
      : asArray<unknown>(record.highlights).length > 0 ? "full-bid" : "korban-bid",
    tierSnapshots: isRecord(record.tierSnapshots) ? (record.tierSnapshots as Partial<Record<EstimateDepth, TierSnapshot>>) : {},
    highlights: asArray<unknown>(record.highlights).map((row, index) => {
      const v = isRecord(row) ? row : {};
      const point = (key: string) => {
        const p = isRecord(v[key]) ? (v[key] as Record<string, unknown>) : {};
        return { x: asNumber(p.x, 0), y: asNumber(p.y, 0) };
      };
      return {
        id: asString(v.id, `hl-${index + 1}`),
        label: asString(v.label, `Highlight ${index + 1}`),
        a: point("a"), b: point("b"),
        lf: asNumber(v.lf, 0),
        heightFt: asNumber(v.heightFt, 0),
        note: asString(v.note, ""),
      };
    }),
  };
}

function normalizeFigures(f: Record<string, unknown>): BidRoundFigures {
  return {
    finalBid: asNumber(f.finalBid, 0),
    baseBid: asNumber(f.baseBid, 0),
    linearFeet: asNumber(f.linearFeet, 0),
    pricePerLf: asNumber(f.pricePerLf, 0),
    laborHours: asNumber(f.laborHours, 0),
    laborRevenue: asNumber(f.laborRevenue, 0),
    rentalsRevenue: asNumber(f.rentalsRevenue, 0),
    alternates: asArray<unknown>(f.alternates).map((a) => String(a)),
    bidLevel: asString(f.bidLevel),
  };
}

function normalizeProject(value: unknown, fallbackProjectId = DEMO_PROJECT_ID): ProjectRecord {
  // Blank, not the demo. A missing field means nobody entered it, and saying
  // so is the whole point - inheriting another job's customer is not a default,
  // it's a lie the estimator can't see.
  const fallback = createEmptyProject(fallbackProjectId);
  const record = isRecord(value) ? value : {};
  const takeoffRecord = isRecord(record.takeoff) ? record.takeoff : {};
  const levels = asArray<unknown>(takeoffRecord.levels);
  const normalizedLevels = levels
    .map((level, levelIndex): ProjectLevel | null => {
      if (!isRecord(level)) return null;
      const elevations = asArray<unknown>(level.elevations).map(normalizeElevation);
      return {
        levelId: asString(level.levelId, levelIndex === 0 ? DEMO_LEVEL_ID : `level-${levelIndex + 1}`),
        levelName: asString(level.levelName, levelIndex === 0 ? "Main Level" : `Level ${levelIndex + 1}`),
        elevations: elevations.length ? elevations : [createEmptyElevation()],
      };
    })
    .filter((level): level is ProjectLevel => Boolean(level));

  return {
    projectId: asString(record.projectId, fallbackProjectId),
    projectName: asString(record.projectName, fallback.projectName),
    projectAddress: asString(record.projectAddress, fallback.projectAddress),
    customer: asString(record.customer, fallback.customer),
    estimator: asString(record.estimator, fallback.estimator),
    proposalNumber: asString(record.proposalNumber, fallback.proposalNumber),
    generalContractor: asString(record.generalContractor, fallback.generalContractor),
    contactName: asString(record.contactName, fallback.contactName),
    contactEmail: asString(record.contactEmail, fallback.contactEmail),
    contactPhone: asString(record.contactPhone, fallback.contactPhone),
    onSiteContactName: asString(record.onSiteContactName),
    onSiteContactPhone: asString(record.onSiteContactPhone),
    bidDueDate: asString(record.bidDueDate, fallback.bidDueDate),
    proposalIssuedDate: asString(record.proposalIssuedDate),
    unionStatus: asString(record.unionStatus, fallback.unionStatus),
    bidStatus: (BID_STATUSES as readonly string[]).includes(record.bidStatus as string)
      ? (record.bidStatus as BidStatus)
      : fallback.bidStatus,
    bidRound: asString(record.bidRound),
    bidRoundHistory: asArray<unknown>(record.bidRoundHistory).flatMap((row) => {
      if (!isRecord(row)) return [];
      const f = isRecord(row.figures) ? row.figures : null;
      return [{
        title: asString(row.title, "Original"),
        proposalNumber: asString(row.proposalNumber),
        issuedDate: asString(row.issuedDate),
        closedAt: asString(row.closedAt),
        figures: f ? normalizeFigures(f) : null,
      }];
    }),
    proposalNumberBase: asString(record.proposalNumberBase),
    currentFigures: isRecord(record.currentFigures) ? normalizeFigures(record.currentFigures) : null,
    scopeScrubs: asArray<unknown>(record.scopeScrubs).flatMap((row) => {
      const scrub = normalizeScrubRecord(row);
      return scrub ? [scrub] : [];
    }),
    updatedAt: asString(record.updatedAt, nowIso()),
    schemaVersion: asNumber(record.schemaVersion, 2),
    /*
     * Unset stays unset. This used to coerce anything unrecognised to
     * korban-bid, which meant a cleared tier came straight back on the next
     * read - the clear looked like it worked until the page reloaded.
     */
    estimateDepth: DEPTH_ORDER.includes(record.estimateDepth as EstimateDepth)
      ? (record.estimateDepth as EstimateDepth)
      : undefined,
    takeoff: {
      levels: normalizedLevels.length ? normalizedLevels : fallback.takeoff.levels,
    },
  };
}

function normalizeProjectData(value: unknown): ProjectData {
  const record = isRecord(value) ? value : {};
  const normalized: ProjectData = {};

  Object.entries(record).forEach(([projectId, project]) => {
    normalized[projectId] = normalizeProject(project, projectId);
  });

  // An empty install starts with one blank project, not the demo. Use
  // seedDemoProject() when a populated example is actually wanted.
  if (Object.keys(normalized).length === 0) {
    normalized[DEMO_PROJECT_ID] = createEmptyProject(DEMO_PROJECT_ID);
  }

  return normalized;
}

export function getActiveProjectId() {
  if (!canUseStorage()) return DEMO_PROJECT_ID;

  const storedId = window.localStorage.getItem(ACTIVE_PROJECT_KEY);
  if (storedId) return storedId;

  window.localStorage.setItem(ACTIVE_PROJECT_KEY, DEMO_PROJECT_ID);
  return DEMO_PROJECT_ID;
}

export function setActiveProjectId(projectId: string) {
  if (!canUseStorage()) return;
  window.localStorage.setItem(ACTIVE_PROJECT_KEY, projectId || DEMO_PROJECT_ID);
}

export function getActiveElevationId() {
  if (!canUseStorage()) return DEMO_ELEVATION_ID;
  return window.localStorage.getItem(ACTIVE_ELEVATION_KEY) || DEMO_ELEVATION_ID;
}

export function setActiveElevationId(elevationId: string) {
  if (!canUseStorage()) return;
  window.localStorage.setItem(ACTIVE_ELEVATION_KEY, elevationId || DEMO_ELEVATION_ID);
}

export function getProjectData(): ProjectData {
  if (!canUseStorage()) return { [DEMO_PROJECT_ID]: createDemoProject() };

  try {
    const parsed = JSON.parse(window.localStorage.getItem(PROJECT_DATA_KEY) || "{}");
    const data = normalizeProjectData(parsed);
    window.localStorage.setItem(PROJECT_DATA_KEY, JSON.stringify(data));
    return data;
  } catch {
    const data = { [DEMO_PROJECT_ID]: createDemoProject() };
    window.localStorage.setItem(PROJECT_DATA_KEY, JSON.stringify(data));
    return data;
  }
}

export function saveProjectData(data: ProjectData) {
  if (!canUseStorage()) return;
  const next = normalizeProjectData(data);
  window.localStorage.setItem(PROJECT_DATA_KEY, JSON.stringify(next));
  announceProjects(Object.keys(next));
}

/*
 * Who is listening for a write.
 *
 * The browser is still where the work lives; this is how the server copy
 * hears about it (lib/cloudSync). Listeners are told which jobs were in the
 * write, never what changed in them, so nothing here has to know what a sync
 * is - and with nobody listening, Korban behaves exactly as it always has.
 */
type ProjectDataListener = (projectIds: string[]) => void;
const projectDataListeners = new Set<ProjectDataListener>();

export function onProjectDataChanged(fn: ProjectDataListener): () => void {
  projectDataListeners.add(fn);
  return () => { projectDataListeners.delete(fn); };
}

function announceProjects(ids: string[]) {
  projectDataListeners.forEach((fn) => {
    try { fn(ids); } catch { /* a listener's trouble is not the store's */ }
  });
}

/**
 * The server's copy, written straight in.
 *
 * Used only when signing in brings jobs down from the account: it replaces
 * what the browser holds without telling the listeners, because the server
 * already has what it just sent.
 */
export function writeProjectDataFromCloud(data: ProjectData) {
  if (!canUseStorage()) return;
  window.localStorage.setItem(PROJECT_DATA_KEY, JSON.stringify(normalizeProjectData(data)));
}

/**
 * Whether the active project was found, or something was substituted.
 *
 * The lookup falls back when the active id points at a project that is not
 * there - which is how one page shows a named job while another shows a blank
 * one, with nothing anywhere explaining the difference.
 */
export type ActiveProjectSource = "matched" | "substituted";

let lastProjectSource: ActiveProjectSource = "matched";

export function getActiveProjectSource(): ActiveProjectSource {
  return lastProjectSource;
}

export function getActiveProject(): ProjectRecord {
  const projectId = getActiveProjectId();
  const data = getProjectData();

  const matched = data[projectId];
  if (matched) {
    lastProjectSource = "matched";
    return matched;
  }

  /*
   * The active id points at nothing. Rather than hand back a blank record and
   * let every page disagree about which job is open, take the most recently
   * worked project that actually exists and make it active - so the next read
   * from anywhere agrees with this one.
   */
  lastProjectSource = "substituted";
  const candidates = Object.values(data).sort(
    (a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  );
  const project = candidates[0] ?? createEmptyProject(DEMO_PROJECT_ID);

  if (!data[project.projectId]) {
    data[project.projectId] = project;
    saveProjectData(data);
  }
  setActiveProjectId(project.projectId);

  return project;
}

/**
 * Creates a project and makes it active. The only way a bid should begin -
 * everything downstream reads the record this writes.
 */
export function createProject(projectName = ""): ProjectRecord {
  const projectId = `prj-${Date.now().toString(36)}`;
  const project = createEmptyProject(projectId, projectName);
  const data = getProjectData();
  data[projectId] = project;
  saveProjectData(data);
  setActiveProjectId(projectId);
  return project;
}

/** Merge-writes fields onto the active project. Used by the project header. */
export function updateActiveProject(updates: Partial<ProjectRecord>): ProjectRecord {
  const current = getActiveProject();
  const next = { ...current, ...updates, updatedAt: nowIso() };
  saveActiveProject(next);
  return next;
}

export function deleteProject(projectId: string) {
  const data = getProjectData();
  delete data[projectId];
  saveProjectData(data);
  // The write above lists what is left, so the one that went is named here.
  announceProjects([projectId]);
  if (getActiveProjectId() === projectId) {
    const remaining = Object.keys(data)[0];
    if (remaining) setActiveProjectId(remaining);
    else createProject();
  }
}

/** Populates the Mare Island example. Only ever called deliberately. */
export function seedDemoProject(): ProjectRecord {
  const project = createDemoProject();
  const data = getProjectData();
  data[project.projectId] = project;
  saveProjectData(data);
  setActiveProjectId(project.projectId);
  return project;
}

export function listProjects(): ProjectRecord[] {
  return Object.values(getProjectData()).sort((a, b) =>
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")
  );
}

/** First elevation of any project. Used by lists that show many at once. */
export function getFirstElevation(project: ProjectRecord): ProjectElevation | null {
  return project.takeoff.levels[0]?.elevations[0] ?? null;
}

/**
 * Replaces every entry from one source, leaving the rest alone.
 *
 * Set Scaffold changing the frame width should rewrite the frames and leave
 * the section view's brackets and the alternates' toe boards untouched. That
 * only works if each writer owns a source and never touches another's.
 */
export function writeLedgerEntries(
  elevation: ProjectElevation,
  source: string,
  entries: { partNo: string; qty: number; note?: string }[],
): ProjectElevation {
  const others = (elevation.partLedger ?? []).filter((row) => row.source !== source);
  const mine = entries
    .filter((row) => row.partNo && row.qty > 0)
    .map((row) => ({ ...row, source, qty: Math.round(row.qty) }));
  return { ...elevation, partLedger: [...others, ...mine] };
}

/**
 * The order a yard pulls material in.
 *
 * Frames first, always - they are what the job is, everything else hangs off
 * them, and they are the first thing on the truck. Then the pieces that make
 * a bay stand, then what a crew works off, then what holds it to the ground,
 * then the specials.
 *
 * Matched in order and specifically, because the prefixes overlap: BP1 and
 * BR20S both begin with B and neither is a cross brace.
 */
const PART_ORDER: RegExp[] = [
  /^F/,      // frames - FO6L, FM33, FO7CF canopy
  /^B\d/,    // cross braces - B102, B104
  /^WP/,     // planks
  /^GR/,     // guardrail
  /^BR/,     // side brackets
  /^BP/,     // base plates
  /^AL/,     // screw jacks
  /^CP/,     // coupling pins
  /^ST/,     // tubes
  /^CRA/,    // clamps
];

function partRank(partNo: string): number {
  const index = PART_ORDER.findIndex((pattern) => pattern.test(partNo));
  // Anything unrecognised sorts last rather than first, so a part Korban has
  // never seen cannot push the frames down the page.
  return index === -1 ? PART_ORDER.length : index;
}

/**
 * Every part on this elevation, one line each, sources folded together.
 *
 * Sorted the way the load list reads, not by quantity. Sorted by quantity it
 * came out in a different order on every job - and worse, in a different
 * order from the list the crew is handed, so checking one against the other
 * meant hunting line by line.
 */
export function readLedger(elevation: ProjectElevation | null): { partNo: string; qty: number }[] {
  const totals = new Map<string, number>();
  (elevation?.partLedger ?? []).forEach((row) => {
    totals.set(row.partNo, (totals.get(row.partNo) ?? 0) + row.qty);
  });
  return [...totals.entries()]
    .map(([partNo, qty]) => ({ partNo, qty }))
    .sort((a, b) => {
      const byGroup = partRank(a.partNo) - partRank(b.partNo);
      if (byGroup !== 0) return byGroup;
      // Within a group the biggest count first, then by part number so the
      // order never wobbles between two parts of equal quantity.
      return b.qty - a.qty || a.partNo.localeCompare(b.partNo);
    });
}

/** One part's count, across every source. Zero when nothing wrote it. */
export function ledgerCount(elevation: ProjectElevation | null, partNo: string): number {
  return (elevation?.partLedger ?? [])
    .filter((row) => row.partNo === partNo)
    .reduce((sum, row) => sum + row.qty, 0);
}

/**
 * Reads a dimension the way an estimator writes one.
 *
 * Lives here so every input that takes a length reads it identically. The scale
 * input once stripped every character that was not a digit or a dot, which
 * turned 21'-2" into "212" and locked the scale at two hundred and twelve feet -
 * everything measured afterwards came out ten times too large, and nothing about
 * it was visible until the numbers reached a bid.
 *
 * Accepts: 21'-2"  ·  21' 2"  ·  21'2  ·  21-2  ·  21.5'  ·  21.5  ·  254"  ·  40 ft
 */
export function parseFeetInches(raw: string): number {
  const text = (raw ?? "").trim();
  if (!text) return 0;

  const inchesOnly = text.match(/^(\d+(?:\.\d+)?)\s*(?:"|in|inches)$/i);
  if (inchesOnly) return parseFloat(inchesOnly[1]) / 12;

  // The foot mark or the dash has to be there. Without requiring one, a plain
  // decimal like 21.5 backtracks into "2 feet 1.5 inches".
  const withFootMark = text.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft\.?|feet)\s*-?\s*(\d+(?:\.\d+)?)\s*(?:"|in|inches)?$/i);
  if (withFootMark) {
    const inches = parseFloat(withFootMark[2]);
    if (inches < 12) return parseFloat(withFootMark[1]) + inches / 12;
  }

  const dashed = text.match(/^(\d+)\s*-\s*(\d+(?:\.\d+)?)\s*(?:"|in|inches)?$/i);
  if (dashed) {
    const inches = parseFloat(dashed[2]);
    if (inches < 12) return parseFloat(dashed[1]) + inches / 12;
  }

  const feetOnly = text.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft\.?|feet)?$/i);
  if (feetOnly) return parseFloat(feetOnly[1]);

  return 0;
}

/** Bay lengths a fixed cross brace is made in. Anything else is a bastard bay. */
export const STANDARD_BAY_LENGTHS = [4, 5, 6, 7, 8, 10];

/**
 * The cross brace for a bay, which depends on two things, not one.
 *
 * A brace part number carries the bay length and the frame height it braces:
 * B104 is a ten-foot bay on a 6'-4" frame, B102 the same bay on a 3' frame.
 * The 02 series is for 3' frames; 5' and 6'-4" frames both take the 04 series.
 *
 * This matters because a leg is rarely one height all the way up. One 6'-4"
 * plus one 3' takes a B104 and a B102, not two of either - so braces are
 * counted jump by jump against that jump's frame, never as one part times a
 * total. Getting this wrong put the wrong brace on every mixed-makeup job.
 */
export function braceForBay(bayLengthFt: number, frameHeightFt: number): string {
  const series = frameHeightFt < 4 ? "2" : "4";
  const length =
    bayLengthFt >= 10 ? "10" :
    bayLengthFt >= 8 ? "8" :
    bayLengthFt >= 7 ? "7" :
    bayLengthFt >= 6 ? "6" :
    bayLengthFt >= 5 ? "5" : "4";
  return `B${length}${series}`;
}

/** True when a bay can be closed with a fixed brace rather than guardrail. */
export function isStandardBay(bayLengthFt: number, tolerance = 0.1): boolean {
  return STANDARD_BAY_LENGTHS.some((len) => Math.abs(len - bayLengthFt) <= tolerance);
}

/** The largest standard bay that fits inside a distance. Null if none does. */
export function largestBayWithin(distanceFt: number): number | null {
  const fits = STANDARD_BAY_LENGTHS.filter((len) => len <= distanceFt + 0.1);
  return fits.length ? Math.max(...fits) : null;
}

/**
 * Lays a section out against a traced wall.
 *
 * The scaffold runs plumb. The wall does not - it steps in and out, and every
 * time it steps back further than a worker can reach, something has to carry
 * the deck in to it. That is the whole of this function: put the leg one foot
 * off the outermost face of the finished wall, stack the frames the plan
 * already decided on, and bracket whatever the wall leaves behind.
 *
 * It reads material rather than deciding it. The brackets here are the ones
 * the floor plan already established; if the profile implies one the plan did
 * not produce, that is worth an estimator's eye, not a silent addition.
 *
 * Returns pieces in section-view units - the same space the profile was
 * traced in - so nothing has to know what the zoom is.
 */
export function layoutSection(options: {
  /** The traced outer profile, bottom to top, in page units. */
  profile: { x: number; y: number }[];
  pageUnitsPerFoot: number;
  /** Frames per leg, from the plan. */
  frameTall: number;
  frameHeightFt?: number;
  scaffoldWidthFt: number;
  planksPerDeck: number;
  /** Which side of the profile the scaffold stands on. */
  side?: "left" | "right";
  /**
   * The height of each jump, bottom first. A real leg mixes 6'-4", 5' and 3'
   * frames to land the deck where it needs to be; without this every jump is
   * drawn 6'-4" and the section overshoots the wall it is meant to fit.
   */
  jumpHeightsFt?: number[];
  /** How far down the deck sits from the top of a band, and the jack travel that makes up the rest. Backend's numbers. */
  workerReachFt?: number;
  screwJackMaxIn?: number;
}): SectionDraftingItem[] {
  const {
    profile, pageUnitsPerFoot: puf,
    frameHeightFt = 6.333, scaffoldWidthFt, planksPerDeck, side = "left",
    workerReachFt = DEFAULT_WORKER_REACH_FT, screwJackMaxIn = DEFAULT_SCREW_JACK_MAX_IN,
  } = options;
  const jumpsFt = options.jumpHeightsFt && options.jumpHeightsFt.length > 0
    ? options.jumpHeightsFt
    : Array.from({ length: Math.max(0, options.frameTall) }, () => frameHeightFt);
  const frameTall = jumpsFt.length;

  if (profile.length < 2 || puf <= 0 || frameTall <= 0) return [];
  const frameParts = partsForConfiguration(scaffoldWidthFt, 10);
  const partForHeight = (h: number) =>
    h >= 6 ? frameParts.frame : h >= 4.5 ? frameParts.frame5 : frameParts.frame3;

  const dir = side === "left" ? -1 : 1;
  const standoff = 1 * puf;
  const maxReach = (20 / 12) * puf;
  const frameW = scaffoldWidthFt * puf;

  // The outermost face is what the leg is set off. Everything behind it is
  // something a bracket has to reach.
  const faces = profile.map((p) => p.x);
  /*
   * The outermost face is the one nearest the scaffold. With the scaffold on
   * the left the building is to the right, so that is the SMALLEST x.
   *
   * This was inverted - it took the largest x, the deepest recess - so the leg
   * stood a foot off the back of the wall, everything that projected sat past
   * it, and a bracket was drawn at every jump. That one sign was the flipped
   * look and the brackets everywhere.
   */
  const outerFace = dir === -1 ? Math.min(...faces) : Math.max(...faces);
  const legFace = outerFace + dir * standoff;

  const grade = Math.max(...profile.map((p) => p.y));
  const items: SectionDraftingItem[] = [];
  const add = (item: Omit<SectionDraftingItem, "id" | "source">) =>
    items.push({
      ...item,
      id: `k-${item.kind}-${item.level}-${items.length}`,
      source: "korban",
    });

  /**
   * Where the wall face sits at a given height up the section.
   *
   * Above or below the traced profile it holds the nearest traced point
   * rather than snapping back to the outermost face - a parapet above the
   * last point traced is still the wall the scaffold is standing against, and
   * pretending otherwise made brackets disappear at the top of a run.
   */
  function faceAt(y: number): number {
    let best: number | null = null;
    let bestGap = Infinity;
    for (let i = 0; i < profile.length - 1; i++) {
      const a = profile[i], b = profile[i + 1];
      const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
      if (y < lo - 1 || y > hi + 1) continue;
      const t = Math.abs(b.y - a.y) < 1e-6 ? 0 : (y - a.y) / (b.y - a.y);
      const x = a.x + (b.x - a.x) * t;
      const gap = Math.abs(x - legFace);
      if (gap < bestGap) { bestGap = gap; best = x; }
    }
    if (best !== null) return best;

    let nearest = profile[0];
    let nearestDy = Math.abs(profile[0].y - y);
    profile.forEach((p) => {
      const dy = Math.abs(p.y - y);
      if (dy < nearestDy) { nearestDy = dy; nearest = p; }
    });
    return nearest.x;
  }

  /** How far back the wall sits from the main leg at a height, toward the building. */
  const gapAt = (y: number) => (faceAt(y) - legFace) * -dir;

  /*
   * The recessed stretches of wall, found before a single deck is decided.
   *
   * A stretch is recessed where the wall falls further back than a worker on
   * the main deck can reach. Knowing each stretch whole - how tall, how deep,
   * where it starts - is what the rules below need; deciding deck by deck
   * without it put brackets into places nobody could stand.
   */
  type Band = { top: number; bottom: number; deepest: number; faceX: number };
  const topOfWall = Math.min(...profile.map((p) => p.y));
  const step = puf * 0.25;
  const bands: Band[] = [];
  let open: Band | null = null;
  /*
   * A band is one face of wall, not one recessed stretch. Two setbacks of
   * different depth, one above the other, are two bands - the upper one stands
   * on the ledge the lower one makes. Joined, a second run was put at grade
   * inside the lower projection.
   */
  const faceTolerance = (8 / 12) * puf;
  for (let y = grade; y >= topOfWall - 1e-6; y -= step) {
    const g = gapAt(y);
    const face = faceAt(y);
    if (g > maxReach + 1e-6) {
      if (open && Math.abs(face - open.faceX) > faceTolerance) { bands.push(open); open = null; }
      if (!open) open = { top: y, bottom: y, deepest: g, faceX: face };
      else {
        open.top = y;
        if (g > open.deepest) open.deepest = g;
      }
    } else if (open) { bands.push(open); open = null; }
  }
  if (open) bands.push(open);
  // Pull each band's ends onto the traced corners, so a ledge is where the
  // wall actually steps rather than a quarter-foot off it.
  const cornerYs = profile.map((p) => p.y);
  const onCorner = (y: number) => {
    let best = y, bestD = step * 2;
    cornerYs.forEach((c) => { const d = Math.abs(c - y); if (d < bestD) { bestD = d; best = c; } });
    return best;
  };
  bands.forEach((band) => { band.top = onCorner(band.top); band.bottom = onCorner(band.bottom); });
  const bandAt = (y: number) => bands.find((b) => y >= b.top - 1e-6 && y <= b.bottom + 1e-6);

  /*
   * Under ten feet there is nowhere to stand. A bracket into a recess shorter
   * than that puts a man on it with the soffit at his head - it is a setback,
   * but it is not a place anyone can work from, so it gets nothing.
   */
  /*
   * Under eight feet there is nowhere to stand - a man on a bracket in it has
   * the soffit at his head, so the stretch gets nothing and is reached from the
   * deck or the ground.
   */
  const MIN_ACCESS_FT = 8;
  /** Never narrower than a 3' frame, however tight the ledge. */
  const MIN_RUN_WIDTH_FT = 3;
  /** How far the run may sit off the recessed face before it needs a bracket. */
  const MAX_OFFSET_FT = 18 / 12;
  /** How far a worker can reach off the edge of a deck. */
  const WORK_REACH_FT = 20 / 12;
  const BRACKETS = [
    { part: "BR12S", ft: 1 },
    { part: "BR20S", ft: 20 / 12 },
    { part: "BR30S", ft: 2.5 },
  ];
  /*
   * The smallest bracket that brings the deck within a worker's reach of the
   * wall. Rounding up to the next size instead put a 30" bracket on a 2'
   * setback and left the deck 6" off the wall - closer than the foot it is
   * meant to keep. Smallest-that-reaches keeps it between one foot and 1'-8".
   */
  const bracketFor = (gapFt: number) =>
    BRACKETS.find((b) => gapFt - b.ft <= WORK_REACH_FT + 1e-6) ?? null;

  /** Where the main run's decks landed, so a second run can be bridged to them. */
  const mainDecks: number[] = [];
  let bottom = grade;
  for (let jump = 0; jump < frameTall; jump++) {
    const jumpFt = jumpsFt[jump];
    const top = bottom - jumpFt * puf;
    mainDecks.push(top);

    add({ kind: "frame", variant: partForHeight(jumpFt), level: jump, x: legFace, y: top, label: String(jumpFt) });
    for (let plank = 0; plank < planksPerDeck; plank++) {
      add({
        kind: "plank", variant: "WP10", level: jump,
        x: legFace + dir * (plank * (frameW / planksPerDeck)), y: top,
      });
    }

    const band = bandAt(top);
    if (band) {
      const bandFt = (band.bottom - band.top) / puf;
      const bracket = bracketFor(gapAt(top) / puf);
      if (bandFt >= MIN_ACCESS_FT && bracket) {
        add({ kind: "bracket", variant: bracket.part, level: jump, x: legFace, y: top });
        /*
         * The boards the bracket carries - a 12" takes one, a 20" two, a 30"
         * three. They are real material, so they are pieces, not decoration.
         * Each board's width rides in its label; they run from the leg toward
         * the wall, the way the bracket does.
         */
        const boards = bracket.part === "BR12S" ? 1 : bracket.part === "BR20S" ? 2 : 3;
        const boardFt = bracket.ft / boards;
        for (let k = 0; k < boards; k++) {
          add({
            kind: "plank", variant: "WP10", level: jump,
            x: legFace - dir * (k + 1) * boardFt * puf, y: top,
            label: String(boardFt),
          });
        }
      }
      // Shorter than ten feet: nothing. Beyond any bracket: the run below.
    }
    bottom = top;
  }

  add({ kind: "guardrail", variant: "GR10", level: frameTall - 1, x: legFace, y: bottom });
  add({ kind: "jack", variant: "AL1S", level: 0, x: legFace, y: grade });

  /*
   * A setback too deep to bracket gets a run of its own.
   *
   * It stands on the ledge at the foot of the setback, a foot off the recessed
   * face, and goes up the height of it - a second leg rather than a bracket
   * reaching for a wall it cannot get within a foot of. If the setback is
   * shallow enough that the two runs would overlap, the second is pushed hard
   * against the first, which is how a double run is built.
   */
  bands.forEach((band, bandIndex) => {
    const bandFt = (band.bottom - band.top) / puf;
    // Anywhere a man can stand that no bracket reaches. Height is not the
    // question - depth is; a short setback still gets a run, tied back.
    if (bandFt < MIN_ACCESS_FT || bracketFor(band.deepest / puf)) return;

    const faceX = faceAt((band.top + band.bottom) / 2);

    /*
     * The shelf this run stands on, and how it sits on it.
     *
     * A narrow ledge never gets a narrower frame - 3' is the shortest made. It
     * gets a 3' frame whose back leg hangs off the shelf and is clamped to the
     * main run's inner leg instead. The offset off the wall may open as far as
     * 18" if that lands the back leg on the shelf rather than leaving it in the
     * air; past 18" a bracket carries the front instead.
     */
    const faceBelow = faceAt(Math.min(grade, band.bottom + step));
    const ledgeFt = Math.abs(faceBelow - faceX) / puf;

    /*
     * Where the run sits.
     *
     * If the ledge can take the frame with a foot off the wall, the run stands
     * on it and needs nothing else. Only when it cannot does the back leg
     * float - and then it is clamped to the main run's inner leg, which fixes
     * where the frame sits: the front leg lands one frame width off the main
     * leg and the offset off the wall is whatever is left. Up to 18" that is
     * fine; past 18" a bracket carries the front in.
     *
     * Never a frame narrower than 3', however tight the ledge.
     */
    const widthFt = ledgeFt >= scaffoldWidthFt + 1 ? scaffoldWidthFt : MIN_RUN_WIDTH_FT;
    const runW = widthFt * puf;
    const runParts = partsForConfiguration(widthFt, 10);
    const runPartFor = (h: number) =>
      h >= 6 ? runParts.frame : h >= 4.5 ? runParts.frame5 : runParts.frame3;

    /*
     * Three ways it can sit, and the wall decides which.
     *
     *   The ledge takes the whole frame with a foot to spare: it stands on it.
     *   The ledge takes the front leg but not the back: the front leg still
     *     sits a foot off the wall and the back one hangs, tied back to the
     *     main run's inner leg. Clamping back is the tie, not the position -
     *     butting the frame against the main leg instead left its front four
     *     feet off the wall it was built to reach.
     *   No ledge worth the name: the frame hangs off the main leg entirely and
     *     a bracket carries its front in to the wall.
     */
    // A setback that runs to the ground has no ledge and needs none - the run
    // stands on the ground like any other.
    const onGround = Math.abs(band.bottom - grade) < step * 2;
    const standsOnLedge = onGround || ledgeFt >= widthFt + 1;
    const bearsFrontLeg = ledgeFt >= 1;
    let secondLeg: number;
    let offsetFt: number;
    if (standsOnLedge || bearsFrontLeg) {
      secondLeg = faceX + dir * standoff;
      offsetFt = 1;
    } else {
      secondLeg = legFace - dir * runW;
      offsetFt = Math.abs(faceX - secondLeg) / puf;
    }
    const floating = !standsOnLedge;
    const frontBracket = offsetFt > MAX_OFFSET_FT + 1e-6 ? bracketFor(offsetFt) : null;

    const deckFt = Math.max(0, bandFt - workerReachFt);
    const makeup = computeFrameMakeup(deckFt, screwJackMaxIn);
    const heights: number[] = [];
    [...makeup.pieces].sort((m, n) => n.size - m.size)
      .forEach((piece) => { for (let i = 0; i < piece.qty; i++) heights.push(piece.size); });
    if (heights.length === 0) return;

    /*
     * A run on a building stands on the ledge, not below it.
     *
     * At grade the jack and plate bed down into the ground, so they are drawn
     * below the line. On a ledge there is nothing to bed into - the plate sits
     * on the slab and the frame starts above it.
     */
    const JACK_FT = 0.75;
    const base = 100 * (bandIndex + 1);
    let floor = onGround ? band.bottom : band.bottom - JACK_FT * puf;
    heights.forEach((h, j) => {
      const top = floor - h * puf;
      add({ kind: "frame", variant: runPartFor(h), level: base + j, x: secondLeg, y: top, label: String(h) });
      const runBoards = Math.max(1, Math.round(planksPerDeck * (widthFt / Math.max(scaffoldWidthFt, 0.1))));
      for (let plank = 0; plank < runBoards; plank++) {
        add({
          kind: "plank", variant: "WP10", level: base + j,
          x: secondLeg + dir * (plank * (runW / runBoards)), y: top,
          label: String(widthFt / runBoards),
        });
      }
      /*
       * A back leg with no shelf under it is tied to the main run's inner leg
       * rather than left standing on nothing. One tube, and a tube is always
       * two clamps.
       */
      if (floating) {
        const spanFt = Math.abs((secondLeg + dir * runW) - legFace) / puf;
        add({
          kind: "tube", variant: spanFt <= 4 ? "ST4SG" : spanFt <= 6 ? "ST6SG" : "ST8SG",
          level: base + j, x: secondLeg + dir * runW, y: top,
          label: String(Math.max(spanFt, 0.5)),
        });
      }
      // Too far off the face to reach it: the front is carried by a bracket.
      if (frontBracket) {
        add({ kind: "bracket", variant: frontBracket.part, level: base + j, x: secondLeg, y: top });
      }
      floor = top;
    });
    add({ kind: "guardrail", variant: "GR10", level: base + heights.length - 1, x: secondLeg, y: floor, label: String(widthFt) });
    add({
      kind: "jack", variant: "AL1S", level: base, x: secondLeg, y: band.bottom,
      // Where it bears, so the drawing knows which way to build it.
      label: `${widthFt}|${onGround ? "ground" : "ledge"}`,
    });

    /*
     * Planks bridging the two runs.
     *
     * Where a deck on this run lands level with one on the main run, boards
     * carry across the gap between them - that is what makes a double run one
     * working surface rather than two a step apart.
     */
    const boardFt = 1;
    const secondBack = secondLeg + dir * runW;
    const gapFt = Math.abs(legFace - secondBack) / puf;
    if (gapFt > 0.25) {
      const near = (y: number) => mainDecks.find((m) => Math.abs(m - y) <= puf);
      const decks: number[] = [];
      let f = onGround ? band.bottom : band.bottom - JACK_FT * puf;
      heights.forEach((h) => { f -= h * puf; decks.push(f); });
      decks.forEach((y, j) => {
        const mate = near(y);
        if (mate === undefined) return;
        const boards = Math.max(1, Math.round(gapFt / boardFt));
        for (let k = 0; k < boards; k++) {
          add({
            kind: "plank", variant: "WP10", level: base + j,
            x: secondBack + dir * ((k + 1) * (gapFt / boards)) * puf,
            y: mate,
            label: String(gapFt / boards),
          });
        }
      });
    }
  });

  return items;
}

/** Which frame, plank, brace and rail a given configuration calls for. */
export function partsForConfiguration(scaffoldWidth: number, bayLengthFt: number) {
  const frame =
    scaffoldWidth >= 5 ? "FO6L" : scaffoldWidth >= 3.5 ? "FO6L42" : "FO6L3";
  const frame5 =
    scaffoldWidth >= 5 ? "FM5" : scaffoldWidth >= 3.5 ? "FO5L42" : "FO5L3";
  const frame3 =
    scaffoldWidth >= 5 ? "FM3" : scaffoldWidth >= 3.5 ? "FM342" : "FM33";
  // Braces below assume a full-height frame. Mixed makeups resolve per jump
  // through braceForBay, which is what Set Scaffold uses.
  const brace = braceForBay(bayLengthFt, 6.333);
  const braceShort = braceForBay(bayLengthFt, 3);
  const guardrail = bayLengthFt >= 10 ? "GR10" : bayLengthFt >= 8 ? "GR8" : bayLengthFt >= 7 ? "GR7" : "GR5";
  const plank = bayLengthFt >= 10 ? "WP10" : bayLengthFt >= 8 ? "WP8" : "WP7";
  return { frame, frame5, frame3, brace, braceShort, guardrail, plank };
}

export function saveActiveProject(project: ProjectRecord) {
  const normalizedProject = normalizeProject(project, project.projectId);
  const data = getProjectData();
  const projectId = normalizedProject.projectId || getActiveProjectId();

  data[projectId] = {
    ...normalizedProject,
    projectId,
    updatedAt: nowIso(),
  };

  setActiveProjectId(projectId);
  saveProjectData(data);
}

/**
 * Why the active elevation is what it is.
 *
 * The lookup used to fall through to a fresh demo elevation without saying so,
 * which meant a page could show an empty takeoff on a job that had one and
 * nothing anywhere explained it. This records which branch was taken so a
 * page can say "reading a blank elevation" rather than just looking broken.
 */
export type ActiveElevationSource = "matched" | "first-available" | "fallback";

let lastElevationSource: ActiveElevationSource = "matched";

export function getActiveElevationSource(): ActiveElevationSource {
  return lastElevationSource;
}

export function getActiveElevation(): ProjectElevation {
  const project = getActiveProject();
  const activeElevationId = getActiveElevationId();
  const allElevations = project.takeoff.levels.flatMap((level) => level.elevations);

  const matched = allElevations.find((item) => item.elevationId === activeElevationId);
  if (matched) { lastElevationSource = "matched"; return matched; }

  const first = project.takeoff.levels[0]?.elevations[0];
  if (first) { lastElevationSource = "first-available"; return first; }

  lastElevationSource = "fallback";
  return createEmptyElevation();
}

export function saveActiveElevation(elevation: ProjectElevation) {
  const project = getActiveProject();
  const currentLevel = project.takeoff.levels[0] ?? {
    levelId: DEMO_LEVEL_ID,
    levelName: "Main Level",
    elevations: [],
  };
  const normalizedElevation = normalizeElevation(elevation);
  setActiveElevationId(normalizedElevation.elevationId);
  const elevationIndex = currentLevel.elevations.findIndex(
    (item) => item.elevationId === normalizedElevation.elevationId || item.elevationName === normalizedElevation.elevationName,
  );
  const nextElevations = [...currentLevel.elevations];

  if (elevationIndex >= 0) {
    nextElevations[elevationIndex] = normalizedElevation;
  } else {
    nextElevations.unshift(normalizedElevation);
  }

  const nextLevels = [...project.takeoff.levels];
  nextLevels[0] = {
    ...currentLevel,
    levelName: normalizedElevation.levelName ?? currentLevel.levelName,
    elevations: nextElevations,
  };

  saveActiveProject({
    ...project,
    takeoff: {
      levels: nextLevels,
    },
  });
}

/**
 * Saves just the optional Elevation Breakdown rows for the active
 * elevation, without touching linearFeet, quantityEngine, or any
 * overlay geometry. This is the dedicated save path for Takeoff
 * Workspace's "Elevation Breakdown (Optional)" section — deliberately
 * separate from saveActiveElevation's main takeoff flow.
 */
export function saveElevationBreakdown(rows: StoredElevationBreakdownRow[]) {
  const current = getActiveElevation();
  saveActiveElevation({
    ...current,
    elevationBreakdown: rows,
  });
}

/**
 * Saves a partial update to just the active elevation's sectionView
 * block (e.g. scaffoldSide toggle, draftingAdditions) without touching
 * linearFeet, quantityEngine, or overlay geometry.
 */
/**
 * Saves courtyards (and optionally the include-in-totals flag) for the
 * active elevation without touching linearFeet, quantityEngine, or any
 * overlay geometry — a dedicated path, same pattern as saveSectionView.
 */
export function saveCourtyards(courtyards: StoredCourtyard[], includeCourtyards?: boolean) {
  const current = getActiveElevation();
  saveActiveElevation({
    ...current,
    courtyards,
    includeCourtyards: includeCourtyards ?? current.includeCourtyards,
  });
}

/** Toggles whether courtyard quantities roll into project totals. */
export function setIncludeCourtyards(include: boolean) {
  const current = getActiveElevation();
  saveActiveElevation({ ...current, includeCourtyards: include });
}

/**
 * Sums scaffold quantities across every face of every courtyard on an
 * elevation. Returns zeros when there are no courtyards, so callers can
 * add this unconditionally and let the toggle decide whether to use it.
 */
/** Sets the estimate depth on the active project. */
export function setEstimateDepth(depth: EstimateDepth) {
  const project = getActiveProject();
  saveActiveProject({ ...project, estimateDepth: depth });
}

/**
 * The tier this job is being bid at, with a usable answer either way.
 *
 * Falls back to quick-bid, not korban-bid. A job with no tier on record has
 * either just been created or just been reset, and in both cases the next
 * thing that happens is somebody starting a bid - which starts at the
 * shallowest tier and goes deeper as the information improves, never the
 * reverse. Opening Takeoff on Korban Bid after a reset put an estimator in
 * the one tier that needs a drawing they have not got.
 *
 * Jobs made before the tiers existed are unaffected: the normalizer keeps any
 * real value it finds, so only a genuinely absent tier reaches this line.
 */
export function getEstimateDepth(): EstimateDepth {
  try {
    return getActiveProject().estimateDepth ?? "quick-bid";
  } catch {
    return "quick-bid";
  }
}

/**
 * Whether a tier was actually picked, as opposed to read as a default.
 *
 * getEstimateDepth() always hands back a usable tier so callers can get on
 * with laying out a page. This is the other question - is there a choice on
 * record - which is what a badge should be asking before it names one.
 */
export function isEstimateDepthChosen(): boolean {
  try {
    return DEPTH_ORDER.includes(getActiveProject().estimateDepth as EstimateDepth);
  } catch {
    return false;
  }
}

/**
 * Forgets which tier this job was bid at.
 *
 * Paired with clearElevationTakeoff: the tier was chosen to suit work that
 * no longer exists, so leaving it behind states something the job cannot
 * back up. The next tier choice in Takeoff writes it again.
 */
export function clearEstimateDepth() {
  const project = getActiveProject();
  const next = { ...project };
  delete next.estimateDepth;
  saveActiveProject(next);
}

/**
 * A layout drawn in Design Space and sent to a Quick Bid.
 *
 * The Quick Bid normally works its counts out from sides typed in. A layout
 * arrives already counted - every run set out leg by leg, edits included - so
 * its frames and planks are the job's frames and planks, and the Quick Bid's
 * part in it is the arithmetic that follows from them. Kept inside the
 * elevation's quickBid record, which every tier snapshot already carries.
 */
export type QuickBidLayoutRun = {
  label: string; lengthFt: number; heightFt: number; bayFt: number; widthFt: number;
  legs: number; bays: number; frames: number; planks: number;
};
export type QuickBidLayout = {
  draftId: string; name: string; sentAt: string;
  runs: QuickBidLayoutRun[];
  lengthFt: number; legs: number; bays: number; frames: number; planks: number;
};

/** The layout on an elevation, if it came from Design Space. Null for a typed Quick Bid. */
export function quickBidLayoutOf(
  elevation: { quickBid?: Record<string, unknown> | null } | null | undefined,
): QuickBidLayout | null {
  const layout = (elevation?.quickBid as { layout?: unknown } | null | undefined)?.layout;
  if (!isRecord(layout) || !Array.isArray(layout.runs) || layout.runs.length === 0) return null;
  if (!(asNumber(layout.frames, 0) > 0)) return null;
  return layout as unknown as QuickBidLayout;
}

/**
 * Puts a layout's own counts in place of counts worked out from its lengths.
 *
 * Frames, planks, legs and bays are the layout's. Everything that hangs off
 * them - braces and rail by the bay, pins by the frame, a plate and a jack
 * under each leg - is carried across in proportion, so the load list is
 * complete and agrees with the drawing it came from.
 */
export function applyLayoutCounts<T extends {
  bayCount: number; legCount: number; frameCount: number; plankCount: number;
  crossBraceCount: number; guardrailCount: number; couplingPinCount: number;
  basePlateCount: number; screwJackCount: number;
}>(counts: T, layout: QuickBidLayout): T {
  const perBay = counts.bayCount > 0 ? layout.bays / counts.bayCount : 1;
  const perFrame = counts.frameCount > 0 ? layout.frames / counts.frameCount : 1;
  return {
    ...counts,
    frameCount: layout.frames,
    plankCount: layout.planks,
    legCount: layout.legs,
    bayCount: layout.bays,
    crossBraceCount: Math.round(counts.crossBraceCount * perBay),
    guardrailCount: Math.round(counts.guardrailCount * perBay),
    couplingPinCount: Math.round(counts.couplingPinCount * perFrame),
    basePlateCount: layout.legs,
    screwJackCount: layout.legs,
  };
}

export type ElevationOnlyTotals = {
  linearFeet: number;
  bayCount: number;
  legCount: number;
  frameTall: number;
  frameCount: number;
  plankCount: number;
  crossBraceCount: number;
  guardrailCount: number;
  basePlateCount: number;
  screwJackCount: number;
  couplingPinCount: number;
  avgHeightFt: number;
  areaCount: number;
};

/**
 * Quantities derived from gripped elevation areas alone, with no plan
 * geometry — the calculation path behind Quick Bid.
 *
 * The math is the same as the plan-based path: bays from linear feet
 * divided by bay length, legs from bays, and frames per leg from
 * (height − worker reach) stacked in real frame sizes. The only
 * difference is where linear feet comes from — summed gripped areas
 * rather than a traced perimeter. Each gripped area is treated as its
 * own run, which is why bays and legs accumulate per area rather than
 * being computed from one total.
 */
export function computeElevationOnlyTotals(
  elevation: ProjectElevation | null,
  opts?: {
    bayLengthFt?: number;
    workerReachHeight?: number;
    plankCountPerBay?: number;
    screwJackMaxExtensionIn?: number;
    includeCourtyards?: boolean;
    /**
     * The company's own material rules.
     *
     * This path used the hardcoded defaults while calculateQuantityEngine
     * took the company's, so a yard that braces every other bay saw its rule
     * honoured on one screen and ignored on the next. Passed through now, and
     * the defaults still apply when a caller has none to give.
     */
    materialRules?: Partial<typeof MATERIAL_RULE_DEFAULTS>;
  },
): ElevationOnlyTotals {
  const bayLen = Math.max(1, opts?.bayLengthFt ?? elevation?.scaffoldInput?.standardBayLength ?? 10);
  const reach = Math.max(0, opts?.workerReachHeight ?? DEFAULT_WORKER_REACH_FT);
  const ppb = Math.max(0, opts?.plankCountPerBay ?? planksPerBayForWidth(elevation?.scaffoldInput?.scaffoldWidth ?? 3));
  const jackMax = opts?.screwJackMaxExtensionIn ?? DEFAULT_SCREW_JACK_MAX_IN;

  type Run = { lf: number; heightFt: number };
  const runs: Run[] = [];

  for (const eh of (elevation?.overlayGeometry?.elevationHeights ?? []) as any[]) {
    for (const a of (eh?.areas ?? []) as any[]) {
      const lf = asNumber(a?.lf, 0), h = asNumber(a?.heightFt, 0);
      if (lf > 0 && h > 0) runs.push({ lf, heightFt: h });
    }
  }

  if (opts?.includeCourtyards ?? elevation?.includeCourtyards ?? true) {
    for (const cy of elevation?.courtyards ?? []) {
      for (const face of cy.faces) {
        for (const a of (face.areas ?? []) as any[]) {
          const lf = asNumber(a?.lf, 0), h = asNumber(a?.heightFt, 0);
          if (lf > 0 && h > 0) runs.push({ lf, heightFt: h });
        }
      }
    }
  }

  let linearFeet = 0, bayCount = 0, legCount = 0, frameCount = 0, plankCount = 0, heightSum = 0;
  let crossBraceCount = 0, guardrailCount = 0, couplingPinCount = 0;
  let maxFrameTall = 0;

  /*
   * Every run goes through the one engine.
   *
   * This counted bays, legs, frames, planks, braces, rails and pins itself -
   * the same arithmetic calculateQuantityEngine already does, written a
   * second time a few hundred lines away. Identical today, as it happens;
   * the danger was never that they disagreed but that nothing stopped them
   * from starting to. A rule changed in one and not the other, and a job
   * would price one way on the Estimate and another on the load list with
   * no way to see which was right.
   *
   * One run at a time, because each face has its own height - a stepped
   * building measured at its tallest wall is a building measured wrong.
   */
  for (const run of runs) {
    const engine = calculateQuantityEngine({
      linearFeet: run.lf,
      wallHeight: run.heightFt,
      standardBayLength: bayLen,
      scaffoldWidth: elevation?.scaffoldInput?.scaffoldWidth ?? 3,
      frameHeight: elevation?.scaffoldInput?.frameHeight ?? 6.333,
      plankCountPerBay: ppb,
      bracePattern: elevation?.scaffoldInput?.bracePattern ?? "Every Bay",
      wallOffset: elevation?.scaffoldInput?.wallOffset ?? 1,
      workerReachHeight: reach,
      screwJackMaxExtensionIn: jackMax,
      crossBracesPerBayPerLift: opts?.materialRules?.crossBracesPerBayPerLift,
      guardrailTopPerBay: opts?.materialRules?.guardrailTopPerBay,
      guardrailIntermediatePerBay: opts?.materialRules?.guardrailIntermediatePerBay,
      couplingPinsPerFrame: opts?.materialRules?.couplingPinsPerFrame,
    });
    const tall = Math.max(1, engine.frameTall);
    linearFeet += run.lf;
    bayCount += engine.bayCount;
    legCount += engine.legCount;
    frameCount += engine.frameCount;
    plankCount += engine.plankCount;
    crossBraceCount += engine.crossBraceCount;
    guardrailCount += engine.guardrailCount;
    couplingPinCount += engine.couplingPinCount;
    heightSum += run.heightFt;
    if (tall > maxFrameTall) maxFrameTall = tall;
  }

  const totals: ElevationOnlyTotals = {
    linearFeet: parseFloat(linearFeet.toFixed(1)),
    bayCount,
    legCount,
    frameTall: maxFrameTall,
    frameCount,
    plankCount,
    crossBraceCount,
    guardrailCount,
    couplingPinCount,
    basePlateCount: legCount,
    screwJackCount: legCount,
    avgHeightFt: runs.length ? parseFloat((heightSum / runs.length).toFixed(1)) : 0,
    areaCount: runs.length,
  };
  /* A layout from Design Space was counted leg by leg. Its counts stand, on
     every screen that totals the job, rather than a recount from its lengths. */
  const layout = quickBidLayoutOf(elevation);
  return layout && runs.length > 0 ? applyLayoutCounts(totals, layout) : totals;
}

/**
 * A plain-language account of what the current depth covers and what it
 * doesn't — written the way a competent estimator would report to a
 * manager: direct, specific, honest about uncertainty, and clear about
 * what the next stage would resolve.
 */
export function buildPhaseReport(elevation: ProjectElevation | null, depth: EstimateDepth, totals?: ElevationOnlyTotals) {
  const t = totals ?? computeElevationOnlyTotals(elevation);
  /* A portion is part of a level, not another level. */
  const levelRows = (elevation?.overlayGeometry?.fullOverlayRows ?? []).filter(r => r.portionOf == null);
  const levelCount = levelRows.length;
  const tracedLevels = levelRows.filter(r => r.points.length >= 3).length;
  const courtyardCount = elevation?.courtyards?.length ?? 0;

  if (depth === "quick-bid") {
    /*
     * Quick Bid is typed, so it is described in the words of typing.
     *
     * This spoke of areas gripped and told the estimator to grip the areas
     * that need coverage - a gesture this tier does not have and a screen it
     * never visits. Reporting work in the language of a different tier reads
     * as software that does not know which of its own screens you are on.
     */
    const sides = t.areaCount;
    const covered = sides > 0
      ? `${sides} side${sides === 1 ? "" : "s"} entered, ${t.linearFeet.toLocaleString()} LF total, averaging ${t.avgHeightFt}' tall${courtyardCount ? `, including ${courtyardCount} courtyard${courtyardCount === 1 ? "" : "s"}` : ""}. That's enough for a budget number.`
      : `No dimensions yet, so there's no number to give you. Give each side a length and a height and this fills in.`;
    return {
      headline: "Quick Bid",
      covered,
      /*
       * What a typed bid genuinely cannot know. The old list claimed there
       * was no layout drawing to hand a foreman, which stopped being true
       * the day Quick Bid started drawing the building from its own lengths.
       */
      gaps: sides > 0 ? [
        "How these walls actually connect at the corners - inside and outside corners carry different material.",
        "Whether any wall steps back at height, which would mean brackets or a second run.",
        "Anything the plans show that the four lengths do not - setbacks, pop-outs, courtyards.",
      ] : [],
      /*
       * No nudge toward Full Bid. An estimator on this tier chose it, usually
       * because a budget number is what was asked for - and being told to go
       * and do the job properly is not advice, it is a reprimand.
       */
      nextStep: "",
    };
  }

  if (depth === "full-bid") {
    /*
     * Full Bid measures with the highlighter, not by tracing.
     *
     * This branch used to ask for traced levels and talk about plan geometry -
     * a Korban Bid's vocabulary - so a job with its faces swiped was told it
     * had done nothing. A stroke is a run: it knows its own length and height,
     * and it deliberately absorbs whatever the wall does inside it.
     */
    const strokes = elevation?.highlights ?? [];
    const swiped = strokes.filter((h) => (h.lf ?? 0) > 0);
    const lf = swiped.reduce((sum, h) => sum + (h.lf ?? 0), 0);
    const missing = swiped.filter((h) => (h.heightFt ?? 0) <= 0).length;

    return {
      headline: "Full Bid",
      covered: swiped.length > 0
        ? `${swiped.length} run${swiped.length === 1 ? "" : "s"} highlighted, ${Math.round(lf).toLocaleString()} LF${
            missing > 0
              ? `. ${missing} still ${missing === 1 ? "needs a height" : "need heights"} - grip ${missing === 1 ? "it" : "them"} on the Elevations tab.`
              : `, every one with a height. Each run is laid out and counted on its own.`
          }`
        : `Nothing highlighted yet. Swipe along each face that needs coverage and this fills in.`,
      gaps: swiped.length > 0 ? [
        "A stroke covers everything inside its length, so setbacks and pop-outs are absorbed rather than measured.",
        "Runs are joined where their ends meet, so corners are read from the strokes rather than from a traced plan.",
        "No section drawn, so nothing is verified against the real wall profile.",
      ] : [],
      nextStep: swiped.length > 0
        ? "Korban Bid traces the plan itself, adds section views and the 3D model, and picks up what a stroke passes over."
        : "",
    };
  }

  return {
    headline: "Korban Bid",
    covered: `${tracedLevels} level${tracedLevels === 1 ? "" : "s"} traced, ${t.areaCount} area${t.areaCount === 1 ? "" : "s"} gripped, ${t.linearFeet.toLocaleString()} LF. Full geometry, sections, and 3D are available.`,
    gaps: [],
    nextStep: "Everything I can assess is on the table. What's left is your judgment on the numbers.",
  };
}

export function computeCourtyardTotals(elevation: ProjectElevation | null) {
  const empty = { linearFeet: 0, legs: 0, frameTall: 0, faceCount: 0, courtyardCount: 0 };
  const courtyards = elevation?.courtyards ?? [];
  if (!courtyards.length) return empty;
  let linearFeet = 0, legs = 0, frameTallSum = 0, faceCount = 0;
  for (const cy of courtyards) {
    for (const face of cy.faces) {
      if (face.totalLF <= 0) continue;
      linearFeet += face.totalLF;
      legs += face.totalLegs;
      frameTallSum += face.avgFrameTall;
      faceCount++;
    }
  }
  return {
    linearFeet: parseFloat(linearFeet.toFixed(1)),
    legs,
    frameTall: faceCount ? Math.round(frameTallSum / faceCount) : 0,
    faceCount,
    courtyardCount: courtyards.length,
  };
}

/**
 * What the courtyards on a job come to, as real quantities.
 *
 * A courtyard is gripped like any other face and its coverage is every bit as
 * real - but it was captured, totalled on screen, and then never priced. The
 * Estimate had no idea it existed, so a building with a light well was bid
 * short by the whole of it.
 *
 * Each gripped area is run through the same engine as an exterior face, at its
 * own height, so a courtyard is measured the way the rest of the job is.
 * Honours the estimator's "include in project totals" choice.
 */
/** Lifts out everything the tier on screen has measured. */
/**
 * A load that has left the yard.
 *
 * A job is not one delivery. There is the build, then add ons as it grows,
 * returns as it comes down, and whatever is still standing in between. Each
 * one goes out as its own sheet, and once dispatched it is a record of what
 * actually went - so it is locked. The takeoff can move afterwards; what left
 * on a Tuesday did not.
 */
export type DispatchedLoad = {
  id: string;
  loadType: string;
  dispatchedAt: string;
  truckNo: string;
  completedBy: string;
  /** What the job needed in total when this went out, and what this load carried. */
  rows: { partNo: string; fullQty: number; ordered: number; shipped: number; received: number }[];
};

const DISPATCH_KEY = "korbanDispatchedLoads_v1";

function readDispatchStore(): Record<string, DispatchedLoad[]> {
  if (!canUseStorage()) return {};
  try {
    const raw = window.localStorage.getItem(DISPATCH_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return isRecord(parsed) ? (parsed as Record<string, DispatchedLoad[]>) : {};
  } catch { return {}; }
}

/** Every load dispatched on a job, newest first. */
export function listDispatchedLoads(projectId: string): DispatchedLoad[] {
  const all = readDispatchStore()[projectId] ?? [];
  return [...all].sort((a, b) => (b.dispatchedAt ?? "").localeCompare(a.dispatchedAt ?? ""));
}

export function getDispatchedLoad(projectId: string, loadId: string): DispatchedLoad | null {
  return listDispatchedLoads(projectId).find((row) => row.id === loadId) ?? null;
}

/** Files a load. What goes in here does not change afterwards. */
export function dispatchLoad(projectId: string, load: Omit<DispatchedLoad, "id" | "dispatchedAt">): DispatchedLoad {
  const record: DispatchedLoad = {
    ...load,
    id: `load-${Date.now().toString(36)}`,
    dispatchedAt: nowIso(),
  };
  if (!canUseStorage()) return record;
  try {
    const all = readDispatchStore();
    all[projectId] = [...(all[projectId] ?? []), record];
    window.localStorage.setItem(DISPATCH_KEY, JSON.stringify(all));
  } catch { /* storage unavailable - the sheet still prints */ }
  return record;
}

export function captureTier(elevation: ProjectElevation): TierSnapshot {
  return {
    linearFeet: elevation.linearFeet,
    wallHeight: elevation.wallHeight,
    overlayGeometry: elevation.overlayGeometry,
    quantityEngine: elevation.quantityEngine,
    sectionView: elevation.sectionView,
    sectionViews: elevation.sectionViews,
    elevationBreakdown: elevation.elevationBreakdown,
    partLedger: elevation.partLedger,
    courtyards: elevation.courtyards,
    highlights: elevation.highlights,
    includeCourtyards: elevation.includeCourtyards,
    interiorWalls: elevation.interiorWalls,
    quickBid: elevation.quickBid,
    obstruction: elevation.obstruction,
    truckAccess: elevation.truckAccess,
    turnaroundBays: elevation.turnaroundBays,
    ladderHatchMode: elevation.ladderHatchMode,
    curveBayFt: elevation.curveBayFt,
    curveSides: elevation.curveSides,
    tunnelBayKeys: elevation.tunnelBayKeys,
  };
}

/** A tier that has never been worked in: measured nothing, so it shows nothing. */
export function blankTier(): TierSnapshot {
  const fresh = createEmptyElevation();
  return captureTier(fresh);
}

/**
 * Moves the elevation to another tier.
 *
 * What is on screen is put away under the tier it belongs to, and whatever that
 * other tier last measured is brought out - or a clean start if it has never
 * been worked in. Nothing is destroyed either way, so an estimator can try a
 * job three ways and compare them at Review.
 */
/**
 * Clears everything measured on a job, in every tier, and keeps the rest.
 *
 * The plans stay loaded and the scales stay locked - those are work too, and
 * re-uploading a plan set to run a job again would be a punishment. What goes
 * is what was measured: traces, strokes, grips, courtyards, sections, the
 * layout and the ledger.
 *
 * Written for demos, where the next person has to see what the last one saw.
 */
export function clearElevationTakeoff(elevation: ProjectElevation): ProjectElevation {
  const empty = blankTier();
  /*
   * The locked scale is not a measurement.
   *
   * It lives inside overlayGeometry with the traced work, so clearing that
   * wholesale threw the scale away too - and the next person had to set it
   * again before they could draw anything, on plans that were still loaded.
   */
  const scale = elevation.overlayGeometry?.scale ?? null;
  return {
    ...elevation,
    ...empty,
    overlayGeometry: scale
      ? { ...(empty.overlayGeometry ?? {} as NonNullable<ProjectElevation["overlayGeometry"]>), scale }
      : empty.overlayGeometry,
    scale: elevation.scale,
    interiorWalls: [],
    tierSnapshots: {},
  };
}

/* -- Which way a stroke faces ------------------------------------------- */

/**
 * The four faces, in the order a drawing set lists them.
 */
export const FACE_ORDER = ["North", "East", "South", "West"] as const;
export type FaceName = (typeof FACE_ORDER)[number];

/**
 * The letter a face carries on the plan, drafting-style.
 *
 * North is A and it runs clockwise, which is how a set is keyed and therefore
 * what an estimator expects to see in the bubble.
 */
export function faceLetter(face: string): string {
  const i = FACE_ORDER.indexOf(face as FaceName);
  return i >= 0 ? "ABCD"[i] : "?";
}

/**
 * Where the building sits, as far as the strokes know.
 *
 * Used to decide which side of a wall is outside. A stroke on its own cannot
 * say - a wall running east to west faces north or south and the line is
 * identical either way - so the outward side is taken as the side away from
 * everything else that has been swiped. On an ordinary building that is right.
 * On a courtyard it is backwards, which is why a face can be flipped by hand
 * and why doing so locks it.
 */
export function strokeCentroid(
  strokes: { a: StoredPoint; b: StoredPoint; lf: number }[],
): StoredPoint {
  const drawn = strokes.filter((s) => s.lf > 0);
  if (drawn.length === 0) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (const s of drawn) {
    x += (s.a.x + s.b.x) / 2;
    y += (s.a.y + s.b.y) / 2;
  }
  return { x: x / drawn.length, y: y / drawn.length };
}

/**
 * Which way a stroke faces, from its own bearing.
 *
 * The correspondence problem in one function. Eight strokes named in the order
 * they were drawn carry nothing that says which elevation sheet they belong
 * to, so the estimator holds that mapping in his head and it does not survive
 * the trip between tabs. A stroke's geometry already knows: the wall's
 * direction gives two possible faces, the side away from the rest of the job
 * picks between them, and project north turns that into a name.
 *
 * Page coordinates run with y downwards, so north is negative y before project
 * north is applied.
 */
export function faceForStroke(
  a: StoredPoint,
  b: StoredPoint,
  centroid: StoredPoint,
  projectNorthDeg = 0,
): FaceName | "" {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return "";

  // Both normals to the wall; the outward one points away from the job.
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const away = { x: mid.x - centroid.x, y: mid.y - centroid.y };
  let nx = dy;
  let ny = -dx;
  if (nx * away.x + ny * away.y < 0) {
    nx = -nx;
    ny = -ny;
  }

  // Clockwise from the top of the sheet, then rotated onto project north.
  const fromTop = (Math.atan2(nx, -ny) * 180) / Math.PI;
  const bearing = ((fromTop - projectNorthDeg) % 360 + 360) % 360;

  // Each face owns the 90 degrees centred on its own direction.
  const quarter = Math.round(bearing / 90) % 4;
  return FACE_ORDER[quarter];
}

/**
 * Gives every swiped stroke its face.
 *
 * Re-derived whenever the strokes change, because moving one wall can move the
 * centroid and so change which side of another wall is outside. A face the
 * estimator set by hand is left exactly as he set it.
 */
export function assignStrokeFaces<T extends StoredHighlight>(
  strokes: T[],
  projectNorthDeg = 0,
): T[] {
  const centroid = strokeCentroid(strokes);
  return strokes.map((stroke) =>
    stroke.lf > 0 && !stroke.faceLocked
      ? { ...stroke, face: faceForStroke(stroke.a, stroke.b, centroid, projectNorthDeg) }
      : stroke,
  );
}

/**
 * What a stroke is called on screen.
 *
 * "NORTH 46'" rather than "HIGHLIGHT 6 - 46'". The first can be matched
 * against the sheet on the table without thinking; the second is a number
 * recording nothing but the order somebody happened to swipe in.
 *
 * Shaped so a grid reference drops in later without the record changing:
 * NORTH 46' becomes NORTH GRID 1-5 46' and nothing downstream moves.
 */
export function strokeDisplayName(stroke: StoredHighlight): string {
  const face = stroke.face ? stroke.face.toUpperCase() : "UNPLACED";
  const run = stroke.lf > 0 ? ` \u00b7 ${stroke.lf}'` : "";
  return `${face}${run}`;
}

/**
 * The strokes gathered into the faces an estimator actually grips.
 *
 * Three swipes along the north wall are one elevation drawing, so they should
 * be one thing to grip. Faces come back in drawing-set order and carry what
 * the page needs to show its state: the footage swiped, and whether every
 * stroke in the face has a height yet.
 */
export function groupStrokesByFace(strokes: StoredHighlight[]): {
  face: FaceName;
  letter: string;
  strokes: StoredHighlight[];
  linearFeet: number;
  heightFt: number;
  gripped: number;
  stepped: boolean;
}[] {
  return FACE_ORDER.map((face) => {
    const mine = strokes.filter((s) => s.lf > 0 && s.face === face);
    const heights = mine.map((s) => s.heightFt).filter((h) => h > 0);
    return {
      face,
      letter: faceLetter(face),
      strokes: mine,
      linearFeet: Math.round(mine.reduce((sum, s) => sum + s.lf, 0) * 10) / 10,
      heightFt: heights.length ? Math.max(...heights) : 0,
      gripped: heights.length,
      /* One wall at two heights is two runs, and averaging them is how a
         stepped building gets priced as a flat one. */
      stepped: heights.length > 1 && Math.max(...heights) - Math.min(...heights) > 0.5,
    };
  }).filter((row) => row.strokes.length > 0);
}

/**
 * A tier served only the kind of work it can actually do.
 *
 * This rule used to be applied once, on the way in - a snapshot was filtered
 * as it was put away and then handed back verbatim forever after. Two things
 * follow from that, and both of them were happening.
 *
 * A record written before the rule existed, or by any path that did not go
 * through the switch, keeps its contamination permanently: the filter never
 * runs on it again, so a Full Bid holding a traced outline from some earlier
 * state hands that outline back every single time it is opened. Clearing and
 * re-measuring does not help, because the snapshot is restored on top. That is
 * the "old data that will not go away".
 *
 * And the filter itself was too blunt in the other direction. For a tier that
 * does not trace it nulled overlayGeometry whole - but elevationHeights lives
 * in there, and that is every tier's coverage, not traced work. So leaving
 * Full Bid threw away the gripped heights, and coming back to it found none:
 * every leg one frame tall on a building measured at forty-seven feet.
 *
 * So: filter on read, filter on write, and filter inside overlayGeometry
 * rather than at it. Scale and coverage are facts about the round and survive
 * everything. The outline, the strokes and the sections are kinds of work, and
 * a tier is handed only its own.
 *
 * Filtering on read is also what repairs the existing records. The first time
 * a bad snapshot is opened it comes back clean, and the next save writes it
 * clean - no migration, no reset, nothing for the estimator to do.
 */
export function tierWork(snapshot: TierSnapshot, tier: EstimateDepth): TierSnapshot {
  const caps = TIER_CAPABILITIES[tier] ?? TIER_CAPABILITIES["korban-bid"];
  const geo = snapshot.overlayGeometry;

  return {
    ...snapshot,
    overlayGeometry:
      !geo || caps.overlayFrom === "traced"
        ? geo
        : /* Coverage and scale stay. The traced outline goes - this tier never
             drew one, and drawing it is how a Full Bid came to show a plan
             shape that has nothing to do with its strokes. */
          { ...geo, fullOverlayRows: [], tracedPerimeter: [], overlayPoints: [] },
    highlights: caps.overlayFrom === "highlights" ? snapshot.highlights : [],
    sectionViews: caps.sectionView ? snapshot.sectionViews : [],
    sectionView: caps.sectionView ? snapshot.sectionView : createEmptyElevation().sectionView,
  };
}

/**
 * What one tier measured, whether or not it is the tier on screen.
 *
 * The tier being worked in lives in the elevation's own fields; the others are
 * put away in snapshots. Anything comparing the three - Review, most obviously
 * - has to read them this way, or it reads the same takeoff three times and
 * reports the other two as empty.
 */
export function readTier(elevation: ProjectElevation | null, tier: EstimateDepth): TierSnapshot {
  if (!elevation) return blankTier();
  if ((elevation.activeTier ?? "korban-bid") === tier) return tierWork(captureTier(elevation), tier);
  return tierWork(elevation.tierSnapshots?.[tier] ?? blankTier(), tier);
}

export function switchElevationTier(elevation: ProjectElevation, next: EstimateDepth): ProjectElevation {
  const current = elevation.activeTier ?? "korban-bid";
  if (current === next) return elevation;
  const outgoing = captureTier(elevation);
  /*
   * A tier only keeps what it can measure.
   *
   * Records made before the split hold both, and putting that away whole meant
   * Korban Bid kept a set of strokes it never drew and Full Bid kept a trace it
   * never made. Each tier is put away holding only its own kind of work.
   */
  /*
   * Which kind of work a tier is allowed to keep is a property of the tier,
   * not a name checked by hand.
   *
   * This asked "is it korban-bid", written when Korban was the only tier with
   * geometry. Quick Bid now draws its outline from the typed lengths - and
   * elevationHeights, every tier's coverage, lives inside overlayGeometry too
   * - so leaving Quick Bid put it away with its geometry nulled and took the
   * whole typed takeoff with it. Asking the capability table instead means a
   * tier that gains or loses a kind of work is handled by changing one row.
   */
  const snapshots = { ...(elevation.tierSnapshots ?? {}), [current]: tierWork(outgoing, current) };
  /*
   * The incoming tier is filtered too.
   *
   * Filtering only what was put away left every record written before this
   * rule - or by any path that never went through here - handing its
   * contamination straight back. A Full Bid that once held a traced outline
   * restored it on arrival, every time, forever.
   */
  const incoming = tierWork(snapshots[next] ?? blankTier(), next);
  return { ...elevation, ...incoming, tierSnapshots: snapshots, activeTier: next };
}

/**
 * Brings the elevation's tier into line with the project's.
 *
 * Two records of one decision - the project says which tier is being bid, the
 * elevation says which tier its measured work belongs to - and only a click on
 * a depth tab ever moved the second. Anything that set the first another way,
 * including simply creating the job, left them disagreeing with no way back.
 *
 * Two cases:
 *
 *   a snapshot exists    the estimator has measured in the target tier before,
 *                        so this is a real switch: put the current work away
 *                        and bring that tier's back out.
 *
 *   no snapshot          there is nothing to bring out, so switching would
 *                        only hide the work that IS here behind a blank tier.
 *                        The label was wrong, not the work. Relabel it.
 *
 * The second case is the one that matters, and it is worth being exact about
 * why. On a job that has been bid at the tab it opened on, the live fields
 * hold a real takeoff under a label nobody chose. Stashing that away would
 * take a finished Quick Bid, file it under Korban, and hand back an empty
 * screen - making the fault worse at the moment it was meant to be fixed.
 * The work was done while the project said this tier. Say so.
 */
export function alignElevationTier(
  elevation: ProjectElevation,
  depth: EstimateDepth,
): ProjectElevation {
  const current = elevation.activeTier ?? "korban-bid";
  if (current === depth) return elevation;
  if (elevation.tierSnapshots?.[depth]) return switchElevationTier(elevation, depth);

  /*
   * Relabel only when there is nothing to mislabel.
   *
   * Relabelling live work is how a Quick Bid ends up filed as a Full Bid: the
   * next switch puts it away under that label, and from then on the Full Bid
   * tab prices a takeoff nobody measured there. Residue like that cannot be
   * cleaned afterwards, because coverage has the same shape at every tier -
   * there is nothing in the record to say which round measured it.
   *
   * So an empty elevation gets relabelled, which is safe and is the ordinary
   * case; one holding real work gets a proper switch, which puts that work
   * away under the label it was done under. Honest either way.
   */
  const measured =
    (elevation.overlayGeometry?.fullOverlayRows?.length ?? 0) > 0 ||
    (elevation.overlayGeometry?.elevationHeights?.length ?? 0) > 0 ||
    (elevation.highlights?.length ?? 0) > 0 ||
    (elevation.linearFeet ?? 0) > 0;

  return measured
    ? switchElevationTier(elevation, depth)
    : { ...elevation, activeTier: depth };
}

export function courtyardQuantities(elevation: ProjectElevation | null) {
  const zero = {
    linearFeet: 0, legCount: 0, bayCount: 0, frameCount: 0, plankCount: 0,
    crossBraceCount: 0, guardrailCount: 0, basePlateCount: 0, screwJackCount: 0,
    couplingPinCount: 0, frameTall: 0,
  };
  if (!elevation || elevation.includeCourtyards === false) return zero;

  const input = elevation.scaffoldInput;
  const totals = { ...zero };
  (elevation.courtyards ?? []).forEach((courtyard) => {
    courtyard.faces.forEach((face) => {
      (face.areas ?? []).forEach((raw) => {
        const area = raw as { lf?: number; heightFt?: number };
        const lf = asNumber(area.lf, 0);
        const height = asNumber(area.heightFt, 0);
        if (lf <= 0 || height <= 0) return;
        const engine = calculateQuantityEngine({
          linearFeet: lf,
          wallHeight: height,
          standardBayLength: input.standardBayLength,
          scaffoldWidth: input.scaffoldWidth,
          frameHeight: input.frameHeight,
          plankCountPerBay: input.plankCountPerBay,
          bracePattern: input.bracePattern,
          wallOffset: input.wallOffset,
        });
        totals.linearFeet += lf;
        totals.legCount += engine.legCount;
        totals.bayCount += engine.bayCount;
        totals.frameCount += engine.frameCount;
        totals.plankCount += engine.plankCount;
        totals.crossBraceCount += engine.crossBraceCount;
        totals.guardrailCount += engine.guardrailCount;
        totals.basePlateCount += engine.basePlateCount;
        totals.screwJackCount += engine.screwJackCount;
        totals.couplingPinCount += engine.couplingPinCount ?? 0;
        totals.frameTall = Math.max(totals.frameTall, engine.frameTall);
      });
    });
  });
  totals.linearFeet = parseFloat(totals.linearFeet.toFixed(1));
  return totals;
}

export function saveSectionView(updates: Partial<ProjectElevation["sectionView"]>) {
  const current = getActiveElevation();
  saveActiveElevation({
    ...current,
    sectionView: { ...current.sectionView, ...updates },
  });
}

export function hasTakeoffOverlayGeometry(elevation: ProjectElevation | null) {
  const geometry = elevation?.overlayGeometry;
  if (!geometry) return false;

  return (
    geometry.tracedPerimeter.length >= 2 ||
    geometry.overlayPoints.length >= 2 ||
    geometry.elevationPoints.length >= 2 ||
    geometry.referencePoints.length >= 2 ||
    geometry.wallSegments.some((segment) => segment.length >= 2) ||
    geometry.fullOverlayRows.some((row) => row.points.length >= 2) ||
    geometry.elevationRefs.some((row) => row.points.length >= 2)
  );
}
