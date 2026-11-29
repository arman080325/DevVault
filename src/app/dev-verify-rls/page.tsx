"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { notFound, useRouter } from "next/navigation";
import { getBrowserSupabase } from "@/lib/supabase/client";
import {
  runLiveRlsVerification,
  KNOWN_TEST_RESOURCE_ID,
  type RlsTestStep,
  type RlsVerificationResult,
} from "@/lib/testing/verify-rls-live";

export default function DevVerifyRlsPage() {
  // Gate: never available in production builds
  if (process.env.NODE_ENV === "production") {
    notFound();
  }

  const router = useRouter();
  const [sessionUser, setSessionUser] = useState<{ id: string; email?: string } | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [steps, setSteps] = useState<RlsTestStep[]>([]);
  const [result, setResult] = useState<RlsVerificationResult | null>(null);
  const autoRanRef = useRef(false);

  // Check auth status on mount
  useEffect(() => {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      setIsLoadingAuth(false);
      return;
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setSessionUser({
          id: session.user.id,
          email: session.user.email,
        });
      }
      setIsLoadingAuth(false);
    });
  }, []);

  const handleRunVerification = useCallback(async () => {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      alert("Supabase client is not available.");
      return;
    }

    setIsRunning(true);
    setResult(null);
    setSteps([]);

    try {
      const res = await runLiveRlsVerification(supabase, (step) => {
        setSteps((prev) => {
          const index = prev.findIndex((s) => s.id === step.id);
          if (index >= 0) {
            const next = [...prev];
            next[index] = step;
            return next;
          }
          return [...prev, step];
        });
      });

      setResult(res);
      // Expose results on window for programmatic inspection
      if (typeof window !== "undefined") {
        (window as any).__DEVVAULT_RLS_RESULTS__ = res;
      }
    } catch (err) {
      console.error("[DevVerifyRlsPage] Error running verification:", err);
    } finally {
      setIsRunning(false);
    }
  }, []);

  // Expose global window helper for console / automated runners
  useEffect(() => {
    if (typeof window !== "undefined") {
      (window as any).__DEVVAULT_VERIFY_RLS__ = handleRunVerification;
    }
  }, [handleRunVerification]);

  // Support ?auto=true query param
  useEffect(() => {
    if (sessionUser && !autoRanRef.current && typeof window !== "undefined") {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get("auto") === "true") {
        autoRanRef.current = true;
        handleRunVerification();
      }
    }
  }, [sessionUser, handleRunVerification]);

  if (isLoadingAuth) {
    return (
      <div className="min-h-screen bg-[#11100e] text-[#f5f2eb] flex items-center justify-center p-8">
        <p className="text-sm font-mono text-[#a89f91]">Checking authenticated session...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#11100e] text-[#f5f2eb] p-6 sm:p-12 font-sans">
      <div className="max-w-4xl mx-auto space-y-8">
        {/* Header */}
        <header className="border-b border-[#2d2924] pb-6 flex items-start justify-between">
          <div>
            <div className="inline-block px-2 py-0.5 mb-2 text-xs font-mono font-semibold tracking-wide uppercase bg-[#282119] text-[#e07a5f] border border-[#e07a5f]/30 rounded">
              Development Only Test Harness
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#fcfbf8]">
              Live Remote RLS UPDATE Verification
            </h1>
            <p className="text-sm text-[#a89f91] mt-1">
              Phase 06 / Workstream 6C — Authenticated PostgREST validation for RLS-01 &amp; RLS-02
            </p>
          </div>

          <button
            type="button"
            onClick={() => router.push("/")}
            className="px-3 py-1.5 text-xs font-mono text-[#a89f91] hover:text-[#f5f2eb] border border-[#2d2924] rounded hover:border-[#423c34] transition-colors"
          >
            ← Back to App
          </button>
        </header>

        {/* Auth State Card */}
        <div className="p-5 rounded-xl border border-[#2d2924] bg-[#1a1815] space-y-3">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#a89f91]">
            Active Authenticated Session
          </h2>
          {sessionUser ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="font-semibold text-[#fcfbf8]">{sessionUser.email || "Authenticated User"}</span>
                </div>
                <div className="font-mono text-xs text-[#a89f91]">
                  User ID: <span className="text-[#d8d0c5]">{sessionUser.id}</span>
                </div>
                <div className="font-mono text-xs text-[#a89f91]">
                  Target Test Resource: <span className="text-[#e07a5f]">{KNOWN_TEST_RESOURCE_ID}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleRunVerification}
                disabled={isRunning}
                className={`px-5 py-2.5 rounded-lg font-medium text-sm transition-all shadow-sm ${
                  isRunning
                    ? "bg-[#2d2924] text-[#a89f91] cursor-not-allowed"
                    : "bg-[#e07a5f] hover:bg-[#d0694e] text-white"
                }`}
              >
                {isRunning ? "Verifying RLS Policies..." : "Run Authenticated Verification"}
              </button>
            </div>
          ) : (
            <div className="p-4 rounded-lg bg-[#241c18] border border-[#e07a5f]/30 space-y-2">
              <p className="text-sm text-[#e07a5f] font-medium">
                No active authenticated session detected.
              </p>
              <p className="text-xs text-[#a89f91]">
                Live RLS verification requires an authenticated JWT to test user ownership policies.
                Please sign in to DevVault on the main page, then return to this harness.
              </p>
              <button
                type="button"
                onClick={() => router.push("/")}
                className="mt-2 inline-block px-4 py-2 bg-[#e07a5f] text-white rounded text-xs font-semibold"
              >
                Go to Sign In
              </button>
            </div>
          )}
        </div>

        {/* Execution Steps */}
        {steps.length > 0 && (
          <div className="p-5 rounded-xl border border-[#2d2924] bg-[#1a1815] space-y-4">
            <h2 className="text-xs font-mono uppercase tracking-wider text-[#a89f91]">
              Live Verification Pipeline
            </h2>

            <div className="space-y-3">
              {steps.map((s) => (
                <div
                  key={s.id}
                  className={`p-3.5 rounded-lg border text-sm transition-colors ${
                    s.status === "passed"
                      ? "border-emerald-500/30 bg-emerald-950/20 text-[#f5f2eb]"
                      : s.status === "failed"
                      ? "border-red-500/40 bg-red-950/20 text-red-200"
                      : s.status === "running"
                      ? "border-[#e07a5f]/40 bg-[#e07a5f]/10 text-[#f5f2eb]"
                      : "border-[#2d2924] bg-[#141210] text-[#a89f91]"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      {s.status === "passed" && (
                        <span className="text-emerald-400 font-bold">✓</span>
                      )}
                      {s.status === "failed" && (
                        <span className="text-red-400 font-bold">✗</span>
                      )}
                      {s.status === "running" && (
                        <span className="text-[#e07a5f] animate-spin">◷</span>
                      )}
                      {s.status === "pending" && (
                        <span className="text-[#555] font-bold">○</span>
                      )}
                      <span className="font-semibold">{s.name}</span>
                    </div>

                    <span className="font-mono text-xs uppercase px-2 py-0.5 rounded bg-[#11100e]/50 border border-[#2d2924]">
                      {s.status}
                    </span>
                  </div>

                  {s.error && (
                    <div className="mt-2 p-2 bg-red-950/40 rounded border border-red-500/30 text-xs font-mono text-red-300">
                      Error: {s.error}
                    </div>
                  )}

                  {s.details && (
                    <pre className="mt-2 p-2 bg-[#11100e] rounded border border-[#2d2924] text-[11px] font-mono text-[#a89f91] overflow-x-auto">
                      {JSON.stringify(s.details, null, 2)}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Final Results Payload */}
        {result && (
          <div className="p-5 rounded-xl border border-[#2d2924] bg-[#1a1815] space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-mono uppercase tracking-wider text-[#a89f91]">
                Complete Structured Results Payload
              </h2>
              <span
                className={`text-xs font-mono font-bold px-2.5 py-1 rounded ${
                  result.overallSuccess
                    ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                    : "bg-red-500/20 text-red-400 border border-red-500/30"
                }`}
              >
                {result.overallSuccess ? "ALL TESTS PASSED" : "FAILED"}
              </span>
            </div>

            <pre
              id="rls-test-results"
              className="p-4 bg-[#11100e] rounded-lg border border-[#2d2924] text-xs font-mono text-[#d8d0c5] overflow-x-auto max-h-[380px] overflow-y-auto"
            >
              {JSON.stringify(result, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
