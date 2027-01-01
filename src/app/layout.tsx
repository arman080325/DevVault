import type { Metadata, Viewport } from "next";
import "./fonts";
import "./globals.css";
import { ServiceWorkerRegister } from "@/components/pwa/service-worker-register";
import { PWAInstallProvider } from "@/components/pwa/pwa-install-provider";
import { WebVitalsReporter } from "@/components/shared/web-vitals-reporter";

export const metadata: Metadata = {
  title: "DevVault — Personal Developer Knowledge Management",
  description:
    "A quiet, editorial place for the ideas, tools and lessons you want to return to. Discover. Capture. Organize. Explore. Grow.",
  applicationName: "DevVault",
  authors: [{ name: "DevVault" }],
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48", type: "image/x-icon" },
      { url: "/icons/favicon.svg", sizes: "any", type: "image/svg+xml" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "DevVault",
  },
  formatDetection: {
    telephone: false,
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F5F1E9" },
    { media: "(prefers-color-scheme: dark)", color: "#191613" },
  ],
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Synchronous theme and appearance initialization to avoid flash and ensure instant preference application */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                var urlParams = new URLSearchParams(window.location.search);
                var urlTheme = urlParams.get('theme');
                var savedTheme = localStorage.getItem('devvault-theme');
                var mode = urlTheme || savedTheme || 'light';
                var isDark = mode === 'system'
                  ? window.matchMedia('(prefers-color-scheme: dark)').matches
                  : mode === 'dark';
                if (isDark) {
                  document.documentElement.classList.add('dark');
                  document.documentElement.classList.remove('light');
                } else {
                  document.documentElement.classList.remove('dark');
                  document.documentElement.classList.add('light');
                }
                var savedFont = localStorage.getItem('devvault-font-preference') || 'newsreader';
                document.documentElement.setAttribute('data-font-pref', savedFont);
                var savedDensity = localStorage.getItem('devvault-density');
                if (savedDensity === 'compact') {
                  document.documentElement.classList.add('compact-density');
                }
                var h = window.location.hash ? window.location.hash.slice(1) : '';
                var hp = new URLSearchParams(h);
                var re = hp.get('error') || urlParams.get('error');
                var rc = hp.get('error_code') || urlParams.get('error_code');
                var rd = hp.get('error_description') || urlParams.get('error_description');
                if (re || rc || rd) {
                  var knownCodes = ['access_denied','otp_expired','otp_disabled','invalid_request','unauthorized_client','server_error','temporarily_unavailable','unexpected_failure'];
                  var rawCandidate = String(rc || re || '').trim().toLowerCase();
                  var safeCode = knownCodes.indexOf(rawCandidate) !== -1 ? rawCandidate : 'invalid_or_expired';
                  var linkingConflict = /multiple accounts.*linking domain/i.test(String(rd || ''));
                  var payload = {
                    kind: 'recovery_error',
                    code: safeCode,
                    linkingConflict: linkingConflict,
                    message: 'This email link has expired or was already used. If you were resetting your password, request a new link below.'
                  };
                  window.__devvaultRecoveryError = payload;
                  try { sessionStorage.setItem('devvault-recovery-error', JSON.stringify(payload)); } catch (e) {}
                }
              } catch (e) {}
            `,
          }}
        />
      </head>
      <body className="min-h-screen font-sans antialiased">
        <PWAInstallProvider>
          {children}
        </PWAInstallProvider>
        <WebVitalsReporter />
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
