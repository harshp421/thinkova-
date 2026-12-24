import { afterEach, expect, it, vi } from "vitest";
import { browserUUID } from "@/lib/browser-uuid";
import { notifySessionChange } from "@/lib/session-change";

afterEach(() => { vi.unstubAllGlobals(); });

it("generates distinct UUIDs for HTTP clients and notifies other tabs", () => {
  const webCrypto = globalThis.crypto;
  vi.stubGlobal("crypto", { getRandomValues: webCrypto.getRandomValues.bind(webCrypto) });
  const setItem = vi.fn();
  vi.stubGlobal("localStorage", { setItem });
  notifySessionChange();
  notifySessionChange();
  expect(setItem).toHaveBeenCalledTimes(2);
  for (const [key, value] of setItem.mock.calls) {
    expect(key).toBe("thinkova_session_change");
    expect(value).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  }
  expect(setItem.mock.calls[0]?.[1]).not.toBe(setItem.mock.calls[1]?.[1]);
});

it("uses native UUIDs and tolerates disabled storage", () => {
  vi.stubGlobal("crypto", { randomUUID: () => "native" });
  expect(browserUUID()).toBe("native");
  vi.stubGlobal("localStorage", { setItem() { throw new Error("blocked"); } });
  expect(notifySessionChange).not.toThrow();
});
