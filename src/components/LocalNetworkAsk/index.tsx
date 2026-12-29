import { useEffect, useState } from "react";
import { requestLocalNetwork, watchLocalNetwork } from "@/lib/remoteLink";

/**
 * The browser's local network permission for this page, kept current. Asks for
 * it as soon as it is found unanswered when `ask` is set, since the browser
 * does not ask on its own and the link cannot form on one Wi-Fi network
 * without it.
 */
export const useLocalNetwork = (ask: boolean): string | undefined => {
  const [state, setState] = useState<string>();
  useEffect(() => watchLocalNetwork(setState), []);
  useEffect(() => {
    if (ask && state === "prompt") {
      requestLocalNetwork();
    }
  }, [ask, state]);
  return state;
};

type LocalNetworkAskProps = {
  /** The permission's state, from `useLocalNetwork`. */
  state: string | undefined;
};

/**
 * Says when the browser is withholding the local network from this page, and
 * offers the tap that asks again. Renders nothing once it is granted or where
 * the browser has no such permission.
 */
export const LocalNetworkAsk = ({ state }: LocalNetworkAskProps) => {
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
          : "Allow this site onto your local network"}
      </span>
      <span className="text-sm font-medium text-white/70">
        {state === "denied"
          ? "Open this site's settings in the browser and set local network access to Allow, then reload."
          : "A phone and a computer on the same Wi-Fi cannot link without it. Choose Allow when the browser asks."}
      </span>
      {state === "prompt" && (
        <button
          type="button"
          onClick={requestLocalNetwork}
          className="min-h-14 self-start rounded-xl bg-hud-amber px-6 text-base font-bold tracking-[0.12em] text-surface transition active:scale-[0.97] motion-reduce:transition-none"
        >
          ASK AGAIN
        </button>
      )}
    </div>
  );
};
