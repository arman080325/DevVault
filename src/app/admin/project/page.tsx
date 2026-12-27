import React from "react";
import { requireAdmin } from "@/lib/auth/admin-guard";
import {
  CI_CHECKS_LIST,
  PROJECT_MAP_COLS,
  PROJECT_MAP_NODES,
  PROJECT_MAP_TASKS,
  REPO_FACTS,
} from "@/lib/admin/project-map";
import { ProjectMapView } from "@/components/admin/project-map-view";

export const dynamic = "force-dynamic";

export default async function AdminProjectPage() {
  const auth = await requireAdmin(null);
  if (!auth.ok) {
    return null;
  }

  return (
    <ProjectMapView
      cols={PROJECT_MAP_COLS}
      nodes={PROJECT_MAP_NODES}
      tasks={PROJECT_MAP_TASKS}
      facts={REPO_FACTS}
      ciChecks={CI_CHECKS_LIST}
    />
  );
}
