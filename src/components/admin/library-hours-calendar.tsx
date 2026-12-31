"use client";

import React, { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { DailySeriesPoint } from "@/lib/admin/queries";
import { PlayOnce } from "@/components/admin/admin-effects";

interface LibraryHoursCalendarProps {
  /** False while fewer than five people are behind the pattern. */
  shown: boolean;
  rangeDays: 7 | 30 | 90;
  utcHeatmap: number[][];
  utcCalendar: DailySeriesPoint[];
  eveningPctUtc: number;
  busiestUtcSlot: { dayIndex: number; hour: number; count: number } | null;
}

const SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const FULL_DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const CAL_DAY_LABELS = ["Mon", "", "Wed", "", "Fri", "", "Sun"];

function formatUtcHour(h: number): string {
  return `${String(h).padStart(2, "0")}:00`;
}

export function buildCalendarColumns(utcCalendar: DailySeriesPoint[]) {
  // Align utcCalendar (oldest -> newest) onto a Mon..Sun 7-row x N-week grid
  if (utcCalendar.length === 0) return [];
  const firstDate = new Date(`${utcCalendar[0].date}T00:00:00.000Z`);
  const leadingEmpty = (firstDate.getUTCDay() + 6) % 7;
  const padded: Array<DailySeriesPoint | null> = [
    ...Array<null>(leadingEmpty).fill(null),
    ...utcCalendar,
  ];
  const weeks: Array<Array<DailySeriesPoint | null>> = [];
  for (let i = 0; i < padded.length; i += 7) {
    const col = padded.slice(i, i + 7);
    while (col.length < 7) col.push(null);
    weeks.push(col);
  }
  return weeks;
}

export function LibraryHoursCalendar({
  shown,
  rangeDays,
  utcHeatmap,
  utcCalendar,
  eveningPctUtc,
  busiestUtcSlot,
}: LibraryHoursCalendarProps) {
  const [weekOffset, setWeekOffset] = useState(0);

  const heatMax = useMemo(() => {
    let m = 0;
    for (const row of utcHeatmap) {
      for (const v of row) if (v > m) m = v;
    }
    return m;
  }, [utcHeatmap]);

  const allWeeks = useMemo(() => buildCalendarColumns(utcCalendar), [utcCalendar]);
  const visibleWeeks = useMemo(() => {
    if (allWeeks.length <= 11) return allWeeks;
    const end = Math.max(11, allWeeks.length - weekOffset);
    const start = Math.max(0, end - 11);
    return allWeeks.slice(start, end);
  }, [allWeeks, weekOffset]);

  const calMax = useMemo(
    () => Math.max(0, ...utcCalendar.map((d) => d.count)),
    [utcCalendar]
  );

  const busiestCalDay = useMemo(() => {
    if (calMax === 0) return null;
    return utcCalendar.find((d) => d.count === calMax) ?? null;
  }, [calMax, utcCalendar]);

  const monthHeader = (weekIdx: number): string => {
    const col = visibleWeeks[weekIdx];
    const firstValid = col?.find((c): c is DailySeriesPoint => c !== null);
    if (!firstValid) return "";
    const curMonth = new Date(`${firstValid.date}T00:00:00.000Z`).toLocaleDateString("en-GB", {
      month: "short",
      timeZone: "UTC",
    });
    if (weekIdx === 0) return curMonth;
    const prevValid = visibleWeeks[weekIdx - 1]?.find((c): c is DailySeriesPoint => c !== null);
    if (!prevValid) return curMonth;
    const prevMonth = new Date(`${prevValid.date}T00:00:00.000Z`).toLocaleDateString("en-GB", {
      month: "short",
      timeZone: "UTC",
    });
    return curMonth !== prevMonth ? curMonth : "";
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section className="v2-glass-card">
        <div className="v2-sec-h">
          <div>
            <h2>When people save ({rangeDays}d)</h2>
            <p>By weekday and hour · All times UTC</p>
          </div>
          <span className="admin-badge admin-badge-neutral">All times UTC</span>
        </div>

        {!shown ? (
          <p className="py-8 text-center text-xs text-[var(--muted)]">
            Hidden until at least 5 people have saved links in this period, so the hours cannot describe one person.
          </p>
        ) : heatMax === 0 ? (
          <p className="py-8 text-center text-xs text-[var(--muted)]">
            No resources saved in the last {rangeDays} days (UTC).
          </p>
        ) : (
          <PlayOnce>
            <div
              className="v2-hours"
              role="img"
              aria-label={
                busiestUtcSlot
                  ? `Links saved by UTC weekday and hour. Busiest: ${FULL_DAYS[busiestUtcSlot.dayIndex]} at ${formatUtcHour(busiestUtcSlot.hour)} UTC with ${busiestUtcSlot.count}`
                  : "Links saved by UTC weekday and hour"
              }
            >
              {SHORT_DAYS.map((dayName, dIdx) => (
                <React.Fragment key={dayName}>
                  <small>{dayName}</small>
                  {(utcHeatmap[dIdx] || Array(24).fill(0)).map((val, hIdx) => {
                    const k = val > 0 ? Math.round(12 + (val / heatMax) * 88) : 0;
                    return (
                      <i
                        key={`${dIdx}-${hIdx}`}
                        style={{ "--k": `${k}%`, "--i": hIdx } as React.CSSProperties}
                        title={`${FULL_DAYS[dIdx]} at ${formatUtcHour(hIdx)} UTC: ${val} ${
                          val === 1 ? "link" : "links"
                        }`}
                      />
                    );
                  })}
                </React.Fragment>
              ))}
              <span />
              {Array.from({ length: 24 }, (_, h) => (
                <small key={h}>{h % 6 === 0 ? formatUtcHour(h) : ""}</small>
              ))}
            </div>
            <p className="mt-3 text-xs text-[var(--muted)]">
              {eveningPctUtc}% of links in the last {rangeDays} days were saved after 18:00 UTC.
              {busiestUtcSlot &&
                ` Busiest slot: ${FULL_DAYS[busiestUtcSlot.dayIndex]} at ${formatUtcHour(
                  busiestUtcSlot.hour
                )} UTC (${busiestUtcSlot.count}).`}
            </p>
          </PlayOnce>
        )}
      </section>

      <section className="v2-glass-card">
        <div className="v2-sec-h">
          <div>
            <h2>Every day (UTC calendar)</h2>
            <p>Last 11 weeks · All times UTC</p>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="admin-badge admin-badge-neutral">All times UTC</span>
            {allWeeks.length > 11 && (
              <>
                <button
                  type="button"
                  aria-label="Previous weeks"
                  disabled={weekOffset >= allWeeks.length - 11}
                  onClick={() => setWeekOffset((w) => Math.min(allWeeks.length - 11, w + 1))}
                  className="v2-icon-btn h-7 w-7"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Next weeks"
                  disabled={weekOffset === 0}
                  onClick={() => setWeekOffset((w) => Math.max(0, w - 1))}
                  className="v2-icon-btn h-7 w-7"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        </div>

        {!shown ? (
          <p className="py-8 text-center text-xs text-[var(--muted)]">
            Hidden until at least 5 people have saved links in this period.
          </p>
        ) : calMax === 0 ? (
          <p className="py-8 text-center text-xs text-[var(--muted)]">
            No daily captures recorded in the last 11 weeks (UTC).
          </p>
        ) : (
          <PlayOnce>
            <div
              className="v2-cal"
              style={{
                gridTemplateColumns: `34px repeat(${visibleWeeks.length}, minmax(0, 1fr))`,
              }}
              role="img"
              aria-label={`UTC daily capture calendar. Busiest day: ${
                busiestCalDay ? `${busiestCalDay.date} (${busiestCalDay.count})` : "none"
              }`}
            >
              <span />
              {visibleWeeks.map((_, wIdx) => (
                <small key={wIdx}>{monthHeader(wIdx)}</small>
              ))}
              {CAL_DAY_LABELS.map((label, dIdx) => (
                <React.Fragment key={dIdx}>
                  <small>{label}</small>
                  {visibleWeeks.map((col, wIdx) => {
                    const cell = col[dIdx];
                    if (!cell) return <span key={`${wIdx}-${dIdx}`} />;
                    const k = cell.count > 0 ? Math.round(14 + (cell.count / calMax) * 86) : 0;
                    return (
                      <i
                        key={cell.date}
                        style={{ "--k": `${k}%`, "--i": wIdx } as React.CSSProperties}
                        title={`${cell.date} (UTC): ${cell.count} ${
                          cell.count === 1 ? "link" : "links"
                        }`}
                      />
                    );
                  })}
                </React.Fragment>
              ))}
            </div>
            <p className="mt-3 text-xs text-[var(--muted)]">
              Stronger color means more links saved on that UTC date.
              {busiestCalDay &&
                ` Busiest day: ${busiestCalDay.date} (${busiestCalDay.count} ${
                  busiestCalDay.count === 1 ? "link" : "links"
                }).`}
            </p>
          </PlayOnce>
        )}
      </section>
    </div>
  );
}
