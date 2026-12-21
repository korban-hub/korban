/**
 * Match lines.
 *
 * An architect who cannot fit a floor on one sheet cuts it along a match line
 * and draws each piece on a sheet of its own - two halves, sometimes four
 * quarters. Each piece is traced where it is drawn, as a closed outline, and
 * the edge that runs along the cut is marked as a match line and given a
 * letter. Match A on one sheet meets Match A on the other.
 *
 * A marked edge does three things. It carries no scaffold. It is drawn thick
 * and dashed. And it is where its piece is fastened to the next one: the two
 * edges with the same letter are laid end to end, the cut between them
 * disappears, and what is left is the building as it stands - one outline,
 * with a wall that crossed the cut running straight through it.
 *
 * Everything here is arithmetic on points. It knows nothing about sheets
 * beyond the scale each piece was drawn at, and nothing about the screen.
 */

export type MatchPoint = { x: number; y: number };

/** One traced piece of a level: a closed outline on one sheet. */
export type MatchSector = {
  points: MatchPoint[];
  /** The PDF page it was traced on. */
  page: number;
  /** Edge index to letter. Edge i runs from point i to point i + 1, wrapping at the end. */
  matches: Record<number, string>;
};

/** A run of wall left once the pieces are joined and the cuts are taken out. */
export type JoinedChain = {
  /** In the first sector's sheet units, so it sits where that sheet's own tracing sits. */
  points: MatchPoint[];
  /** Open: its two ends do not meet, because a match line with no other side was taken out between them. */
  open: boolean;
  /** The scaffold stands inside this chain's own closure - a courtyard the join enclosed, or the far side of a cut. */
  inside: boolean;
  feet: number;
};

/** Where a sector sits once joined, in feet: turned by quarter turns, then moved. */
export type SectorPlacement = { quarterTurns: number; dx: number; dy: number; placed: boolean };

export type JoinResult = {
  chains: JoinedChain[];
  /** Wall to scaffold, in feet: every edge of every piece that is not a match line. */
  feet: number;
  placements: SectorPlacement[];
  /** Letters marked on one piece only. Their lines still carry no scaffold. */
  unpaired: string[];
  /** Plain sentences for the estimator, when a join looks off. */
  warnings: string[];
};

/** How far apart the two sides of a match may be in length before it is worth saying. */
const LENGTH_WARN_FT = 1;
/** How far a piece already placed may sit from where a second match wants it. */
const CLOSE_WARN_FT = 3;

