"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { VaultEmblem } from "@/components/layout/brand";
import {
  Activity,
  BarChart3,
  Bell,
  FileText,
  HeartPulse,
  Inbox,
  Menu,
  Moon,
  Pause,
  Play,
  Search,
  ShieldCheck,
  Sliders,
  Sun,
  Users,
  UserPlus,
  X,
  ArrowLeft,
} from "lucide-react";
import {
  AdminMotionProvider,
  useAdminMotion,
} from "@/components/admin/admin-motion-context";

interface AdminShellProps {
  adminName: string;
  adminEmail: string | null;
  children: React.ReactNode;
}

const NAV_GROUPS = [
  {
    label: "Workspace",
    items: [
      { href: "/admin", label: "Overview", icon: Activity },
      { href: "/admin/feedback", label: "Feedback", icon: Inbox },
      { href: "/admin/testers", label: "Beta testers", icon: UserPlus },
    ],
  },
  {
    label: "People & Insights",
    items: [
      { href: "/admin/users", label: "Users", icon: Users },
      { href: "/admin/insights", label: "Library insights", icon: BarChart3 },
    ],
  },
  {
    label: "Governance",
    items: [
      { href: "/admin/health", label: "System health", icon: HeartPulse },
      { href: "/admin/operations", label: "Operations", icon: Sliders },
      { href: "/admin/access", label: "Admin access", icon: ShieldCheck },
      { href: "/admin/audit", label: "Audit log", icon: FileText },
    ],
  },
];

interface SearchResult {
  feedback: Array<{ id: string; title: string; status: string; severity: string }>;
  testers: Array<{ id: string; email: string; status: string }>;
  users: Array<{ id: string; name: string; email: string | null; isAdmin: boolean }>;
}

interface AttentionItem {
  id: string;
  label: string;
  detail: string;
  tone: "bad" | "warn" | "info";
  href: string;
}

export function AdminShell(props: AdminShellProps) {
  return (
    <AdminMotionProvider>
      <AdminShellInner {...props} />
    </AdminMotionProvider>
  );
}

