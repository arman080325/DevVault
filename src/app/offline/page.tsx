"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";

export default function OfflinePage() {
  const [isRetrying, setIsRetrying] = useState(false);
  const [isOnline, setIsOnline] = useState(false);

  useEffect(() => {
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : false);

    const handleOnline = () => {
      setIsOnline(true);
      // Auto-reconnect when connection returns
      window.location.href = "/";
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const handleRetry = () => {
    setIsRetrying(true);
    if (typeof navigator !== "undefined" && navigator.onLine) {
      window.location.href = "/";
    } else {
      setTimeout(() => {
        setIsRetrying(false);
      }, 1000);
    }
  };

  return (
    <main className="offline-container">
      <div className="offline-card">
        {/* Offline Badge Icon */}
        <div className="offline-icon-wrapper" aria-hidden="true">
          <svg
            width="36"
            height="36"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="1" y1="1" x2="23" y2="23" />
            <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55" />
            <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39" />
            <path d="M10.71 5.05A16 16 0 0 1 22.58 9" />
            <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88" />
            <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
            <line x1="12" y1="20" x2="12.01" y2="20" strokeWidth="2.5" />
          </svg>
        </div>

        <span className="offline-pill">Connection Lost</span>

        <h1 className="offline-title">You are currently offline</h1>

        <p className="offline-description">
          DevVault requires a network connection to authenticate and synchronize with your cloud vault. 
          Your saved local vault data remains safe in your browser storage.
        </p>

        {isOnline ? (
          <div className="offline-restored-banner">
            <span className="offline-restored-dot" />
            <span>Connection restored! Reconnecting...</span>
          </div>
        ) : (
          <div className="offline-actions">
            <button
              type="button"
              onClick={handleRetry}
              disabled={isRetrying}
              className="offline-primary-btn"
            >
              {isRetrying ? (
                <>
                  <span className="offline-spinner" aria-hidden="true" />
                  <span>Checking connection...</span>
                </>
              ) : (
                <span>Retry Connection</span>
              )}
            </button>

            <Link
              href="/"
              className="offline-secondary-btn"
              aria-disabled={!isOnline}
              onClick={(event) => {
                if (typeof navigator !== "undefined" && !navigator.onLine) {
                  event.preventDefault();
                  void handleRetry();
                }
              }}
            >
              Return to Vault
            </Link>
          </div>
        )}

        <div className="offline-footer">
          <p>DevVault • Calm, editorial developer knowledge workspace</p>
        </div>
      </div>

      <style jsx>{`
        .offline-container {
          min-height: 100vh;
          min-height: 100dvh;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: calc(24px + env(safe-area-inset-top, 0px)) 16px calc(24px + env(safe-area-inset-bottom, 0px));
          background: var(--bg, #f5f1e9);
          color: var(--fg, #29241f);
          box-sizing: border-box;
        }

        .offline-card {
          width: 100%;
          max-width: 440px;
          background: var(--surface, #fffcf6);
          border: 1px solid var(--rule, #d8cfc1);
          border-radius: 16px;
          padding: 36px 28px;
          text-align: center;
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.05);
          box-sizing: border-box;
        }

        :global(.dark) .offline-container {
          background: #191613;
          color: #f1ece2;
        }

        :global(.dark) .offline-card {
          background: #211e1a;
          border-color: #3c3730;
          box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);
        }

        .offline-icon-wrapper {
          width: 64px;
          height: 64px;
          margin: 0 auto 18px;
          border-radius: 50%;
          background: rgba(185, 79, 55, 0.1);
          color: var(--rust, #b94f37);
          display: flex;
          align-items: center;
          justify-content: center;
        }

        :global(.dark) .offline-icon-wrapper {
          background: rgba(218, 117, 92, 0.15);
          color: #da755c;
        }

        .offline-pill {
          display: inline-block;
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          padding: 3px 10px;
          border-radius: 20px;
          background: rgba(185, 79, 55, 0.12);
          color: var(--rust, #b94f37);
          margin-bottom: 14px;
        }

        :global(.dark) .offline-pill {
          background: rgba(218, 117, 92, 0.18);
          color: #da755c;
        }

        .offline-title {
          font-size: 22px;
          font-weight: 600;
          letter-spacing: -0.015em;
          margin: 0 0 10px 0;
          line-height: 1.3;
        }

        .offline-description {
          font-size: 14px;
          line-height: 1.6;
          color: var(--muted, #71685d);
          margin: 0 0 26px 0;
        }

        :global(.dark) .offline-description {
          color: #a9a095;
        }

        .offline-actions {
          display: flex;
          flex-direction: column;
          gap: 10px;
          margin-bottom: 24px;
        }

        @media (min-width: 480px) {
          .offline-actions {
            flex-direction: row;
          }
        }

        .offline-primary-btn {
          flex: 1;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          background: var(--rust, #b94f37);
          color: #ffffff;
          border: none;
          border-radius: 8px;
          padding: 11px 18px;
          font-size: 14px;
          font-weight: 500;
          cursor: pointer;
          transition: opacity 0.15s ease, transform 0.1s ease;
        }

        .offline-primary-btn:hover:not(:disabled) {
          opacity: 0.92;
        }

        .offline-primary-btn:active:not(:disabled) {
          transform: scale(0.98);
        }

        .offline-primary-btn:disabled {
          opacity: 0.65;
          cursor: not-allowed;
        }

        :global(.dark) .offline-primary-btn {
          background: #da755c;
          color: #171512;
        }

        .offline-secondary-btn {
          flex: 1;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          color: inherit;
          border: 1px solid var(--rule, #d8cfc1);
          border-radius: 8px;
          padding: 11px 18px;
          font-size: 14px;
          font-weight: 500;
          text-decoration: none;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease;
        }

        .offline-secondary-btn:hover {
          background: rgba(0, 0, 0, 0.04);
          border-color: var(--fg, #29241f);
        }

        :global(.dark) .offline-secondary-btn {
          border-color: #3c3730;
        }

        :global(.dark) .offline-secondary-btn:hover {
          background: rgba(255, 255, 255, 0.05);
          border-color: #f1ece2;
        }

        .offline-restored-banner {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          padding: 12px;
          border-radius: 8px;
          background: rgba(16, 185, 129, 0.12);
          color: #059669;
          font-size: 14px;
          font-weight: 500;
          margin-bottom: 24px;
        }

        :global(.dark) .offline-restored-banner {
          background: rgba(16, 185, 129, 0.18);
          color: #34d399;
        }

        .offline-restored-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #10b981;
          animation: pulse 1.5s infinite;
        }

        .offline-spinner {
          width: 14px;
          height: 14px;
          border: 2px solid rgba(255, 255, 255, 0.3);
          border-top-color: #ffffff;
          border-radius: 50%;
          animation: spin 0.8s linear infinite;
        }

        :global(.dark) .offline-spinner {
          border-color: rgba(23, 21, 18, 0.3);
          border-top-color: #171512;
        }

        .offline-footer {
          border-top: 1px solid var(--rule, #d8cfc1);
          padding-top: 18px;
          font-size: 12px;
          color: var(--muted, #71685d);
        }

        :global(.dark) .offline-footer {
          border-color: #3c3730;
          color: #71685d;
        }

        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }

        @keyframes pulse {
          0%, 100% {
            opacity: 1;
          }
          50% {
            opacity: 0.4;
          }
        }
      `}</style>
    </main>
  );
}
