import { IBM_Plex_Mono, Instrument_Sans, Newsreader } from "next/font/google";

/**
 * The site's three fonts, served from DevVault itself. Loading them from Google failed after the
 * first visit: the service worker fetched them, and the security rules don't let it reach Google.
 * Styles use them by name ("Newsreader", "Instrument Sans", "IBM Plex Mono").
 */
export const newsreader = Newsreader({ subsets: ["latin"], style: ["normal", "italic"], axes: ["opsz"] });
export const instrumentSans = Instrument_Sans({ subsets: ["latin"], style: ["normal", "italic"], preload: false });
export const plexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], style: ["normal", "italic"], preload: false });
