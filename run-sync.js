// Standalone entrypoint for running the BoatWizard -> Webflow sync outside
// the proxy server process — used by .github/workflows/sync.yml.
import { runSync } from "./sync.js";

try {
  const summary = await runSync();
  if (summary.errors > 0) {
    console.error(`Sync finished with ${summary.errors} error(s)`);
    process.exit(1);
  }
} catch (e) {
  console.error("Sync failed:", e);
  process.exit(1);
}
