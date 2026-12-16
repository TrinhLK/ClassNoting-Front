import { readFile, writeFile } from "node:fs/promises";

const source = new URL("../dist/server/wrangler.json", import.meta.url);
const target = new URL("../dist/server/wrangler.share.json", import.meta.url);
const config = JSON.parse(await readFile(source, "utf8"));

// Use the same release and assets as the main app, with execution near the viewer.
// Only the public share routes are directed to this Worker.
delete config.placement;
config.name = "ez-noting-share";
config.topLevelName = config.name;
config.workers_dev = false;
config.preview_urls = false;
config.routes = ["/share/*", "/api/share/*"].map(path => ({
  pattern: `noting.io.vn${path}`,
  zone_name: "noting.io.vn",
}));
await writeFile(target, JSON.stringify(config));
