/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useState, useEffect, useRef } from "react";
import { Icon, IconName } from "@/components/shared/icon";
import { IconCamera } from "@tabler/icons-react";
import { type UserProfile } from "@/components/layout/sidebar";
import { PROVIDER_NAMES, type AuthProvider } from "@/lib/auth/sign-in-method";
import { avatarService } from "@/services/avatar-service";
import { AvatarCropModal } from "@/components/modals/avatar-crop-modal";
import { usePwaInstall } from "@/hooks/use-pwa-install";
import { plainError, profileLabel, SYNC_LABELS, type ShowToast, type SyncStatus } from "@/lib/user-messages";

export type SettingsTab =
  | "profile"
  | "appearance"
  | "capture"
  | "notifications"
  | "data"
  | "shortcuts";

interface SettingsViewProps {
  theme: "light" | "dark";
  onTheme: (event?: React.MouseEvent<HTMLElement>) => void;
  onExportData?: () => void;
  onImportData?: (file: File) => void;
  onClearData?: () => void | Promise<void>;
  onToast?: ShowToast;
  userProfile?: UserProfile;
  onUpdateProfile?: (profile: UserProfile) => void;
  resourcesCount?: number;
  collectionsCount?: number;
  exploredCount?: number;
  vaultSizeKb?: number;
  isAuthenticated?: boolean;
  authUserId?: string | null;
  authEmail?: string | null;
  accountCreatedAt?: string | null;
  syncStatus?: SyncStatus;
  onOpenAuth?: (mode?: "sign-in" | "sign-up") => void;
  onSignOut?: () => void;
  enabledProviders?: AuthProvider[];
  linkedProviders?: AuthProvider[];
  linkingProvider?: AuthProvider | null;
  onLinkProvider?: (provider: AuthProvider) => Promise<void>;
  onMigrateLocal?: () => void;
  migrationAvailable?: boolean;
  isMigrating?: boolean;
  migrationProgress?: { current: number; total: number };
}

const CANONICAL_STATUSES = ["To explore", "Exploring", "Completed"] as const;
const CANONICAL_CATEGORIES = [
  "Frontend",
  "Backend",
  "Cybersecurity",
  "Databases",
  "DevOps & Cloud",
  "UI/UX & Design",
  "Tools",
  "Animation",
  "Other",
] as const;

