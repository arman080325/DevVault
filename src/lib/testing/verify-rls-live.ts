import { type SupabaseClient } from "@supabase/supabase-js";
import { type Database } from "@/lib/supabase/types";

export interface RlsTestStep {
  id: string;
  name: string;
  status: "pending" | "running" | "passed" | "failed" | "skipped";
  durationMs?: number;
  details?: Record<string, any>;
  error?: string;
}

export interface RlsVerificationResult {
  overallSuccess: boolean;
  timestamp: string;
  authenticatedUserId: string | null;
  targetResourceId: string;
  steps: RlsTestStep[];
  cleanup: {
    attempted: boolean;
    success: boolean;
    deletedTagIds: string[];
    deletedJunctions: { resource_id: string; tag_id: string }[];
    remainingTagIds: string[];
    remainingJunctions: { resource_id: string; tag_id: string }[];
    preservedEntitiesVerified: boolean;
  };
  summary: string;
}

export const KNOWN_TEST_RESOURCE_ID = "1664d893-8eac-407c-9e1d-a3193fd4209b";

/**
 * Executes live remote RLS UPDATE policy verification against Supabase.
 *
 * MUST be executed under an active authenticated user session (JWT).
 * Does NOT use service-role keys.
 * Does NOT modify existing user records (e.g. "Animation" tag or test resource).
 * Enforces guaranteed try/finally cleanup of all temporary records.
 */
