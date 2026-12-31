"use client";

import React, {
  useEffect,
  useState,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bell,
  FileText,
  Gauge,
  HardDrive,
  HeartPulse,
  Inbox,
  Keyboard,
  Link2,
  Mail,
  Map as MapIcon,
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
} from "lucide-react";
import {
  AdminMotionProvider,
  useAdminMotion,
} from "@/components/admin/admin-motion-context";
import { AdminShortcutsDialog } from "@/components/admin/admin-shortcuts-dialog";
import {
  AdminToastProvider,
  AdminToasts,
  useAdminToast,
} from "@/components/admin/admin-toast";

interface AdminShellProps {
  adminName: string;
  adminEmail: string | null;
  children: React.ReactNode;
}

const NAV_GROUPS = [
  {
    label: "",
    items: [
      { href: "/admin", label: "Overview", icon: Activity },
      { href: "/admin/project", label: "Project map", icon: MapIcon },
    ],
  },
  {
    label: "Beta",
    items: [
      { href: "/admin/feedback", label: "Feedback", icon: Inbox },
      { href: "/admin/testers", label: "Beta testers", icon: UserPlus },
      { href: "/admin/emails", label: "Emails", icon: Mail },
    ],
  },
  {
    label: "Product",
    items: [
      { href: "/admin/users", label: "Users", icon: Users },
      { href: "/admin/insights", label: "Library insights", icon: BarChart3 },
      { href: "/admin/metadata", label: "Link metadata", icon: Link2 },
      { href: "/admin/speed", label: "Page speed", icon: Gauge },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/admin/operations", label: "Operations", icon: Sliders },
      { href: "/admin/health", label: "System health", icon: HeartPulse },
      { href: "/admin/backups", label: "Backups and keys", icon: HardDrive },
      { href: "/admin/access", label: "Admin access", icon: ShieldCheck },
      { href: "/admin/audit", label: "Audit log", icon: FileText },
    ],
  },
];

