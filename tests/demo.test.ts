import { expect, it, vi } from "vitest";
import { runDemoSimulation } from "../src/cli/demo.js";

it("replays the same incident and identifies the edited tax-rate line", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    runDemoSimulation();
    const first = log.mock.calls.flat().join("\n");
    log.mockClear();
    runDemoSimulation();
    expect(log.mock.calls.flat().join("\n")).toBe(first);
    expect(first).toContain("checkout-api (synthetic fixture)");
    expect(first).toContain("Line 143 added or modified? YES");
    expect(first).toContain("src/services/checkout.ts:143");
    expect(first).toContain("Error first appeared 4m after deployment");
    expect(first).toContain("TRIAGE VERDICT: HIGH_CONFIDENCE_REGRESSION");
  } finally {
    log.mockRestore();
  }
});
