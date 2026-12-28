/**
 * Job Report: what a job was bid at, set against what it is actually costing.
 *
 * The estimate says what a job should take. Once the job is running, what it
 * does take is logged here an entry at a time - a week's erect hours, a
 * delivery, a change order - under the same areas the estimate is built from,
 * so the two can be read side by side while there is still time to act on the
 * difference, and kept as the record when the job is done.
 *
 * It is kept with the job on this computer, the same way the estimate is.
 */

/** The areas a job is tracked under. Change orders are work added after the bid. */
export type JobArea =
  | "material"
  | "consumables"
  | "erect"
  | "dismantle"
  | "travel"
  | "misc"
  | "changeOrders";

export type JobStatus = "Not started" | "In progress" | "Complete";

export const JOB_STATUSES: JobStatus[] = ["Not started", "In progress", "Complete"];

export const JOB_AREAS: { key: JobArea; label: string; labor: boolean; hint: string }[] = [
  { key: "material", label: "Material (rental)", labor: false, hint: "Yard cost of the gear on the job" },
  { key: "consumables", label: "Consumables", labor: false, hint: "Ties, netting, wire, anything that does not come back" },
  { key: "erect", label: "Labor: erect", labor: true, hint: "Hours and cost to build" },
  { key: "dismantle", label: "Labor: dismantle", labor: true, hint: "Hours and cost to strike" },
  { key: "travel", label: "Travel", labor: true, hint: "Hours and cost getting to and from site" },
  { key: "misc", label: "Misc", labor: false, hint: "Anything that fits nowhere else" },
  { key: "changeOrders", label: "Change orders", labor: true, hint: "Work added after the bid - its price and what it cost" },
];

/** One thing logged against an area. */
export type JobEntry = {
  id: string;
  /** yyyy-mm-dd */
  date: string;
  /** What it cost. */
  cost: number;
  /** Hours worked - labor areas and change orders. */
  hours: number;
  /** What the customer is paying for it - change orders only. */
  revenue: number;
  note: string;
};

export type JobReport = {
  status: JobStatus;
  /** yyyy-mm-dd, or "" until the job starts. */
  startDate: string;
  /** yyyy-mm-dd, or "" until the job is finished. */
  finishDate: string;
  entries: Record<JobArea, JobEntry[]>;
  /** What went right and wrong, written at the end for the next bid like it. */
  closingNotes: string;
  /** An area this far over what was projected is flagged. Percent. */
  flagPercent: number;
};

const STORE_KEY = "korbanJobReports";

export function emptyJobReport(): JobReport {
  return {
    status: "Not started",
    startDate: "",
    finishDate: "",
    entries: {
      material: [], consumables: [], erect: [], dismantle: [], travel: [], misc: [], changeOrders: [],
    },
    closingNotes: "",
    flagPercent: 10,
  };
}

function number(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function readAll(): Record<string, unknown> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The report for one job. A job with nothing logged yet gets an empty one. */
export function loadJobReport(projectId: string): JobReport {
  const blank = emptyJobReport();
  const saved = readAll()[projectId] as Partial<JobReport> | undefined;
  if (!saved || typeof saved !== "object") return blank;
  const entries = { ...blank.entries };
  for (const area of JOB_AREAS) {
    const list = (saved.entries as Record<string, unknown> | undefined)?.[area.key];
    if (!Array.isArray(list)) continue;
    entries[area.key] = list
      .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
      .map((row, index) => ({
        id: typeof row.id === "string" && row.id ? row.id : `${area.key}-${index}`,
        date: typeof row.date === "string" ? row.date : "",
        cost: number(row.cost),
        hours: number(row.hours),
        revenue: number(row.revenue),
        note: typeof row.note === "string" ? row.note : "",
      }));
  }
  return {
    status: JOB_STATUSES.includes(saved.status as JobStatus) ? (saved.status as JobStatus) : blank.status,
    startDate: typeof saved.startDate === "string" ? saved.startDate : "",
    finishDate: typeof saved.finishDate === "string" ? saved.finishDate : "",
    entries,
    closingNotes: typeof saved.closingNotes === "string" ? saved.closingNotes : "",
    flagPercent: saved.flagPercent === undefined ? blank.flagPercent : Math.max(0, number(saved.flagPercent)),
  };
}

export function saveJobReport(projectId: string, report: JobReport) {
  if (typeof window === "undefined" || !projectId) return;
  try {
    const all = readAll();
    all[projectId] = report;
    window.localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch {
    /* Storage full or switched off: the page still works for this sitting. */
  }
}

/** Today as yyyy-mm-dd, in the user's own time zone. */
export function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Days the scaffold has stood.
 *
 * From the start date to the finish date, both counted; a job still running
 * counts to today. Zero until the job has a start date.
 */
export function daysOnSite(report: JobReport, today = todayIso()): number {
  if (!report.startDate) return 0;
  const start = Date.parse(`${report.startDate}T00:00:00`);
  const end = Date.parse(`${report.finishDate || today}T00:00:00`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.round((end - start) / 86_400_000) + 1;
}

export function areaTotals(entries: JobEntry[]) {
  return entries.reduce(
    (sum, entry) => ({
      cost: sum.cost + entry.cost,
      hours: sum.hours + entry.hours,
      revenue: sum.revenue + entry.revenue,
    }),
    { cost: 0, hours: 0, revenue: 0 },
  );
}