const signedArea = (pts: MatchPoint[]) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
};
const dist = (a: MatchPoint, b: MatchPoint) => Math.hypot(b.x - a.x, b.y - a.y);
const mid = (a: MatchPoint, b: MatchPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function turn(p: MatchPoint, quarterTurns: number): MatchPoint {
  switch (((quarterTurns % 4) + 4) % 4) {
    case 1: return { x: -p.y, y: p.x };
    case 2: return { x: -p.x, y: -p.y };
    case 3: return { x: p.y, y: -p.x };
    default: return { x: p.x, y: p.y };
  }
}

/** The next letter not yet used on a level: A, B, C ... then AA, AB. */
export function nextMatchLetter(used: Iterable<string>): string {
  const taken = new Set(used);
  for (let n = 0; n < 702; n++) {
    const letter = n < 26 ? String.fromCharCode(65 + n) : String.fromCharCode(64 + Math.floor(n / 26)) + String.fromCharCode(65 + (n % 26));
    if (!taken.has(letter)) return letter;
  }
  return "A";
}

/** Letters marked on exactly one piece - the ones still waiting for their other side. */
export function openMatchLetters(sectors: MatchSector[], except?: number): string[] {
  const count = new Map<string, number[]>();
  sectors.forEach((sector, s) => Object.values(sector.matches).forEach((letter) => {
    count.set(letter, [...(count.get(letter) ?? []), s]);
  }));
  return [...count.entries()]
    .filter(([, where]) => where.length === 1 && where[0] !== except)
    .map(([letter]) => letter)
    .sort();
}

/**
 * Joins the pieces of a level on their match lines.
 *
 * `feetPerUnit` turns a sheet's own units into feet for a given page, so
 * pieces drawn at different scales still meet at true size. The chains come
 * back in the first piece's sheet units.
 */
export function joinSectors(
  sectorsIn: MatchSector[],
  unitsPerFoot: (page: number) => number,
): JoinResult {
  const warnings: string[] = [];
  const sectors = sectorsIn.filter((s) => s.points.length >= 3);
  const placements: SectorPlacement[] = sectors.map(() => ({ quarterTurns: 0, dx: 0, dy: 0, placed: false }));
  if (sectors.length === 0) return { chains: [], feet: 0, placements, unpaired: [], warnings };

  const anchorPuf = unitsPerFoot(sectors[0].page) || 1;

  // 1. Every piece in feet, walked the same way round, with its marked edges
  //    carried through the reversal.
  type Piece = { pts: MatchPoint[]; marks: Map<number, string> };
  const pieces: Piece[] = sectors.map((sector) => {
    const puf = unitsPerFoot(sector.page) || anchorPuf;
    let pts = sector.points.map((p) => ({ x: p.x / puf, y: p.y / puf }));
    const n = pts.length;
    const marks = new Map<number, string>();
    Object.entries(sector.matches).forEach(([edge, letter]) => {
      const i = Number(edge);
      if (Number.isInteger(i) && i >= 0 && i < n && letter) marks.set(i, letter);
    });
    if (signedArea(pts) < 0) {
      pts = pts.slice().reverse();
      const flipped = new Map<number, string>();
      marks.forEach((letter, i) => flipped.set((2 * n - 2 - i) % n, letter));
      return { pts, marks: flipped };
    }
    return { pts, marks };
  });

  // 2. Which edge meets which. A letter on two different pieces is a join; a
  //    letter on one piece is a cut with nothing yet on the other side.
  type End = { piece: number; edge: number };
  const byLetter = new Map<string, End[]>();
  pieces.forEach((piece, p) => piece.marks.forEach((letter, edge) => {
    byLetter.set(letter, [...(byLetter.get(letter) ?? []), { piece: p, edge }]);
  }));
  const links: { letter: string; a: End; b: End }[] = [];
  const unpaired: string[] = [];
  [...byLetter.entries()].sort(([x], [y]) => x.localeCompare(y)).forEach(([letter, ends]) => {
    const other = ends.find((e) => e.piece !== ends[0].piece);
    if (!other) { unpaired.push(letter); return; }
    links.push({ letter, a: ends[0], b: other });
    if (ends.length > 2) warnings.push(`Match ${letter} is marked on more than two lines. Only the first two are joined.`);
  });

  const edgeOf = (end: End) => {
    const pts = pieces[end.piece].pts;
    return { from: pts[end.edge], to: pts[(end.edge + 1) % pts.length] };
  };

  // 3. Place the pieces, working outward from the first. A piece is turned
  //    only by whole quarter turns: the two clicks that mark a match are a
  //    foot or so apart in accuracy, and letting them steer the angle would
  //    swing a whole wing off line.
  placements[0].placed = true;
  let moved = true;
  while (moved) {
    moved = false;
    for (let t = 0; t < pieces.length; t++) {
      if (placements[t].placed) continue;
      const mine = links
        .map((link) => (link.b.piece === t && placements[link.a.piece].placed ? { letter: link.letter, fixed: link.a, loose: link.b }
          : link.a.piece === t && placements[link.b.piece].placed ? { letter: link.letter, fixed: link.b, loose: link.a } : null))
        .filter((x): x is { letter: string; fixed: End; loose: End } => x !== null);
      if (mine.length === 0) continue;
      const lead = mine.slice().sort((x, y) => {
        const ex = edgeOf(x.fixed), ey = edgeOf(y.fixed);
        return dist(ey.from, ey.to) - dist(ex.from, ex.to);
      })[0];
      const fixed = edgeOf(lead.fixed), loose = edgeOf(lead.loose);
      // Walked the same way round, two pieces meet with their shared edge
      // running opposite ways: the loose edge, turned, must run to -> from.
      const want = Math.atan2(fixed.from.y - fixed.to.y, fixed.from.x - fixed.to.x);
      const have = Math.atan2(loose.to.y - loose.from.y, loose.to.x - loose.from.x);
      const quarterTurns = ((Math.round((want - have) / (Math.PI / 2)) % 4) + 4) % 4;
      pieces[t].pts = pieces[t].pts.map((p) => turn(p, quarterTurns));
      // Moved so the middles of the matched edges sit on each other - averaged
      // when two pieces share more than one match.
      let dx = 0, dy = 0, shared = 0;
      for (const link of mine.filter((m) => m.fixed.piece === lead.fixed.piece)) {
        const f = edgeOf(link.fixed), l = edgeOf(link.loose);
        const fm = mid(f.from, f.to), lm = mid(l.from, l.to);
        dx += fm.x - lm.x; dy += fm.y - lm.y; shared += 1;
      }
      dx /= shared; dy /= shared;
      pieces[t].pts = pieces[t].pts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      placements[t] = { quarterTurns, dx, dy, placed: true };
      moved = true;
    }
  }

  // 4. Fasten each join: the loose edge's ends take the fixed edge's exact
  //    points, so the walls either side of the cut meet with no gap.
  for (const link of links) {
    if (!placements[link.a.piece].placed || !placements[link.b.piece].placed) continue;
    const a = edgeOf(link.a), b = edgeOf(link.b);
    const la = dist(a.from, a.to), lb = dist(b.from, b.to);
    if (Math.abs(la - lb) > LENGTH_WARN_FT) {
      warnings.push(`Match ${link.letter}: one side is ${la.toFixed(1)}' and the other ${lb.toFixed(1)}'. Check both ends of the line on each sheet.`);
    }
    if (dist(b.from, a.to) > CLOSE_WARN_FT || dist(b.to, a.from) > CLOSE_WARN_FT) {
      warnings.push(`Match ${link.letter} does not close: its two sides sit ${Math.max(dist(b.from, a.to), dist(b.to, a.from)).toFixed(1)}' apart once the other matches are joined.`);
      continue;
    }
    const pts = pieces[link.b.piece].pts;
    pts[link.b.edge] = { ...a.to };
    pts[(link.b.edge + 1) % pts.length] = { ...a.from };
  }
  if (byLetter.size > 0) pieces.forEach((_, p) => {
    if (!placements[p].placed) warnings.push(`A piece of this level is not connected to the rest by any match line, so it is counted where it was drawn.`);
  });

  // 5. Every edge that is wall, strung back together. A match line - joined
  //    or not - is left out, and what remains closes into loops where the
  //    pieces met and stays open where a cut has no other side.
  type Edge = { from: MatchPoint; to: MatchPoint; used: boolean };
  const key = (p: MatchPoint) => `${Math.round(p.x * 100)}|${Math.round(p.y * 100)}`;
  const edges: Edge[] = [];
  pieces.forEach((piece) => piece.pts.forEach((p, i) => {
    if (piece.marks.has(i)) return;
    const q = piece.pts[(i + 1) % piece.pts.length];
    if (key(p) === key(q)) return;
    edges.push({ from: p, to: q, used: false });
  }));
  const leaving = new Map<string, Edge[]>();
  const arriving = new Map<string, number>();
  edges.forEach((e) => {
    leaving.set(key(e.from), [...(leaving.get(key(e.from)) ?? []), e]);
    arriving.set(key(e.to), (arriving.get(key(e.to)) ?? 0) + 1);
  });
  const walk = (start: Edge): { pts: MatchPoint[]; open: boolean } => {
    const pts = [start.from];
    let edge: Edge | undefined = start;
    while (edge && !edge.used) {
      edge.used = true;
      pts.push(edge.to);
      edge = (leaving.get(key(edge.to)) ?? []).find((e) => !e.used);
    }
    const closed = pts.length > 2 && key(pts[0]) === key(pts[pts.length - 1]);
    if (closed) pts.pop();
    return { pts, open: !closed };
  };
  const strung: { pts: MatchPoint[]; open: boolean }[] = [];
  // Open runs first, each from the end nothing arrives at.
  edges.filter((e) => (arriving.get(key(e.from)) ?? 0) < (leaving.get(key(e.from)) ?? []).length)
    .forEach((e) => { if (!e.used) strung.push(walk(e)); });
  edges.forEach((e) => { if (!e.used) strung.push(walk(e)); });

  const chains: JoinedChain[] = strung
    .filter((c) => c.pts.length >= 2)
    .map((c) => {
      let feet = 0;
      for (let i = 0; i + 1 < c.pts.length; i++) feet += dist(c.pts[i], c.pts[i + 1]);
      if (!c.open) feet += dist(c.pts[c.pts.length - 1], c.pts[0]);
      // Every piece was walked the same way, so a chain whose own closure
      // turns the other way has the building on its outside.
      const inside = c.pts.length >= 3 && signedArea(c.pts) < 0;
      return {
        points: c.pts.map((p) => ({ x: p.x * anchorPuf, y: p.y * anchorPuf })),
        open: c.open, inside, feet: Math.round(feet * 100) / 100,
      };
    })
    .sort((x, y) => y.feet - x.feet);

  return {
    chains,
    feet: Math.round(chains.reduce((sum, c) => sum + c.feet, 0) * 100) / 100,
    placements, unpaired, warnings,
  };
}

/**
 * Carries one point from the sheet a piece was traced on to where it lands on
 * the sheet of another piece it is joined to. Null when the two are not connected.
 */
export function floatPoint(
  sectors: MatchSector[], result: JoinResult, view: number, other: number,
  unitsPerFoot: (page: number) => number, point: MatchPoint,
): MatchPoint | null {
  const pv = result.placements[view], po = result.placements[other];
  if (!pv?.placed || !po?.placed || !sectors[view] || !sectors[other]) return null;
  const pufView = unitsPerFoot(sectors[view].page) || 1;
  const pufOther = unitsPerFoot(sectors[other].page) || pufView;
  // Turning and moving do not depend on which way round a piece was walked,
  // so a raw point is carried the same way the joined ones were.
  const joined = turn({ x: point.x / pufOther, y: point.y / pufOther }, po.quarterTurns);
  const world = { x: joined.x + po.dx, y: joined.y + po.dy };
  const back = turn({ x: world.x - pv.dx, y: world.y - pv.dy }, -pv.quarterTurns);
  return { x: back.x * pufView, y: back.y * pufView };
}

/**
 * Where a piece drawn on another sheet floats on the sheet in view: its
 * outline in the viewed sheet's units, or null when the two are not connected.
 */
export function floatSector(
  sectors: MatchSector[], result: JoinResult, view: number, other: number,
  unitsPerFoot: (page: number) => number,
): MatchPoint[] | null {
  if (!sectors[other]) return null;
  const out: MatchPoint[] = [];
  for (const p of sectors[other].points) {
    const moved = floatPoint(sectors, result, view, other, unitsPerFoot, p);
    if (!moved) return null;
    out.push(moved);
  }
  return out;
}

// ----------------------------------------------------------------------
// Match lines between highlights
// ----------------------------------------------------------------------
//
// Full Bid has no outline to close. Its walls are strokes, each one a run. A
// split plan there is strokes on two sheets, and the match line is a stroke
// too: swiped along the cut and marked with a letter. A marked stroke is not a
// wall - it has no length to scaffold - and the two with the same letter say
// how one sheet sits against the other, so a wall swiped up to the cut on one
// sheet and on from it on the next is laid out as the one wall it is.

export type MatchStroke = { id: string; a: MatchPoint; b: MatchPoint; page?: number; matchLetter?: string };

type PagePlacement = { quarterTurns: number; dx: number; dy: number };

export type StrokeJoin = {
  /** The sheet the joined sheets are carried to. Null when nothing is joined. */
  anchorPage: number | null;
  /** Each joined sheet's place, in feet, against the anchor. */
  pages: Map<number, PagePlacement>;
  unpaired: string[];
  warnings: string[];
};

const pageOf = (stroke: MatchStroke) => stroke.page ?? 0;

/** Works out how the sheets that carry match strokes sit against each other. */
export function joinStrokePages(strokes: MatchStroke[], unitsPerFoot: (page: number) => number): StrokeJoin {
  const warnings: string[] = [];
  const marked = strokes.filter((s) => s.matchLetter);
  const byLetter = new Map<string, MatchStroke[]>();
  marked.forEach((s) => byLetter.set(s.matchLetter as string, [...(byLetter.get(s.matchLetter as string) ?? []), s]));
  const pairs: { letter: string; one: MatchStroke; two: MatchStroke }[] = [];
  const unpaired: string[] = [];
  [...byLetter.entries()].sort(([x], [y]) => x.localeCompare(y)).forEach(([letter, list]) => {
    const other = list.find((s) => pageOf(s) !== pageOf(list[0]));
    if (!other) { unpaired.push(letter); return; }
    pairs.push({ letter, one: list[0], two: other });
    if (list.length > 2) warnings.push(`Match ${letter} is marked on more than two lines. Only the first two are joined.`);
  });
  const pages = new Map<number, PagePlacement>();
  if (pairs.length === 0) return { anchorPage: null, pages, unpaired, warnings };

  const anchorPage = Math.min(...pairs.flatMap((p) => [pageOf(p.one), pageOf(p.two)]));
  pages.set(anchorPage, { quarterTurns: 0, dx: 0, dy: 0 });
  const feet = (s: MatchStroke) => {
    const puf = unitsPerFoot(pageOf(s)) || 1;
    return { a: { x: s.a.x / puf, y: s.a.y / puf }, b: { x: s.b.x / puf, y: s.b.y / puf } };
  };
  const world = (s: MatchStroke) => {
    const place = pages.get(pageOf(s)) as PagePlacement, f = feet(s);
    const ta = turn(f.a, place.quarterTurns), tb = turn(f.b, place.quarterTurns);
    return { a: { x: ta.x + place.dx, y: ta.y + place.dy }, b: { x: tb.x + place.dx, y: tb.y + place.dy } };
  };
  let moved = true;
  while (moved) {
    moved = false;
    const loosePages = new Set(pairs.flatMap((p) => [pageOf(p.one), pageOf(p.two)]).filter((page) => !pages.has(page)));
    for (const page of loosePages) {
      const mine = pairs
        .map((p) => (pageOf(p.two) === page && pages.has(pageOf(p.one)) ? { letter: p.letter, fixed: p.one, loose: p.two }
          : pageOf(p.one) === page && pages.has(pageOf(p.two)) ? { letter: p.letter, fixed: p.two, loose: p.one } : null))
        .filter((x): x is { letter: string; fixed: MatchStroke; loose: MatchStroke } => x !== null);
      if (mine.length === 0) continue;
      const lead = mine.slice().sort((x, y) => dist(feet(y.fixed).a, feet(y.fixed).b) - dist(feet(x.fixed).a, feet(x.fixed).b))[0];
      const f = world(lead.fixed), l = feet(lead.loose);
      // A stroke can be swiped from either end, so a half turn says nothing
      // about the sheet: only a quarter turn either way is taken as the
      // sheet itself being turned.
      const raw = Math.round((Math.atan2(f.b.y - f.a.y, f.b.x - f.a.x) - Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x)) / (Math.PI / 2));
      const turns = ((raw % 4) + 4) % 4;
      const quarterTurns = turns === 2 ? 0 : turns;
      let dx = 0, dy = 0;
      mine.forEach((m) => {
        const fm = world(m.fixed), lm = feet(m.loose);
        const a = mid(fm.a, fm.b), b = mid(turn(lm.a, quarterTurns), turn(lm.b, quarterTurns));
        dx += a.x - b.x; dy += a.y - b.y;
        const lf = dist(fm.a, fm.b), ll = dist(lm.a, lm.b);
        if (Math.abs(lf - ll) > LENGTH_WARN_FT) {
          warnings.push(`Match ${m.letter}: one side is ${lf.toFixed(1)}' and the other ${ll.toFixed(1)}'. Swipe both from end to end of the same line.`);
        }
      });
      pages.set(page, { quarterTurns, dx: dx / mine.length, dy: dy / mine.length });
      moved = true;
    }
  }
  return { anchorPage, pages, unpaired, warnings };
}

