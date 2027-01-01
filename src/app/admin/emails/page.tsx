"use client";

import React, { useState } from "react";
import { ExternalLink } from "lucide-react";
import {
  DataTable,
  LoadState,
  Meter,
  PageHead,
  Section,
  SourceNote,
  useAdminData,
} from "@/components/admin/admin-page";
import { useAdminMotion } from "@/components/admin/admin-motion-context";
import { Mailroom } from "@/components/admin/mailroom";
import { ProgressRing } from "@/components/admin/progress-ring";
import type { EmailReport } from "@/lib/admin/emails";

export default function AdminEmailsPage() {
  const { data, error, reload } = useAdminData<EmailReport>("/api/admin/emails");
  const { shouldPause } = useAdminMotion();
  const [selected, setSelected] = useState("beta_invitation");
  const [opened, setOpened] = useState(false);

  const kind = data?.kinds.find((k) => k.id === selected);
  const sent = data?.kinds.reduce((sum, k) => sum + k.sent, 0) ?? 0;
  const delivered = data?.kinds.reduce((sum, k) => sum + k.delivered, 0) ?? 0;
  const ready = data?.status === "ready";

  return (
    <div className="space-y-5">
      <PageHead
        title="Emails"
        tools={
          ready && sent > 0 ? (
            <ProgressRing value={delivered} max={sent} label="Emails delivered" caption="Delivered" />
          ) : undefined
        }
      >
        {ready && sent > 0
          ? `${sent.toLocaleString("en-GB")} sent in ${data.days} days, ${((delivered / sent) * 100).toFixed(1)}% delivered. `
          : ""}
        Counts only. Addresses are never stored here.
      </PageHead>

      <LoadState error={error} loading={!data} onRetry={reload} />

      {data && (
        <>
          <SourceNote
            status={data.status}
            truncated={data.truncated}
            migration="20261227010000_create_admin_stage3_telemetry.sql"
            what="Email deliveries"
          />
          {(!data.sending || !data.webhook) && (
            <p role="status" className="rounded-lg border border-[color:color-mix(in_srgb,var(--warn)_30%,transparent)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn)]">
              {!data.sending
                ? "This deployment cannot send email: RESEND_API_KEY or the sender address is missing."
                : "Resend cannot report deliveries here: RESEND_WEBHOOK_SECRET is missing."}
            </p>
          )}

          <Section title="The mailroom" sub="Pick a kind of email to read it">
            {ready && sent === 0 && (
              <p className="mb-3 text-[13px] text-[var(--muted)]">
                Resend has not reported an email in the last {data.days} days, so nothing moves yet.
              </p>
            )}
            <Mailroom
              kinds={data.kinds}
              selected={selected}
              onSelect={(id) => {
                setSelected(id);
                setOpened(true);
              }}
            />
          </Section>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {kind && (
              <Section title={kind.name}>
                <dl className="v2-kv">
                  <div><dt>Sent when</dt><dd>{kind.when}</dd></div>
                  <div><dt>Goes to</dt><dd>{kind.to}</dd></div>
                </dl>
                {kind.preview ? (
                  <>
                    <div key={kind.id} className={`v2-env${opened && !shouldPause ? " opening" : ""}`}>
                      <div className="sheet">
                        <small>Subject</small>
                        <b>{kind.preview.subject}</b>
                        <iframe title={`Preview of ${kind.name}`} sandbox="" srcDoc={kind.preview.html} />
                      </div>
                      <div className="pocket" />
                    </div>
                    <p className="mt-3 text-[13px] text-[var(--muted)]">The template that is sent, filled with example text.</p>
                  </>
                ) : (
                  <p className="text-[13px] text-[var(--muted)]">
                    Supabase sends these, and their text is edited there, so there is no preview. This count also holds emails sent before kinds were recorded.
                  </p>
                )}
              </Section>
            )}

            <div className="min-w-0 space-y-5">
              <Section
                title="Came back"
                sub={`Last ${data.days} days`}
                tools={
                  <a href="https://resend.com/emails" target="_blank" rel="noreferrer" className="v2-btn ghost">
                    Open Resend <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                }
              >
                {!ready ? (
                  <p className="text-[13px] text-[var(--muted)]">No counts to show.</p>
                ) : data.problems.bounced + data.problems.failed + data.problems.complained === 0 ? (
                  <p className="text-[13px] text-[var(--muted)]">Nothing came back, and nobody marked an email as spam.</p>
                ) : (
                  <>
                    <dl className="v2-kv">
                      <div><dt>Refused by the mailbox</dt><dd>{data.problems.bounced}</dd></div>
                      <div><dt>Never sent out</dt><dd>{data.problems.failed}</dd></div>
                      <div><dt>Marked as spam</dt><dd>{data.problems.complained}</dd></div>
                    </dl>
                    <p className="text-[13px] text-[var(--muted)]">
                      Resend shows which address it was, and why. Fix the address there, or remove the tester.
                    </p>
                  </>
                )}
              </Section>

              {ready && (
                <Section title="By kind">
                  <DataTable
                    caption="Emails by kind"
                    head={[
                      { label: "Email" },
                      { label: "Sent", number: true },
                      { label: "Delivered" },
                      { label: "Came back", number: true },
                    ]}
                  >
                    {data.kinds.map((k) => (
                      <tr key={k.id}>
                        <th scope="row">{k.name}</th>
                        <td className="n">{k.sent}</td>
                        <td>
                          {k.sent > 0 ? (
                            <Meter value={k.delivered} max={k.sent} label={`${Math.round((k.delivered / k.sent) * 100)}%`} />
                          ) : (
                            "–"
                          )}
                        </td>
                        <td className="n">{k.returned}</td>
                      </tr>
                    ))}
                  </DataTable>
                </Section>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
