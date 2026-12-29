import "./instrument";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { reactErrorHandler } from "@sentry/react";
import { Analytics } from "@vercel/analytics/react";
import { isTrackingOptedOut } from "privacy-signals";
import { trackAppUpdate } from "@/lib/appUpdate";
import { trackPwaInstall } from "@/lib/pwaInstall";
import { acceptPairingFromUrl } from "@/lib/remotePairing";
import {
  registerServiceWorker,
  requestPersistentStorage,
} from "@/lib/serviceWorker";
// The unqualified entrypoints, never the per-subset ones: these carry a
// `unicode-range` so the browser downloads only the subset a glyph needs, while
// the `latin-*.css` files ship the same @font-face without one, so importing two
// declares competing rules for one family+weight and the last silently wins.
import "@fontsource/rajdhani/500.css";
import "@fontsource/rajdhani/600.css";
import "@fontsource/rajdhani/700.css";
import "./globals.css";
import App from "./App";

// The dev server builds no service worker to register.
if (import.meta.env.PROD) {
  registerServiceWorker();
}
requestPersistentStorage();
trackPwaInstall();
trackAppUpdate();
// Before the first render, which reads the pairing once and pins it.
acceptPairingFromUrl();

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing #root element");
}

createRoot(rootElement, {
  // Route the three React 19 root error callbacks through Sentry so uncaught,
  // boundary-caught, and recoverable render errors are all reported.
  onUncaughtError: reactErrorHandler(),
  onCaughtError: reactErrorHandler(),
  onRecoverableError: reactErrorHandler(),
}).render(
  <StrictMode>
    <App />
    {/* Honor Do Not Track / Global Privacy Control: beforeSend gates both page
        views and every custom track() call, so returning null when the user has
        opted out suppresses all analytics from one place. Only a definitive
        "not opted out" (=== false) lets an event through; null means the
        signals could not be read, which is not consent. Dev builds are
        treated the same as an active opt-out, so a dev session never emits
        analytics events. */}
    <Analytics
      beforeSend={(event) =>
        !import.meta.env.DEV && isTrackingOptedOut() === false ? event : null
      }
    />
  </StrictMode>,
);
