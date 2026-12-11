import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const next = fileURLToPath(import.meta.resolve("next/dist/bin/next"));
const server = spawn(process.execPath, [next, "dev", ...process.argv.slice(2)], {
  stdio: ["inherit", "pipe", "inherit"],
});

let localUrl;
let opened = false;
const output = createInterface({ input: server.stdout });
output.on("line", (line) => {
  console.log(line);
  const text = stripVTControlCharacters(line);
  localUrl = text.match(/\bLocal:\s+(https?:\/\/\S+)/)?.[1] ?? localUrl;
  if (process.platform !== "darwin" || opened || !localUrl || !/\bReady in\b/.test(text)) return;

  opened = true;
  const chrome = spawn("open", ["-a", "Google Chrome", localUrl], { stdio: "inherit" });
  chrome.on("error", (error) => console.error(`Không mở được Google Chrome. ${error.message}`));
});

const stop = (signal) => server.kill(signal);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
server.on("close", (code, signal) => {
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code;
});
