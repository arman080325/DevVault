import React from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth/admin-guard";
import { AdminShell } from "@/components/admin/admin-shell";
import "./admin.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "DevVault Admin Console",
  robots: { index: false, follow: false },
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const auth = await requireAdmin(null);

  if (!auth.ok) {
    const title =
      auth.statusCode === 401
        ? "Sign in required"
        : auth.statusCode === 403
          ? "Administrator access required"
          : "Authorization unavailable";

    return (
      <div className="admin-shell flex min-h-screen items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-6 text-center shadow-[var(--shadow)]">
          <p className="font-mono text-xs uppercase tracking-wider text-[var(--accent-ink)]">
            HTTP {auth.statusCode}
          </p>
          <h1
            className="mt-2 text-2xl font-medium text-[var(--ink)]"
            style={{ fontFamily: "var(--font-serif)" }}
          >
            {title}
          </h1>
          <p className="mt-2 text-sm text-[var(--muted)]">{auth.message}</p>
          <div className="mt-5 flex justify-center gap-3">
            <Link
              href="/"
              className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] hover:opacity-90"
            >
              Return to DevVault
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const adminName =
    typeof auth.user.user_metadata?.full_name === "string" &&
    auth.user.user_metadata.full_name.trim()
      ? auth.user.user_metadata.full_name.trim()
      : auth.user.email?.split("@")[0] || "Admin";

  return (
    <AdminShell adminName={adminName} adminEmail={auth.user.email ?? null}>
      {children}
    </AdminShell>
  );
}

