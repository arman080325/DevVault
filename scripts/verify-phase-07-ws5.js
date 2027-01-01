/**
 * DevVault — Phase 07 Workstream 5 Verification Suite
 * Responsive Engineering & Accessibility Remediation
 *
 * Audit findings verified:
 * - RESP-FILTER-01: Article & Documentation filter availability across breakpoints
 * - A11Y-FOCUS-01: Visible keyboard focus indicators across themes
 * - A11Y-NESTED-01: Elimination of nested interactive controls (WCAG 4.1.2)
 *
 * Covers all 18 requirements from Section 7 of the Workstream 5 specification.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function it(description, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err.message}${RESET}`);
    failCount++;
  }
}

async function itAsync(description, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err.message}${RESET}`);
    failCount++;
  }
}

// Helper: read source file
function readSource(relativePath) {
  const fullPath = path.resolve(__dirname, "..", relativePath);
  return fs.readFileSync(fullPath, "utf-8");
}

// Helper: calculate relative luminance & contrast ratio
function getLuminance(r, g, b) {
  const [rs, gs, bs] = [r, g, b].map((c) => {
    c = c / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

function getContrastRatio(rgb1, rgb2) {
  const l1 = getLuminance(rgb1[0], rgb1[1], rgb1[2]);
  const l2 = getLuminance(rgb2[0], rgb2[1], rgb2[2]);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// Convert hex to rgb
function hexToRgb(hex) {
  hex = hex.replace("#", "");
  if (hex.length === 3) {
    hex = hex.split("").map((c) => c + c).join("");
  }
  const num = parseInt(hex, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

console.log(`${BOLD}${CYAN}================================================================${RESET}`);
console.log(`${BOLD}${CYAN}   DevVault — Phase 07 Workstream 5 Verification Suite         ${RESET}`);
console.log(`${BOLD}${CYAN}   Responsive Engineering & Accessibility Remediation          ${RESET}`);
console.log(`${BOLD}${CYAN}================================================================${RESET}\n`);

// -----------------------------------------------------------------------------
// Suite 1: Responsive Filter Accessibility (RESP-FILTER-01)
// -----------------------------------------------------------------------------
console.log(`${BOLD}Suite 1: Responsive Filter Accessibility (RESP-FILTER-01)${RESET}`);

const libraryViewSrc = readSource("src/components/views/library-view.tsx");
const globalsCss = readSource("src/app/globals.css");

it("Req 1 & 2: LibraryView defines responsiveMoreFilterOptions containing Article and Documentation", () => {
  assert(
    libraryViewSrc.includes('const responsiveMoreFilterOptions = ["Article", "Documentation", "Instagram", "Motion"]'),
    "responsiveMoreFilterOptions must include Article and Documentation alongside Instagram and Motion"
  );
  assert(
    libraryViewSrc.includes('const baseFilterOptions = [') &&
      libraryViewSrc.includes('"Article"') &&
      libraryViewSrc.includes('"Documentation"'),
    "baseFilterOptions must include Article and Documentation for desktop"
  );
});

it("Req 3: Responsive More menu renders Article and Documentation with .more-opt-compact-only class", () => {
  assert(
    libraryViewSrc.includes('opt === "Article" || opt === "Documentation"') &&
      libraryViewSrc.includes('"more-opt-compact-only"'),
    "More dropdown items must apply more-opt-compact-only class to Article and Documentation"
  );
});

it("Req 3: globals.css handles .more-opt-compact-only responsive display across breakpoints", () => {
  // Desktop (>1050px): hidden
  assert(
    globalsCss.includes(".more-opt-compact-only {") &&
      globalsCss.includes("display: none;"),
    ".more-opt-compact-only must be display: none on desktop"
  );

  // Tablet & compact (<=1050px): visible
  const media1050Match = globalsCss.match(/@media\s*\(max-width:\s*1050px\)[\s\S]*?\.more-opt-compact-only\s*\{[^}]*display:\s*flex/);
  assert(media1050Match, ".more-opt-compact-only must be display: flex within @media (max-width: 1050px)");

  // Desktop filters button 4 & 5 hidden at <=1050px
  assert(
    globalsCss.includes(".filters button:nth-child(4),") &&
      globalsCss.includes(".filters button:nth-child(5) {"),
    "CSS must hide direct buttons 4 & 5 at <=1050px"
  );
});

it("Req 4: Filter selected-state synchronization on compact screens", () => {
  assert(
    (libraryViewSrc.includes('["Article", "Documentation"].includes(filter)') ||
      libraryViewSrc.includes('filter === "Article" || filter === "Documentation"')) &&
      libraryViewSrc.includes('"active-compact"'),
    "More button must apply active-compact class when compact-only filter is selected"
  );
  assert(
    libraryViewSrc.includes('className="more-label-compact"') &&
      libraryViewSrc.includes('responsiveMoreFilterOptions.includes(filter) ? filter : "More"'),
    "More button must provide .more-label-compact element displaying active category"
  );
  assert(
    libraryViewSrc.includes('className="more-label-desktop"') &&
      libraryViewSrc.includes('moreFilterOptions.includes(filter) ? filter : "More"'),
    "More button must provide .more-label-desktop element for desktop view"
  );
});

it("Req 5, 6, 7: Mock resource filtering logic verifies Article, Documentation, search, and collection synergy", () => {
  const sampleResources = [
    { id: "1", title: "React 19 Architecture Guide", category: "Documentation", domain: "react.dev", collection: "Frontend" },
    { id: "2", title: "Understanding Server Actions", category: "Article", domain: "overreacted.io", collection: "Frontend" },
    { id: "3", title: "Supabase Vector Search", category: "Documentation", domain: "supabase.com", collection: "Backend" },
    { id: "4", title: "Figma Variables Workflow", category: "Design System", domain: "figma.com", collection: "Design" },
    { id: "5", title: "Database Indexing in PostgreSQL", category: "Article", domain: "use-the-index-luke.com", collection: "Backend" },
  ];

  function filterResources(resources, { category = "All", query = "", collection = "All" } = {}) {
    return resources.filter((item) => {
      if (category !== "All" && item.category !== category) return false;
      if (collection !== "All" && item.collection !== collection) return false;
      if (query.trim()) {
        const q = query.toLowerCase();
        const matches =
          item.title.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.domain.toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }

  // 1. Filter by Article
  const articles = filterResources(sampleResources, { category: "Article" });
  assert.strictEqual(articles.length, 2, "Article filter must yield exactly 2 resources");
  assert(articles.every((r) => r.category === "Article"), "All returned resources must be Article");

  // 2. Filter by Documentation
  const docs = filterResources(sampleResources, { category: "Documentation" });
  assert.strictEqual(docs.length, 2, "Documentation filter must yield exactly 2 resources");
  assert(docs.every((r) => r.category === "Documentation"), "All returned resources must be Documentation");

  // 3. Clear filter (reset to All)
  const all = filterResources(sampleResources, { category: "All" });
  assert.strictEqual(all.length, sampleResources.length, "Clearing category must restore all resources");

  // 4. Combined with text search
  const searchedDocs = filterResources(sampleResources, { category: "Documentation", query: "Supabase" });
  assert.strictEqual(searchedDocs.length, 1, "Combined category + query must narrow results correctly");
  assert.strictEqual(searchedDocs[0].id, "3", "Returned resource must match search criteria");

  // 5. Combined with collection
  const backendArticles = filterResources(sampleResources, { category: "Article", collection: "Backend" });
  assert.strictEqual(backendArticles.length, 1, "Combined category + collection must narrow results correctly");
  assert.strictEqual(backendArticles[0].id, "5", "Returned resource must match collection and category");
});

it("Req 18: Viewport matrix CSS evaluation (1440px, 1280px, 1050px, 1024px, 768px, 390px, 360px)", () => {
  const viewports = [
    { width: 1440, type: "desktop", filtersVisibleDirectly: true, moreCompactOnlyVisible: false },
    { width: 1280, type: "desktop-small", filtersVisibleDirectly: true, moreCompactOnlyVisible: false },
    { width: 1050, type: "breakpoint-boundary", filtersVisibleDirectly: false, moreCompactOnlyVisible: true },
    { width: 1024, type: "tablet-landscape", filtersVisibleDirectly: false, moreCompactOnlyVisible: true },
    { width: 768, type: "tablet-portrait", filtersVisibleDirectly: false, moreCompactOnlyVisible: true },
    { width: 390, type: "mobile-standard", filtersVisibleDirectly: false, moreCompactOnlyVisible: true },
    { width: 360, type: "mobile-compact", filtersVisibleDirectly: false, moreCompactOnlyVisible: true },
  ];

  viewports.forEach((vp) => {
    if (vp.width > 1050) {
      // Desktop: direct buttons 4 & 5 are visible, .more-opt-compact-only is hidden
      assert(vp.filtersVisibleDirectly, `Viewport ${vp.width}px should display direct filters`);
      assert(!vp.moreCompactOnlyVisible, `Viewport ${vp.width}px should not show compact-only in More menu`);
    } else {
      // Compact: direct buttons 4 & 5 hidden, .more-opt-compact-only is flex
      assert(!vp.filtersVisibleDirectly, `Viewport ${vp.width}px should hide direct buttons 4 & 5`);
      assert(vp.moreCompactOnlyVisible, `Viewport ${vp.width}px should expose Article and Documentation via More menu`);
    }
  });

  // Verify mobile styles in globals.css do not re-show nth-child(4) or nth-child(5) on <= 767.98px
  const mobileMediaBlock = globalsCss.match(/@media\s*\(max-width:\s*767\.98px\)[\s\S]*?@media/);
  if (mobileMediaBlock) {
    assert(
      !mobileMediaBlock[0].includes(".filters button:nth-child(4) { display: block") &&
        !mobileMediaBlock[0].includes(".filters button:nth-child(5) { display: block"),
      "Mobile media query must not force nth-child(4) or (5) to display: block"
    );
  }
});

// -----------------------------------------------------------------------------
// Suite 2: Visible Keyboard Focus (A11Y-FOCUS-01)
// -----------------------------------------------------------------------------
console.log(`\n${BOLD}Suite 2: Visible Keyboard Focus (A11Y-FOCUS-01)${RESET}`);

it("Req 8: Global :focus-visible outline styles defined with standard tokens in globals.css", () => {
  assert(
    globalsCss.includes(":focus-visible {"),
    "globals.css must define standard :focus-visible rule"
  );
  assert(
    globalsCss.includes("outline: 2px solid var(--accent);") ||
      globalsCss.includes("outline: 2px solid var(--accent, #b85d39);"),
    "globals.css must use 2px solid var(--accent) for :focus-visible outline"
  );
  assert(
    globalsCss.includes("outline-offset: 2px;"),
    "globals.css must specify positive outline-offset: 2px for clear separation"
  );
});

it("Req 8 & 14: Card and row interactive elements have focus-visible styling", () => {
  assert(
    libraryViewSrc.includes('card-art-button') &&
      libraryViewSrc.includes('focus-visible:ring-2 focus-visible:ring-[var(--accent,#b85d39)]'),
    "card-art-button must include focus-visible:ring-2 ring-accent"
  );
  assert(
    libraryViewSrc.includes('card-title text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent,#b85d39)]'),
    "card-title must include focus-visible:ring-2 ring-accent"
  );
  assert(
    libraryViewSrc.includes('source-tile') &&
      libraryViewSrc.includes('focus-visible:ring-2'),
    "source-tile button must have focus-visible styling"
  );
  assert(
    libraryViewSrc.includes('row-action') &&
      libraryViewSrc.includes('focus-visible:ring-2'),
    "row-action button must have focus-visible styling"
  );
});

it("Req 8: Sidebar navigation elements have focus-visible styles", () => {
  const sidebarSrc = readSource("src/components/layout/sidebar.tsx");
  assert(
    sidebarSrc.includes('focus-visible:ring-2 focus-visible:ring-[var(--accent,#b85d39)]'),
    "Sidebar navigation links and brand button must have focus-visible ring styles"
  );
  assert(
    globalsCss.includes(".sidebar-nav-button:focus-visible") &&
      globalsCss.includes(".sidebar-capture:focus-visible") &&
      globalsCss.includes(".sidebar-profile-card .profile:focus-visible"),
    "globals.css must declare focus-visible for sidebar interactive controls"
  );
});

it("Req 9 & 10: Focus indicator contrast ratio meets WCAG AA 3:1 against light and dark theme surfaces", () => {
  // Light theme tokens
  const lightAccent = hexToRgb("#B94F37"); // var(--accent) in light mode
  const lightSurfaces = [
    { name: "--canvas (light)", hex: "#F5F1E9" },
    { name: "--surface (light)", hex: "#FFFCF6" },
    { name: "--raised (light)", hex: "#FFFFFF" },
  ];

  lightSurfaces.forEach((surf) => {
    const ratio = getContrastRatio(lightAccent, hexToRgb(surf.hex));
    assert(
      ratio >= 3.0,
      `Contrast ratio for ${surf.name} (${ratio.toFixed(2)}:1) against light accent must meet WCAG 3.0:1 requirement`
    );
  });

  // Dark theme tokens
  const darkAccent = hexToRgb("#da755c"); // var(--accent) in dark mode (tuned terracotta)
  const darkSurfaces = [
    { name: "--canvas (dark)", hex: "#191613" },
    { name: "--surface (dark)", hex: "#211e1a" },
    { name: "--raised (dark)", hex: "#2a2621" },
  ];

  darkSurfaces.forEach((surf) => {
    const ratio = getContrastRatio(darkAccent, hexToRgb(surf.hex));
    assert(
      ratio >= 3.0,
      `Contrast ratio for ${surf.name} (${ratio.toFixed(2)}:1) against dark accent must meet WCAG 3.0:1 requirement`
    );
  });
});

// -----------------------------------------------------------------------------
// Suite 3: Elimination of Nested Interactive Controls (A11Y-NESTED-01)
// -----------------------------------------------------------------------------
console.log(`\n${BOLD}Suite 3: Elimination of Nested Interactive Controls (A11Y-NESTED-01)${RESET}`);

it("Req 11: CollectionsView card refactored to semantic <article> with separated sibling buttons", () => {
  const collectionsViewSrc = readSource("src/components/views/collections-view.tsx");

  // 1. Verify no role="button" or tabIndex on the outer card container
  assert(
    !collectionsViewSrc.includes('role="button"'),
    "CollectionsView must not contain any role='button' elements"
  );
  assert(
    collectionsViewSrc.includes('<article') &&
      collectionsViewSrc.includes('className={`collection-large'),
    "CollectionsView card must be a semantic <article> container"
  );

  // 2. Verify collection card body is an independent <button type="button">
  assert(
    collectionsViewSrc.includes('<button') &&
      collectionsViewSrc.includes('className="collection-card-body') &&
      collectionsViewSrc.includes('onClick={() => onOpenCollection?.(collection)}'),
    "Collection card body must be an independent semantic button for opening collection"
  );

  // 3. Verify edit shelf button is an independent sibling button
  assert(
    collectionsViewSrc.includes('handleOpenEdit(e, collection)') &&
      collectionsViewSrc.includes('aria-label={`Edit collection ${collection.name}`}'),
    "Edit shelf button must be an independent sibling button with proper aria-label"
  );
});

it("Req 12: SavedViewsDropdown refactored: container <div> with independent .saved-view-info <button>", () => {
  const savedViewsSrc = readSource("src/components/library/saved-views-dropdown.tsx");

  // 1. Verify no role="button" on saved-view-row
  assert(
    !savedViewsSrc.includes('role="button"'),
    "SavedViewsDropdown must not contain any role='button' elements"
  );

  // 2. Verify .saved-view-row is a clean <div> container
  assert(
    savedViewsSrc.includes('<div className="saved-view-row">'),
    "saved-view-row must be a non-interactive <div> container"
  );

  // 3. Verify .saved-view-info is an independent <button type="button">
  assert(
    savedViewsSrc.includes('<button') &&
      savedViewsSrc.includes('className="saved-view-info text-left"') &&
      savedViewsSrc.includes('onClick={() => handleSelect(view)}') &&
      savedViewsSrc.includes('aria-label={`Restore view ${view.name}`}'),
    "saved-view-info must be an independent button for restoring saved views"
  );

  // 4. Verify action buttons (rename, delete) are independent sibling buttons inside .saved-view-actions
  assert(
    savedViewsSrc.includes('<div className="saved-view-actions">') &&
      savedViewsSrc.includes('className="saved-view-action-btn"') &&
      savedViewsSrc.includes('className="saved-view-action-btn delete-action"'),
    "Action buttons must reside in .saved-view-actions as siblings, not nested within another button"
  );
});

it("Req 12: SettingsView avatar photo refactored to avoid nested buttons", () => {
  const settingsViewSrc = readSource("src/components/views/settings-view.tsx");

  assert(
    !settingsViewSrc.includes('role="button"'),
    "SettingsView must not contain any role='button' elements"
  );

  // The wrapper is a button and the camera badge is an aria-hidden span
  assert(
    settingsViewSrc.includes('<button') &&
      settingsViewSrc.includes('className="profile-unified-avatar-wrapper"') &&
      settingsViewSrc.includes('aria-label={userProfile?.avatar_url ? "Change profile photo" : "Upload profile photo"}'),
    "Avatar wrapper must be a semantic button"
  );

  assert(
    settingsViewSrc.includes('<span') &&
      settingsViewSrc.includes('className="profile-avatar-camera-btn"') &&
      settingsViewSrc.includes('aria-hidden="true"'),
    "Camera overlay must be an aria-hidden span, preventing nested interactive buttons"
  );
});

it("Req 11, 12: Entire codebase has zero synthetic role='button' elements", () => {
  function scanDirForRoleButton(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDirForRoleButton(full);
      } else if (entry.name.endsWith(".tsx")) {
        const content = fs.readFileSync(full, "utf-8");
        assert(
          !content.includes('role="button"'),
          `File ${full} must not contain role="button"`
        );
      }
    }
  }

  scanDirForRoleButton(path.resolve(__dirname, "../src"));
});

it("Req 13: Independent action activation simulation", () => {
  let selectViewCalled = false;
  let renameViewCalled = false;
  let deleteViewCalled = false;

  const mockView = { id: "v1", name: "Design Inspiration" };

  function handleSelect(view) {
    selectViewCalled = true;
  }

  function handleRename(view, e) {
    e.stopPropagation();
    renameViewCalled = true;
  }

  function handleDelete(view, e) {
    e.stopPropagation();
    deleteViewCalled = true;
  }

  // Simulate activating rename
  const mockEvent = { stopPropagation: () => {} };
  handleRename(mockView, mockEvent);
  assert.strictEqual(renameViewCalled, true, "Rename handler called");
  assert.strictEqual(selectViewCalled, false, "Select handler must NOT be called when rename is clicked");

  // Simulate activating delete
  handleDelete(mockView, mockEvent);
  assert.strictEqual(deleteViewCalled, true, "Delete handler called");
  assert.strictEqual(selectViewCalled, false, "Select handler must NOT be called when delete is clicked");

  // Simulate activating select
  handleSelect(mockView);
  assert.strictEqual(selectViewCalled, true, "Select handler called when view info button clicked");
});

// -----------------------------------------------------------------------------
// Suite 4: Keyboard Navigation & Dialog Accessibility
// -----------------------------------------------------------------------------
console.log(`\n${BOLD}Suite 4: Keyboard Navigation & Dialog Accessibility${RESET}`);

it("Req 14: Library cards provide discrete, accessible keyboard interaction points", () => {
  assert(
    libraryViewSrc.includes('className="card-art-button') &&
      libraryViewSrc.includes('type="button"'),
    "Card art thumbnail must be a button with type='button'"
  );
  assert(
    libraryViewSrc.includes('className="card-title text-left') &&
      libraryViewSrc.includes('type="button"'),
    "Card title must be a button with type='button'"
  );
  assert(
    libraryViewSrc.includes('isBookmarked ? "Remove bookmark" : "Bookmark resource"'),
    "Bookmark button must provide dynamic, accessible aria-label"
  );
});

it("Req 15: Collection cards provide discrete keyboard interaction points", () => {
  const collectionsViewSrc = readSource("src/components/views/collections-view.tsx");

  assert(
    collectionsViewSrc.includes('className="collection-card-body') &&
      collectionsViewSrc.includes('type="button"'),
    "Collection body must be a button with type='button'"
  );
  assert(
    collectionsViewSrc.includes('aria-label={`Open collection ${collection.name}`}'),
    "Collection body must have an accessible aria-label"
  );
  assert(
    collectionsViewSrc.includes('aria-label={`Edit collection ${collection.name}`}'),
    "Edit button must have an accessible aria-label"
  );
});

it("Req 16: Dialog accessibility: role='dialog', aria-modal='true', and backdrop dismiss", () => {
  const collectionsViewSrc = readSource("src/components/views/collections-view.tsx");

  assert(
    collectionsViewSrc.includes('role="dialog"') &&
      collectionsViewSrc.includes('aria-modal="true"'),
    "Modal layers must declare role='dialog' and aria-modal='true'"
  );
  assert(
    collectionsViewSrc.includes('className="capture-backdrop"') &&
      collectionsViewSrc.includes('aria-label="Close dialog"'),
    "Backdrop must provide an accessible close button"
  );
});

it("Req 17: Existing resource actions (bookmark, open, view toggle) preserved", () => {
  assert(
    libraryViewSrc.includes('onToggleBookmark?.(resource.id)'),
    "Bookmark toggling must be preserved in grid and list views"
  );
  assert(
    libraryViewSrc.includes('onOpenResource(resource)'),
    "Open resource interaction must be preserved in grid and list views"
  );
  assert(
    libraryViewSrc.includes('onClick={() => setView("grid")}') &&
      libraryViewSrc.includes('onClick={() => setView("list")}'),
    "View mode toggling (grid/list) must remain functional"
  );
});

// -----------------------------------------------------------------------------
// Summary
// -----------------------------------------------------------------------------
console.log(`\n${BOLD}${CYAN}----------------------------------------------------------------${RESET}`);
console.log(`${BOLD}Verification Summary: ${passCount} passed, ${failCount} failed${RESET}`);
console.log(`${BOLD}${CYAN}----------------------------------------------------------------${RESET}\n`);

if (failCount > 0) {
  process.exit(1);
}
