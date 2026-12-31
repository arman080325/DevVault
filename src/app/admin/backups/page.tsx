"use client";

import React from "react";
import { BackupCheckForm } from "@/components/admin/backup-check-form";
import { PlayOnce } from "@/components/admin/admin-effects";
import {
  DataTable,
  LoadState,
  PageHead,
  Section,
  useAdminData,
} from "@/components/admin/admin-page";
import { Stage4Panels, type Stage4Payload } from "@/components/admin/stage4-panels";

interface BackupsPayload {
  stage4: Stage4Payload;
  keys: Array<{ name: string; use: string; optional: boolean; status: "set" | "missing" }>;
}

export default function AdminBackupsPage() {
  const { data, error, reload } = useAdminData<BackupsPayload>("/api/admin/backups");
  const missing = data?.keys.filter((k) => k.status === "missing" && !k.optional).length ?? 0;

  return (
    <div className="space-y-5">
      <PageHead title="Backups and keys">
        What would be lost if the database failed, and which keys this deployment has. Keys show only whether they are set, never their value.
      </PageHead>

      <LoadState error={error} loading={!data} onRetry={reload} />

      {data && (
        <>
          <PlayOnce>
            <Stage4Panels
              stage4={data.stage4}
              onRefresh={() => void reload()}
              show="backups"
              backupActions={<BackupCheckForm onSaved={() => void reload()} />}
            />
          </PlayOnce>

          <Section
            title="Keys"
            sub={missing === 0 ? "Every key this deployment needs is set" : `${missing} ${missing === 1 ? "key is" : "keys are"} missing`}
          >
            <DataTable caption="Environment keys" head={[{ label: "Key" }, { label: "Used for" }, { label: "Status" }]}>
              {data.keys.map((k) => (
                <tr key={k.name}>
                  <th scope="row"><code className="font-mono text-[12.5px]">
                      {k.name.split("_").map((part, i) => (
                        <React.Fragment key={i}>{i > 0 && <>_<wbr /></>}{part}</React.Fragment>
                      ))}
                    </code></th>
                  <td>{k.use}</td>
                  <td>
                    <span className={`admin-badge ${k.status === "set" ? "admin-badge-good" : k.optional ? "admin-badge-neutral" : "admin-badge-warn"}`}>
                      {k.status === "missing" && k.optional ? "missing, optional" : k.status}
                    </span>
                  </td>
                </tr>
              ))}
            </DataTable>
          </Section>
        </>
      )}
    </div>
  );
}
