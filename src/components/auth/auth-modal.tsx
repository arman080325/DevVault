"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CircleAlert,
  Code2,
  Eye,
  EyeOff,
  FileText,
  Link2,
  LoaderCircle,
  MailCheck,
  Moon,
  Sun,
  X,
} from "lucide-react";
import { Brand } from "@/components/layout/brand";
import { type FirstLinkSaveResult, firstNameOf, linkKind, needsWelcome, parseLink } from "@/lib/auth/first-visit";
import { clearRecoveryErrorSnapshot } from "@/lib/auth/recovery-url";
import {
  clearProviderJourney,
  lastSignInMethod,
  rememberSignInMethod,
  type AuthProvider,
  type SignInMethod,
} from "@/lib/auth/sign-in-method";
import { authService } from "@/services/auth-service";
import { GitHubMark, GoogleMark, YouTubeMark } from "./provider-marks";
import { VaultScene } from "./vault-scene";
import styles from "./auth-modal.module.css";

export type AuthModalMode = "sign-in" | "sign-up" | "reset" | "update-password";

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  initialMode?: AuthModalMode;
  /** A message to open with, such as a cancelled GitHub sign-in. */
  notice?: string | null;
  /** Opens on the welcome steps, for someone who has just come back from GitHub, Google or their inbox. */
  welcome?: { id: string; name: string } | null;
  /** Currently authenticated user id in the parent shell, used to prevent cross-account welcome writes. */
  currentUserId?: string | null;
  /** Called when the user dismisses or finishes welcome so a failed remote save won't immediately reopen it. */
  onDismissWelcome?: (userId: string | null) => void;
  theme: "light" | "dark";
  onThemeChange: (theme: "light" | "dark") => void;
  /** Saves the first link. Rejects or returns a non-durable status if it could not be saved. */
  onFirstLink: (url: URL) => Promise<FirstLinkSaveResult | void>;
}

type FieldName = "fullName" | "email" | "password" | "confirmPassword" | "link";
type FieldErrors = Partial<Record<FieldName, string>>;

/** One door each. "sign-in", "reset" and "email" share the first door. */
type Step = "sign-in" | "reset" | "update-password" | "email" | "name" | "password" | "look" | "first-link";

const SIGN_UP: Step[] = ["email", "name", "password"];
const WELCOME: Step[] = ["look", "first-link"];
const NEEDS: Record<Step, FieldName[]> = {
  "sign-in": ["email", "password"],
  reset: ["email"],
  "update-password": ["password", "confirmPassword"],
  email: ["email"],
  name: ["fullName"],
  password: ["password", "confirmPassword"],
  look: [],
  "first-link": ["link"],
};
const FIRST_STEP: Record<AuthModalMode, Step> = {
  "sign-in": "sign-in",
  "sign-up": "email",
  reset: "reset",
  "update-password": "update-password",
};

const MIN_PASSWORD = 6;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SUBMIT: Record<Step, [label: string, working: string]> = {
  "sign-in": ["Sign In", "Checking your details"],
  reset: ["Send Reset Link", "Sending the link"],
  "update-password": ["Save New Password", "Saving your password"],
  email: ["Continue", ""],
  name: ["Continue", ""],
  password: ["Create My Vault", "Creating your vault"],
  look: ["Continue", ""],
  "first-link": ["Save and open my vault", "Saving your link"],
};

const PROVIDERS: { id: AuthProvider; name: string; mark: React.ReactNode }[] = [
  { id: "github", name: "GitHub", mark: <GitHubMark /> },
  { id: "google", name: "Google", mark: <GoogleMark /> },
];

const TYPEFACES = [
  { id: "newsreader", name: "Editorial", font: "var(--font-serif)" },
  { id: "instrument", name: "Modern", font: "var(--font-sans)" },
  { id: "plex", name: "Technical", font: "var(--font-mono)" },
] as const;

