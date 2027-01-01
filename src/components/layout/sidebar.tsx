/* eslint-disable @next/next/no-img-element */
"use client";

import React from "react";
import { Brand } from "./brand";
import { Icon, type IconName } from "@/components/shared/icon";
import { type CollectionItem } from "@/data/figmaResources";
import { STARTER_COLLECTIONS } from "@/lib/vault/summary";
import { DesktopSidebar, MobileSidebar, useSidebar } from "@/components/ui/sidebar";
import { profileLabel, SYNC_LABELS } from "@/lib/user-messages";

export type NavPage = "home" | "library" | "explore" | "collections" | "activity" | "settings";

export interface UserProfile {
  name: string;
  email: string;
  role: string;
  avatar_url?: string | null;
  avatar_path?: string | null;
}

interface SidebarProps {
  page: NavPage;
  onPage: (page: NavPage) => void;
  onCapture: () => void;
  exploreCount?: number;
  collections?: CollectionItem[];
  onSelectCollection?: (name: string) => void;
  /** A starter name was picked: nothing is saved yet, so this opens the form to create it */
  onStartCollection?: (collection: CollectionItem) => void;
  userProfile?: UserProfile;
  isAuthenticated?: boolean;
  onOpenAuth?: (mode?: "sign-in" | "sign-up") => void;
  onSignOut?: () => void;
  syncStatus?: "synced" | "local" | "syncing" | "error" | "offline";
  canSubmitBetaFeedback?: boolean;
  onOpenFeedback?: () => void;
}

interface NavItem {
  id: NavPage;
  label: string;
  icon: IconName;
  badge?: number;
}

/** More than this and the list gets a "See all" row instead of growing forever */
const MAX_COLLECTIONS = 12;

