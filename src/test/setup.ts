import { afterEach, vi } from "vitest";

if (typeof window !== "undefined") {
  const { cleanup } = await import("@testing-library/react");
  afterEach(cleanup);

  // Add what jsdom leaves out
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal("CSS", {
    escape: (s: string) => s.replace(/[^\w-]/g, "\\$&"),
  });
  window.PointerEvent ??= class extends MouseEvent {} as typeof PointerEvent;
  window.ResizeObserver = class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  };
}
