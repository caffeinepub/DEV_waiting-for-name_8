import { InternetIdentityProvider } from "@caffeineai/core-infrastructure";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ReactDOM from "react-dom/client";
import App from "./App";
import "../index.css";

BigInt.prototype.toJSON = function () {
  return this.toString();
};

// Disable pinch-to-zoom / gesture zoom so the app behaves like a native chat
// surface. Casting to EventTarget lets us listen for the WebKit-only "gesture*"
// events without fighting the DOM type map (and without `any`).
if (typeof document !== "undefined") {
  const target = document as EventTarget;
  const preventGesture = (e: Event) => e.preventDefault();
  target.addEventListener("gesturestart", preventGesture, { passive: false });
  target.addEventListener("gesturechange", preventGesture, { passive: false });
  target.addEventListener("gestureend", preventGesture, { passive: false });
  // Block multi-touch pinch on browsers without gesture events.
  target.addEventListener(
    "touchmove",
    (e: Event) => {
      if ((e as TouchEvent).touches.length > 1) e.preventDefault();
    },
    { passive: false },
  );
}

declare global {
  interface BigInt {
    toJSON(): string;
  }
}

const queryClient = new QueryClient();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <InternetIdentityProvider>
      <App />
    </InternetIdentityProvider>
  </QueryClientProvider>,
);
