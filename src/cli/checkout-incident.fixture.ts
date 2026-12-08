// Synthetic data for the offline CLI demonstration.
const checkoutPatch = `@@ -130,5 +140,7 @@ export async function processCheckout(cart: Cart) {
   const total = cart.subtotal;
-  const taxRate = getRegionTax(cart.region) ?? 0.05;
-  const tax = total * taxRate;
+  // Refactored billing tax lookup
+  const billingConfig = await getBillingConfig(cart.orgId);
+  const taxRate = billingConfig.taxRate;
+  const tax = total * taxRate;
   return { total: total + tax };
 }`;

export const checkoutIncident = {
  service: "checkout-api",
  conversionDrop: "41%",
  deployment: {
    id: "dpl_9a4f21",
    previousSha: "8a1f4b",
    sha: "3c9e21",
    author: "@dev",
    pr: "#182",
    time: "2026-11-24T12:00:00Z",
    commitMessage: "refactor: clean up billing tax calculation",
  },
  diff: {
    filename: "src/services/checkout.ts",
    patch: checkoutPatch,
    status: "modified",
  },
  issue: {
    id: "issue_4921",
    title: "TypeError: Cannot read properties of undefined (reading 'taxRate')",
    functionName: "processCheckout",
    frame: "webpack://app/src/services/checkout.ts",
    line: 143,
    firstSeen: "2026-11-24T12:04:00Z",
    errorCount: 420,
    affectedUsers: 89,
    isUnresolved: true,
  },
  telemetry: {
    baseline: "0.01%",
    peak: "3.8%",
    edgeSpikeCorrelated: true,
  },
};