/**
 * Where a stroke sits on another joined sheet, in that sheet's units.
 * Null when the stroke's sheet and the target sheet are not joined.
 */
export function carryStroke(
  join: StrokeJoin, stroke: MatchStroke, toPage: number, unitsPerFoot: (page: number) => number,
): { a: MatchPoint; b: MatchPoint } | null {
  const from = join.pages.get(pageOf(stroke)), to = join.pages.get(toPage);
  if (!from || !to) return null;
  const pufFrom = unitsPerFoot(pageOf(stroke)) || 1, pufTo = unitsPerFoot(toPage) || pufFrom;
  const carry = (p: MatchPoint) => {
    const t = turn({ x: p.x / pufFrom, y: p.y / pufFrom }, from.quarterTurns);
    const back = turn({ x: t.x + from.dx - to.dx, y: t.y + from.dy - to.dy }, -to.quarterTurns);
    return { x: back.x * pufTo, y: back.y * pufTo };
  };
  return { a: carry(stroke.a), b: carry(stroke.b) };
}

/**
 * The strokes as the building they make.
 *
 * Match strokes are dropped. Strokes on a joined sheet are carried to the
 * anchor sheet, and where a wall was swiped up to the cut on one sheet and on
 * from it on the other, the two ends are brought to the same point so the
 * layout reads one wall. Strokes on sheets that are not joined come back
 * untouched.
 */