export function SettingsView({
  theme,
  onTheme,
  onExportData,
  onImportData,
  onClearData,
  onToast,
  userProfile,
  onUpdateProfile,
  resourcesCount = 10,
  collectionsCount = 4,
  exploredCount = 3,
  vaultSizeKb = 24,
  isAuthenticated = false,
  authUserId,
  authEmail,
  accountCreatedAt,
  syncStatus = "synced",
  onOpenAuth,
  onSignOut,
  enabledProviders = [],
  linkedProviders = [],
  linkingProvider = null,
  onLinkProvider,
  onMigrateLocal,
  migrationAvailable = false,
  isMigrating = false,
  migrationProgress = { current: 0, total: 0 },
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("profile");

  // Profile Edit State
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [name, setName] = useState(userProfile?.name || "");
  const [email, setEmail] = useState(userProfile?.email || "");
  const [role, setRole] = useState(userProfile?.role || "Personal vault");

  // Avatar Upload & Crop State
  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const [isCropModalOpen, setIsCropModalOpen] = useState(false);
  const [selectedImage, setSelectedImage] = useState<HTMLImageElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [isRemovingAvatar, setIsRemovingAvatar] = useState(false);
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [avatarSuccess, setAvatarSuccess] = useState<string | null>(null);

  // Appearance State
  const [fontPref, setFontPref] = useState<"newsreader" | "instrument" | "plex">("newsreader");
  const [density, setDensity] = useState<"comfortable" | "compact">("comfortable");

  // PWA Installation Hook
  const { isStandalone, canInstall, isIOS, promptInstall, openIOSGuide } = usePwaInstall();

  // Capture Defaults State
  const [autoMetadata, setAutoMetadata] = useState(true);
  const [defaultStatus, setDefaultStatus] = useState<string>("To explore");
  const [defaultCategory, setDefaultCategory] = useState<string>("Frontend");
  const [autoTagging, setAutoTagging] = useState(true);
  const [duplicateWarning, setDuplicateWarning] = useState(true);

  // Dropdown Open States
  const [isStatusOpen, setIsStatusOpen] = useState(false);
  const [isCategoryOpen, setIsCategoryOpen] = useState(false);
  const [isDigestScheduleOpen, setIsDigestScheduleOpen] = useState(false);

  // Notifications State
  const [weeklyDigest, setWeeklyDigest] = useState(true);
  const [digestSchedule, setDigestSchedule] = useState("Sunday morning (9:00 AM)");
  const [notificationPermission, setNotificationPermission] = useState<string>("default");

  // Data / Confirmation State
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [isClearingVault, setIsClearingVault] = useState(false);
  const [clearVaultError, setClearVaultError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Avatar Handlers
  const handleSelectAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setAvatarError(null);
    setAvatarSuccess(null);

    const validation = await avatarService.validateAvatarFile(file);
    if (!validation.valid || !validation.image) {
      setAvatarError(validation.error || "This picture can’t be used. Try another one.");
      if (avatarFileInputRef.current) avatarFileInputRef.current.value = "";
      return;
    }

    setSelectedImage(validation.image);
    setSelectedFile(file);
    setIsCropModalOpen(true);
  };

  const handleSaveCroppedAvatar = async (croppedBlob: Blob) => {
    setIsUploadingAvatar(true);
    setAvatarError(null);
    setAvatarSuccess(null);

    try {
      if (isAuthenticated && authUserId) {
        // Authenticated flow: upload to Supabase Storage avatars bucket
        const result = await avatarService.saveProfileAvatar(
          authUserId,
          croppedBlob,
          userProfile?.avatar_path
        );

        onUpdateProfile?.({
          ...(userProfile || { name, email, role }),
          avatar_url: result.avatar_url,
          avatar_path: result.avatar_path,
        });
      } else {
        // Local flow: convert cropped blob to persistent base64 data URL
        const reader = new FileReader();
        await new Promise<void>((resolve, reject) => {
          reader.onloadend = () => {
            const dataUrl = reader.result as string;
            onUpdateProfile?.({
              ...(userProfile || { name, email, role }),
              avatar_url: dataUrl,
              avatar_path: null,
            });
            resolve();
          };
          reader.onerror = reject;
          reader.readAsDataURL(croppedBlob);
        });
      }

      setAvatarSuccess("Profile picture updated successfully.");
      setIsCropModalOpen(false);
      setSelectedImage(null);
      setSelectedFile(null);
    } catch (err) {
      setAvatarError(plainError(err, "upload your photo"));
    } finally {
      setIsUploadingAvatar(false);
      if (avatarFileInputRef.current) avatarFileInputRef.current.value = "";
    }
  };

  const handleRemoveAvatar = async () => {
    setIsRemovingAvatar(true);
    setAvatarError(null);
    setAvatarSuccess(null);

    try {
      if (isAuthenticated && authUserId) {
        await avatarService.removeProfileAvatar(authUserId, userProfile?.avatar_path);
      }

      onUpdateProfile?.({
        ...(userProfile || { name, email, role }),
        avatar_url: null,
        avatar_path: null,
      });

      setAvatarSuccess("Profile photo removed.");
      setShowRemoveConfirm(false);
    } catch (err) {
      setAvatarError(plainError(err, "remove your photo"));
    } finally {
      setIsRemovingAvatar(false);
    }
  };

  // Auto-dismiss avatar success feedback after 4 seconds
  useEffect(() => {
    if (avatarSuccess) {
      const timer = setTimeout(() => {
        setAvatarSuccess(null);
      }, 4000);
      return () => clearTimeout(timer);
    }
  }, [avatarSuccess]);

  // Sync with prop updates
  useEffect(() => {
    if (userProfile) {
      setName(userProfile.name);
      setEmail(userProfile.email);
      setRole(userProfile.role);
    }
  }, [userProfile]);

  // Load saved preferences on mount
  useEffect(() => {
    try {
      const savedFont = (localStorage.getItem("devvault-font-preference") as any) || "newsreader";
      setFontPref(savedFont);
      document.documentElement.setAttribute("data-font-pref", savedFont);

      const savedDensity = (localStorage.getItem("devvault-density") as any) || "comfortable";
      setDensity(savedDensity);
      if (savedDensity === "compact") {
        document.documentElement.classList.add("compact-density");
      } else {
        document.documentElement.classList.remove("compact-density");
      }

      const savedAutoMeta = localStorage.getItem("devvault-auto-metadata");
      if (savedAutoMeta !== null) setAutoMetadata(savedAutoMeta === "true");

      const savedDefStatus = localStorage.getItem("devvault-default-status");
      if (savedDefStatus) setDefaultStatus(savedDefStatus);

      const savedDefCat = localStorage.getItem("devvault-default-category");
      if (savedDefCat) setDefaultCategory(savedDefCat);

      const savedAutoTag = localStorage.getItem("devvault-auto-tagging");
      if (savedAutoTag !== null) setAutoTagging(savedAutoTag === "true");

      const savedDupWarn = localStorage.getItem("devvault-duplicate-warning");
      if (savedDupWarn !== null) setDuplicateWarning(savedDupWarn === "true");

      const savedDigest = localStorage.getItem("devvault-weekly-digest");
      if (savedDigest !== null) setWeeklyDigest(savedDigest === "true");

      const savedSchedule = localStorage.getItem("devvault-digest-schedule");
      if (savedSchedule) setDigestSchedule(savedSchedule);

      if (typeof window !== "undefined" && "Notification" in window) {
        setNotificationPermission(Notification.permission);
      }
    } catch {}
  }, []);

  // Profile Save
  const handleSaveProfile = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const updated: UserProfile = {
      name: name.trim(),
      email: email.trim(),
      role: role.trim() || "Personal vault",
      avatar_url: userProfile?.avatar_url ?? null,
      avatar_path: userProfile?.avatar_path ?? null,
    };
    onUpdateProfile?.(updated); // Says whether it was saved
    setIsEditingProfile(false);
  };

  const handleCancelProfile = () => {
    setName(userProfile?.name || "");
    setEmail(userProfile?.email || "");
    setRole(userProfile?.role || "Personal vault");
    setIsEditingProfile(false);
  };

  // Font Selection
  const handleSelectFont = (font: "newsreader" | "instrument" | "plex") => {
    setFontPref(font);
    try {
      localStorage.setItem("devvault-font-preference", font);
      document.documentElement.setAttribute("data-font-pref", font);
    } catch {}
    const fontNames = {
      newsreader: "Newsreader",
      instrument: "Instrument",
      plex: "IBM Plex",
    };
    onToast?.(`Heading font changed to ${fontNames[font]}`);
  };

  // Density Selection
  const handleSelectDensity = (next: "comfortable" | "compact") => {
    setDensity(next);
    try {
      localStorage.setItem("devvault-density", next);
      if (next === "compact") {
        document.documentElement.classList.add("compact-density");
      } else {
        document.documentElement.classList.remove("compact-density");
      }
    } catch {}
    onToast?.(`Display density changed to ${next}`);
  };

  // Notifications Request
  const handleRequestNotifications = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      onToast?.("This browser doesn’t support notifications", "info");
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission === "granted") {
        onToast?.("Notifications allowed");
      } else {
        onToast?.("Notifications are blocked. You can allow them in your browser’s settings.", "info");
      }
    } catch {
      onToast?.("Your browser couldn’t ask for permission. Please try again.", "error");
    }
  };

  // File Import Handler
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    onImportData?.(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const shownName = profileLabel({ name, email });
  const initials =
    shownName
      .split(" ")
      .map((w) => w[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "G";

  const createdAt =
    accountCreatedAt && !Number.isNaN(Date.parse(accountCreatedAt)) ? new Date(accountCreatedAt) : null;

  const tabs: { id: SettingsTab; label: string; icon: IconName }[] = [
    { id: "profile", label: "Profile", icon: "user" },
    { id: "appearance", label: "Appearance", icon: "sun" },
    { id: "capture", label: "Capture", icon: "link" },
    { id: "notifications", label: "Notifications", icon: "bell" },
    { id: "data", label: "Data & Storage", icon: "database" },
    { id: "shortcuts", label: "Shortcuts", icon: "command" },
  ];

  return (
    <div className="page stage-page settings-page">
      <header className="library-head stage-head">
        <div>
          <span className="date-label">PERSONAL VAULT</span>
          <h1>Settings</h1>
          <p>Shape DevVault around the way you collect, organize and return.</p>
        </div>
      </header>

      {/* Mobile Horizontal Tabs */}
      <div className="settings-mobile-tabs" role="tablist" aria-label="Settings navigation">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? "active" : ""}
            onClick={() => setActiveTab(tab.id)}
          >
            <Icon name={tab.icon} size={15} />
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      <div className="settings-layout">
        {/* Desktop Sidebar Navigation */}
        <nav className="settings-nav" aria-label="Settings categories" role="tablist">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`settings-nav-item ${activeTab === tab.id ? "active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <Icon name={tab.icon} size={16} />
              <span>{tab.label}</span>
              {activeTab === tab.id && <span className="settings-nav-active-pill" aria-hidden="true" />}
            </button>
          ))}
        </nav>

        {/* Settings Content Area */}
        <div className="settings-content">
          {/* TAB 1: PROFILE */}
          {activeTab === "profile" && (
            <section className="settings-section">
              <div className="settings-section-head">
                <span className="date-label">PROFILE</span>
                <h2>Your profile</h2>
                <p>Your name, photo and account details.</p>
              </div>

              {/* Unified Profile & Identity Section */}
              {!isEditingProfile ? (
                <div className="profile-unified-card">
                  <input
                    ref={avatarFileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={handleSelectAvatarFile}
                  />

                  {/* Left section — Profile Avatar */}
                  <div className="profile-unified-avatar-col">
                    <button
                      type="button"
                      className="profile-unified-avatar-wrapper"
                      onClick={() => !isUploadingAvatar && !isRemovingAvatar && avatarFileInputRef.current?.click()}
                      title={userProfile?.avatar_url ? "Click to change photo" : "Click to upload photo"}
                      aria-label={userProfile?.avatar_url ? "Change profile photo" : "Upload profile photo"}
                      disabled={isUploadingAvatar || isRemovingAvatar}
                    >
                      {userProfile?.avatar_url ? (
                        <img
                          src={userProfile.avatar_url}
                          alt={shownName}
                          className="profile-unified-avatar-img"
                        />
                      ) : (
                        <span className="profile-unified-avatar-initials">{initials}</span>
                      )}

                      {/* Terracotta Camera / Edit Overlay Badge */}
                      <span
                        className="profile-avatar-camera-btn"
                        aria-hidden="true"
                      >
                        {isUploadingAvatar ? (
                          <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        ) : (
                          <IconCamera size={14} stroke={2.2} />
                        )}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => avatarFileInputRef.current?.click()}
                      disabled={isUploadingAvatar || isRemovingAvatar}
                      className="profile-avatar-hint-btn"
                      title={userProfile?.avatar_url ? "Change profile photo" : "Upload profile photo"}
                    >
                      {isUploadingAvatar ? "Uploading..." : userProfile?.avatar_url ? "Change photo" : "Upload photo"}
                    </button>
                  </div>

                  {/* Middle section — User Identity */}
                  <div className="profile-unified-identity-col">
                    <div className="profile-unified-name-row">
                      <h3 className="profile-unified-name">{shownName}</h3>
                      <span className="profile-role-badge">{role}</span>
                    </div>

                    <p className="profile-unified-email">{email || (isAuthenticated ? authEmail : "Not signed in")}</p>
                    {isAuthenticated && createdAt && (
                      <p className="profile-unified-note" data-testid="account-created">
                        Account created{" "}
                        <time dateTime={createdAt.toISOString()}>
                          {createdAt.toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" })}
                        </time>
                      </p>
                    )}

                    {/* Compact inline status feedback for upload/remove */}
                    {avatarError && (
                      <div className="profile-compact-feedback error" role="alert">
                        <Icon name="info" size={13} className="shrink-0" />
                        <span className="truncate">{avatarError}</span>
                        <button
                          type="button"
                          onClick={() => setAvatarError(null)}
                          aria-label="Dismiss error"
                          className="ml-auto opacity-70 hover:opacity-100"
                        >
                          <Icon name="x" size={12} />
                        </button>
                      </div>
                    )}

                    {avatarSuccess && (
                      <div className="profile-compact-feedback success" role="status">
                        <Icon name="check" size={13} className="shrink-0" />
                        <span className="truncate">{avatarSuccess}</span>
                        <button
                          type="button"
                          onClick={() => setAvatarSuccess(null)}
                          aria-label="Dismiss message"
                          className="ml-auto opacity-70 hover:opacity-100"
                        >
                          <Icon name="x" size={12} />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Right section — Profile Actions */}
                  <div className="profile-unified-actions-col">
                    <button
                      type="button"
                      className="outline-button profile-unified-edit-btn"
                      onClick={() => setIsEditingProfile(true)}
                    >
                      <Icon name="edit" size={14} />
                      <span>Edit Profile</span>
                    </button>

                    {userProfile?.avatar_url && (
                      <button
                        type="button"
                        className="profile-unified-remove-btn"
                        disabled={isUploadingAvatar || isRemovingAvatar}
                        onClick={() => setShowRemoveConfirm(true)}
                        title="Remove custom profile photo"
                      >
                        <Icon name="trash" size={13} />
                        <span>Remove photo</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <form className="profile-unified-card editing" onSubmit={handleSaveProfile}>
                  {/* Avatar thumbnail in edit mode */}
                  <div className="profile-unified-avatar-col">
                    <div className="profile-unified-avatar-wrapper" style={{ width: 72, height: 72 }}>
                      {userProfile?.avatar_url ? (
                        <img
                          src={userProfile.avatar_url}
                          alt={shownName}
                          className="profile-unified-avatar-img"
                        />
                      ) : (
                        <span className="profile-unified-avatar-initials" style={{ fontSize: 22 }}>{initials}</span>
                      )}
                    </div>
                    <span className="profile-avatar-hint-text">
                      {userProfile?.avatar_url ? "Custom photo" : "Initials"}
                    </span>
                  </div>

                  <div className="profile-form-grid flex-1">
                    <div className="settings-field">
                      <label htmlFor="settings-name-input">Full Name</label>
                      <input
                        id="settings-name-input"
                        type="text"
                        className="settings-input"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Your name"
                        autoFocus
                        required
                      />
                    </div>

                    <div className="settings-field">
                      <label htmlFor="settings-email-input">Email Address</label>
                      <input
                        id="settings-email-input"
                        type="email"
                        className="settings-input"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        required={isAuthenticated}
                      />
                    </div>

                    <div className="settings-field full-width">
                      <label htmlFor="settings-role-input">Role</label>
                      <input
                        id="settings-role-input"
                        type="text"
                        className="settings-input"
                        value={role}
                        onChange={(e) => setRole(e.target.value)}
                        placeholder="e.g. Frontend developer"
                      />
                    </div>

                    <div className="profile-edit-actions">
                      <button
                        type="button"
                        className="outline-button"
                        onClick={handleCancelProfile}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="settings-primary-btn">
                        <Icon name="check" size={15} />
                        Save changes
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {/* Cloud Synchronization & Storage Status (Phase 02) */}
              <div className="profile-cloud-card">
                <div className="profile-cloud-icon">
                  <Icon name={isAuthenticated ? "lock" : "database"} size={20} />
                </div>
                <div className="profile-cloud-info">
                  <div className="flex items-center gap-2 mb-1">
                    <h4>{isAuthenticated ? "Your account" : "Saved on this device"}</h4>
                    <span className={`cloud-status-badge ${isAuthenticated && syncStatus === "synced" ? "synced" : "local"}`}>
                      {isAuthenticated ? SYNC_LABELS[syncStatus] : "Not signed in"}
                    </span>
                  </div>
                  <p>
                    {isAuthenticated
                      ? `Signed in as ${authEmail || email}. Your vault is private to you and available on every device where you sign in.`
                      : "Your links are kept in this browser only. Sign in or create an account to back them up and use them on your other devices."}
                  </p>
                  {isAuthenticated && enabledProviders.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 mt-3" data-testid="linked-providers-row">
                      {enabledProviders.map((provider) => {
                        const isLinked = linkedProviders.includes(provider);
                        const isBusy = linkingProvider === provider;
                        const label = PROVIDER_NAMES[provider];
                        return isLinked ? (
                          <span
                            key={provider}
                            className="cloud-status-badge synced"
                            data-testid={`provider-linked-${provider}`}
                          >
                            {label} linked
                          </span>
                        ) : (
                          <button
                            key={provider}
                            type="button"
                            className="outline-button"
                            disabled={linkingProvider !== null || !onLinkProvider}
                            onClick={() => void onLinkProvider?.(provider)}
                            data-testid={`link-provider-${provider}`}
                          >
                            {isBusy ? `Linking ${label}…` : `Link ${label}`}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div>
                  {isAuthenticated ? (
                    <button
                      type="button"
                      className="outline-button"
                      onClick={onSignOut}
                    >
                      <Icon name="log-out" size={14} />
                      Sign out
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="settings-primary-btn"
                        onClick={() => onOpenAuth?.("sign-in")}
                      >
                        <Icon name="log-in" size={15} />
                        Sign In
                      </button>
                      <button
                        type="button"
                        className="outline-button"
                        onClick={() => onOpenAuth?.("sign-up")}
                      >
                        Create Account
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Install the app: nothing to offer once it is running as one */}
              {!isStandalone && (
                <div className="setting-row install-setting-row">
                  <div>
                    <b>DevVault app</b>
                    <small>
                      {canInstall
                        ? "Install DevVault to open it from your home screen or desktop, in its own window."
                        : isIOS
                        ? "Add DevVault to your Home Screen to open it like any other app."
                        : "This browser can’t install DevVault. Bookmark it, or open it in Chrome, Edge or Safari."}
                    </small>
                  </div>
                  <div>
                    {canInstall ? (
                      <button type="button" className="settings-primary-btn" onClick={promptInstall}>
                        <Icon name="download" size={14} />
                        <span>Install DevVault</span>
                      </button>
                    ) : isIOS ? (
                      <button type="button" className="outline-button" onClick={openIOSGuide}>
                        <Icon name="share" size={14} />
                        <span>How to Install</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="outline-button"
                        onClick={() => onToast?.("Press Ctrl+D, or ⌘D on a Mac, to bookmark DevVault", "info")}
                      >
                        <Icon name="bookmark" size={14} />
                        <span>Bookmark</span>
                      </button>
                    )}
                  </div>
                </div>

              )}

              {/* Local Vault Migration Option if available */}
              {migrationAvailable && (
                <div className="vault-migration-banner mt-4">
                  <div className="vault-migration-icon">
                    <Icon name="upload" size={18} />
                  </div>
                  <div className="vault-migration-body">
                    <b>Add your links to your account</b>
                    <p>Some links are saved only on this device. Add them to your account to use them everywhere.</p>
                    {isMigrating && (
                      <div className="vault-migration-bar">
                        <div
                          style={{
                            width: `${(migrationProgress.current / Math.max(migrationProgress.total, 1)) * 100}%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                  <div className="vault-migration-actions">
                    <button
                      type="button"
                      className="settings-primary-btn"
                      disabled={isMigrating}
                      onClick={onMigrateLocal}
                    >
                      {isMigrating
                        ? `Adding ${migrationProgress.current} of ${migrationProgress.total}…`
                        : "Add links"}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* TAB 2: APPEARANCE */}
          {activeTab === "appearance" && (
            <section className="settings-section">
              <div className="settings-section-head">
                <span className="date-label">APPEARANCE</span>
                <h2>Theme and text</h2>
                <p>Choose the theme, heading font and spacing you prefer.</p>
              </div>

              {/* Theme Toggle */}
              <div className="setting-row">
                <div>
                  <b>Dark theme</b>
                  <small>Use a dark background across DevVault.</small>
                </div>
                <button
                  className={`toggle ${theme === "dark" ? "on" : ""}`}
                  onClick={(e) => onTheme(e)}
                  role="switch"
                  aria-checked={theme === "dark"}
                  aria-label="Toggle dark theme"
                  type="button"
                >
                  <i />
                </button>
              </div>

              {/* Typography Preference */}
              <div className="setting-block">
                <div className="setting-block-header">
                  <b>Heading font</b>
                  <small>Choose the font used for page titles.</small>
                </div>
                <div className="font-pref-cards" role="radiogroup" aria-label="Heading font">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={fontPref === "newsreader"}
                    className={`font-pref-card ${fontPref === "newsreader" ? "active" : ""}`}
                    onClick={() => handleSelectFont("newsreader")}
                  >
                    <div className="font-preview font-newsreader">Newsreader</div>
                    <b>Editorial Serif</b>
                    <small>A classic book style.</small>
                    {fontPref === "newsreader" && (
                      <span className="font-check" aria-hidden="true">
                        <Icon name="check" size={14} />
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={fontPref === "instrument"}
                    className={`font-pref-card ${fontPref === "instrument" ? "active" : ""}`}
                    onClick={() => handleSelectFont("instrument")}
                  >
                    <div className="font-preview font-instrument">Instrument</div>
                    <b>Modern Sans</b>
                    <small>Clean and simple.</small>
                    {fontPref === "instrument" && (
                      <span className="font-check" aria-hidden="true">
                        <Icon name="check" size={14} />
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={fontPref === "plex"}
                    className={`font-pref-card ${fontPref === "plex" ? "active" : ""}`}
                    onClick={() => handleSelectFont("plex")}
                  >
                    <div className="font-preview font-plex">IBM Plex</div>
                    <b>Technical Mono</b>
                    <small>Looks like code.</small>
                    {fontPref === "plex" && (
                      <span className="font-check" aria-hidden="true">
                        <Icon name="check" size={14} />
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {/* Interface Density */}
              <div className="setting-row">
                <div>
                  <b>Display density</b>
                  <small>Comfortable leaves more space. Compact fits more on the screen.</small>
                </div>
                <div className="density-toggle" role="group" aria-label="Display density">
                  <button
                    type="button"
                    className={density === "comfortable" ? "active" : ""}
                    onClick={() => handleSelectDensity("comfortable")}
                  >
                    Comfortable
                  </button>
                  <button
                    type="button"
                    className={density === "compact" ? "active" : ""}
                    onClick={() => handleSelectDensity("compact")}
                  >
                    Compact
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* TAB 3: CAPTURE */}
          {activeTab === "capture" && (
            <section className="settings-section">
              <div className="settings-section-head">
                <span className="date-label">CAPTURE</span>
                <h2>Saving links</h2>
                <p>Choose what happens when you save a link.</p>
              </div>

              {/* Automatic Metadata */}
              <div className="setting-row">
                <div>
                  <b>Fill in link details automatically</b>
                  <small>Get the title, description and picture from the link.</small>
                </div>
                <button
                  className={`toggle ${autoMetadata ? "on" : ""}`}
                  onClick={() => {
                    const next = !autoMetadata;
                    setAutoMetadata(next);
                    try {
                      localStorage.setItem("devvault-auto-metadata", String(next));
                    } catch {}
                    onToast?.(next ? "Automatic link details turned on" : "Automatic link details turned off");
                  }}
                  role="switch"
                  aria-checked={autoMetadata}
                  aria-label="Fill in link details automatically"
                  type="button"
                >
                  <i />
                </button>
              </div>

              {/* Default Exploration Status Dropdown */}
              <div className="setting-row">
                <div>
                  <b>Default status</b>
                  <small>The status a new link starts with.</small>
                </div>
                <div className="settings-dropdown-wrap">
                  <button
                    type="button"
                    className="select-button"
                    onClick={() => {
                      setIsStatusOpen((p) => !p);
                      setIsCategoryOpen(false);
                    }}
                    aria-haspopup="listbox"
                    aria-expanded={isStatusOpen}
                  >
                    <span>{defaultStatus}</span>
                    <Icon name="chevron" size={13} className={isStatusOpen ? "rotate-chevron" : ""} />
                  </button>

                  {isStatusOpen && (
                    <ul className="settings-dropdown-menu" role="listbox">
                      {CANONICAL_STATUSES.map((st) => (
                        <li
                          key={st}
                          role="option"
                          aria-selected={defaultStatus === st}
                          className={defaultStatus === st ? "selected" : ""}
                          onClick={() => {
                            setDefaultStatus(st);
                            setIsStatusOpen(false);
                            try {
                              localStorage.setItem("devvault-default-status", st);
                            } catch {}
                            onToast?.(`Default status set to "${st}"`);
                          }}
                        >
                          <span>{st}</span>
                          {defaultStatus === st && <Icon name="check" size={13} />}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Default Category Shelf Dropdown */}
              <div className="setting-row">
                <div>
                  <b>Default category</b>
                  <small>The category a new link starts with.</small>
                </div>
                <div className="settings-dropdown-wrap">
                  <button
                    type="button"
                    className="select-button"
                    onClick={() => {
                      setIsCategoryOpen((p) => !p);
                      setIsStatusOpen(false);
                    }}
                    aria-haspopup="listbox"
                    aria-expanded={isCategoryOpen}
                  >
                    <span>{defaultCategory}</span>
                    <Icon name="chevron" size={13} className={isCategoryOpen ? "rotate-chevron" : ""} />
                  </button>

                  {isCategoryOpen && (
                    <ul className="settings-dropdown-menu" role="listbox">
                      {CANONICAL_CATEGORIES.map((cat) => (
                        <li
                          key={cat}
                          role="option"
                          aria-selected={defaultCategory === cat}
                          className={defaultCategory === cat ? "selected" : ""}
                          onClick={() => {
                            setDefaultCategory(cat);
                            setIsCategoryOpen(false);
                            try {
                              localStorage.setItem("devvault-default-category", cat);
                            } catch {}
                            onToast?.(`Default category set to "${cat}"`);
                          }}
                        >
                          <span>{cat}</span>
                          {defaultCategory === cat && <Icon name="check" size={13} />}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Smart Auto-Tagging */}
              <div className="setting-row">
                <div>
                  <b>Tag suggestions</b>
                  <small>Suggest tags based on the link.</small>
                </div>
                <button
                  className={`toggle ${autoTagging ? "on" : ""}`}
                  onClick={() => {
                    const next = !autoTagging;
                    setAutoTagging(next);
                    try {
                      localStorage.setItem("devvault-auto-tagging", String(next));
                    } catch {}
                    onToast?.(next ? "Tag suggestions turned on" : "Tag suggestions turned off");
                  }}
                  role="switch"
                  aria-checked={autoTagging}
                  aria-label="Tag suggestions"
                  type="button"
                >
                  <i />
                </button>
              </div>

              {/* Duplicate Link Warning */}
              <div className="setting-row">
                <div>
                  <b>Duplicate warnings</b>
                  <small>Tell me when a link is already in my vault.</small>
                </div>
                <button
                  className={`toggle ${duplicateWarning ? "on" : ""}`}
                  onClick={() => {
                    const next = !duplicateWarning;
                    setDuplicateWarning(next);
                    try {
                      localStorage.setItem("devvault-duplicate-warning", String(next));
                    } catch {}
                    onToast?.(next ? "Duplicate warnings turned on" : "Duplicate warnings turned off");
                  }}
                  role="switch"
                  aria-checked={duplicateWarning}
                  aria-label="Toggle duplicate warnings"
                  type="button"
                >
                  <i />
                </button>
              </div>
            </section>
          )}

          {/* TAB 4: NOTIFICATIONS */}
          {activeTab === "notifications" && (
            <section className="settings-section">
              <div className="settings-section-head">
                <span className="date-label">NOTIFICATIONS</span>
                <h2>Rediscovery & gentle reminders</h2>
                <p>Never let saved gems gather digital dust. Schedule thoughtful resurfacing.</p>
              </div>

              {/* Weekly Rediscovery Toggle */}
              <div className="setting-row">
                <div>
                  <b>Weekly rediscovery digest</b>
                  <small>A curated batch of 3 saved ideas resurfaced for Sunday reading.</small>
                </div>
                <button
                  className={`toggle ${weeklyDigest ? "on" : ""}`}
                  onClick={() => {
                    const next = !weeklyDigest;
                    setWeeklyDigest(next);
                    try {
                      localStorage.setItem("devvault-weekly-digest", String(next));
                    } catch {}
                    onToast?.(next ? "Weekly digest active" : "Weekly digest paused");
                  }}
                  role="switch"
                  aria-checked={weeklyDigest}
                  aria-label="Toggle weekly rediscovery digest"
                  type="button"
                >
                  <i />
                </button>
              </div>

              {/* Digest Schedule */}
              <div className="setting-row">
                <div>
                  <b>Digest schedule & delivery time</b>
                  <small>Preferred window to receive your unread exploration queue.</small>
                </div>
                <div className="settings-dropdown-wrap">
                  <button
                    type="button"
                    className="select-button"
                    onClick={() => setIsDigestScheduleOpen((p) => !p)}
                    aria-haspopup="listbox"
                    aria-expanded={isDigestScheduleOpen}
                  >
                    <span>{digestSchedule}</span>
                    <Icon name="chevron" size={13} className={isDigestScheduleOpen ? "rotate-chevron" : ""} />
                  </button>

                  {isDigestScheduleOpen && (
                    <ul className="settings-dropdown-menu" role="listbox">
                      {[
                        "Sunday morning (9:00 AM)",
                        "Monday morning (8:00 AM)",
                        "Friday evening (6:00 PM)",
                      ].map((sch) => (
                        <li
                          key={sch}
                          role="option"
                          aria-selected={digestSchedule === sch}
                          className={digestSchedule === sch ? "selected" : ""}
                          onClick={() => {
                            setDigestSchedule(sch);
                            setIsDigestScheduleOpen(false);
                            try {
                              localStorage.setItem("devvault-digest-schedule", sch);
                            } catch {}
                            onToast?.(`Digest schedule updated to ${sch}`);
                          }}
                        >
                          <span>{sch}</span>
                          {digestSchedule === sch && <Icon name="check" size={13} />}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Desktop Browser Notifications */}
              <div className="setting-row">
                <div>
                  <b>Desktop system notifications</b>
                  <small>Receive native browser prompts when scheduled digests trigger.</small>
                </div>
                <div className="permission-control">
                  <span className={`permission-pill ${notificationPermission}`}>
                    {notificationPermission === "granted" ? "Allowed" : notificationPermission === "denied" ? "Blocked" : "Disabled"}
                  </span>
                  <button
                    type="button"
                    className="outline-button"
                    onClick={handleRequestNotifications}
                  >
                    {notificationPermission === "granted" ? "Test Alert" : "Enable notifications"}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* TAB 5: DATA & STORAGE */}
          {activeTab === "data" && (
            <section className="settings-section">
              <div className="settings-section-head">
                <span className="date-label">DATA & PRIVACY</span>
                <h2>Your data</h2>
                <p>Download, restore or delete what’s in your vault.</p>
              </div>

              {/* Vault Storage Stats */}
              <div className="vault-stats-grid">
                <div className="vault-stat-card">
                  <span className="stat-number">{resourcesCount}</span>
                  <span className="stat-label">Saved links</span>
                </div>
                <div className="vault-stat-card">
                  <span className="stat-number">{collectionsCount}</span>
                  <span className="stat-label">Collections</span>
                </div>
                <div className="vault-stat-card">
                  <span className="stat-number">{exploredCount}</span>
                  <span className="stat-label">Explored</span>
                </div>
                <div className="vault-stat-card">
                  <span className="stat-number">~{vaultSizeKb} KB</span>
                  <span className="stat-label">Vault size</span>
                </div>
              </div>

              {/* Export Vault */}
              <div className="setting-row">
                <div>
                  <b>Download a backup</b>
                  <small>Save a copy of your links, notes, collections and tags as one file.</small>
                </div>
                <button
                  type="button"
                  className="outline-button"
                  onClick={() => {
                    onExportData?.();
                    onToast?.("Backup downloaded");
                  }}
                >
                  <Icon name="download" size={14} />
                  Download
                </button>
              </div>

              {/* Import / Restore Vault */}
              <div className="setting-row">
                <div>
                  <b>Restore a backup</b>
                  <small>Add the links from a DevVault backup file. Links you already have are skipped.</small>
                </div>
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json"
                    onChange={handleFileChange}
                    style={{ display: "none" }}
                    id="vault-file-import-input"
                  />
                  <button
                    type="button"
                    className="outline-button"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Icon name="upload" size={14} />
                    Choose file
                  </button>
                </div>
              </div>

              {/* Danger Zone: Clear Vault */}
              <div className="danger-row">
                <div>
                  <b>Delete all vault data</b>
                  <small>Permanently delete every link, collection, saved view and activity.</small>
                  {clearVaultError && (
                    <div
                      role="alert"
                      style={{
                        marginTop: 8,
                        fontSize: 12,
                        color: "var(--danger, #e11d48)",
                        fontWeight: 500,
                      }}
                    >
                      {clearVaultError}
                    </div>
                  )}
                </div>
                {confirmingDelete ? (
                  <div className="confirm-actions">
                    <button
                      type="button"
                      className="outline-button"
                      disabled={isClearingVault}
                      onClick={() => setConfirmingDelete(false)}
                    >
                      Keep vault
                    </button>
                    <button
                      type="button"
                      className="btn-danger-confirm"
                      disabled={isClearingVault}
                      onClick={async () => {
                        setIsClearingVault(true);
                        setClearVaultError(null);
                        try {
                          await onClearData?.();
                          setConfirmingDelete(false);
                          onToast?.("Your vault is empty now");
                        } catch (err) {
                          setClearVaultError(plainError(err, "delete your whole vault"));
                        } finally {
                          setIsClearingVault(false);
                        }
                      }}
                    >
                      <Icon name="trash" size={14} />
                      {isClearingVault ? "Deleting..." : "Confirm delete"}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn-danger-outline"
                    onClick={() => {
                      setClearVaultError(null);
                      setConfirmingDelete(true);
                    }}
                  >
                    Delete vault
                  </button>
                )}
              </div>
            </section>
          )}

          {/* TAB 6: KEYBOARD SHORTCUTS */}
          {activeTab === "shortcuts" && (
            <section className="settings-section">
              <div className="settings-section-head">
                <span className="date-label">PRODUCTIVITY</span>
                <h2>Keyboard shortcuts</h2>
                <p>Get around DevVault without the mouse.</p>
              </div>

              <div className="shortcuts-table">
                <div className="shortcut-row">
                  <div className="shortcut-key-wrap">
                    <kbd className="keycap">C</kbd>
                  </div>
                  <div className="shortcut-desc">
                    <b>Quick Capture</b>
                    <small>Open the capture dialog from anywhere in DevVault</small>
                  </div>
                </div>

                <div className="shortcut-row">
                  <div className="shortcut-key-wrap">
                    <kbd className="keycap">⌘</kbd>
                    <span className="key-plus">+</span>
                    <kbd className="keycap">K</kbd>
                  </div>
                  <div className="shortcut-desc">
                    <b>Global Search</b>
                    <small>Focus the library search input across all resources</small>
                  </div>
                </div>

                <div className="shortcut-row">
                  <div className="shortcut-key-wrap">
                    <kbd className="keycap">Esc</kbd>
                  </div>
                  <div className="shortcut-desc">
                    <b>Dismiss / Close</b>
                    <small>Close any open modal, dropdown menu, or detail drawer</small>
                  </div>
                </div>

                <div className="shortcut-row">
                  <div className="shortcut-key-wrap">
                    <kbd className="keycap">⌘</kbd>
                    <span className="key-plus">+</span>
                    <kbd className="keycap">↵</kbd>
                  </div>
                  <div className="shortcut-desc">
                    <b>Save</b>
                    <small>Save the link in the Quick Capture dialog</small>
                  </div>
                </div>

                <div className="shortcut-row">
                  <div className="shortcut-key-wrap">
                    <kbd className="keycap">1</kbd>
                    <span className="key-dash">–</span>
                    <kbd className="keycap">6</kbd>
                  </div>
                  <div className="shortcut-desc">
                    <b>Switch Views</b>
                    <small>Jump directly between Home, Library, Explore, Collections, Activity, and Settings</small>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Avatar Crop & Preview Modal */}
      <AvatarCropModal
        isOpen={isCropModalOpen}
        image={selectedImage}
        file={selectedFile}
        isSaving={isUploadingAvatar}
        error={avatarError}
        onClose={() => {
          setIsCropModalOpen(false);
          setSelectedImage(null);
          setSelectedFile(null);
          if (avatarFileInputRef.current) avatarFileInputRef.current.value = "";
        }}
        onSave={handleSaveCroppedAvatar}
      />

      {/* Profile Photo Removal Confirmation Toast (Modern UI/UX Toast for Phone and Desktop) */}
      {showRemoveConfirm && (
        <div className="vault-sync-toast vault-danger-toast" role="dialog" aria-modal="true" aria-labelledby="remove-photo-title">
          <div className="vault-sync-toast-content">
            <div className="vault-sync-toast-icon danger">
              <Icon name="trash" size={17} />
            </div>
            <div className="vault-sync-toast-body">
              <div className="vault-sync-toast-header">
                <span id="remove-photo-title" className="vault-sync-toast-title">Remove profile photo?</span>
                <button
                  type="button"
                  className="vault-sync-toast-close"
                  onClick={() => setShowRemoveConfirm(false)}
                  aria-label="Dismiss toast"
                  title="Cancel"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
              <p className="vault-sync-toast-text">
                Your initials will be shown instead.
              </p>
              <div className="vault-sync-toast-actions">
                <button
                  type="button"
                  className="vault-danger-btn-primary"
                  disabled={isRemovingAvatar}
                  onClick={handleRemoveAvatar}
                >
                  {isRemovingAvatar ? "Removing..." : "Remove photo"}
                </button>
                <button
                  type="button"
                  className="vault-sync-btn-secondary"
                  disabled={isRemovingAvatar}
                  onClick={() => setShowRemoveConfirm(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
