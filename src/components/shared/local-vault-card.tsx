"use client";

import React, { useEffect, useRef, useState } from "react";
import { IconStack2Filled, IconUserPlus } from "@tabler/icons-react";
import { Icon } from "@/components/shared/icon";

interface LocalVaultCardProps {
  onSignIn: () => void;
  onCreateAccount: () => void;
  onDismiss: () => void;
}

const LEAVE_MS = 200;

/** Tells someone who isn't signed in that their links live on this device. */
export function LocalVaultCard({ onSignIn, onCreateAccount, onDismiss }: LocalVaultCardProps) {
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const dismiss = () => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(onDismiss, LEAVE_MS);
  };

  return (
    <section
      className="local-vault-card"
      data-leaving={leaving || undefined}
      aria-labelledby="local-vault-title"
    >
      <span className="local-vault-icon" aria-hidden="true">
        <IconStack2Filled size={26} />
      </span>
      <div className="local-vault-head">
        <h2 id="local-vault-title">Local Vault Active</h2>
        <span className="local-vault-badge">
          <Icon name="check" size={13} />
          Saved on this device
        </span>
      </div>
      <button type="button" className="local-vault-close" onClick={dismiss} aria-label="Dismiss notice">
        <Icon name="x" size={15} />
      </button>
      <p className="local-vault-text">
        Your resources are stored locally. Sign in to sync across devices.
      </p>
      <FolderAndCloud />
      <div className="local-vault-actions">
        <button type="button" className="local-vault-primary" onClick={onSignIn}>
          <Icon name="log-in" size={16} />
          Sign In to Sync
        </button>
        <button type="button" className="local-vault-secondary" onClick={onCreateAccount}>
          <IconUserPlus size={16} aria-hidden="true" />
          Create Account
        </button>
      </div>
    </section>
  );
}

function FolderAndCloud() {
  return (
    <svg className="local-vault-art" viewBox="0 0 120 96" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="local-vault-folder" x1="40" y1="38" x2="62" y2="90" gradientUnits="userSpaceOnUse">
          <stop className="art-front-top" />
          <stop offset="1" className="art-front-bottom" />
        </linearGradient>
      </defs>
      <ellipse cx="55" cy="89" rx="40" ry="5" className="art-shadow" />
      <path
        className="art-back"
        d="M14 32a6 6 0 0 1 6-6h19a6 6 0 0 1 4.6 2.1L48 33h34a6 6 0 0 1 6 6v40H14z"
      />
      <rect x="21" y="37" width="60" height="34" rx="3" className="art-paper" />
      <path
        fill="url(#local-vault-folder)"
        d="M12.4 50.7A6 6 0 0 1 18.4 44h68.2a6 6 0 0 1 5.9 6.9l-4.3 29A6 6 0 0 1 82.3 85H21.5a6 6 0 0 1-6-5.3z"
      />
      <path
        className="art-cloud"
        d="M74 48a12 12 0 0 1-1.6-23.9 16 16 0 0 1 30.7-2.6A13.5 13.5 0 0 1 102 48z"
      />
      <path className="art-arrow" d="M88 41V28m-5.5 5.3 5.5-5.5 5.5 5.5" />
    </svg>
  );
}