function AdminShellInner({
  adminName,
  adminEmail,
  children,
}: AdminShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { shouldPause, stillMotion, toggleMotion } = useAdminMotion();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult | null>(null);
  const [bellOpen, setBellOpen] = useState(false);
  const [attention, setAttention] = useState<AttentionItem[]>([]);

  useEffect(() => {
    setIsDark(document.documentElement.classList.contains("dark"));
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/overview?range=30", { credentials: "same-origin", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.needsAttention) {
          setAttention(data.needsAttention);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);

  const toggleTheme = useCallback(() => {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    document.documentElement.classList.toggle("light", !next);
    setIsDark(next);
    try {
      localStorage.setItem("devvault-theme", next ? "dark" : "light");
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (!isInput && e.key === "/") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (e.key === "Escape") {
        setPaletteOpen(false);
        setBellOpen(false);
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!paletteOpen) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/admin/search?q=${encodeURIComponent(trimmed)}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) setSearchResults(data);
        })
        .catch(() => {});
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [paletteOpen, searchQuery]);

  const navigateFromPalette = (href: string) => {
    setPaletteOpen(false);
    setSearchQuery("");
    setSearchResults(null);
    router.push(href);
  };

  const isActive = (href: string) =>
    href === "/admin" ? pathname === "/admin" : pathname.startsWith(href);

  const initials = adminName
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("") || "AD";

  return (
    <div
      className="admin-shell flex h-screen w-full overflow-hidden"
      data-still={shouldPause ? "true" : "false"}
    >
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-[var(--raised)] focus:px-3 focus:py-2 focus:text-sm focus:shadow"
      >
        Skip to content
      </a>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[232px] shrink-0 flex-col border-r border-[var(--rule)] bg-[var(--side-bg)] px-3 py-4 transition-transform md:static md:translate-x-0 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        aria-label="Admin sidebar"
      >
        <div className="mb-4 flex items-center justify-between px-2">
          <Link href="/admin" className="flex items-center gap-2 text-[var(--side-ink)]">
            <VaultEmblem size={24} />
            <span className="text-lg font-semibold tracking-tight">
              Dev
              <em
                className="font-medium italic text-[var(--accent-ink)]"
                style={{ fontFamily: "var(--font-serif)" }}
              >
                Vault
              </em>
            </span>
            <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-[var(--accent-ink)]">
              Admin
            </span>
          </Link>
          <button
            type="button"
            className="rounded p-1 text-[var(--side-quiet)] hover:bg-[var(--side-hover)] md:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-4 overflow-y-auto" aria-label="Admin sections">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <p className="mb-1 px-2 text-xs font-medium text-[var(--side-quiet)]">
                {group.label}
              </p>
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = isActive(item.href);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setMobileOpen(false)}
                        aria-current={active ? "page" : undefined}
                        className={`flex min-h-[38px] items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors ${
                          active
                            ? "bg-[var(--raised)] font-semibold text-[var(--ink)] shadow-sm"
                            : "font-medium text-[var(--side-ink)]/80 hover:bg-[var(--side-hover)] hover:text-[var(--side-ink)]"
                        }`}
                      >
                        <Icon
                          className="h-4 w-4 shrink-0"
                          style={{ color: active ? "var(--accent)" : undefined }}
                        />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="mt-4 space-y-2 border-t border-[var(--rule)] pt-3">
          <Link
            href="/"
            className="flex min-h-[36px] items-center gap-2 rounded-md px-2.5 text-xs font-medium text-[var(--side-quiet)] hover:bg-[var(--side-hover)] hover:text-[var(--side-ink)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to DevVault
          </Link>
          <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-ink)]">
              {initials}
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[var(--side-ink)]">
                {adminName}
              </p>
              <p className="truncate text-[11px] text-[var(--side-quiet)]">
                {adminEmail || "Administrator"}
              </p>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="relative z-20 flex h-14 shrink-0 items-center gap-2 border-b border-[var(--rule)] bg-[var(--surface)] px-4 md:px-7">
          <button
            type="button"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-[var(--rule)] text-[var(--ink)] hover:bg-[var(--sunken)] md:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
          >
            <Menu className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="mr-auto flex h-9 w-full max-w-[360px] items-center gap-2 rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs text-[var(--muted)] hover:border-[var(--rule-strong)]"
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Search feedback, testers, users...</span>
            <kbd className="ml-auto hidden rounded border border-[var(--rule)] px-1.5 py-0.5 font-mono text-[10px] sm:inline">
              Ctrl K
            </kbd>
          </button>

          <button
            type="button"
            onClick={toggleMotion}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[var(--rule)] px-2.5 text-xs text-[var(--muted)] hover:bg-[var(--sunken)] hover:text-[var(--ink)]"
            aria-pressed={stillMotion}
            title={stillMotion ? "Play motion" : "Pause motion"}
          >
            {stillMotion ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span className="hidden lg:inline">{stillMotion ? "Play motion" : "Pause motion"}</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-[var(--rule)] text-[var(--muted)] hover:bg-[var(--sunken)] hover:text-[var(--ink)]"
            aria-label="Switch theme"
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setBellOpen((v) => !v)}
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-md border border-[var(--rule)] text-[var(--muted)] hover:bg-[var(--sunken)] hover:text-[var(--ink)]"
              aria-label="Needs attention"
              aria-expanded={bellOpen}
            >
              <Bell className="h-4 w-4" />
              {attention.length > 0 && (
                <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[var(--accent)]" />
              )}
            </button>
            {bellOpen && (
              <div className="absolute right-0 mt-2 w-72 rounded-lg border border-[var(--rule)] bg-[var(--raised)] p-3 shadow-[var(--shadow)]">
                <p className="mb-2 text-xs font-semibold text-[var(--ink)]">
                  Needs attention
                </p>
                {attention.length === 0 ? (
                  <p className="py-2 text-xs text-[var(--muted)]">
                    Nothing urgent right now.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {attention.map((item) => (
                      <li key={item.id}>
                        <Link
                          href={item.href}
                          onClick={() => setBellOpen(false)}
                          className="block rounded-md px-2 py-1.5 hover:bg-[var(--sunken)]"
                        >
                          <p className="text-xs font-medium text-[var(--ink)]">
                            {item.label}
                          </p>
                          <p className="text-[11px] text-[var(--muted)]">
                            {item.detail}
                          </p>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </header>

        <main
          id="admin-main"
          tabIndex={-1}
          className="flex-1 overflow-y-auto px-4 py-6 outline-none md:px-7 md:py-7"
        >
          <div className="mx-auto max-w-[1280px]">{children}</div>
        </main>
      </div>

      {paletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-20"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Search the admin console"
            className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--rule)] bg-[var(--raised)] shadow-[var(--shadow)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-[var(--rule)] px-3.5 py-2.5">
              <Search className="h-4 w-4 text-[var(--muted)]" />
              <input
                type="text"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Jump to a section or search feedback, testers, users..."
                className="w-full bg-transparent text-sm text-[var(--ink)] outline-none placeholder:text-[var(--muted)]"
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                className="rounded px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted)] hover:bg-[var(--sunken)]"
              >
                Esc
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto p-2 text-sm">
              {!searchQuery.trim() && (
                <ul className="space-y-0.5">
                  {NAV_GROUPS.flatMap((g) => g.items).map((item) => (
                    <li key={item.href}>
                      <button
                        type="button"
                        onClick={() => navigateFromPalette(item.href)}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-[var(--ink)] hover:bg-[var(--sunken)]"
                      >
                        <item.icon className="h-3.5 w-3.5 text-[var(--muted)]" />
                        {item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {searchQuery.trim() && !searchResults && (
                <p className="px-3 py-4 text-xs text-[var(--muted)]">Searching...</p>
              )}
              {searchResults && (
                <div className="space-y-3 p-1">
                  {searchResults.feedback.length > 0 && (
                    <div>
                      <p className="px-2 pb-1 text-[11px] font-medium text-[var(--muted)]">
                        Feedback
                      </p>
                      {searchResults.feedback.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => navigateFromPalette(`/admin/feedback?selected=${f.id}`)}
                          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--sunken)]"
                        >
                          <span className="truncate font-medium text-[var(--ink)]">{f.title}</span>
                          <span className="ml-2 shrink-0 font-mono text-[10px] text-[var(--muted)]">
                            {f.severity}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {searchResults.testers.length > 0 && (
                    <div>
                      <p className="px-2 pb-1 text-[11px] font-medium text-[var(--muted)]">
                        Beta testers
                      </p>
                      {searchResults.testers.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => navigateFromPalette(`/admin/testers?q=${encodeURIComponent(t.email)}`)}
                          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--sunken)]"
                        >
                          <span className="truncate text-[var(--ink)]">{t.email}</span>
                          <span className="ml-2 shrink-0 font-mono text-[10px] text-[var(--muted)]">
                            {t.status}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {searchResults.users.length > 0 && (
                    <div>
                      <p className="px-2 pb-1 text-[11px] font-medium text-[var(--muted)]">
                        Users
                      </p>
                      {searchResults.users.map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => navigateFromPalette(`/admin/users?q=${encodeURIComponent(u.email || u.id)}`)}
                          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-[var(--sunken)]"
                        >
                          <span className="truncate text-[var(--ink)]">{u.name}</span>
                          <span className="ml-2 shrink-0 text-[10px] text-[var(--muted)]">
                            {u.isAdmin ? "Admin" : u.email || ""}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {searchResults.feedback.length === 0 &&
                    searchResults.testers.length === 0 &&
                    searchResults.users.length === 0 && (
                      <p className="px-2 py-4 text-xs text-[var(--muted)]">
                        No matches for &ldquo;{searchQuery}&rdquo;.
                      </p>
                    )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