/** What floats in the chambers: the kinds of link people keep. */
const FINDS = [
  { icon: <GitHubMark size={18} />, name: "vercel/next.js" },
  { icon: <YouTubeMark size={18} />, name: "React hooks explained" },
  { icon: <BookOpen size={18} />, name: "How indexes work" },
  { icon: <Code2 size={18} />, name: "useDebounce.ts" },
  { icon: <GitHubMark size={18} />, name: "supabase/supabase" },
  { icon: <FileText size={18} />, name: "A short guide to type" },
  { icon: <YouTubeMark size={18} />, name: "CSS grid in 20 minutes" },
  { icon: <BookOpen size={18} />, name: "Writing good commits" },
];
const PLACES = [
  { side: -1, rise: -0.46, depth: 0.5 },
  { side: 1, rise: -0.2, depth: 0.75 },
  { side: -1, rise: 0.34, depth: 0.85 },
  { side: 1, rise: 0.52, depth: 0.45 },
];
const CHAMBERS = [0, 1, 2, 3, 4];

function friendlyError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const text = raw.toLowerCase();
  if (text.includes("invalid login credentials"))
    return "That email and password don’t match. Check both and try again.";
  if (text.includes("user already registered"))
    return "An account with this email already exists. Try signing in.";
  if (text.includes("email not confirmed"))
    return "Confirm your email first. Look for the link we sent to your inbox.";
  if (text.includes("rate limit")) return "Too many attempts. Wait a few minutes, then try again.";
  if (text.includes("failed to fetch") || text.includes("network"))
    return "DevVault can’t be reached. Check your connection and try again.";
  if (text.includes("different from the old password") || text.includes("same as"))
    return "Choose a password that is different from your old one.";
  if (text.includes("session") || text.includes("expired") || text.includes("missing"))
    return "This reset link has expired. Request a new one.";
  if (text.includes("only request this after")) return "Please wait a minute, then try again.";
  if (text.includes("email") && text.includes("invalid")) return "That email address can’t be used. Check it and try again.";
  if (text.includes("password")) return "Choose a longer password that’s harder to guess.";
  console.warn("[DevVault] Sign-in problem:", error);
  return "Something went wrong on our side. Please try again in a minute.";
}

const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

export function AuthModal(props: AuthModalProps) {
  if (!props.isOpen) return null;
  // Outside the app shell, so the sidebar, bottom bar and toasts can never sit on top of it.
  return createPortal(<AuthScreen {...props} />, document.body);
}

