"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/shared/icon";
import { DELETE_ACCOUNT_PHRASE, DELETE_VAULT_PHRASE, matchesPhrase } from "@/lib/account/confirmation";
import { PROVIDER_NAMES, type AuthProvider } from "@/lib/auth/sign-in-method";
import { plainError, type ShowToast } from "@/lib/user-messages";

export interface DeleteAccountInput {
  confirmation: string;
  understood: true;
  password?: string;
}

interface DangerZoneProps {
  isAuthenticated: boolean;
  email?: string | null;
  linksCount: number;
  collectionsCount: number;
  hasPassword: boolean;
  providers: AuthProvider[];
  /** They signed in with Google or GitHub a moment ago, which proves who they are. */
  isConfirmedByProvider: boolean;
  /** Opens the account window at once, after they come back from Google or GitHub. */
  startWithAccount?: boolean;
  onStarted?: () => void;
  onExportData?: () => void;
  onClearData?: () => void | Promise<void>;
  onDeleteAccount?: (input: DeleteAccountInput) => Promise<void>;
  onConfirmWithProvider?: (provider: AuthProvider) => Promise<void>;
  onToast?: ShowToast;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function PhraseField({
  phrase,
  value,
  onChange,
  disabled,
  messageId,
}: {
  phrase: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  messageId: string;
}) {
  const id = useId();
  return (
    <div className="danger-field">
      <label htmlFor={id}>
        Type <b>{phrase}</b> to confirm
      </label>
      <input
        id={id}
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        aria-describedby={messageId}
      />
    </div>
  );
}

export function DangerZone({
  isAuthenticated,
  email,
  linksCount,
  collectionsCount,
  hasPassword,
  providers,
  isConfirmedByProvider,
  startWithAccount = false,
  onStarted,
  onExportData,
  onClearData,
  onDeleteAccount,
  onConfirmWithProvider,
  onToast,
}: DangerZoneProps) {
  const [dialog, setDialog] = useState<"vault" | "account" | null>(null);
  const [phrase, setPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const busyRef = useRef(false);
  const messageId = useId();
  const passwordId = useId();

  const open = (next: "vault" | "account" | null) => {
    if (busyRef.current) return;
    setPhrase("");
    setPassword("");
    setUnderstood(false);
    setMessage(null);
    setDialog(next);
  };

  useEffect(() => {
    if (!startWithAccount || !isAuthenticated) return;
    setDialog("account");
    onStarted?.();
  }, [startWithAccount, isAuthenticated, onStarted]);

  const run = async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setIsBusy(true);
    setMessage(null);
    try {
      await action();
    } finally {
      busyRef.current = false;
      setIsBusy(false);
    }
  };

  const vaultReady = matchesPhrase(phrase, DELETE_VAULT_PHRASE);
  const isProven = isConfirmedByProvider || password.length > 0;
  const accountReady = matchesPhrase(phrase, DELETE_ACCOUNT_PHRASE) && understood && isProven;

  const deleteVault = (event: React.FormEvent) => {
    event.preventDefault();
    if (!vaultReady) {
      setMessage(`Type “${DELETE_VAULT_PHRASE}” first.`);
      return;
    }
    void run(async () => {
      try {
        await onClearData?.();
        setDialog(null);
        onToast?.("Your vault is empty now");
      } catch (err) {
        setMessage(plainError(err, "delete your whole vault"));
      }
    });
  };

  const deleteAccount = (event: React.FormEvent) => {
    event.preventDefault();
    if (!accountReady) {
      setMessage(
        !isProven
          ? hasPassword
            ? "Enter your password first."
            : "Confirm it’s you first."
          : !matchesPhrase(phrase, DELETE_ACCOUNT_PHRASE)
            ? `Type “${DELETE_ACCOUNT_PHRASE}” first.`
            : "Tick the box first.",
      );
      return;
    }
    void run(async () => {
      try {
        await onDeleteAccount?.({
          confirmation: phrase,
          understood: true,
          ...(password ? { password } : {}),
        });
        setDialog(null);
      } catch (err) {
        setMessage(plainError(err, "delete your account"));
      }
    });
  };

  const confirmWith = (provider: AuthProvider) =>
    void run(async () => {
      try {
        await onConfirmWithProvider?.(provider);
      } catch (err) {
        setMessage(plainError(err, `open ${PROVIDER_NAMES[provider]}`));
      }
    });

  const backupButton = onExportData && (
    <button type="button" className="danger-quiet" onClick={onExportData} disabled={isBusy}>
      <Icon name="download" size={14} />
      Download a backup first
    </button>
  );

  const footer = (ready: boolean, keep: string, remove: string) => (
    <>
      <p id={messageId} className="danger-message" role="alert">
        {message}
      </p>
      <div className="danger-actions">
        <button type="button" className="danger-quiet" onClick={() => open(null)} disabled={isBusy}>
          {keep}
        </button>
        <button type="submit" className="danger-solid" aria-disabled={!ready || isBusy}>
          {isBusy ? "Deleting…" : remove}
        </button>
      </div>
    </>
  );

  return (
    <section className="settings-section danger-zone" data-testid="danger-zone">
      <div className="settings-section-head">
        <span className="date-label">DANGER ZONE</span>
        <h2>Delete your data</h2>
        <p>These can’t be undone. You’ll be asked to confirm first.</p>
      </div>

      <div className="danger-card">
        <div className="danger-option">
          <div>
            <b>Delete my vault</b>
            <small>
              {isAuthenticated
                ? "Removes all your links, collections, saved views and activity. Your account stays and you can start again."
                : "Removes all links, collections, saved views and activity saved on this device."}
            </small>
          </div>
          <button type="button" className="danger-outline" onClick={() => open("vault")}>
            Delete vault…
          </button>
        </div>
        {isAuthenticated && onDeleteAccount && (
          <div className="danger-option danger-option-strong">
            <div>
              <b>Delete my account</b>
              <small>Removes your account and everything in it. You’ll be signed out everywhere.</small>
            </div>
            <button type="button" className="danger-solid" onClick={() => open("account")}>
              Delete account…
            </button>
          </div>
        )}
      </div>

      <Dialog open={dialog !== null} onOpenChange={(next) => !next && open(null)}>
        {dialog === "vault" && (
          <DialogContent className="danger-dialog">
            <form onSubmit={deleteVault}>
              <DialogTitle className="danger-title">Delete your whole vault?</DialogTitle>
              <ul>
                <li>{count(linksCount, "link and its notes", "links and their notes")}</li>
                <li>{count(collectionsCount, "collection", "collections")}</li>
                <li>All saved views, tags and activity</li>
              </ul>
              <DialogDescription className="danger-note">
                This can’t be undone.{" "}
                {isAuthenticated
                  ? "Your account, name, photo and sent feedback stay. Our locked backups are erased within 30 days."
                  : "Only this device is affected."}
              </DialogDescription>
              {backupButton}
              <PhraseField
                phrase={DELETE_VAULT_PHRASE}
                value={phrase}
                onChange={(value) => {
                  setPhrase(value);
                  setMessage(null);
                }}
                disabled={isBusy}
                messageId={messageId}
              />
              {footer(vaultReady, "Keep my vault", "Delete vault")}
            </form>
          </DialogContent>
        )}

        {dialog === "account" && (
          <DialogContent className="danger-dialog">
            <form onSubmit={deleteAccount}>
              <DialogTitle className="danger-title">Delete your account for good?</DialogTitle>
              {email && <p className="danger-who">{email}</p>}
              <ul>
                <li>Everything in your vault</li>
                <li>Your name, email, photo and sign-in</li>
                <li>Your beta invitation, and the feedback and screenshots you sent</li>
              </ul>
              <DialogDescription className="danger-note">
                This can’t be undone. Our locked backups are erased within 30 days.
              </DialogDescription>
              {backupButton}

              {isConfirmedByProvider ? (
                <p className="danger-confirmed">
                  <Icon name="check" size={15} />
                  You’ve just confirmed it’s you.
                </p>
              ) : (
                <>
                  {hasPassword && (
                    <div className="danger-field">
                      <label htmlFor={passwordId}>Your password</label>
                      <input
                        id={passwordId}
                        type="password"
                        value={password}
                        onChange={(event) => {
                          setPassword(event.target.value);
                          setMessage(null);
                        }}
                        disabled={isBusy}
                        autoComplete="current-password"
                        maxLength={200}
                        aria-describedby={messageId}
                      />
                    </div>
                  )}
                  {providers.length > 0 && (
                    <div className="danger-field">
                      <span>{hasPassword ? "Or confirm it’s you another way" : "Confirm it’s you"}</span>
                      <div className="danger-providers">
                        {providers.map((provider) => (
                          <button
                            key={provider}
                            type="button"
                            className="danger-quiet"
                            onClick={() => confirmWith(provider)}
                            disabled={isBusy}
                          >
                            Sign in again with {PROVIDER_NAMES[provider]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              <PhraseField
                phrase={DELETE_ACCOUNT_PHRASE}
                value={phrase}
                onChange={(value) => {
                  setPhrase(value);
                  setMessage(null);
                }}
                disabled={isBusy}
                messageId={messageId}
              />
              <label className="danger-check">
                <input
                  type="checkbox"
                  checked={understood}
                  onChange={(event) => {
                    setUnderstood(event.target.checked);
                    setMessage(null);
                  }}
                  disabled={isBusy}
                />
                I understand this can’t be undone
              </label>
              {footer(accountReady, "Keep my account", "Delete account")}
            </form>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
