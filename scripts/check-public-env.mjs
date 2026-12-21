#!/usr/bin/env node
// Chặn bí mật lọt vào bundle trình duyệt.
//
//   node scripts/check-public-env.mjs env              # trước build: tên NEXT_PUBLIC_* nghe như bí mật
//   node scripts/check-public-env.mjs bundle <dir...>  # sau build: quét JS/HTML phía client
//
// Chỉ in TÊN biến và đường dẫn file, không bao giờ in giá trị.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local", ".dev.vars"];
const SECRET_NAME = /(SECRET|TOKEN|PASS|PRIVATE|API_KEY|ACCESS_KEY|_KEY$)/;
// Biến public theo thiết kế (Firebase web API key được phép lộ, giới hạn bằng domain + rules).
const PUBLIC_ALLOWLIST = new Set(["NEXT_PUBLIC_FIREBASE_API_KEY"]);
const SECRET_PATTERNS = [
  ["RunPod API key", /rpa_[A-Za-z0-9]{20,}/],
  ["private key PEM", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["service account JSON", /"private_key"\s*:\s*"-----BEGIN/],
  ["OpenAI-style key", /\bsk-[A-Za-z0-9_-]{32,}/],
];
const SCANNED_EXT = /\.(js|mjs|cjs|html|rsc|json|map|txt)$/;
const MIN_VALUE_LENGTH = 12;

function parseEnvFile(path) {
  const vars = new Map();
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    vars.set(match[1], match[2].trim().replace(/^(['"])(.*)\1$/, "$2"));
  }
  return vars;
}

export function loadEnv(cwd = process.cwd(), env = process.env) {
  const vars = new Map();
  for (const file of ENV_FILES) {
    const path = join(cwd, file);
    if (existsSync(path))
      for (const [k, v] of parseEnvFile(path)) vars.set(k, { value: v, source: file });
  }
  for (const [k, v] of Object.entries(env))
    if (v !== undefined) vars.set(k, { value: v, source: "process.env" });
  return vars;
}

export function findSecretPublicNames(vars) {
  return [...vars]
    .filter(([name]) => name.startsWith("NEXT_PUBLIC_") && !PUBLIC_ALLOWLIST.has(name))
    .filter(([name]) => SECRET_NAME.test(name.slice("NEXT_PUBLIC_".length)))
    .map(([name, { source }]) => ({ name, source }));
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (SCANNED_EXT.test(entry)) yield path;
  }
}

export function scanBundle(dirs, vars) {
  const secretValues = [...vars]
    .filter(([name]) => !name.startsWith("NEXT_PUBLIC_") && SECRET_NAME.test(name))
    .filter(([, { value }]) => value.length >= MIN_VALUE_LENGTH)
    .map(([name, { value }]) => ({ name, value }));
  const findings = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of walk(dir)) {
      const text = readFileSync(file, "utf8");
      for (const [label, pattern] of SECRET_PATTERNS) {
        if (pattern.test(text)) findings.push({ file, what: label });
      }
      for (const { name, value } of secretValues) {
        if (text.includes(value)) findings.push({ file, what: `giá trị của ${name}` });
      }
    }
  }
  return findings;
}

function main([mode, ...dirs]) {
  const vars = loadEnv();
  if (mode === "env") {
    const bad = findSecretPublicNames(vars);
    if (!bad.length)
      return console.log("check-public-env: không có NEXT_PUBLIC_* nào giống bí mật.");
    console.error("check-public-env: các biến NEXT_PUBLIC_* sau sẽ bị nhúng vào JS trình duyệt:");
    for (const { name, source } of bad) console.error(`  - ${name} (${source})`);
    console.error("Đổi sang biến không có tiền tố NEXT_PUBLIC_ và chỉ dùng phía server.");
    process.exit(1);
  }
  if (mode === "bundle") {
    if (!dirs.length) throw new Error("Cần thư mục bundle, ví dụ: bundle dist/client");
    const findings = scanBundle(dirs, vars);
    if (!findings.length) return console.log(`check-public-env: bundle sạch (${dirs.join(", ")}).`);
    console.error("check-public-env: phát hiện bí mật trong bundle client:");
    for (const { file, what } of findings)
      console.error(`  - ${relative(process.cwd(), file)}: ${what}`);
    process.exit(1);
  }
  console.error("Dùng: check-public-env.mjs env | bundle <dir...>");
  process.exit(2);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
