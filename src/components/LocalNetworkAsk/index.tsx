import { useEffect, useState } from "react";
import { localNetworkPermission, requestLocalNetwork } from "@/lib/remoteLink";

/**
 * Says when the browser is withholding the local network from this page and
 * offers the tap that makes it ask. Renders nothing once it is granted or where
 * the browser has no such permission. Two devices on one Wi-Fi network cannot
 * link without it, and the browser does not ask on its own.
 */
export const LocalNetworkAsk = () => {
  const [state, setState] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void localNetworkPermission().then((next) => {
      if (!cancelled) {
        setState(next);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (state !== "prompt" && state !== "denied") {
    return null;
  }
  return (
    <div
      data-testid="local-network-ask"
      className="flex animate-rise-in flex-col gap-3 rounded-2xl border border-hud-amber/45 p-4 motion-reduce:animate-none"
    >
      <span className="text-base font-semibold tracking-[0.04em] text-hud-amber">
        {state === "denied"
          ? "The browser is blocking this site from your local network"
          : "The browser has not allowed this site onto your local network"}
      </span>
      <span className="text-sm font-medium text-white/70">
        {state === "denied"
          ? "Open this site's settings in the browser and set local network access to Allow, then reload."
          : "A phone and a computer on the same Wi-Fi cannot link without it. Tap below, then choose Allow."}
      </span>
      {state === "prompt" && (
        <button
          type="button"
          onClick={() => {
            void requestLocalNetwork().then(setState);
          }}
          className="min-h-14 self-start rounded-xl bg-hud-amber px-6 text-base font-bold tracking-[0.12em] text-surface transition active:scale-[0.97] motion-reduce:transition-none"
        >
          ALLOW LOCAL NETWORK
        </button>
      )}
    </div>
  );
};
