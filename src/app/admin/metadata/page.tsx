"use client";

import React from "react";
import { CountUp } from "@/components/admin/admin-effects";
import {
  DataTable,
  Figures,
  LoadState,
  Meter,
  PageHead,
  Section,
  SourceNote,
  useAdminData,
} from "@/components/admin/admin-page";
import { LinkTracer } from "@/components/admin/link-tracer";
import { LookupFlow } from "@/components/admin/lookup-flow";
import type { LookupReport } from "@/lib/admin/lookups";

const percent = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

const KEY_LABEL = { set: "Set", missing: "Missing", not_needed: "Not needed" } as const;

export default function AdminMetadataPage() {
  const { data, error, reload } = useAdminData<LookupReport>("/api/admin/metadata");
  const ready = data?.status === "ready";
  const any = ready && data.finished + data.refused + data.limited > 0;
  const rate = data ? percent(data.found, data.finished) : 0;
  const topReason = Math.max(1, ...(data?.reasons.map((r) => r.count) ?? []));

  return (
    <div className="space-y-5">
      <PageHead title="Link metadata">
        The part that fills in titles and pictures when someone adds a link. Counts only: which link it was, and who added it, are not stored.
      </PageHead>

      <LoadState error={error} loading={!data} onRetry={reload} />

      {data && (
        <SourceNote
          status={data.status}
          truncated={data.truncated}
          migration="20261231000000_create_metadata_events.sql"
          what="Lookups"
        />
      )}

      {ready && (
        <Figures
          items={[
            { label: "Lookups", value: <CountUp value={data.finished} />, note: `Last ${data.days} days` },
            {
              label: "Found a title",
              value: data.found,
              of: data.finished,
              tone: rate >= data.goalPct ? "var(--good)" : "var(--warn)",
              note:
                data.finished === 0
                  ? `None yet. Goal: ${data.goalPct}% or more`
                  : `${rate.toFixed(1)}%. ${rate >= data.goalPct ? "Meets" : "Below"} the ${data.goalPct}% goal`,
            },
            {
              label: "Answered from cache",
              value: data.fromCache,
              of: data.finished,
              note: data.finished === 0 ? "None yet" : "No request sent out",
            },
            { label: "Over the rate limit", value: <CountUp value={data.limited} />, note: "30 lookups a minute each" },
          ]}
        />
      )}

      <LinkTracer />

      {ready && !any && (
        <Section title="No lookups yet">
          <p className="text-[13px] text-[var(--muted)]">
            Nobody has looked up a link in the last {data.days} days. Counts appear here as people add links.
          </p>
        </Section>
      )}

      {any && (
        <>
          <div className="max-[720px]:hidden">
            <Section title="Where lookups go" sub="Closer dots mean more traffic">
              <LookupFlow report={data} />
            </Section>
          </div>

          <Section title="Providers">
            <DataTable
              caption="Lookups by provider"
              head={[
                { label: "Provider" },
                { label: "Health" },
                { label: "Lookups", number: true },
                { label: "Found a title" },
                { label: "Slowest 5%", number: true },
                { label: "From cache", number: true },
                { label: "Access key" },
              ]}
            >
              {data.providers.map((p) => {
                const found = percent(p.found, p.lookups);
                const healthy = found >= data.goalPct;
                return (
                  <tr key={p.id}>
                    <th scope="row">{p.name}</th>
                    <td>
                      {p.lookups === 0 ? (
                        <span className="admin-badge admin-badge-neutral">Not used</span>
                      ) : (
                        <span className={`admin-badge ${healthy ? "admin-badge-good" : "admin-badge-warn"}`}>
                          {healthy ? "Healthy" : "Failing often"}
                        </span>
                      )}
                    </td>
                    <td className="n">{p.lookups}</td>
                    <td>
                      {p.lookups > 0 ? (
                        <Meter value={p.found} max={p.lookups} label={`${found.toFixed(1)}%`} tone={healthy ? "var(--s2)" : "var(--s1)"} />
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className="n">{p.slowest5Ms === null ? "–" : `${(p.slowest5Ms / 1000).toFixed(1)} s`}</td>
                    <td className="n">{p.lookups > 0 ? `${Math.round(percent(p.fromCache, p.lookups))}%` : "–"}</td>
                    <td>
                      <span className={`admin-badge ${p.key === "set" ? "admin-badge-good" : p.key === "missing" ? "admin-badge-warn" : "admin-badge-neutral"}`}>
                        {KEY_LABEL[p.key]}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          </Section>

          <Section title="Why lookups fail" sub="The link is still saved, without a title or picture">
            {data.reasons.length === 0 ? (
              <p className="text-[13px] text-[var(--muted)]">No lookup failed in the last {data.days} days.</p>
            ) : (
              <DataTable caption="Reasons lookups fail" head={[{ label: "Reason" }, { label: "Times" }]}>
                {data.reasons.map((r) => (
                  <tr key={r.code}>
                    <th scope="row">
                      {r.label}
                      <small>{r.refused ? "Refused on purpose, so not counted as a failure" : r.code}</small>
                    </th>
                    <td>
                      <Meter value={r.count} max={topReason} label={String(r.count)} tone={r.refused ? "var(--rule-strong)" : "var(--s1)"} />
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
