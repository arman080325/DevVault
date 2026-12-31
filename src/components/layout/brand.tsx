"use client";

import React from "react";
import shapes from "./logo-shapes.json";

interface BrandProps {
  compact?: boolean;
  size?: number;
  className?: string;
}

/**
 * The DevVault mark: a D that is a vault door on two hinges, with the V cut
 * through it. The cut is a real hole, so it shows whatever is behind the logo.
 * Icon files are drawn from the same shapes by scripts/generate-pwa-icons.js.
 */
export function VaultEmblem({ size = 26, className = "" }: { size?: number; className?: string }) {
  // Below 20px the hinges blur into the door, so the mark drops them, like the tab icon
  const hinged = size >= 20;
  return (
    <svg
      width={size}
      height={size}
      viewBox={hinged ? "68 59 382 382" : "102 70 360 360"}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`vault-emblem ${className}`}
      aria-hidden="true"
    >
      <path
        d={shapes.door + shapes.opening}
        fill="var(--accent, #B94F37)"
        fillRule="evenodd"
        className="vault-door"
      />
      {hinged &&
        shapes.hinges.map((hinge) => <rect key={hinge.y} {...hinge} rx={8} fill="currentColor" />)}
    </svg>
  );
}

export function Brand({ compact = false, size, className }: BrandProps) {
  const emblemSize = size ?? (compact ? 28 : 26);
  return (
    <div className={`brand ${compact ? "brand-compact" : ""} ${className ?? ""}`} aria-label="DevVault">
      <VaultEmblem size={emblemSize} />
      {!compact && (
        <span className="brand-wordmark">
          <span className="brand-dev">Dev</span>
          <span className="brand-vault">Vault</span>
        </span>
      )}
    </div>
  );
}