export function Sidebar({
  page,
  onPage,
  onCapture,
  exploreCount = 0,
  collections = [],
  onSelectCollection,
  onStartCollection,
  userProfile,
  isAuthenticated = false,
  onOpenAuth,
  onSignOut,
  syncStatus,
  canSubmitBetaFeedback = false,
  onOpenFeedback,
}: SidebarProps) {
  const { open, setOpen, pinned, togglePinned } = useSidebar();

  const syncLabel = SYNC_LABELS[syncStatus || "synced"];

  const syncDotColor = {
    synced: "bg-emerald-500",
    syncing: "bg-amber-500",
    offline: "bg-stone-400",
    error: "bg-rose-500",
    local: "bg-amber-500",
  }[syncStatus || "synced"];

  const syncTextColor = {
    synced: "text-emerald-600 dark:text-emerald-400",
    syncing: "text-amber-600 dark:text-amber-400",
    offline: "text-stone-500 dark:text-stone-400",
    error: "text-rose-600 dark:text-rose-400",
    local: "text-amber-600 dark:text-amber-400",
  }[syncStatus || "synced"];

  const displayName = profileLabel(userProfile);
  const initials =
    displayName
      .split(" ")
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "G";

  const navItems: NavItem[] = [
    { id: "home", label: "Home", icon: "home" },
    { id: "library", label: "Library", icon: "library" },
    { id: "explore", label: "Explore", icon: "explore", badge: exploreCount || undefined },
    { id: "collections", label: "Collections", icon: "collection" },
    { id: "activity", label: "Activity", icon: "activity" },
    { id: "settings", label: "Settings", icon: "settings" },
  ];

  // The desktop rail opens on hover and closes by itself; only the phone drawer needs closing
  const closeDrawer = () => {
    if (open && typeof window !== "undefined" && window.innerWidth < 768) setOpen(false);
  };

  const handleNavClick = (target: NavPage) => {
    onPage(target);
    closeDrawer();
  };

  const hasCollections = collections.length > 0;
  const shownCollections = (hasCollections ? collections : STARTER_COLLECTIONS).slice(0, MAX_COLLECTIONS);

  const handleCollectionClick = (collection: CollectionItem) => {
    if (hasCollections && onSelectCollection) onSelectCollection(collection.name);
    else if (onStartCollection) onStartCollection(collection);
    else onPage("collections");
    closeDrawer();
  };

  const handleCaptureClick = () => {
    onCapture();
    closeDrawer();
  };

  // Everything keeps its place while the rail opens; only .rail-text fades, so nothing jumps
  const renderContent = (drawer: boolean) => {
    const collapsed = !drawer && !open && !pinned;
    return (
      <div className="flex flex-col h-full w-full justify-between">
        <div className="sidebar-scroll-area flex flex-col w-full">
          <div className="sidebar-head">
            <button
              type="button"
              onClick={() => handleNavClick("home")}
              className="sidebar-brand focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#b85d39)] rounded"
              aria-label="DevVault Home"
            >
              <Brand size={26} />
            </button>
            {!drawer && (
              <button
                type="button"
                onClick={togglePinned}
                className="sidebar-pin rail-text"
                aria-label="Keep sidebar open"
                aria-pressed={pinned}
                title={pinned ? "Show icons only" : "Keep sidebar open"}
              >
                <Icon name="sidebar" size={17} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="sidebar-capture w-full"
            onClick={handleCaptureClick}
            aria-label="Save a link to your vault (Press C)"
            title="Save a link (Press C)"
          >
            <span className="sidebar-capture-icon">
              <Icon name="plus" size={15} />
            </span>
            <span className="sidebar-capture-text rail-text">Save a link</span>
            <kbd className="sidebar-capture-kbd rail-text" aria-hidden="true">
              C
            </kbd>
            <span className="sidebar-capture-shimmer" aria-hidden="true" />
          </button>

          <nav
            className="sidebar-nav-list flex flex-col gap-1 w-full"
            aria-label={drawer ? "Mobile Navigation Drawer" : "Main Navigation"}
          >
            <span
              className="sidebar-selection"
              style={{ "--at": navItems.findIndex((item) => item.id === page) } as React.CSSProperties}
              aria-hidden="true"
            />
            {navItems.map((item) => {
              const isActive = page === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`sidebar-nav-button ${isActive ? "active" : ""}`}
                  onClick={() => handleNavClick(item.id)}
                  aria-label={item.label}
                  title={collapsed ? item.label : undefined}
                  aria-current={isActive ? "page" : undefined}
                >
                  <span className="sidebar-nav-icon-box shrink-0">
                    <Icon name={item.icon} />
                    {!drawer && item.badge !== undefined && (
                      <span className="sidebar-explore-dot" aria-hidden="true" />
                    )}
                  </span>
                  <span className="sidebar-nav-label rail-text">{item.label}</span>
                  {item.badge !== undefined && (
                    <span className="sidebar-nav-badge rail-text font-mono text-xs">{item.badge}</span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="sidebar-collection w-full">
            <span className="sidebar-collection-heading rail-text">COLLECTIONS</span>
            {shownCollections.map((collection) => (
              <button
                key={collection.id || collection.name}
                type="button"
                className="sidebar-collection-item"
                onClick={() => handleCollectionClick(collection)}
                title={collection.name}
                aria-label={
                  hasCollections
                    ? `${collection.name}, ${collection.count} ${collection.count === 1 ? "link" : "links"}`
                    : `Create the collection ${collection.name}`
                }
              >
                <i className={`tone-${collection.tone}`} />
                <span className="sidebar-collection-name rail-text">{collection.name}</span>
                <small className="rail-text">{collection.count}</small>
              </button>
            ))}
            {collections.length > MAX_COLLECTIONS && (
              <button
                type="button"
                className="sidebar-collection-item sidebar-collection-all"
                onClick={() => handleNavClick("collections")}
              >
                <i />
                <span className="sidebar-collection-name rail-text">See all {collections.length}</span>
              </button>
            )}
          </div>
        </div>

        <div className="sidebar-bottom-section shrink-0 pt-3 border-t border-[var(--rule)] w-full">
          {canSubmitBetaFeedback && onOpenFeedback && (
            <button
              type="button"
              onClick={() => {
                closeDrawer();
                onOpenFeedback();
              }}
              className="sidebar-nav-button mb-2"
              aria-label="Send Beta Feedback"
              title={collapsed ? "Beta Feedback" : undefined}
            >
              <span className="sidebar-nav-icon-box shrink-0">
                <Icon name="flag" size={16} />
              </span>
              <span className="sidebar-nav-label rail-text">Beta Feedback</span>
            </button>
          )}
          {isAuthenticated || userProfile?.avatar_url ? (
            <div className="sidebar-profile-card">
              <button
                type="button"
                className="profile"
                onClick={() => handleNavClick("settings")}
                aria-label={`Settings for ${displayName}`}
                title={collapsed ? `${displayName} (${syncLabel})` : undefined}
              >
                <span className="avatar-circle overflow-hidden shrink-0">
                  {userProfile?.avatar_url ? (
                    <img
                      src={userProfile.avatar_url}
                      alt=""
                      className="w-full h-full object-cover rounded-full"
                    />
                  ) : (
                    initials
                  )}
                </span>
                <div className="overflow-hidden rail-text">
                  <b className="whitespace-nowrap overflow-hidden text-ellipsis block">{displayName}</b>
                  <small className={`flex items-center gap-1.5 whitespace-nowrap ${syncTextColor} font-medium`}>
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${syncDotColor} inline-block ${syncStatus === "syncing" ? "animate-spin" : "animate-pulse"} shrink-0`}
                    />
                    {syncLabel}
                  </small>
                </div>
                <span className="sidebar-profile-chevron rail-text">
                  <Icon name="chevron" size={14} />
                </span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="sidebar-signout-btn rail-text"
                title="Sign out of vault"
                aria-label="Sign out"
              >
                <Icon name="log-out" size={15} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="sidebar-signin-btn"
              onClick={() => {
                closeDrawer();
                onOpenAuth?.("sign-in");
              }}
              aria-label="Sign in to sync your vault"
            >
              <span className="sidebar-signin-icon">
                <Icon name="log-in" size={16} />
              </span>
              <div className="sidebar-signin-text rail-text">
                <b>Sign In</b>
                <small>Use your vault anywhere</small>
              </div>
              <span className="sidebar-signin-pill rail-text">Login</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <DesktopSidebar
        widthCollapsed="72px"
        widthExpanded="260px"
        className="sidebar sidebar-desktop-container px-3 py-6"
      >
        {renderContent(false)}
      </DesktopSidebar>
      <MobileSidebar>{renderContent(true)}</MobileSidebar>
    </>
  );
}
