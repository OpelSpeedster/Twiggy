import { advanceOrdersOnce } from "./commerce";

declare global {
  // eslint-disable-next-line no-var
  var __twiggySim: ReturnType<typeof setInterval> | undefined;
}

export function startOrderSimulator() {
  if (process.env.TWIGGY_DISABLE_SIMULATOR === "1") return;
  if (global.__twiggySim) return;
  const interval = Number(process.env.ORDER_SIM_INTERVAL_MS || 8000);
  global.__twiggySim = setInterval(() => {
    try {
      advanceOrdersOnce();
    } catch (error) {
      console.error("order simulator", error);
    }
  }, interval);
  if (typeof global.__twiggySim.unref === "function") global.__twiggySim.unref();
}
