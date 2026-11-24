import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ServiceWorkerRegister } from "@/components/pwa/service-worker-register";
import { PWAInstallProvider } from "@/components/pwa/pwa-install-provider";

export const metadata: Metadata = {
  title: "DevVault — Personal Developer Knowledge Management",
  description:
    "A quiet, editorial place for the ideas, tools and lessons you want to return to. Discover. Capture. Organize. Explore. Grow.",
  applicationName: "DevVault",
  authors: [{ name: "DevVault" }],
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/icons/icon.svg", type: "image/svg+xml" },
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
                var theme = urlTheme || savedTheme || 'light';
                if (theme === 'dark') {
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
              } catch (e) {}
            `,
          }}
        />
      </head>
      <body className="min-h-screen font-sans antialiased">
        <PWAInstallProvider>
          {children}
        </PWAInstallProvider>
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