function AuthScreen({
  onClose,
  onSuccess,
  initialMode = "sign-in",
  notice,
  welcome,
  currentUserId,
  onDismissWelcome,
  theme,
  onThemeChange,
  onFirstLink,
}: AuthModalProps) {
  const [step, setStep] = React.useState<Step>(welcome ? "look" : FIRST_STEP[initialMode]);
  const welcomeUserIdRef = React.useRef<string | null>(welcome?.id ?? null);
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [fullName, setFullName] = React.useState(welcome?.name ?? "");
  const [link, setLink] = React.useState("");
  const [typeface, setTypeface] = React.useState("newsreader");
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const [errorMsg, setErrorMsg] = React.useState<string | null>(notice ?? null);
  const [loading, setLoading] = React.useState(false);
  const [moving, setMoving] = React.useState(true);
  const [leaving, setLeaving] = React.useState<AuthProvider | null>(null);
  const [sent, setSent] = React.useState<{ title: string; text: string } | null>(null);
  const [opened, setOpened] = React.useState(false);
  const [providers, setProviders] = React.useState<AuthProvider[]>(["github", "google"]);
  const [lastMethod] = React.useState<SignInMethod | null>(lastSignInMethod);

  const root = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  const form = React.useRef<HTMLFormElement>(null);
  const scene = React.useRef<VaultScene | null>(null);
  const closingRef = React.useRef(false);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);

  const busy = loading || leaving !== null || opened;
  const isConfigured = authService.isConfigured();
  const inWelcome = WELCOME.includes(step);
  const mode: AuthModalMode =
    step === "reset" || step === "update-password" || step === "sign-in" ? step : "sign-up";
  const parsedLink = parseLink(link);
  const firstName = firstNameOf(fullName);

  const focusFirst = React.useCallback(() => {
    window.requestAnimationFrame(() => {
      const input = form.current?.querySelector<HTMLInputElement>("input:not([tabindex='-1'])");
      const onTouch = window.matchMedia("(pointer: coarse)").matches;
      // On touch screens, only keep a keyboard that is already up
      if (input && (!onTouch || document.activeElement === document.body))
        input.focus({ preventScroll: true });
      else root.current?.focus({ preventScroll: true });
    });
  }, []);

  /* The scene ----------------------------------------------------------- */

  React.useEffect(() => {
    if (!root.current || !canvas.current || !panel.current) return;
    const vault = new VaultScene(
      { root: root.current, canvas: canvas.current, panel: panel.current },
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
    scene.current = vault;
    let current = true;
    void vault.enter().then(() => {
      if (!current) return;
      setMoving(false);
      if (!window.matchMedia("(pointer: coarse)").matches) focusFirst();
    });
    root.current.focus({ preventScroll: true });
    return () => {
      current = false;
      vault.destroy();
      scene.current = null;
    };
  }, [focusFirst]);

  React.useEffect(() => scene.current?.setDark(theme === "dark"), [theme]);

  React.useEffect(() => {
    try {
      setTypeface(localStorage.getItem("devvault-font-preference") ?? "newsreader");
    } catch {
      // Keeps the default
    }
  }, []);

  const ready: Record<FieldName, boolean> = {
    fullName: fullName.trim().length > 0,
    email: EMAIL_SHAPE.test(email.trim()),
    password: password.length >= MIN_PASSWORD,
    confirmPassword: confirmPassword.length >= MIN_PASSWORD && confirmPassword === password,
    link: parsedLink !== null,
  };
  const needed = NEEDS[step];
  const share = needed.length ? needed.filter((name) => ready[name]).length / needed.length : 0;
  const journey = inWelcome ? WELCOME : SIGN_UP.includes(step) ? SIGN_UP : [step];
  const position = journey.indexOf(step);
  const progress = opened || sent ? 1 : (position + share) / journey.length;

  React.useEffect(() => scene.current?.setProgress(progress), [progress]);
  React.useEffect(() => scene.current?.setBusy(loading || leaving !== null), [loading, leaving]);

  /* Moving between doors -------------------------------------------------- */

  const clearMessages = () => {
    setErrorMsg(null);
    setFieldErrors({});
    setSent(null);
  };

  const goTo = async (next: Step, direction: "forward" | "back" | "stay") => {
    const vault = scene.current;
    if (!vault) return;
    setMoving(true);
    const change = () => {
      clearMessages();
      setStep(next);
      root.current?.scrollTo({ top: 0 });
      focusFirst();
    };
    try {
      if (direction === "stay") await vault.swap(change);
      else await vault[direction](change);
    } finally {
      setMoving(false);
    }
  };

  const leave = React.useCallback(
    async (quick: boolean) => {
      setMoving(true);
      await scene.current?.leave(quick);
      onClose();
    },
    [onClose],
  );

  const close = React.useCallback(() => {
    if (busy || closingRef.current) return;
    closingRef.current = true;
    if (inWelcome) {
      const expectedUserId = welcomeUserIdRef.current ?? currentUserId ?? null;
      onDismissWelcome?.(expectedUserId);
      void (async () => {
        try {
          await authService.markWelcomeCompleted(expectedUserId ?? undefined);
        } catch {
          // Do not mark local cache if account-level persistence failed
        }
        await leave(true);
      })();
      return;
    }
    void leave(true);
  }, [busy, currentUserId, inWelcome, leave, onDismissWelcome]);

  React.useEffect(() => {
    if (
      inWelcome &&
      welcomeUserIdRef.current &&
      currentUserId !== undefined &&
      currentUserId !== welcomeUserIdRef.current
    ) {
      welcomeUserIdRef.current = null;
      void leave(true);
    }
  }, [currentUserId, inWelcome, leave]);

  // A recovery link can change the mode while this is already open
  const firstRender = React.useRef(true);
  React.useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    clearMessages();
    setStep(FIRST_STEP[initialMode]);
  }, [initialMode]);

  React.useEffect(() => {
    if (notice) setErrorMsg(notice);
    if (initialMode === "reset") clearRecoveryErrorSnapshot();
  }, [initialMode, notice]);

  React.useEffect(() => {
    let current = true;
    void authService.getEnabledProviders().then((enabled) => {
      if (current && enabled) setProviders(enabled);
    });
    return () => {
      current = false;
    };
  }, []);

  // Pressing Back from GitHub or Google can restore this page exactly as it was left
  React.useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setLeaving(null);
        clearProviderJourney();
      }
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  // Capture the trigger element before the enter effect moves focus into the dialog
  React.useLayoutEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== root.current) {
      previousFocusRef.current = active;
    }
  }, []);

  // Keep focus and scrolling inside, then put both back
  React.useEffect(() => {
    const screen = root.current;
    const others = Array.from(document.body.children).filter(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element !== screen && !element.inert,
    );
    others.forEach((element) => (element.inert = true));
    const { overflow } = document.documentElement.style;
    document.documentElement.style.overflow = "hidden";
    return () => {
      others.forEach((element) => (element.inert = false));
      document.documentElement.style.overflow = overflow;
      const previous = previousFocusRef.current;
      if (previous && previous !== screen && previous.isConnected) {
        previous.focus?.({ preventScroll: true });
      }
    };
  }, []);

  React.useEffect(() => {
    const getFocusables = () => {
      const container = root.current;
      if (!container) return [];
      const candidates = container.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      return Array.from(candidates).filter((el) => {
        if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") return false;
        if (el.closest("[inert], [aria-hidden='true']")) return false;
        if (el.getClientRects().length === 0) return false;
        return window.getComputedStyle(el).visibility !== "hidden";
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }

      if (event.key === "Tab") {
        const container = root.current;
        if (!container) return;
        const focusables = getFocusables();
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (!active || !container.contains(active) || active === first || active === container) {
            event.preventDefault();
            last.focus({ preventScroll: true });
          }
        } else if (!active || !container.contains(active) || active === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [close]);

  /* Sending ---------------------------------------------------------------- */

  const refuse = (message: string | null) => {
    setErrorMsg(message);
    scene.current?.refuse();
  };

  const finish = async (toast: boolean) => {
    setOpened(true);
    await pause(420); // Long enough to read that it worked
    if (toast) onSuccess?.();
    await leave(false);
  };

  const beginWelcome = async (user: { id: string; user_metadata?: Record<string, unknown> }) => {
    welcomeUserIdRef.current = user.id;
    const name = user.user_metadata?.full_name ?? user.user_metadata?.name;
    if (!fullName && typeof name === "string") setFullName(name);
    setLoading(false);
    await goTo("look", "forward");
  };

  const validate = (): boolean => {
    const errors: FieldErrors = {};
    if (needed.includes("fullName") && !ready.fullName) errors.fullName = "Enter your name.";
    if (needed.includes("email") && !ready.email) {
      errors.email = email.trim()
        ? "Enter a full email address, like name@example.com."
        : "Enter your email address.";
    }
    if (needed.includes("password") && !ready.password) {
      errors.password = password ? `Use at least ${MIN_PASSWORD} characters.` : "Enter your password.";
    }
    if (needed.includes("confirmPassword") && ready.password && confirmPassword !== password) {
      errors.confirmPassword = "Passwords do not match.";
    }
    if (needed.includes("link") && !ready.link) {
      errors.link = link.trim()
        ? "That doesn’t look like a link. Try github.com/vercel/next.js."
        : "Paste a link first, or open your vault without one.";
    }
    setFieldErrors(errors);
    const firstWrong = needed.find((name) => errors[name]);
    if (firstWrong) form.current?.querySelector<HTMLInputElement>(`[name="${firstWrong}"]`)?.focus();
    return !firstWrong;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || moving) return;
    setErrorMsg(null);
    if (!validate()) return refuse(null);

    if (step === "email") return goTo("name", "forward");
    if (step === "name") return goTo("password", "forward");
    if (step === "look") return goTo("first-link", "forward");

    if (!isConfigured) {
      return refuse(
        "Signing in isn’t available on this copy of DevVault.",
      );
    }

    setLoading(true);
    try {
      if (step === "sign-in") {
        const { user } = await authService.signIn(email.trim(), password);
        rememberSignInMethod("email");
        await (needsWelcome(user) ? beginWelcome(user) : finish(true));
      } else if (step === "password") {
        const data = await authService.signUp(email.trim(), password, fullName.trim());
        if (data.user && data.session && data.user.identities?.length !== 0) {
          rememberSignInMethod("email");
          await beginWelcome(data.user);
        } else {
          setSent({
            title: "Check your inbox",
            text: `If ${email.trim()} is new to DevVault, a confirmation link is on its way. Open it to step inside.`,
          });
        }
      } else if (step === "reset") {
        await authService.resetPassword(email.trim());
        setSent({
          title: "Check your inbox",
          text: "If an account exists for this email address, a reset link is on its way. Look in your spam folder too.",
        });
      } else if (step === "update-password") {
        await authService.updatePassword(password);
        await finish(true);
      } else if (parsedLink) {
        const expectedUserId = welcomeUserIdRef.current ?? currentUserId ?? null;
        if (
          expectedUserId &&
          currentUserId !== undefined &&
          currentUserId !== expectedUserId
        ) {
          refuse("Your signed-in account changed. Please sign in again to continue.");
          return;
        }
        const saveResult = await onFirstLink(parsedLink);
        const saveStatus = saveResult?.status ?? "cloud_saved";
        if (saveStatus === "memory_only" || saveStatus === "aborted" || saveStatus === "failed") {
          refuse(
            saveResult?.message ??
              "Your link couldn’t be saved. Try again, or open your vault and add it there.",
          );
          return;
        }
        onDismissWelcome?.(expectedUserId);
        try {
          await authService.markWelcomeCompleted(expectedUserId ?? undefined);
        } catch {
          // Link capture succeeded; do not mark local cache if metadata update failed
        }
        await finish(false);
      }
    } catch (error: unknown) {
      refuse(
        step === "first-link"
          ? "Your link couldn’t be saved. Try again, or open your vault and add it there."
          : friendlyError(error),
      );
    } finally {
      setLoading(false);
    }
  };

  const continueWith = async (provider: AuthProvider) => {
    if (busy || moving) return;
    clearMessages();
    setLeaving(provider);
    try {
      await authService.signInWithProvider(provider);
      // The browser is now leaving, so the button stays busy
    } catch (error: unknown) {
      setLeaving(null);
      refuse(friendlyError(error));
    }
  };

  const edit = (name: FieldName, set: (value: string) => void) => (value: string) => {
    set(value);
    scene.current?.pulse();
    if (fieldErrors[name]) setFieldErrors((errors) => ({ ...errors, [name]: undefined }));
  };

  const chooseTypeface = (id: string) => {
    setTypeface(id);
    scene.current?.pulse();
    document.documentElement.setAttribute("data-font-pref", id);
    try {
      localStorage.setItem("devvault-font-preference", id);
    } catch {
      // Still applies to this visit
    }
  };

  /* Words ------------------------------------------------------------------ */

  const words: Record<Step, [title: string, text: string]> = {
    "sign-in": ["Sign in to your vault", "Your links, collections and progress, on every device."],
    reset: ["Reset your password", "Enter your email and we’ll send you a link to choose a new one."],
    "update-password": ["Choose a new password", "You’ll use it the next time you sign in."],
    email: ["Create your vault", "Save a link once and find it again from any device."],
    name: ["What should we call you?", "DevVault greets you by name when you come back."],
    password: [
      firstName ? `Good to meet you, ${firstName}` : "Choose a password",
      "Choose a password and we’ll build your vault.",
    ],
    look: [
      firstName ? `Welcome, ${firstName}` : "Welcome",
      "Make it yours. You can change both of these later.",
    ],
    "first-link": ["Put something in it", "Paste a link you don’t want to lose. It’ll be waiting inside."],
  };
  const [title, text] = sent ? [sent.title, sent.text] : words[step];
  const [submitLabel, workingLabel] = SUBMIT[step];
  const showProviders =
    (step === "sign-in" || step === "email") && providers.length > 0 && isConfigured && !sent;
  const canGoBack =
    !sent && (step === "reset" || (SIGN_UP.includes(step) && position > 0) || step === "first-link");

  const goBack = () => {
    if (busy || moving) return;
    if (step === "reset") void goTo("sign-in", "stay");
    else void goTo(journey[position - 1] ?? step, "back");
  };

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={root}
        className={styles.screen}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
        tabIndex={-1}
        data-step={step}
        data-moving={moving}
      >
        <canvas ref={canvas} className={styles.scene} aria-hidden="true" />
        <div className={styles.flatDoor} aria-hidden="true" />

        <div className={styles.finds} aria-hidden="true">
          {CHAMBERS.flatMap((door) =>
            PLACES.map((place, index) => {
              const find = FINDS[(door * 3 + index) % FINDS.length];
              return (
                <span
                  key={`${door}-${index}`}
                  data-find=""
                  data-door={door}
                  data-side={place.side}
                  data-rise={place.rise}
                  data-depth={place.depth}
                >
                  <span className={styles.find}>
                    {find?.icon}
                    {find?.name}
                  </span>
                </span>
              );
            }),
          )}
        </div>

        <button type="button" className={styles.close} onClick={close} disabled={busy} aria-label="Close">
          <X size={20} aria-hidden="true" />
        </button>

        <div className={styles.door}>
          <div ref={panel} className={styles.panel}>
            <div className={styles.top}>
              {canGoBack ? (
                <button type="button" className={styles.back} onClick={goBack} disabled={busy}>
                  <ArrowLeft size={18} aria-hidden="true" /> Back
                </button>
              ) : (
                <Brand size={30} />
              )}
              {journey.length > 1 && !sent && (
                <span className={styles.count}>
                  Step {position + 1} of {journey.length}
                </span>
              )}
            </div>

            <h2 id="auth-modal-title">{title}</h2>
            <p className={styles.lede} role={sent ? "status" : undefined}>
              {text}
            </p>

            {!isConfigured && (
              <p className={styles.local}>
                Cloud sync isn’t set up on this copy of DevVault. Your links stay in this browser.
              </p>
            )}

            {showProviders && (
              <>
                <div className={styles.providers}>
                  {PROVIDERS.filter((provider) => providers.includes(provider.id)).map((provider) => (
                    <button
                      key={provider.id}
                      type="button"
                      data-provider={provider.id}
                      disabled={busy}
                      onClick={() => void continueWith(provider.id)}
                    >
                      {leaving === provider.id ? (
                        <LoaderCircle size={20} className={styles.spin} aria-hidden="true" />
                      ) : (
                        provider.mark
                      )}
                      <span>
                        <i>{leaving === provider.id ? "Opening " : "Continue with "}</i>
                        {provider.name}
                      </span>
                      {lastMethod === provider.id && !leaving && <small>Last used</small>}
                    </button>
                  ))}
                </div>
                <p className={styles.or}>
                  <span>or use your email</span>
                </p>
              </>
            )}

            <div aria-live="assertive">
              <Reveal show={Boolean(errorMsg)}>
                <p className={styles.problem} role="alert">
                  <CircleAlert size={18} aria-hidden="true" />
                  <span>{errorMsg}</span>
                </p>
              </Reveal>
            </div>

            {sent ? (
              <div className={styles.sent}>
                <motion.span
                  initial={{ opacity: 0, scale: 0.5 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ type: "spring", stiffness: 260, damping: 18 }}
                >
                  <MailCheck size={48} strokeWidth={1.4} aria-hidden="true" />
                </motion.span>
                <button
                  type="button"
                  className={styles.submit}
                  onClick={() => void goTo("sign-in", "stay")}
                  disabled={moving}
                >
                  Back to sign in
                </button>
              </div>
            ) : (
              <form ref={form} onSubmit={handleSubmit} noValidate className={styles.form}>
                {step === "name" && (
                  <Field
                    id="auth-fullname"
                    name="fullName"
                    label="Name"
                    autoComplete="name"
                    value={fullName}
                    onChange={edit("fullName", setFullName)}
                    error={fieldErrors.fullName}
                    ready={ready.fullName}
                    disabled={busy}
                  />
                )}

                {(step === "sign-in" || step === "reset" || step === "email") && (
                  <Field
                    id="auth-email"
                    name="email"
                    type="email"
                    label="Email"
                    autoComplete={step === "sign-in" ? "username" : "email"}
                    value={email}
                    onChange={edit("email", setEmail)}
                    error={fieldErrors.email}
                    ready={ready.email}
                    disabled={busy}
                  />
                )}

                {step === "password" && (
                  // Lets a password manager file the new password under this email
                  <input
                    className={styles.spoken}
                    type="email"
                    autoComplete="username"
                    value={email}
                    readOnly
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                )}

                {(step === "sign-in" || step === "password" || step === "update-password") && (
                  <>
                    <Field
                      id="auth-password"
                      name="password"
                      type="password"
                      label={mode === "update-password" ? "New Password" : "Password"}
                      autoComplete={step === "sign-in" ? "current-password" : "new-password"}
                      value={password}
                      onChange={edit("password", setPassword)}
                      error={fieldErrors.password}
                      hint={step === "sign-in" ? undefined : `At least ${MIN_PASSWORD} characters`}
                      ready={step !== "sign-in" && ready.password}
                      disabled={busy}
                      action={
                        step === "sign-in" ? (
                          <button
                            type="button"
                            onClick={() => void goTo("reset", "stay")}
                            disabled={busy || moving}
                          >
                            Forgot password?
                          </button>
                        ) : undefined
                      }
                    />
                    {/* Asked for only once there is something to confirm */}
                    <Reveal show={step !== "sign-in" && ready.password}>
                      <Field
                        id="auth-confirm-password"
                        name="confirmPassword"
                        type="password"
                        label={mode === "update-password" ? "Confirm New Password" : "Confirm Password"}
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={edit("confirmPassword", setConfirmPassword)}
                        error={fieldErrors.confirmPassword}
                        ready={ready.confirmPassword}
                        disabled={busy}
                      />
                    </Reveal>
                  </>
                )}

                {step === "look" && (
                  <>
                    <fieldset className={styles.choice}>
                      <legend>Light or dark</legend>
                      <div data-columns="2">
                        {(["light", "dark"] as const).map((id) => (
                          <label key={id} className={styles.swatch} data-theme-choice={id}>
                            <input
                              type="radio"
                              name="theme"
                              checked={theme === id}
                              onChange={() => onThemeChange(id)}
                            />
                            <span>
                              {id === "light" ? (
                                <Sun size={20} aria-hidden="true" />
                              ) : (
                                <Moon size={20} aria-hidden="true" />
                              )}
                              {id === "light" ? "Light" : "Dark"}
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <fieldset className={styles.choice}>
                      <legend>Headings</legend>
                      <div data-columns="3">
                        {TYPEFACES.map((face) => (
                          <label key={face.id} className={styles.face}>
                            <input
                              type="radio"
                              name="typeface"
                              checked={typeface === face.id}
                              onChange={() => chooseTypeface(face.id)}
                            />
                            <span>
                              <b style={{ fontFamily: face.font }}>Ag</b>
                              {face.name}
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  </>
                )}

                {step === "first-link" && (
                  <>
                    <Field
                      id="auth-first-link"
                      name="link"
                      type="url"
                      label="Link"
                      autoComplete="off"
                      placeholder="github.com/vercel/next.js"
                      value={link}
                      onChange={edit("link", setLink)}
                      error={fieldErrors.link}
                      ready={ready.link}
                      disabled={busy}
                    />
                    <div className={styles.tray} aria-hidden="true">
                      <AnimatePresence>
                        {parsedLink && (
                          <motion.div
                            className={styles.found}
                            initial={{ opacity: 0, y: -26, rotate: -4, scale: 0.9 }}
                            animate={
                              opened
                                ? { opacity: 0, y: -170, rotate: 0, scale: 0.1 }
                                : { opacity: 1, y: 0, rotate: -1.2, scale: 1 }
                            }
                            exit={{ opacity: 0, y: -14, scale: 0.94 }}
                            transition={
                              opened
                                ? { duration: 0.5, ease: [0.5, 0, 0.8, 0.3] }
                                : { type: "spring", stiffness: 300, damping: 20 }
                            }
                          >
                            <LinkMark url={parsedLink} />
                            <span>
                              <b>{parsedLink.hostname.replace(/^www\./, "")}</b>
                              {parsedLink.pathname !== "/" && parsedLink.pathname}
                            </span>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </>
                )}

                <button type="submit" className={styles.submit} disabled={busy} data-ready={share === 1}>
                  {opened ? (
                    <>
                      <Check size={19} aria-hidden="true" /> Your vault is open
                    </>
                  ) : loading ? (
                    <>
                      <LoaderCircle size={19} className={styles.spin} aria-hidden="true" /> {workingLabel}
                    </>
                  ) : (
                    <>
                      {submitLabel} <ArrowRight size={18} aria-hidden="true" />
                    </>
                  )}
                </button>
              </form>
            )}

            {inWelcome && (
              <button type="button" className={styles.quiet} onClick={close} disabled={busy}>
                {step === "look" ? "Skip to my vault" : "Open it empty for now"}
              </button>
            )}
            {(step === "sign-in" || step === "email") && !sent && (
              <p className={styles.other}>
                {step === "sign-in" ? "New to DevVault?" : "Already have a vault?"}{" "}
                <button
                  type="button"
                  disabled={busy || moving}
                  onClick={() => void goTo(step === "sign-in" ? "email" : "sign-in", "stay")}
                >
                  {step === "sign-in" ? "Create an account" : "Sign in"}
                </button>
              </p>
            )}
            <span className={styles.spoken} role="status">
              {opened ? "Your vault is open." : ""}
            </span>
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}

function LinkMark({ url }: { url: URL }) {
  const kind = linkKind(url);
  if (kind === "github") return <GitHubMark size={22} />;
  if (kind === "video") return <YouTubeMark size={22} />;
  return kind === "docs" ? <BookOpen size={22} /> : <Link2 size={22} />;
}

/** Opens and closes with its own height, so the rest of the form glides instead of jumping. */
function Reveal({ show, children }: { show: boolean; children: React.ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          className={styles.reveal}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ height: { duration: 0.32, ease: [0.16, 1, 0.3, 1] }, opacity: { duration: 0.18 } }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface FieldProps {
  id: string;
  name: FieldName;
  label: string;
  type?: "text" | "email" | "password" | "url";
  autoComplete: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
  ready: boolean;
  disabled: boolean;
  action?: React.ReactNode;
}

function Field({
  id,
  name,
  label,
  type = "text",
  autoComplete,
  placeholder,
  value,
  onChange,
  error,
  hint,
  ready,
  disabled,
  action,
}: FieldProps) {
  const [shown, setShown] = React.useState(false);
  const [capsLock, setCapsLock] = React.useState(false);
  const secret = type === "password";
  const note = error ?? (secret && capsLock ? "Caps Lock is on" : hint);

  return (
    <div className={styles.fieldRow}>
      <div className={styles.labelRow}>
        <label htmlFor={id}>{label}</label>
        {action}
      </div>
      <div className={styles.inputRow} data-error={Boolean(error)}>
        <input
          id={id}
          name={name}
          type={secret && shown ? "text" : type}
          autoComplete={autoComplete}
          autoCapitalize={type === "text" ? "words" : "none"}
          spellCheck={false}
          placeholder={placeholder}
          required
          readOnly={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyUp={secret ? (event) => setCapsLock(event.getModifierState("CapsLock")) : undefined}
          onBlur={() => setCapsLock(false)}
          aria-invalid={Boolean(error)}
          aria-describedby={note ? `${id}-note` : undefined}
        />
        <AnimatePresence>
          {ready && !error && (
            <motion.span
              className={styles.tick}
              initial={{ opacity: 0, scale: 0.4 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.4 }}
              transition={{ type: "spring", stiffness: 460, damping: 22 }}
            >
              <Check size={18} strokeWidth={2.4} aria-hidden="true" />
            </motion.span>
          )}
        </AnimatePresence>
        {secret && (
          <button
            type="button"
            onClick={() => setShown(!shown)}
            aria-label={shown ? "Hide password" : "Show password"}
          >
            {shown ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
          </button>
        )}
      </div>
      {note && (
        <p id={`${id}-note`} className={error ? styles.wrong : styles.note}>
          {note}
        </p>
      )}
    </div>
  );
}
