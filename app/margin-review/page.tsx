"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { KorbanHeader, type KorbanMenuLink } from "@/components/korban";
import { getActiveProject } from "@/lib/projectStore";
import {
  PRODUCTION_TYPES,
  loadEstimateState,
  saveEstimateState,
  type EstimateDerived,
  type ProductionKey,
} from "@/lib/estimateState";
import {
  JOB_AREAS,
  JOB_STATUSES,
  areaTotals,
  daysOnSite,
  emptyJobReport,
  loadJobReport,
  saveJobReport,
  todayIso,
  type JobArea,
  type JobEntry,
  type JobReport,
  type JobStatus,
} from "@/lib/jobReport";

/**
 * Job Report.
 *
 * This page used to be Margin Review, a bid check: three columns of what the estimate
 * expected to make. It is now where a job is followed from the day it starts
 * to the day it is closed out. The figures the job was bid at stand beside
 * what it is actually costing, area by area, and each area takes entries as
 * the work goes - so a job running over shows while there is still time to
 * do something about it, and the finished report is the record.
 *
 * The figures across the top and the two tiles down the right stay put; only
 * the list between them scrolls. The page still lives at /margin-review, so
 * every link to it keeps working.
 */

const marginMenuLinks: KorbanMenuLink[] = [
  { href: "/", label: "Bid Room" },
  { href: "/projects", label: "Projects" },
  { href: "/estimate-review", label: "Estimate Review" },
  { href: "/takeoff-workspace", label: "Takeoff Workspace" },
  { href: "/backend", label: "Backend" },
  { href: "/settings", label: "Settings" },
];

type Line = { revenue: number; cost: number; hours: number };