export function joinedStrokes<T extends MatchStroke>(strokes: T[], unitsPerFoot: (page: number) => number): T[] {
  const join = joinStrokePages(strokes, unitsPerFoot);
  const walls = strokes.filter((s) => !s.matchLetter);
  if (join.anchorPage === null) return walls;
  const anchor = join.anchorPage;
  const out = walls.map((s) => {
    if (pageOf(s) === anchor) return { ...s };
    const carried = carryStroke(join, s, anchor, unitsPerFoot);
    return carried ? { ...s, a: carried.a, b: carried.b, page: anchor } : { ...s };
  });
  // Ends that meet across a cut: within reach of the match line, and of each other.
  const puf = unitsPerFoot(anchor) || 1;
  const reach = CLOSE_WARN_FT * puf;
  const cuts = strokes.filter((s) => s.matchLetter && join.pages.has(pageOf(s)))
    .map((s) => (pageOf(s) === anchor ? { a: s.a, b: s.b } : carryStroke(join, s, anchor, unitsPerFoot)))
    .filter((c): c is { a: MatchPoint; b: MatchPoint } => c !== null);
  const nearCut = (p: MatchPoint) => cuts.some((c) => {
    const dx = c.b.x - c.a.x, dy = c.b.y - c.a.y, len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p.x - c.a.x) * dx + (p.y - c.a.y) * dy) / len2));
    return Math.hypot(p.x - (c.a.x + t * dx), p.y - (c.a.y + t * dy)) <= reach;
  });
  const original = new Map(walls.map((s) => [s.id, pageOf(s)]));
  type End = { stroke: T; end: "a" | "b" };
  const ends: End[] = out.flatMap((s) => (["a", "b"] as const).filter((end) => nearCut(s[end])).map((end) => ({ stroke: s, end })));
  for (const loose of ends) {
    const page = original.get(loose.stroke.id);
    let best: End | null = null, bestD = reach;
    for (const other of ends) {
      if (other.stroke === loose.stroke || original.get(other.stroke.id) === page) continue;
      // Each pair is settled once, toward the lower-numbered sheet's end.
      if ((original.get(other.stroke.id) as number) > (page as number)) continue;
      const d = dist(other.stroke[other.end], loose.stroke[loose.end]);
      if (d <= bestD) { best = other; bestD = d; }
    }
    if (best) loose.stroke[loose.end] = { ...best.stroke[best.end] };
  }
  return out;
}

/** Letters on exactly one stroke, other than the one being asked about. */
export function openStrokeLetters(strokes: MatchStroke[], exceptId?: string): string[] {
  const count = new Map<string, string[]>();
  strokes.forEach((s) => { if (s.matchLetter) count.set(s.matchLetter, [...(count.get(s.matchLetter) ?? []), s.id]); });
  return [...count.entries()].filter(([, ids]) => ids.length === 1 && ids[0] !== exceptId).map(([letter]) => letter).sort();
}
