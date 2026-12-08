#!/usr/bin/env node
import { Command } from "commander";
import { runDemoSimulation } from "./cli/demo.js";

const program = new Command();

program
  .name("production-monitoring-mcp")
  .description("Production Monitoring MCP Server connecting AI agents to Sentry, GitHub, Vercel, Better Stack, and Cloudflare")
  .version("1.0.0");

program
  .command("demo")
  .description("Run a deterministic offline simulation of an incident triage investigation")
  .action(runDemoSimulation);

program
  .command("init")
  .description("Interactive terminal wizard to configure API tokens and AI clients")
  .action(async () => {
    try {
      const { runSetupWizard } = await import("./cli/wizard.js");
      await runSetupWizard();
    } catch (err: any) {
      console.error("Setup error:", err.message);
      process.exit(1);
    }
  });

program
  .command("doctor")
  .description("Run health checks and verify connectivity with all configured services")
  .action(async () => {
    try {
      const { runDoctor } = await import("./cli/doctor.js");
      await runDoctor();
    } catch (err: any) {
      console.error("Doctor error:", err.message);
      process.exit(1);
    }
  });

program
  .command("install")
  .description("Auto-configure Claude Desktop and local AI clients")
  .action(async () => {
    const { autoInstallClients, getRecommendedConfigSnippet } = await import("./cli/installer.js");
    const results = autoInstallClients();
    if (results.length > 0) {
      for (const r of results) {
        if (r.status === "installed" || r.status === "updated") {
          console.log(`✅ Configured ${r.client} at: ${r.configPath}`);
        } else {
          console.log(`⚠️ Could not configure ${r.client}: ${r.error}`);
        }
      }
    } else {
      console.log("No local Claude Desktop installation detected.");
      console.log("Add this snippet to your AI client configuration:\n");
      console.log(getRecommendedConfigSnippet());
    }
  });

program
  .command("reset")
  .description("Clear all locally stored credentials from this machine")
  .action(async () => {
    const { clearStoredConfig, getConfigFilePath } = await import("./config/store.js");
    clearStoredConfig();
    console.log(`✅ Cleared all stored credentials from: ${getConfigFilePath()}`);
  });

program
  .command("serve", { isDefault: true })
  .description("Start the MCP Server on stdio transport (default when invoked by AI agents)")
  .action(async () => {
    try {
      const { startMcpServer } = await import("./server.js");
      await startMcpServer();
    } catch (err: any) {
      console.error("Fatal MCP server error:", err);
      process.exit(1);
    }
  });

await program.parseAsync(process.argv);