export default function MarginReviewPage() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);

  const [projectId, setProjectId] = useState("");
  const [projectName, setProjectName] = useState("");
  const [derived, setDerived] = useState<EstimateDerived | null>(null);
  const [productionKey, setProductionKey] = useState<ProductionKey>("conventional");
  const [rentalDays, setRentalDays] = useState(0);

  const [laborMarkupPercent, setLaborMarkupPercent] = useState(35);
  const [rentalsDirectCostPercent, setRentalsDirectCostPercent] = useState(40);
  const [miscRevenue, setMiscRevenue] = useState(0);
  const [miscCost, setMiscCost] = useState(0);

  const [report, setReport] = useState<JobReport>(emptyJobReport);
  /** The area whose entries are open, and the one an entry is being added to. */
  const [openArea, setOpenArea] = useState<JobArea | null>(null);
  const [addingTo, setAddingTo] = useState<JobArea | null>(null);

  useEffect(() => {
    function load() {
      const project = getActiveProject();
      const saved = loadEstimateState();

      setProjectId(project.projectId);
      setProjectName(project.projectName || "Untitled project");
      setDerived(saved.derived);
      setProductionKey(saved.productionKey);
      setRentalDays(saved.rentalDays);
      setLaborMarkupPercent(saved.laborMarkupPercent);
      setRentalsDirectCostPercent(saved.rentalsDirectCostPercent);
      setMiscRevenue(saved.miscRevenue);
      setMiscCost(saved.miscCost);
      setReport(loadJobReport(project.projectId));
      setIsHydrated(true);
    }

    const delay = window.setTimeout(load, 200);
    window.addEventListener("pageshow", load);

    return () => {
      window.clearTimeout(delay);
      window.removeEventListener("pageshow", load);
    };
  }, []);

  useEffect(() => {
    if (!isHydrated) return;
    saveEstimateState({ laborMarkupPercent, rentalsDirectCostPercent, miscRevenue, miscCost });
  }, [isHydrated, laborMarkupPercent, miscCost, miscRevenue, rentalsDirectCostPercent]);

  useEffect(() => {
    if (!isHydrated || !projectId) return;
    saveJobReport(projectId, report);
  }, [isHydrated, projectId, report]);

  const production = PRODUCTION_TYPES.find((type) => type.key === productionKey) ?? PRODUCTION_TYPES[1];
  /* A finished job is the record: nothing on it changes until it is reopened. */
  const locked = report.status === "Complete";

  const model = useMemo(() => {
    const rentalsRevenue = derived?.rentalsRevenue ?? 0;
    const consumablesRevenue = Math.min(derived?.consumablesRevenue ?? 0, rentalsRevenue);
    const direct = rentalsDirectCostPercent / 100;
    const markup = 1 + laborMarkupPercent / 100;
    const labor = (cost: number, hours: number): Line => ({ revenue: cost * markup, cost, hours });

    /* What the job was bid at, by the areas it is tracked under. */
    const projected: Record<JobArea, Line> = {
      material: { revenue: rentalsRevenue - consumablesRevenue, cost: (rentalsRevenue - consumablesRevenue) * direct, hours: 0 },
      consumables: { revenue: consumablesRevenue, cost: consumablesRevenue * direct, hours: 0 },
      erect: labor(derived?.erectCost ?? 0, derived?.erectHours ?? 0),
      dismantle: labor(derived?.dismantleCost ?? 0, derived?.dismantleHours ?? 0),
      travel: labor(derived?.travelCost ?? 0, derived?.travelHours ?? 0),
      misc: { revenue: miscRevenue, cost: miscCost, hours: 0 },
      changeOrders: { revenue: 0, cost: 0, hours: 0 },
    };
    const actual = Object.fromEntries(
      JOB_AREAS.map((area) => [area.key, areaTotals(report.entries[area.key])]),
    ) as Record<JobArea, Line>;

    const sum = (lines: Record<JobArea, Line>, field: keyof Line) =>
      JOB_AREAS.reduce((total, area) => total + lines[area.key][field], 0);
    const logged = JOB_AREAS.some((area) => report.entries[area.key].length > 0);

    const projectedRevenue = sum(projected, "revenue");
    const projectedCost = sum(projected, "cost");
    /* The contract is what was bid; change orders are the only thing that moves it. */
    const actualRevenue = projectedRevenue + actual.changeOrders.revenue;
    const actualCost = sum(actual, "cost");

    const laborAreas: JobArea[] = ["erect", "dismantle", "travel"];
    const projectedHours = laborAreas.reduce((t, a) => t + projected[a].hours, 0);
    const actualHours = laborAreas.reduce((t, a) => t + actual[a].hours, 0);
    const laborCost = laborAreas.reduce((t, a) => t + projected[a].cost, 0);
    const pieces = derived?.totalPieces ?? 0;

    return {
      projected, actual, logged,
      projectedRevenue, projectedCost,
      projectedProfit: projectedRevenue - projectedCost,
      projectedMargin: projectedRevenue > 0 ? ((projectedRevenue - projectedCost) / projectedRevenue) * 100 : 0,
      actualRevenue, actualCost,
      actualProfit: actualRevenue - actualCost,
      actualMargin: actualRevenue > 0 ? ((actualRevenue - actualCost) / actualRevenue) * 100 : 0,
      projectedHours, actualHours,
      pieces,
      piecesPerHourUp: projected.erect.hours > 0 ? pieces / projected.erect.hours : 0,
      piecesPerHourDown: projected.dismantle.hours > 0 ? pieces / projected.dismantle.hours : 0,
      blendedLaborRate: projectedHours > 0 ? laborCost / projectedHours : 0,
      rentalShareOfLabor: laborCost > 0 ? (rentalsRevenue / laborCost) * 100 : 0,
      monthThereafter: rentalsRevenue - consumablesRevenue,
      travelShare: projectedHours > 0 ? (projected.travel.hours / projectedHours) * 100 : 0,
    };
  }, [derived, laborMarkupPercent, miscCost, miscRevenue, rentalsDirectCostPercent, report.entries]);

  const actualDays = daysOnSite(report);

  function setStatus(status: JobStatus) {
    setReport((prev) => ({
      ...prev,
      status,
      /* Starting a job dates its start; finishing it dates its finish. Either can be corrected by hand. */
      startDate: status !== "Not started" && !prev.startDate ? todayIso() : prev.startDate,
      finishDate: status === "Complete" ? prev.finishDate || todayIso() : prev.finishDate,
    }));
    setAddingTo(null);
  }

  function addEntry(area: JobArea, entry: Omit<JobEntry, "id">) {
    setReport((prev) => ({
      ...prev,
      status: prev.status === "Not started" ? "In progress" : prev.status,
      startDate: prev.startDate || entry.date || todayIso(),
      entries: {
        ...prev.entries,
        [area]: [...prev.entries[area], { ...entry, id: `${area}-${Date.now()}-${prev.entries[area].length}` }],
      },
    }));
    setAddingTo(null);
    setOpenArea(area);
  }

  function removeEntry(area: JobArea, id: string) {
    setReport((prev) => ({
      ...prev,
      entries: { ...prev.entries, [area]: prev.entries[area].filter((entry) => entry.id !== id) },
    }));
  }

  function exportCsv() {
    const cell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
    const rows: (string | number)[][] = [
      ["Job Report", projectName],
      ["Status", report.status, "Start", report.startDate, "Finish", report.finishDate],
      [],
      ["", "Projected", "Actual"],
      ["Revenue", model.projectedRevenue.toFixed(2), model.actualRevenue.toFixed(2)],
      ["Cost", model.projectedCost.toFixed(2), model.logged ? model.actualCost.toFixed(2) : ""],
      ["Gross profit", model.projectedProfit.toFixed(2), model.logged ? model.actualProfit.toFixed(2) : ""],
      ["Margin %", model.projectedMargin.toFixed(1), model.logged ? model.actualMargin.toFixed(1) : ""],
      ["Rental days", rentalDays, actualDays || ""],
      [],
      ["Area", "Projected cost", "Actual cost", "Difference", "Projected hours", "Actual hours"],
      ...JOB_AREAS.map((area) => [
        area.label,
        model.projected[area.key].cost.toFixed(2),
        model.actual[area.key].cost.toFixed(2),
        (model.actual[area.key].cost - model.projected[area.key].cost).toFixed(2),
        area.labor ? model.projected[area.key].hours.toFixed(1) : "",
        area.labor ? model.actual[area.key].hours.toFixed(1) : "",
      ]),
      [],
      ["Entries"],
      ["Area", "Date", "Cost", "Hours", "Price to customer", "Note"],
      ...JOB_AREAS.flatMap((area) =>
        report.entries[area.key].map((entry) => [
          area.label, entry.date, entry.cost.toFixed(2), entry.hours || "", entry.revenue ? entry.revenue.toFixed(2) : "", entry.note,
        ]),
      ),
      [],
      ["Closing notes", report.closingNotes],
    ];
    const csv = rows.map((row) => row.map(cell).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = `${projectName.replace(/[^\w-]+/g, "-") || "job"}-job-report.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  if (!isHydrated) {
    return <main className="min-h-screen bg-korban-base text-white" />;
  }

  const flag = report.flagPercent;

  return (
    <main className="job-report flex min-h-screen flex-col bg-korban-base text-white lg:h-screen">
      <PrintStyles />
      <KorbanHeader
        title="Job Report"
        subtitle={projectName}
        menuLinks={marginMenuLinks}
        menuOpen={menuOpen}
        onMenuToggle={() => setMenuOpen((current) => !current)}
        actionsClassName="gap-2.5"
        actions={
          <>
            <button
              onClick={exportCsv}
              className="no-print rounded-xl border border-zinc-700 px-4 py-2 text-xs font-bold text-zinc-300 transition hover:border-zinc-500 hover:text-white"
            >
              Export
            </button>
            <button
              onClick={() => window.print()}
              className="no-print rounded-xl border border-zinc-700 px-4 py-2 text-xs font-bold text-zinc-300 transition hover:border-zinc-500 hover:text-white"
            >
              Print
            </button>
            <a
              href="/estimate-review"
              className="no-print rounded-xl border border-zinc-700 bg-zinc-400/[0.06] px-4 py-2 text-xs font-bold text-zinc-300 transition hover:border-zinc-500 hover:bg-zinc-400/[0.1]"
            >
              {"\u21a9"} Estimate Review
            </a>
          </>
        }
      />

      <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {/* ---- The figures: stay put while the list scrolls ----------------- */}
          <section className="shrink-0 rounded-2xl border border-orange-500/25 bg-black p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xs font-bold uppercase tracking-[0.18em] text-orange-300">Projected vs. Actual</h2>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-zinc-500">
                  Status
                  <select
                    value={report.status}
                    onChange={(event) => setStatus(event.target.value as JobStatus)}
                    className={`rounded-md border bg-black px-2 py-1 font-mono text-[11px] font-bold normal-case tracking-normal outline-none ${
                      locked ? "border-orange-500/50 text-orange-300" : "border-zinc-800 text-zinc-200 focus:border-orange-500/40"
                    }`}
                  >
                    {JOB_STATUSES.map((status) => (
                      <option key={status} value={status}>{status}</option>
                    ))}
                  </select>
                </label>
                <DateField label="Start" value={report.startDate} disabled={locked}
                  onChange={(startDate) => setReport((prev) => ({ ...prev, startDate }))} />
                <DateField label="Finish" value={report.finishDate} disabled={locked}
                  onChange={(finishDate) => setReport((prev) => ({ ...prev, finishDate }))} />
              </div>
            </div>

            {locked && (
              <p className="mt-2 rounded-lg border border-orange-500/25 bg-orange-500/[0.06] px-3 py-1.5 font-mono text-[10px] text-orange-200/80">
                Final record{report.finishDate ? ` \u00b7 finished ${report.finishDate}` : ""}. Set the status back to In progress to change anything.
              </p>
            )}

            <div className="mt-3 grid grid-cols-2 gap-2 xl:grid-cols-4">
              <Headline label="Revenue" projected={formatMoney(model.projectedRevenue)}
                actual={formatMoney(model.actualRevenue)}
                note={model.actual.changeOrders.revenue !== 0 ? `incl. ${formatMoney(model.actual.changeOrders.revenue)} change orders` : undefined} />
              <Headline label="Cost" projected={formatMoney(model.projectedCost)}
                actual={model.logged ? formatMoney(model.actualCost) : "-"}
                over={model.logged && isOver(model.actualCost, model.projectedCost, flag)} />
              <Headline label="Gross profit" projected={formatMoney(model.projectedProfit)}
                actual={model.logged ? formatMoney(model.actualProfit) : "-"} />
              <Headline label="Margin" projected={`${model.projectedMargin.toFixed(1)}%`}
                actual={model.logged ? `${model.actualMargin.toFixed(1)}%` : "-"} />
            </div>
            {/* Mid-job, profit and margin are flattered by every cost not yet
                logged. Said plainly, so the number is not read as the result. */}
            {model.logged && !locked && (
              <p className="mt-2 font-mono text-[10px] text-zinc-600">
                Actual is what has been logged so far. Profit and margin settle once every cost is in and the job is marked Complete.
              </p>
            )}
          </section>

          {/* ---- The list ---------------------------------------------------- */}
          <div className="job-list min-h-0 flex-1 space-y-2 lg:overflow-y-auto lg:pr-1">
            {!derived && <NoEstimateNotice />}

            <div className="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_96px] gap-3 px-4 font-mono text-[9.5px] uppercase tracking-[0.16em] text-zinc-600 md:grid">
              <span>Area</span>
              <span className="text-right">Projected</span>
              <span className="text-right">Actual</span>
              <span className="text-right">Difference</span>
              <span />
            </div>

            {JOB_AREAS.map((area) => {
              const projected = model.projected[area.key];
              const actual = model.actual[area.key];
              const entries = report.entries[area.key];
              const isChange = area.key === "changeOrders";
              const over = !isChange && entries.length > 0 && isOver(actual.cost, projected.cost, flag);
              const open = openArea === area.key;
              const showHours = area.labor && !isChange;
              return (
                <section
                  key={area.key}
                  className={`rounded-2xl border bg-black ${over ? "border-orange-500/60" : "border-zinc-800"}`}
                >
                  <div className="grid grid-cols-2 items-center gap-3 px-4 py-3 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_96px]">
                    <button
                      onClick={() => setOpenArea(open ? null : area.key)}
                      className="col-span-2 min-w-0 text-left md:col-span-1"
                      title={entries.length > 0 ? "Show or hide the entries" : area.hint}
                    >
                      <span className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-bold text-white">{area.label}</span>
                        {over && (
                          <span className="shrink-0 rounded border border-orange-500/60 bg-orange-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-orange-300">
                            Over {overBy(actual.cost, projected.cost)}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[10px] text-zinc-600">
                        {entries.length === 0 ? area.hint : `${entries.length} entr${entries.length === 1 ? "y" : "ies"} ${open ? "\u25b4" : "\u25be"}`}
                      </span>
                    </button>

                    <Figure label="Projected" money={isChange ? null : projected.cost} hours={showHours ? projected.hours : null}
                      extra={isChange ? "not in the bid" : undefined} />
                    <Figure label="Actual" money={entries.length > 0 ? actual.cost : null} hours={showHours && entries.length > 0 ? actual.hours : null}
                      extra={isChange && entries.length > 0 ? `${formatMoney(actual.revenue)} to customer` : undefined} strong />
                    <Figure label="Difference"
                      money={entries.length > 0 ? (isChange ? actual.revenue - actual.cost : actual.cost - projected.cost) : null}
                      signed tone={isChange ? (actual.revenue - actual.cost >= 0 ? "good" : "bad") : actual.cost > projected.cost ? "bad" : "good"}
                      extra={isChange && entries.length > 0 ? "profit on the extra" : undefined} />

                    <button
                      onClick={() => { setAddingTo(addingTo === area.key ? null : area.key); setOpenArea(area.key); }}
                      disabled={locked}
                      className="no-print col-span-2 rounded-lg border border-orange-500/40 bg-orange-500/10 px-2 py-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-orange-300 transition hover:border-orange-500/70 hover:bg-orange-500/20 disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-transparent disabled:text-zinc-700 md:col-span-1"
                    >
                      + Add
                    </button>
                  </div>

                  {/* How far through the hours the job is - where a job running over shows first. */}
                  {showHours && projected.hours > 0 && entries.length > 0 && (
                    <div className="px-4 pb-3">
                      <Progress done={actual.hours} of={projected.hours} flag={flag} />
                    </div>
                  )}

                  {addingTo === area.key && !locked && (
                    <EntryForm area={area.key} hours={area.labor} price={isChange}
                      onSave={(entry) => addEntry(area.key, entry)} onCancel={() => setAddingTo(null)} />
                  )}

                  {open && entries.length > 0 && (
                    <ul className="border-t border-zinc-900 px-4 py-2">
                      {entries.map((entry) => (
                        <li key={entry.id} className="flex flex-wrap items-center gap-x-4 gap-y-0.5 border-b border-zinc-900/70 py-1.5 font-mono text-[11px] last:border-b-0">
                          <span className="w-[84px] shrink-0 text-zinc-500">{entry.date || "-"}</span>
                          <span className="w-[88px] shrink-0 text-right font-bold text-zinc-200">{formatMoney(entry.cost)}</span>
                          {area.labor && <span className="w-[64px] shrink-0 text-right text-zinc-400">{entry.hours ? `${formatNumber(entry.hours)} h` : ""}</span>}
                          {isChange && <span className="w-[110px] shrink-0 text-right text-zinc-400">{entry.revenue ? `${formatMoney(entry.revenue)} price` : ""}</span>}
                          <span className="min-w-0 flex-1 truncate font-sans text-zinc-400">{entry.note}</span>
                          {!locked && (
                            <button onClick={() => removeEntry(area.key, entry.id)}
                              className="no-print shrink-0 rounded border border-zinc-800 px-1.5 py-0.5 text-[9px] text-zinc-600 transition hover:border-red-500/50 hover:text-red-400"
                              aria-label="Remove this entry">
                              remove
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}

            {/* ---- How long the gear has stood ------------------------------- */}
            {(() => {
              const over = actualDays > 0 && rentalDays > 0 && isOver(actualDays, rentalDays, flag);
              return (
                <section className={`rounded-2xl border bg-black ${over ? "border-orange-500/60" : "border-zinc-800"}`}>
                  <div className="grid grid-cols-2 items-center gap-3 px-4 py-3 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_96px]">
                    <div className="col-span-2 min-w-0 md:col-span-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-bold text-white">Rental duration</span>
                        {over && (
                          <span className="shrink-0 rounded border border-orange-500/60 bg-orange-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-orange-300">
                            Over {overBy(actualDays, rentalDays)}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[10px] text-zinc-600">
                        {report.startDate
                          ? `From ${report.startDate} to ${report.finishDate || "today"}`
                          : "Counts from the start date above"}
                      </span>
                    </div>
                    <Figure label="Projected" text={rentalDays > 0 ? `${rentalDays} days` : null} />
                    <Figure label="Actual" text={actualDays > 0 ? `${actualDays} days` : null} strong />
                    <Figure label="Difference"
                      text={actualDays > 0 && rentalDays > 0 ? `${actualDays - rentalDays > 0 ? "+" : ""}${actualDays - rentalDays} days` : null}
                      tone={actualDays > rentalDays ? "bad" : "good"} />
                    <span />
                  </div>
                </section>
              );
            })()}

            {/* ---- Closing notes ---------------------------------------------- */}
            <section className="rounded-2xl border border-zinc-800 bg-black p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-[0.18em] text-zinc-300">Closing notes</h3>
                <p className="font-mono text-[10px] text-zinc-600">What went right, what went wrong - kept with the job for the next bid like it</p>
              </div>
              <textarea
                value={report.closingNotes}
                onChange={(event) => setReport((prev) => ({ ...prev, closingNotes: event.target.value }))}
                disabled={locked}
                rows={4}
                placeholder="Crew size, access problems, weather, what you would price differently..."
                className="mt-3 w-full resize-y rounded-xl border border-zinc-800 bg-[#0f0f0f] px-3 py-2 text-[12px] leading-5 text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-orange-500/40 disabled:text-zinc-400"
              />
            </section>
          </div>
        </div>

        {/* ---- Right column: stays put --------------------------------------- */}
        <aside className="flex w-full shrink-0 flex-col gap-3 lg:w-[300px] lg:overflow-y-auto">
          <section className="rounded-2xl border border-zinc-800 bg-black p-4">
            <h2 className="text-xs font-bold uppercase tracking-[0.18em] text-zinc-300">Job Basis</h2>
            <p className="mt-1 text-[10px] text-zinc-600">What the projected figures are built on.</p>
            <div className="mt-3 space-y-1.5">
              <NumberField label="Labor markup" value={laborMarkupPercent} onChange={setLaborMarkupPercent} suffix="%" disabled={locked} />
              <NumberField label="Rentals direct cost" value={rentalsDirectCostPercent} onChange={setRentalsDirectCostPercent} suffix="%" disabled={locked} />
              <NumberField label="Misc revenue" value={miscRevenue} onChange={setMiscRevenue} prefix="$" disabled={locked} />
              <NumberField label="Misc cost" value={miscCost} onChange={setMiscCost} prefix="$" disabled={locked} />
              <NumberField label="Flag when over by" value={report.flagPercent} suffix="%" disabled={locked}
                onChange={(flagPercent) => setReport((prev) => ({ ...prev, flagPercent }))} />
            </div>
            <p className="mt-3 text-[10px] leading-4 text-zinc-600">
              Rentals direct cost is a share of rental revenue until yard cost per piece comes in from Backend.
            </p>
          </section>

          <section className="rounded-2xl border border-zinc-800 bg-black p-4">
            <h2 className="text-xs font-bold uppercase tracking-[0.18em] text-zinc-300">Key Figures</h2>
            <p className="mt-1 text-[10px] text-zinc-600">{production.title}</p>
            <div className="mt-3 space-y-1.5">
              <KeyFigure label="Labor hours used"
                value={model.projectedHours > 0 ? `${formatNumber(model.actualHours)} of ${formatNumber(model.projectedHours)}` : "-"} />
              <KeyFigure label="Pieces per hour, up" value={model.piecesPerHourUp > 0 ? model.piecesPerHourUp.toFixed(1) : "-"} />
              <KeyFigure label="Pieces per hour, down" value={model.piecesPerHourDown > 0 ? model.piecesPerHourDown.toFixed(1) : "-"} />
              <KeyFigure label="Blended labor rate" value={model.blendedLaborRate > 0 ? `${formatMoney(model.blendedLaborRate)}/h` : "-"} />
              <KeyFigure label="Rental as % of labor cost" value={model.rentalShareOfLabor > 0 ? `${model.rentalShareOfLabor.toFixed(0)}%` : "-"} />
              <KeyFigure label="Month thereafter" value={model.monthThereafter > 0 ? formatMoney(model.monthThereafter) : "-"} />
              <KeyFigure label="Travel share of hours" value={model.projectedHours > 0 ? `${model.travelShare.toFixed(0)}%` : "-"} />
            </div>
          </section>
        </aside>
      </div>
    </main>
  );
}

// -----------------------------------------------------------------------------

/** Over what was projected by more than the flag allows. */
function isOver(actual: number, projected: number, flagPercent: number) {
  return projected > 0 && actual > projected * (1 + flagPercent / 100);
}

function overBy(actual: number, projected: number) {
  return `${Math.round(((actual - projected) / projected) * 100)}%`;
}

/**
 * Printing.
 *
 * The page is dark; a printed report is black on white, without the buttons,
 * and with the whole list on the paper rather than the part that was in view.
 */
function PrintStyles() {
  return (
    <style>{`
      @media print {
        .job-report, .job-report * { background: #fff !important; color: #111 !important; border-color: #bbb !important; box-shadow: none !important; }
        .job-report { height: auto !important; display: block !important; }
        .job-report .job-list, .job-report aside { overflow: visible !important; }
        .job-report .no-print { display: none !important; }
        .job-report section { break-inside: avoid; }
      }
    `}</style>
  );
}

function NoEstimateNotice() {
  return (
    <div className="rounded-2xl border border-zinc-700 bg-zinc-400/[0.06] px-4 py-3">
      <p className="text-[12px] text-zinc-300">
        No estimate figures yet, so the Projected column is empty. Open Estimate Review and set
        the rental, labor and production numbers - this page reads from there.
      </p>
    </div>
  );
}

function Headline({
  label, projected, actual, note, over,
}: {
  label: string;
  projected: string;
  actual: string;
  note?: string;
  over?: boolean;
}) {
  return (
    <div className={`rounded-xl border bg-[#0f0f0f] px-3 py-2.5 ${over ? "border-orange-500/60" : "border-zinc-900"}`}>
      <p className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-zinc-500">{label}</p>
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        <div>
          <p className="font-mono text-[8.5px] uppercase tracking-[0.14em] text-zinc-600">Projected</p>
          <p className="truncate font-mono text-[15px] font-bold text-zinc-300">{projected}</p>
        </div>
        <div>
          <p className="font-mono text-[8.5px] uppercase tracking-[0.14em] text-zinc-600">Actual</p>
          <p className={`truncate font-mono text-[15px] font-bold ${actual === "-" ? "text-zinc-700" : "text-orange-400"}`}>{actual}</p>
        </div>
      </div>
      {note && <p className="mt-1 truncate font-mono text-[9.5px] text-zinc-600">{note}</p>}
    </div>
  );
}

function Figure({
  label, money, hours, text, extra, strong, signed, tone,
}: {
  label: string;
  money?: number | null;
  hours?: number | null;
  text?: string | null;
  extra?: string;
  strong?: boolean;
  signed?: boolean;
  tone?: "good" | "bad";
}) {
  const has = text != null || money != null;
  const shown = text != null
    ? text
    : money != null
      ? `${signed && money > 0 ? "+" : ""}${formatMoney(money)}`
      : "-";
  const color = !has ? "text-zinc-700"
    : tone === "bad" ? "text-orange-400"
    : tone === "good" ? "text-emerald-400/90"
    : strong ? "text-zinc-100" : "text-zinc-300";
  return (
    <div className="min-w-0 md:text-right">
      <p className="font-mono text-[8.5px] uppercase tracking-[0.14em] text-zinc-600 md:hidden">{label}</p>
      <p className={`truncate font-mono text-[13px] font-bold ${color}`}>{shown}</p>
      {(hours != null || extra) && (
        <p className="truncate font-mono text-[10px] text-zinc-600">
          {hours != null ? `${formatNumber(hours)} h` : extra}
        </p>
      )}
    </div>
  );
}

function Progress({ done, of, flag }: { done: number; of: number; flag: number }) {
  const percent = of > 0 ? (done / of) * 100 : 0;
  const over = isOver(done, of, flag);
  return (
    <div>
      <div className="h-1.5 overflow-hidden rounded-full bg-zinc-900">
        <div className={`h-full rounded-full ${over ? "bg-orange-500" : "bg-zinc-400"}`} style={{ width: `${Math.min(100, percent)}%` }} />
      </div>
      <p className="mt-1 font-mono text-[9.5px] text-zinc-600">
        {percent.toFixed(0)}% of projected hours used
      </p>
    </div>
  );
}

function EntryForm({
  area, hours, price, onSave, onCancel,
}: {
  area: JobArea;
  hours: boolean;
  price: boolean;
  onSave: (entry: Omit<JobEntry, "id">) => void;
  onCancel: () => void;
}) {
  const [date, setDate] = useState(todayIso);
  const [cost, setCost] = useState("");
  const [worked, setWorked] = useState("");
  const [revenue, setRevenue] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  function save() {
    const entry = { date, cost: Number(cost) || 0, hours: Number(worked) || 0, revenue: Number(revenue) || 0, note: note.trim() };
    if (entry.cost <= 0 && entry.hours <= 0 && entry.revenue <= 0) {
      setError(hours ? "Enter a cost or hours first" : "Enter a cost first");
      return;
    }
    onSave(entry);
  }

  const input = "rounded-md border border-zinc-800 bg-black px-2 py-1.5 font-mono text-[11px] text-zinc-200 outline-none focus:border-orange-500/40";
  const clear = () => setError("");
  return (
    <div className="no-print border-t border-zinc-900 bg-[#0b0b0b] px-4 py-3">
      <div className="flex flex-wrap items-end gap-2">
        <FormField label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${input} w-[140px]`} />
        </FormField>
        <FormField label="Cost $">
          <input type="number" min="0" value={cost} onChange={(e) => { setCost(e.target.value); clear(); }} className={`${input} w-[110px] text-right`} autoFocus />
        </FormField>
        {hours && (
          <FormField label="Hours">
            <input type="number" min="0" value={worked} onChange={(e) => { setWorked(e.target.value); clear(); }} className={`${input} w-[84px] text-right`} />
          </FormField>
        )}
        {price && (
          <FormField label="Price to customer $">
            <input type="number" min="0" value={revenue} onChange={(e) => { setRevenue(e.target.value); clear(); }} className={`${input} w-[130px] text-right`} />
          </FormField>
        )}
        <FormField label="Note" grow>
          <input value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }}
            placeholder={area === "changeOrders" ? "What was added" : "What this was for"} className={`${input} w-full font-sans`} />
        </FormField>
        <button onClick={save} className="rounded-lg bg-korban-accent px-3 py-1.5 text-[11px] font-bold text-black transition hover:bg-orange-400">
          Save
        </button>
        <button onClick={onCancel} className="rounded-lg border border-zinc-800 px-3 py-1.5 text-[11px] font-bold text-zinc-400 transition hover:border-zinc-600 hover:text-white">
          Cancel
        </button>
      </div>
      {error && <p className="mt-1.5 font-mono text-[10px] text-red-400">{error}</p>}
    </div>
  );
}

function FormField({ label, grow, children }: { label: string; grow?: boolean; children: ReactNode }) {
  return (
    <label className={`flex flex-col gap-1 ${grow ? "min-w-[160px] flex-1" : ""}`}>
      <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-zinc-600">{label}</span>
      {children}
    </label>
  );
}

function DateField({
  label, value, onChange, disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-zinc-500">
      {label}
      <input
        type="date"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="rounded-md border border-zinc-800 bg-black px-2 py-1 font-mono text-[11px] text-zinc-200 outline-none focus:border-orange-500/40 disabled:text-zinc-500"
      />
    </label>
  );
}

function KeyFigure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 rounded-xl border border-zinc-900 bg-[#0f0f0f] px-3 py-2">
      <span className="text-[11px] text-zinc-400">{label}</span>
      <span className="font-mono text-[12px] font-bold text-zinc-200">{value}</span>
    </div>
  );
}

function NumberField({
  label, value, onChange, prefix, suffix, disabled,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  prefix?: string;
  suffix?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-900 bg-[#0f0f0f] px-3 py-2">
      <span className="text-[11px] text-zinc-400">{label}</span>
      <div className="flex items-center gap-1.5">
        {prefix && <span className="font-mono text-[10px] text-zinc-600">{prefix}</span>}
        <input
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(Math.max(0, Number(event.target.value || 0)))}
          type="number"
          className="w-20 rounded-md border border-zinc-800 bg-black px-2 py-1 text-right font-mono text-[11px] font-bold text-zinc-300 outline-none focus:border-orange-500/40 disabled:text-zinc-600"
        />
        {suffix && <span className="w-3 text-[10px] text-zinc-600">{suffix}</span>}
      </div>
    </div>
  );
}

function formatMoney(value: number) {
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

function formatNumber(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}