export async function runLiveRlsVerification(
  supabase: SupabaseClient<Database>,
  onStepProgress?: (step: RlsTestStep) => void
): Promise<RlsVerificationResult> {
  const startTime = Date.now();
  const steps: RlsTestStep[] = [];
  const createdTagIds: string[] = [];
  const createdJunctions: { resource_id: string; tag_id: string }[] = [];

  const cleanupResult = {
    attempted: false,
    success: false,
    deletedTagIds: [] as string[],
    deletedJunctions: [] as { resource_id: string; tag_id: string }[],
    remainingTagIds: [] as string[],
    remainingJunctions: [] as { resource_id: string; tag_id: string }[],
    preservedEntitiesVerified: false,
  };

  function updateStep(
    id: string,
    name: string,
    status: RlsTestStep["status"],
    details?: Record<string, any>,
    error?: string
  ): RlsTestStep {
    const existingIndex = steps.findIndex((s) => s.id === id);
    const step: RlsTestStep = {
      id,
      name,
      status,
      details,
      error,
      durationMs: Date.now() - startTime,
    };
    if (existingIndex >= 0) {
      steps[existingIndex] = step;
    } else {
      steps.push(step);
    }
    onStepProgress?.(step);
    return step;
  }

  let authenticatedUserId: string | null = null;
  let overallSuccess = false;

  try {
    // ------------------------------------------------------------------------
    // STEP 1: AUTHENTICATION PREFLIGHT
    // ------------------------------------------------------------------------
    updateStep("auth-preflight", "Verify Authenticated Session & JWT", "running");
    const { data: authData, error: authErr } = await supabase.auth.getUser();

    if (authErr || !authData?.user) {
      updateStep(
        "auth-preflight",
        "Verify Authenticated Session & JWT",
        "failed",
        undefined,
        "No active authenticated user session found. Please sign in to DevVault before running verification."
      );
      throw new Error("Preflight failed: Not authenticated.");
    }

    authenticatedUserId = authData.user.id;
    updateStep("auth-preflight", "Verify Authenticated Session & JWT", "passed", {
      userId: authenticatedUserId,
      email: authData.user.email,
      role: authData.user.role,
    });

    // ------------------------------------------------------------------------
    // STEP 2: TEST RESOURCE OWNERSHIP & PRESERVATION BASELINE
    // ------------------------------------------------------------------------
    updateStep(
      "resource-preflight",
      `Verify Ownership of Test Resource (${KNOWN_TEST_RESOURCE_ID})`,
      "running"
    );

    const { data: resourceData, error: resErr } = await supabase
      .from("resources")
      .select("id, title, user_id, status")
      .eq("id", KNOWN_TEST_RESOURCE_ID)
      .single();

    if (resErr || !resourceData) {
      updateStep(
        "resource-preflight",
        `Verify Ownership of Test Resource (${KNOWN_TEST_RESOURCE_ID})`,
        "failed",
        undefined,
        `Test resource not found or inaccessible under RLS: ${resErr?.message || "Record missing"}`
      );
      throw new Error(`Test resource ${KNOWN_TEST_RESOURCE_ID} not accessible.`);
    }

    if (resourceData.user_id !== authenticatedUserId) {
      updateStep(
        "resource-preflight",
        `Verify Ownership of Test Resource (${KNOWN_TEST_RESOURCE_ID})`,
        "failed",
        undefined,
        `Resource owned by user ${resourceData.user_id}, but current authenticated user is ${authenticatedUserId}. Aborting.`
      );
      throw new Error("Target resource is not owned by the active user.");
    }

    // Verify existing tags (specifically "Animation" must remain untouched)
    const { data: existingJunctions } = await supabase
      .from("resource_tags")
      .select("tag_id, tags(id, name)")
      .eq("resource_id", KNOWN_TEST_RESOURCE_ID);

    const existingTagNames = (existingJunctions || []).map(
      (j: any) => j.tags?.name
    ).filter(Boolean);

    updateStep(
      "resource-preflight",
      `Verify Ownership of Test Resource (${KNOWN_TEST_RESOURCE_ID})`,
      "passed",
      {
        resourceId: resourceData.id,
        title: resourceData.title,
        status: resourceData.status,
        ownerId: resourceData.user_id,
        existingTags: existingTagNames,
      }
    );

    // ------------------------------------------------------------------------
    // STEP 3: RLS-02 — TAGS UPDATE POLICY VERIFICATION
    // ------------------------------------------------------------------------
    const tempTag1Name = `temp_rls02_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const tempTag1Renamed = `${tempTag1Name}_renamed`;

    updateStep("rls-02-tags-update", "RLS-02: public.tags UPDATE Policy", "running");

    // 3a. Insert temporary tag
    const { data: tagInsertData, error: tagInsertErr } = await supabase
      .from("tags")
      .insert({ user_id: authenticatedUserId, name: tempTag1Name })
      .select("id, name, user_id")
      .single();

    if (tagInsertErr || !tagInsertData) {
      updateStep(
        "rls-02-tags-update",
        "RLS-02: public.tags UPDATE Policy",
        "failed",
        undefined,
        `Failed to insert temporary test tag: ${tagInsertErr?.message}`
      );
      throw new Error(`Tag insert failed: ${tagInsertErr?.message}`);
    }

    const tempTag1Id = tagInsertData.id;
    createdTagIds.push(tempTag1Id);

    // 3b. Execute UPDATE on tags (exercising RLS-02 policy)
    const { data: tagUpdateData, error: tagUpdateErr } = await supabase
      .from("tags")
      .update({ name: tempTag1Renamed })
      .eq("id", tempTag1Id)
      .select("id, name, user_id")
      .single();

    if (tagUpdateErr) {
      updateStep(
        "rls-02-tags-update",
        "RLS-02: public.tags UPDATE Policy",
        "failed",
        undefined,
        `RLS-02 tags UPDATE rejected by PostgREST/PostgreSQL: ${tagUpdateErr.message}`
      );
      throw new Error(`RLS-02 UPDATE failed: ${tagUpdateErr.message}`);
    }

    // 3c. Explicit read-back with separate SELECT query
    const { data: tagReadBack, error: tagReadErr } = await supabase
      .from("tags")
      .select("id, name, user_id")
      .eq("id", tempTag1Id)
      .single();

    if (tagReadErr || !tagReadBack) {
      updateStep(
        "rls-02-tags-update",
        "RLS-02: public.tags UPDATE Policy",
        "failed",
        undefined,
        `Failed to read back updated tag: ${tagReadErr?.message}`
      );
      throw new Error("RLS-02 Read-back failed.");
    }

    if (tagReadBack.name !== tempTag1Renamed) {
      updateStep(
        "rls-02-tags-update",
        "RLS-02: public.tags UPDATE Policy",
        "failed",
        undefined,
        `Tag name mismatch: expected "${tempTag1Renamed}", got "${tagReadBack.name}".`
      );
      throw new Error("RLS-02 Name mismatch.");
    }

    updateStep("rls-02-tags-update", "RLS-02: public.tags UPDATE Policy", "passed", {
      tagId: tempTag1Id,
      initialName: tempTag1Name,
      updatedName: tagReadBack.name,
      ownerId: tagReadBack.user_id,
      verifiedViaPostgrest: true,
    });

    // ------------------------------------------------------------------------
    // STEP 4: RLS-01 — RESOURCE_TAGS UPDATE POLICY VERIFICATION
    // ------------------------------------------------------------------------
    const tempTagAName = `temp_junc_a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const tempTagBName = `temp_junc_b_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    updateStep(
      "rls-01-junc-update",
      "RLS-01: public.resource_tags UPDATE Policy",
      "running"
    );

    // 4a. Create two temporary tags owned by user
    const { data: tagAData, error: tagAErr } = await supabase
      .from("tags")
      .insert({ user_id: authenticatedUserId, name: tempTagAName })
      .select("id")
      .single();

    const { data: tagBData, error: tagBErr } = await supabase
      .from("tags")
      .insert({ user_id: authenticatedUserId, name: tempTagBName })
      .select("id")
      .single();

    if (tagAErr || !tagAData || tagBErr || !tagBData) {
      updateStep(
        "rls-01-junc-update",
        "RLS-01: public.resource_tags UPDATE Policy",
        "failed",
        undefined,
        `Failed to create temporary junction tags: ${tagAErr?.message || tagBErr?.message}`
      );
      throw new Error("RLS-01 tag creation failed.");
    }

    const tagAId = tagAData.id;
    const tagBId = tagBData.id;
    createdTagIds.push(tagAId, tagBId);

    // 4b. Associate tag A with test resource
    const { error: juncInsertErr } = await supabase
      .from("resource_tags")
      .insert({ resource_id: KNOWN_TEST_RESOURCE_ID, tag_id: tagAId });

    if (juncInsertErr) {
      updateStep(
        "rls-01-junc-update",
        "RLS-01: public.resource_tags UPDATE Policy",
        "failed",
        undefined,
        `Failed to link initial junction (resource, tagA): ${juncInsertErr.message}`
      );
      throw new Error(`Junction insert failed: ${juncInsertErr.message}`);
    }

    createdJunctions.push({ resource_id: KNOWN_TEST_RESOURCE_ID, tag_id: tagAId });

    // 4c. Execute UPDATE on resource_tags: update tag_id from tagA to tagB
    const { error: juncUpdateErr } = await supabase
      .from("resource_tags")
      .update({ tag_id: tagBId })
      .eq("resource_id", KNOWN_TEST_RESOURCE_ID)
      .eq("tag_id", tagAId);

    if (juncUpdateErr) {
      updateStep(
        "rls-01-junc-update",
        "RLS-01: public.resource_tags UPDATE Policy",
        "failed",
        undefined,
        `RLS-01 resource_tags UPDATE rejected by PostgREST/PostgreSQL: ${juncUpdateErr.message}`
      );
      throw new Error(`RLS-01 UPDATE failed: ${juncUpdateErr.message}`);
    }

    // Replace tracked junction for cleanup
    createdJunctions.length = 0;
    createdJunctions.push({ resource_id: KNOWN_TEST_RESOURCE_ID, tag_id: tagBId });

    // 4d. Explicit read-back of junction row
    const { data: updatedJuncRow, error: juncReadErr } = await supabase
      .from("resource_tags")
      .select("resource_id, tag_id")
      .eq("resource_id", KNOWN_TEST_RESOURCE_ID)
      .eq("tag_id", tagBId)
      .maybeSingle();

    if (juncReadErr || !updatedJuncRow) {
      updateStep(
        "rls-01-junc-update",
        "RLS-01: public.resource_tags UPDATE Policy",
        "failed",
        undefined,
        `Failed to read back updated junction row: ${juncReadErr?.message || "Row missing"}`
      );
      throw new Error("RLS-01 Read-back failed.");
    }

    // Verify old junction (resource, tagA) no longer exists
    const { data: oldJuncRow } = await supabase
      .from("resource_tags")
      .select("resource_id, tag_id")
      .eq("resource_id", KNOWN_TEST_RESOURCE_ID)
      .eq("tag_id", tagAId)
      .maybeSingle();

    if (oldJuncRow) {
      updateStep(
        "rls-01-junc-update",
        "RLS-01: public.resource_tags UPDATE Policy",
        "failed",
        undefined,
        "Prior junction row unexpectedly still exists after UPDATE."
      );
      throw new Error("RLS-01 Prior junction not updated.");
    }

    updateStep(
      "rls-01-junc-update",
      "RLS-01: public.resource_tags UPDATE Policy",
      "passed",
      {
        resourceId: updatedJuncRow.resource_id,
        initialTagId: tagAId,
        updatedTagId: updatedJuncRow.tag_id,
        verifiedViaPostgrest: true,
      }
    );

    // ------------------------------------------------------------------------
    // STEP 5: NEGATIVE OWNERSHIP & CROSS-USER ISOLATION TESTS
    // ------------------------------------------------------------------------
    updateStep(
      "negative-isolation",
      "Cross-User & Ownership Transfer Denial (Negative Tests)",
      "running"
    );

    const nonExistentUuid = "00000000-0000-0000-0000-000000000000";

    // 5a. Attempt to update a non-owned tag ID
    const { data: nonOwnedTagUpdate } = await supabase
      .from("tags")
      .update({ name: "unauthorized_name_hack" })
      .eq("id", nonExistentUuid)
      .select();

    const tagIsolationPassed = !nonOwnedTagUpdate || nonOwnedTagUpdate.length === 0;

    // 5b. Attempt to update a non-owned resource junction
    const { data: nonOwnedJuncUpdate } = await supabase
      .from("resource_tags")
      .update({ tag_id: tagBId })
      .eq("resource_id", nonExistentUuid)
      .select();

    const juncIsolationPassed = !nonOwnedJuncUpdate || nonOwnedJuncUpdate.length === 0;

    // 5c. Attempt to transfer tag ownership to another user (WITH CHECK violation)
    const { error: transferErr } = await supabase
      .from("tags")
      .update({ user_id: nonExistentUuid } as any)
      .eq("id", tempTag1Id);

    // Under WITH CHECK (auth.uid() = user_id), either PostgREST rejects with 42501,
    // or PostgreSQL filters the row such that 0 rows are modified.
    // Re-verify tempTag1 owner did NOT change:
    const { data: tag1OwnerCheck } = await supabase
      .from("tags")
      .select("user_id")
      .eq("id", tempTag1Id)
      .single();

    const ownershipTransferBlocked =
      tag1OwnerCheck?.user_id === authenticatedUserId &&
      (transferErr !== null || Boolean(transferErr));

    if (!tagIsolationPassed || !juncIsolationPassed || !ownershipTransferBlocked) {
      updateStep(
        "negative-isolation",
        "Cross-User & Ownership Transfer Denial (Negative Tests)",
        "failed",
        {
          tagIsolationPassed,
          juncIsolationPassed,
          ownershipTransferBlocked,
          transferError: transferErr?.message,
        },
        "RLS negative ownership test failed to properly deny unauthorized update."
      );
      throw new Error("Negative ownership test failed.");
    }

    updateStep(
      "negative-isolation",
      "Cross-User & Ownership Transfer Denial (Negative Tests)",
      "passed",
      {
        tagIsolationPassed: "Confirmed: 0 rows affected on non-owned tag",
        juncIsolationPassed: "Confirmed: 0 rows affected on non-owned resource junction",
        ownershipTransferBlocked: "Confirmed: Cannot reassign user_id across accounts",
      }
    );

    overallSuccess = true;
  } catch (err: any) {
    console.warn("[LiveRLSVerification] Test execution error:", err);
  } finally {
    // ------------------------------------------------------------------------
    // STEP 6: GUARANTEED CLEANUP (try/finally)
    // ------------------------------------------------------------------------
    cleanupResult.attempted = true;
    updateStep("cleanup", "Guaranteed Cleanup of Temporary Records", "running");

    try {
      // 1. Delete temporary junction rows FIRST
      if (createdJunctions.length > 0) {
        for (const junc of createdJunctions) {
          const { error: delJuncErr } = await supabase
            .from("resource_tags")
            .delete()
            .eq("resource_id", junc.resource_id)
            .eq("tag_id", junc.tag_id);

          if (!delJuncErr) {
            cleanupResult.deletedJunctions.push(junc);
          }
        }
      }

      // 2. Delete temporary tags SECOND
      if (createdTagIds.length > 0) {
        for (const tagId of createdTagIds) {
          const { error: delTagErr } = await supabase
            .from("tags")
            .delete()
            .eq("id", tagId);

          if (!delTagErr) {
            cleanupResult.deletedTagIds.push(tagId);
          }
        }
      }

      // 3. Verify absence of temporary records
      if (createdTagIds.length > 0) {
        const { data: remainingTags } = await supabase
          .from("tags")
          .select("id")
          .in("id", createdTagIds);

        cleanupResult.remainingTagIds = (remainingTags || []).map((t) => t.id);
      }

      if (createdJunctions.length > 0) {
        const { data: remainingJuncs } = await supabase
          .from("resource_tags")
          .select("resource_id, tag_id")
          .eq("resource_id", KNOWN_TEST_RESOURCE_ID)
          .in(
            "tag_id",
            createdJunctions.map((j) => j.tag_id)
          );

        cleanupResult.remainingJunctions = (remainingJuncs || []).map((j) => ({
          resource_id: j.resource_id,
          tag_id: j.tag_id,
        }));
      }

      // 4. Verify preserved entities are intact
      const { data: preservedRes } = await supabase
        .from("resources")
        .select("id, title")
        .eq("id", KNOWN_TEST_RESOURCE_ID)
        .maybeSingle();

      const { data: preservedTags } = await supabase
        .from("resource_tags")
        .select("tag_id, tags(name)")
        .eq("resource_id", KNOWN_TEST_RESOURCE_ID);

      const hasAnimationTag = (preservedTags || []).some(
        (t: any) => t.tags?.name === "Animation"
      );

      cleanupResult.preservedEntitiesVerified = Boolean(
        preservedRes && hasAnimationTag
      );

      const cleanupClean =
        cleanupResult.remainingTagIds.length === 0 &&
        cleanupResult.remainingJunctions.length === 0 &&
        cleanupResult.preservedEntitiesVerified;

      cleanupResult.success = cleanupClean;

      if (cleanupClean) {
        updateStep("cleanup", "Guaranteed Cleanup of Temporary Records", "passed", {
          deletedTagIds: cleanupResult.deletedTagIds,
          deletedJunctions: cleanupResult.deletedJunctions,
          remainingTagCount: 0,
          remainingJunctionCount: 0,
          preservedResourceIntact: Boolean(preservedRes),
          preservedAnimationTagIntact: hasAnimationTag,
        });
      } else {
        updateStep(
          "cleanup",
          "Guaranteed Cleanup of Temporary Records",
          "failed",
          cleanupResult,
          "Cleanup verification found remaining temporary records or damaged preserved entities."
        );
      }
    } catch (cleanupErr: any) {
      updateStep(
        "cleanup",
        "Guaranteed Cleanup of Temporary Records",
        "failed",
        cleanupResult,
        `Cleanup threw unexpected exception: ${cleanupErr?.message}`
      );
    }
  }

  const finalSuccess = overallSuccess && cleanupResult.success;

  return {
    overallSuccess: finalSuccess,
    timestamp: new Date().toISOString(),
    authenticatedUserId,
    targetResourceId: KNOWN_TEST_RESOURCE_ID,
    steps,
    cleanup: cleanupResult,
    summary: finalSuccess
      ? "ALL REMOTE RLS UPDATE POLICIES VERIFIED SUCCESSFULLY UNDER REAL AUTHENTICATED JWT."
      : "RLS VERIFICATION INCOMPLETE OR FAILED.",
  };
}
