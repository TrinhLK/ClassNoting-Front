import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- script .mjs không có type
import { findSecretPublicNames, loadEnv, scanBundle } from "../../scripts/check-public-env.mjs";

const FAKE_RUNPOD = "rpa_" + "TESTONLY".repeat(4);

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "check-public-env-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

describe("check-public-env", () => {
  it("flags secret-like NEXT_PUBLIC_* names but allows the Firebase web key", () => {
    const dir = project({
      ".env.local": `NEXT_PUBLIC_RUNPOD_API_KEY=${FAKE_RUNPOD}\nNEXT_PUBLIC_FIREBASE_API_KEY=public\nNEXT_PUBLIC_APP_URL=https://x\n`,
      ".dev.vars": "NEXT_PUBLIC_QWEN_ACCESS_CLIENT_SECRET='x'\n",
    });
    const names = findSecretPublicNames(loadEnv(dir, {})).map((v: { name: string }) => v.name);
    expect(names.sort()).toEqual([
      "NEXT_PUBLIC_QWEN_ACCESS_CLIENT_SECRET",
      "NEXT_PUBLIC_RUNPOD_API_KEY",
    ]);
  });

  it("finds server secret values and known key patterns in client bundles", () => {
    const dir = project({
      ".env.local": "EMAIL_PASS=super-secret-mail-pass\n",
      "client/a.js": `const k="${FAKE_RUNPOD}";`,
      "client/nested/b.js": `x("super-secret-mail-pass")`,
      "client/clean.js": "console.log('ok')",
    });
    const findings = scanBundle([join(dir, "client")], loadEnv(dir, {}));
    expect(findings.map((f: { what: string }) => f.what).sort()).toEqual([
      "RunPod API key",
      "giá trị của EMAIL_PASS",
    ]);
    expect(JSON.stringify(findings)).not.toContain("super-secret-mail-pass");
  });
});