const ALL_PAGES = NAV_GROUPS.flatMap((g) => g.items);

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
      <AdminToastProvider>
        <AdminShellInner {...props} />
      </AdminToastProvider>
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
  const { shouldPause, stillMotion, prefersReduced, toggleMotion } = useAdminMotion();
  const toast = useAdminToast();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isDark, setIsDark] = useState(false);
  const [themeMode, setThemeMode] = useState<"light" | "dark" | "system">("light");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult | null>(null);
  const [bellOpen, setBellOpen] = useState(false);
  const [meOpen, setMeOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [attention, setAttention] = useState<AttentionItem[]>([]);
  const [openFeedbackCount, setOpenFeedbackCount] = useState<number>(0);
  const paletteInputRef = useRef<HTMLInputElement>(null);
  const meTriggerRef = useRef<HTMLButtonElement>(null);
  const meMenuRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const themeButtonRef = useRef<HTMLButtonElement>(null);
  const meOpenRef = useRef(false);
  meOpenRef.current = meOpen;

  const resolveIsDark = useCallback((mode: "light" | "dark" | "system") => {
    if (mode === "system") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    return mode === "dark";
  }, []);

  useEffect(() => {
    try {
      const urlTheme = new URLSearchParams(window.location.search).get("theme");
      const saved = localStorage.getItem("devvault-theme");
      const raw = urlTheme || saved;
      const mode: "light" | "dark" | "system" =
        raw === "dark" || raw === "light" || raw === "system" ? raw : "light";
      setThemeMode(mode);
      const nextDark = resolveIsDark(mode);
      document.documentElement.classList.toggle("dark", nextDark);
      document.documentElement.classList.toggle("light", !nextDark);
      setIsDark(nextDark);
    } catch {
      setIsDark(document.documentElement.classList.contains("dark"));
    }
  }, [resolveIsDark]);

  useEffect(() => {
    if (themeMode !== "system") return;
    let hasUrlOverride = false;
    try {
      const urlTheme = new URLSearchParams(window.location.search).get("theme");
      hasUrlOverride = urlTheme === "light" || urlTheme === "dark";
    } catch {
      hasUrlOverride = false;
    }
    if (hasUrlOverride) return;

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => {
      document.documentElement.classList.toggle("dark", e.matches);
      document.documentElement.classList.toggle("light", !e.matches);
      setIsDark(e.matches);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [themeMode]);

  useEffect(() => {
    if (!meOpen) return;
    const frame = requestAnimationFrame(() => {
      const firstControl = meMenuRef.current?.querySelector<HTMLElement>("button, a");
      firstControl?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [meOpen]);

  useEffect(() => {
    setMobileOpen(false);
    setBellOpen(false);
    setMeOpen(false);
  }, [pathname]);

  // The highlight behind the current page slides to the next one.
  const placePill = useCallback(() => {
    const nav = navRef.current;
    const pill = pillRef.current;
    if (!nav || !pill) return;
    const current = nav.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!current) {
      delete nav.dataset.pill;
      return;
    }
    pill.style.height = `${current.offsetHeight}px`;
    pill.style.transform = `translateY(${current.offsetTop}px)`;
    if (nav.dataset.pill !== "on") {
      // Commit the first position before transitions switch on, so it does not slide in.
      pill.getBoundingClientRect();
      nav.dataset.pill = "on";
    }
  }, []);

  useLayoutEffect(placePill, [pathname, placePill]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const observer = new ResizeObserver(placePill);
    Array.from(nav.children).forEach((group) => observer.observe(group));
    return () => observer.disconnect();
  }, [placePill]);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/overview?range=30", { credentials: "same-origin", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (Array.isArray(data.needsAttention)) {
          setAttention(data.needsAttention);
        }
        if (typeof data.kpis?.openFeedback === "number") {
          setOpenFeedbackCount(data.kpis.openFeedback);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);

  const applyTheme = useCallback(
    (mode: "light" | "dark" | "system", origin?: Element | null) => {
      const root = document.documentElement;
      const nextDark = resolveIsDark(mode);
      const commit = () => {
        root.classList.toggle("dark", nextDark);
        root.classList.toggle("light", !nextDark);
        setIsDark(nextDark);
        setThemeMode(mode);
        try {
          localStorage.setItem("devvault-theme", mode);
        } catch {
          // Ignore storage errors
        }
      };

      if (
        !origin ||
        shouldPause ||
        nextDark === root.classList.contains("dark") ||
        typeof document.startViewTransition !== "function"
      ) {
        commit();
        return;
      }

      // The new theme spreads out from the control that was pressed.
      const rect = origin.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const radius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y)
      );
      document
        .startViewTransition(() => flushSync(commit))
        .ready.then(() =>
          root.animate(
            {
              clipPath: [
                `circle(0px at ${x}px ${y}px)`,
                `circle(${radius}px at ${x}px ${y}px)`,
              ],
            },
            {
              duration: 480,
              easing: "ease-in-out",
              pseudoElement: "::view-transition-new(root)",
            }
          )
        )
        .catch(() => {
          // The browser skipped the transition; the theme itself is already applied.
        });
    },
    [resolveIsDark, shouldPause]
  );

  const toggleTheme = useCallback(() => {
    applyTheme(
      document.documentElement.classList.contains("dark") ? "light" : "dark",
      themeButtonRef.current
    );
  }, [applyTheme]);

  const switchMotion = useCallback(() => {
    toggleMotion();
    if (prefersReduced) {
      toast("Your device asks for less motion, so motion stays off");
    } else {
      toast(stillMotion ? "Motion is on again" : "Motion is paused everywhere");
    }
  }, [prefersReduced, stillMotion, toast, toggleMotion]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const dialogOpen = Boolean(document.querySelector("dialog[open]"));

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen((v) => !v);
        return;
      }
      if (!isInput && !dialogOpen && e.key === "/") {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (!isInput && !dialogOpen && e.key === "?") {
        e.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen(true);
        return;
      }
      if (e.key === "Escape") {
        const wasMeOpen = meOpenRef.current;
        setPaletteOpen(false);
        setBellOpen(false);
        setMeOpen(false);
        setMobileOpen(false);
        if (wasMeOpen) {
          requestAnimationFrame(() => meTriggerRef.current?.focus());
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (paletteOpen) {
      paletteInputRef.current?.focus();
    }
  }, [paletteOpen]);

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
    }, 160);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [paletteOpen, searchQuery]);

  const matchingPages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return ALL_PAGES;
    return ALL_PAGES.filter((p) => p.label.toLowerCase().includes(q));
  }, [searchQuery]);

  const closePalette = () => {
    setPaletteOpen(false);
    setSearchQuery("");
    setSearchResults(null);
  };

  const navigateFromPalette = (href: string) => {
    closePalette();
    router.push(href);
  };

  const paletteActions = [
    { label: "Switch theme", icon: isDark ? Sun : Moon, run: toggleTheme },
    {
      label: shouldPause ? "Play motion" : "Pause motion",
      icon: shouldPause ? Play : Pause,
      run: switchMotion,
    },
    { label: "Keyboard shortcuts", icon: Keyboard, run: () => setShortcutsOpen(true) },
  ].filter((a) => a.label.toLowerCase().includes(searchQuery.trim().toLowerCase()));

  const isActive = (href: string) =>
    href === "/admin" ? pathname === "/admin" : pathname.startsWith(href);

  const initials =
    adminName
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || "")
      .join("") || "AD";

  return (
    <div
      className={`admin-shell v2-shell ${mobileOpen ? "nav-open" : ""}`}
      data-still={shouldPause ? "true" : "false"}
    >
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-[var(--raised)] focus:px-3 focus:py-2 focus:text-sm focus:shadow-lg"
      >
        Skip to content
      </a>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-[rgba(24,18,14,0.45)] backdrop-blur-[2px]"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className="v2-side" aria-label="Admin sidebar">
        <div className="v2-brand">
          <Link href="/admin" className="flex items-center gap-2.5 text-[var(--side-ink)] no-underline">
            <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <path
                d="M7 2h14l5 5v14l-5 5H7l-5-5V7l5-5z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
              <path
                d="M8.5 7.5v13h4.5a6.5 6.5 0 0 0 0-13H8.5z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
                fill="currentColor"
                fillOpacity=".1"
              />
              <path
                d="M13 13.5l3.75 7 3.75-7"
                stroke="#e0785e"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="13" cy="14" r="1.8" fill="#e0785e" />
            </svg>
            <span className="v2-word">
              <b>Dev</b>
              <i>Vault</i>
            </span>
          </Link>
          <span className="v2-tag-admin">Admin</span>
          <button
            type="button"
            className="ml-1 rounded-lg p-1.5 text-[var(--side-quiet)] hover:bg-[var(--side-hover)] md:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav ref={navRef} className="v2-nav" aria-label="Admin sections">
          <span ref={pillRef} className="v2-pill" aria-hidden="true" />
          {NAV_GROUPS.map((group, idx) => (
            <div key={group.label || `group-${idx}`}>
              {group.label && <h2>{group.label}</h2>}
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = isActive(item.href);
                  const count = item.href === "/admin/feedback" ? openFeedbackCount : 0;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        onClick={() => setMobileOpen(false)}
                      >
                        <Icon className="h-[17px] w-[17px] shrink-0" />
                        <span>{item.label}</span>
                        {count > 0 && (
                          <small aria-label={`${count} open`}>{count}</small>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="v2-me-wrap">
          {meOpen && (
            <div ref={meMenuRef} className="v2-me-pop" role="menu" aria-label="Admin preferences">
              <p className="px-2 pb-1 text-xs font-semibold text-[var(--muted)]">Theme</p>
              <div className="v2-seg mb-2 w-full">
                {(["light", "dark", "system"] as const).map((m) => {
                  const pressed = themeMode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      className="flex-1 capitalize"
                      aria-pressed={pressed}
                      onClick={(e) => applyTheme(m, e.currentTarget)}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={switchMotion}
                className="flex min-h-[38px] items-center gap-2.5 rounded-lg px-2 text-left text-sm hover:bg-[var(--sunken)]"
              >
                {shouldPause ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                <span>{shouldPause ? "Play motion" : "Pause motion"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMeOpen(false);
                  setShortcutsOpen(true);
                }}
                className="flex min-h-[38px] items-center gap-2.5 rounded-lg px-2 text-left text-sm hover:bg-[var(--sunken)]"
              >
                <Keyboard className="h-4 w-4" />
                <span>Keyboard shortcuts</span>
              </button>
              <Link
                href="/"
                className="flex min-h-[38px] items-center gap-2.5 rounded-lg px-2 text-sm no-underline hover:bg-[var(--sunken)]"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Back to vault</span>
              </Link>
            </div>
          )}

          <button
            ref={meTriggerRef}
            type="button"
            className="v2-me"
            aria-expanded={meOpen}
            onClick={() => {
              setMeOpen((v) => !v);
              setBellOpen(false);
            }}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-ink)]">
              {initials}
            </span>
            <span className="min-w-0 flex-1">
              <b className="truncate text-sm font-semibold">{adminName}</b>
              <small className="truncate">{adminEmail || "Administrator"}</small>
            </span>
          </button>
        </div>
      </aside>

      <div className="v2-body">
        <header className="v2-top">
          <button
            type="button"
            className="v2-icon-btn v2-menu-btn"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>

          <button
            type="button"
            className="v2-search"
            onClick={() => setPaletteOpen(true)}
          >
            <Search className="h-4 w-4 shrink-0" />
            <span className="truncate text-sm">Search the console</span>
            <kbd className="v2-kbd ml-auto">Ctrl K</kbd>
          </button>

          <button
            type="button"
            className="v2-icon-btn"
            onClick={switchMotion}
            aria-pressed={shouldPause}
            aria-label={shouldPause ? "Play motion" : "Pause motion"}
            title={shouldPause ? "Play motion" : "Pause motion"}
          >
            {shouldPause ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
          </button>

          <button
            ref={themeButtonRef}
            type="button"
            className="v2-icon-btn"
            onClick={toggleTheme}
            aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
            title={isDark ? "Switch to light theme" : "Switch to dark theme"}
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <div className="relative">
            <button
              type="button"
              className="v2-icon-btn"
              onClick={() => {
                setBellOpen((v) => !v);
                setMeOpen(false);
              }}
              aria-expanded={bellOpen}
              aria-label="Needs attention"
            >
              <Bell className="h-4 w-4" />
              {attention.length > 0 && <span className="v2-dot" />}
            </button>

            {bellOpen && (
              <div className="v2-pop" role="region" aria-label="Needs attention">
                <div className="mb-2 flex items-center justify-between border-b border-[var(--rule)] pb-2">
                  <b className="text-sm font-semibold">Needs you</b>
                  <span className="text-xs text-[var(--muted)]">{attention.length}</span>
                </div>
                {attention.length === 0 ? (
                  <p className="py-3 text-sm text-[var(--muted)]">Nothing is waiting.</p>
                ) : (
                  <ul className="divide-y divide-[var(--rule)]">
                    {attention.map((item) => (
                      <li key={item.id} className="py-2.5">
                        <Link
                          href={item.href}
                          onClick={() => setBellOpen(false)}
                          className="flex items-start justify-between gap-2 text-sm no-underline hover:text-[var(--accent-ink)]"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--ink)]">{item.label}</p>
                            <p className="text-xs text-[var(--muted)]">{item.detail}</p>
                          </div>
                          <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </header>

        <main id="admin-main" className="v2-main" tabIndex={-1}>
          <div className="v2-main-inner">{children}</div>
        </main>
      </div>

      {/* 0ms instant Command Palette */}
      {paletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-[rgba(24,18,14,0.38)] px-3 pt-[11vh] backdrop-blur-[4px]"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Search the console"
            className="w-full max-w-[600px] overflow-hidden rounded-[16px] border border-[var(--hairline)] bg-[var(--glass)] shadow-[var(--shadow)] backdrop-blur-[24px] saturate-[180%]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-[var(--hairline)] px-4">
              <Search className="h-4 w-4 text-[var(--muted)]" />
              <input
                ref={paletteInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Jump to a section or search feedback, testers, users…"
                className="h-[52px] w-full !border-0 !bg-transparent !px-1 text-[15px] !shadow-none focus:!translate-y-0 focus:!shadow-none"
                style={{ minHeight: 52 }}
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                className="v2-icon-btn"
                aria-label="Close search"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[360px] overflow-y-auto p-2 text-sm">
              {matchingPages.length > 0 && (
                <div className="mb-2">
                  <p className="px-3 py-1 text-xs font-semibold text-[var(--muted)]">
                    Sections
                  </p>
                  {matchingPages.map((p) => {
                    const Icon = p.icon;
                    return (
                      <button
                        key={p.href}
                        type="button"
                        onClick={() => navigateFromPalette(p.href)}
                        className="flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 text-left hover:bg-[var(--sunken)]"
                      >
                        <Icon className="h-4 w-4 text-[var(--muted)]" />
                        <span className="font-medium text-[var(--ink)]">{p.label}</span>
                        <span className="ml-auto text-xs text-[var(--muted)]">Page</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {paletteActions.length > 0 && (
                <div className="mb-2">
                  <p className="px-3 py-1 text-xs font-semibold text-[var(--muted)]">
                    Actions
                  </p>
                  {paletteActions.map((a) => {
                    const Icon = a.icon;
                    return (
                      <button
                        key={a.label}
                        type="button"
                        onClick={() => {
                          closePalette();
                          a.run();
                        }}
                        className="flex min-h-[40px] w-full items-center gap-3 rounded-lg px-3 text-left hover:bg-[var(--sunken)]"
                      >
                        <Icon className="h-4 w-4 text-[var(--muted)]" />
                        <span className="font-medium text-[var(--ink)]">{a.label}</span>
                        <span className="ml-auto text-xs text-[var(--muted)]">Action</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {searchQuery.trim() && searchResults && (
                <div className="space-y-2 border-t border-[var(--rule)] pt-2">
                  {searchResults.feedback.length > 0 && (
                    <div>
                      <p className="px-3 py-1 text-xs font-semibold text-[var(--muted)]">
                        Feedback
                      </p>
                      {searchResults.feedback.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => navigateFromPalette(`/admin/feedback?id=${f.id}`)}
                          className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-3 text-left hover:bg-[var(--sunken)]"
                        >
                          <span className="truncate font-medium">{f.title}</span>
                          <span className="ml-2 shrink-0 text-xs text-[var(--muted)]">
                            {f.status}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {searchResults.testers.length > 0 && (
                    <div>
                      <p className="px-3 py-1 text-xs font-semibold text-[var(--muted)]">
                        Beta testers
                      </p>
                      {searchResults.testers.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() =>
                            navigateFromPalette(`/admin/testers?q=${encodeURIComponent(t.email)}`)
                          }
                          className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-3 text-left hover:bg-[var(--sunken)]"
                        >
                          <span className="truncate font-medium">{t.email}</span>
                          <span className="ml-2 shrink-0 text-xs text-[var(--muted)]">
                            {t.status}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {searchResults.users.length > 0 && (
                    <div>
                      <p className="px-3 py-1 text-xs font-semibold text-[var(--muted)]">
                        Users
                      </p>
                      {searchResults.users.map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() =>
                            navigateFromPalette(`/admin/users?q=${encodeURIComponent(u.email || u.name)}`)
                          }
                          className="flex min-h-[40px] w-full items-center justify-between rounded-lg px-3 text-left hover:bg-[var(--sunken)]"
                        >
                          <span className="truncate font-medium">{u.name}</span>
                          <span className="ml-2 shrink-0 text-xs text-[var(--muted)]">
                            {u.email || u.id.slice(0, 8)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {searchResults.feedback.length === 0 &&
                    searchResults.testers.length === 0 &&
                    searchResults.users.length === 0 && (
                      <p className="px-3 py-3 text-center text-xs text-[var(--muted)]">
                        No matching records.
                      </p>
                    )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <AdminShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <AdminToasts />
    </div>
  );
}
