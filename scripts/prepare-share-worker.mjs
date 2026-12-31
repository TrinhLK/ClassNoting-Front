import { readFile, writeFile } from "node:fs/promises";

const source = new URL("../dist/server/wrangler.json", import.meta.url);
const target = new URL("../dist/server/wrangler.share.json", import.meta.url);
const config = JSON.parse(await readFile(source, "utf8"));

// Use the same release and assets as the main app, with execution near the viewer.
// Only the public share routes are directed to this Worker.
delete config.placement;
// Reports are only written by the main Worker.
delete config.durable_objects;
delete config.migrations;
config.name = "ez-noting-share";
config.topLevelName = config.name;
config.workers_dev = false;
config.preview_urls = false;
// Provision the two routes once in the Cloudflare dashboard, or generate a
// config for provisioning with a credential that can manage zone routes.
// Routine code deploys keep existing routes and only need script permissions.
if (process.argv.includes("--publish-routes")) {
  config.routes = ["/share/*", "/api/share/*"].map(path => ({
    pattern: `noting.io.vn${path}`,
    zone_name: "noting.io.vn",
  }));
}
await writeFile(target, JSON.stringify(config));
