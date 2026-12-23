#!/usr/bin/env node
/**
 * Git CLI Security Checkpoint — detects malicious files, hijacked npm scripts,
 * dropper .gitignore rules, and obfuscated payloads before commit, push, or merge.
 *
 * Usage:
 *   node scripts/check-malicious-changes.mjs --working
 *   node scripts/check-malicious-changes.mjs --staged
 *   node scripts/check-malicious-changes.mjs --incoming [ref]
 *   node scripts/check-malicious-changes.mjs --range <base>..<head>
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const FORBIDDEN_FILENAMES = new Set([
  "init",
  "1.js",
  "config.bat",
  "temp_auto_push.bat",
  "temp_interactive_push.bat",
  "branch_structure.json",
]);

const CONFIG_FILE_RE = /(^|\/)(postcss|next|tailwind|eslint|vitest)\.config\.(js|mjs|cjs|ts)$/i;
const SOURCE_FILE_RE = /\.(js|mjs|cjs|ts|tsx|jsx)$/i;
const IGNORED_PATH_RE = /(^|\/)(node_modules|\.next|dist|out|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)(\/|$)/i;

const SUSPICIOUS_SCRIPT_PATTERNS = [
  { name: "node init execution", re: /\bnode\s+(\.\/)?init\b/i },
  { name: "node 1.js execution", re: /\bnode\s+(\.\/)?1\.js\b/i },
  { name: "remote pipe-to-shell", re: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|pwsh|powershell)\b/i },
  { name: "encoded PowerShell command", re: /\bpowershell(\.exe)?\b[^\n]*(-enc|-encodedcommand)\b/i },
];

const GITIGNORE_HIDE_PATTERNS = [
  { name: "hides dropper 'init'", re: /^\s*\/?init\s*$/m },
  { name: "hides dropper '1.js'", re: /^\s*\/?1\.js\s*$/m },
  { name: "hides 'config.bat'", re: /^\s*\/?config\.bat\s*$/m },
  { name: "hides 'temp_auto_push.bat'", re: /^\s*\/?temp_auto_push\.bat\s*$/m },
  { name: "hides 'temp_interactive_push.bat'", re: /^\s*\/?temp_interactive_push\.bat\s*$/m },
  { name: "hides 'branch_structure.json'", re: /^\s*\/?branch_structure\.json\s*$/m },
];

const PAYLOAD_PATTERNS = [
  { name: "IIFE injecting (global, require)", re: /\}\s*\(\s*(global|globalThis)\s*,\s*require\s*\)/ },
  { name: "hex-array obfuscator loader", re: /function\s+[A-Za-z0-9_$]+\s*\(\)\s*\{\s*var\s+[A-Za-z0-9_$]+\s*=\s*\[\s*'[0-9a-f]{8,}'/i },
  { name: "long hex payload blob (>200 hex chars)", re: /'[0-9a-f]{200,}'/i },
  { name: "known obfuscator identifier (_0x...)", re: /\b_0x[0-9a-f]{4,}\b/i },
];

function git(args, allowFailure = false) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (allowFailure) return "";
    const stderr = err?.stderr?.toString?.().trim() || err.message;
    throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  }
}

function repoRoot() {
  return git(["rev-parse", "--show-toplevel"]).trim();
}

function scanFileContent(filePath, content, findings) {
  const normalized = filePath.replace(/\\/g, "/");
  if (normalized === "scripts/check-malicious-changes.mjs") return;

  const base = path.posix.basename(normalized).toLowerCase();
  if (FORBIDDEN_FILENAMES.has(base)) {
    findings.push({ file: normalized, rule: `Forbidden dropper filename (${base})` });
  }

  if (IGNORED_PATH_RE.test(normalized)) return;

  if (base === "package.json") {
    try {
      const pkg = JSON.parse(content);
      const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
      for (const [scriptName, cmd] of Object.entries(scripts)) {
        if (typeof cmd !== "string") continue;
        for (const p of SUSPICIOUS_SCRIPT_PATTERNS) {
          if (p.re.test(cmd)) {
            findings.push({
              file: normalized,
              rule: `Suspicious npm script "${scriptName}": ${p.name} (${cmd})`,
            });
          }
        }
      }
    } catch {
      findings.push({ file: normalized, rule: "Invalid JSON in package.json" });
    }
    return;
  }

  if (base === ".gitignore") {
    for (const p of GITIGNORE_HIDE_PATTERNS) {
      if (p.re.test(content)) {
        findings.push({ file: normalized, rule: `.gitignore ${p.name}` });
      }
    }
    return;
  }

  if (!SOURCE_FILE_RE.test(normalized) && !CONFIG_FILE_RE.test(normalized)) {
    return;
  }

  if (CONFIG_FILE_RE.test(normalized)) {
    if (/export\s+default\s+[^;\n]+;\s*\S+/.test(content)) {
      findings.push({
        file: normalized,
        rule: "Appended inline code after `export default ...;` in config file",
      });
    }
    const maxLine = content.split(/\r?\n/).reduce((m, l) => Math.max(m, l.length), 0);
    if (maxLine > 1500) {
      findings.push({
        file: normalized,
        rule: `Abnormally long single line (${maxLine} chars) in config file`,
      });
    }
  }

  for (const p of PAYLOAD_PATTERNS) {
    if (p.re.test(content)) {
      findings.push({ file: normalized, rule: `Malicious/obfuscated code pattern: ${p.name}` });
    }
  }
}

function listChangedFiles(diffArgs) {
  const out = git(["diff", "--name-status", "--no-renames", ...diffArgs]).trim();
  if (!out) return [];
  const files = [];
  for (const line of out.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const status = parts[0].trim();
    const file = parts[1].trim();
    if (status === "D") continue;
    files.push(file);
  }
  return files;
}

function readGitBlob(spec) {
  try {
    return execFileSync("git", ["show", spec], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

function main() {
  const args = process.argv.slice(2);
  let mode = "working";
  let target = "";

  if (args[0] === "--staged") {
    mode = "staged";
  } else if (args[0] === "--incoming") {
    mode = "incoming";
    target = args[1] || "";
  } else if (args[0] === "--range") {
    mode = "range";
    target = args[1] || "";
  } else if (args[0] === "--working" || args.length === 0) {
    mode = "working";
  } else {
    console.error("Unknown option:", args[0]);
    process.exit(2);
  }

  const root = repoRoot();
  const findings = [];
  let scannedCount = 0;

  if (mode === "staged") {
    const files = listChangedFiles(["--cached"]);
    for (const file of files) {
      const content = readGitBlob(`:${file}`);
      if (content === null) continue;
      scannedCount++;
      scanFileContent(file, content, findings);
    }
  } else if (mode === "incoming") {
    const ref = target || git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], true).trim() || "origin/main";
    const exists = git(["rev-parse", "--verify", ref], true).trim();
    if (!exists) {
      console.error(`Cannot resolve incoming ref "${ref}". Run 'git fetch' first or pass a ref explicitly.`);
      process.exit(2);
    }
    const files = listChangedFiles([`HEAD..${ref}`]);
    for (const file of files) {
      const content = readGitBlob(`${ref}:${file}`);
      if (content === null) continue;
      scannedCount++;
      scanFileContent(file, content, findings);
    }
    console.log(`[security-check] Scanned ${scannedCount} incoming file(s) from HEAD..${ref}`);
  } else if (mode === "range") {
    if (!target || !target.includes("..")) {
      console.error("Provide a valid commit range like <base>..<head>.");
      process.exit(2);
    }
    const [, headRef] = target.split("..");
    const files = listChangedFiles([target]);
    for (const file of files) {
      const content = readGitBlob(`${headRef || "HEAD"}:${file}`);
      if (content === null) continue;
      scannedCount++;
      scanFileContent(file, content, findings);
    }
    console.log(`[security-check] Scanned ${scannedCount} file(s) in ${target}`);
  } else {
    const statusOut = git(["status", "--porcelain", "-uall"]).trim();
    const files = [];
    if (statusOut) {
      for (const line of statusOut.split(/\r?\n/)) {
        if (line.length < 4) continue;
        const code = line.slice(0, 2);
        if (code.includes("D")) continue;
        const raw = line.slice(3).trim().replace(/^"|"$/g, "");
        const file = raw.includes(" -> ") ? raw.split(" -> ").pop() : raw;
        files.push(file);
      }
    }
    // Always check critical root & workspace files even if clean
    for (const always of [
      "package.json",
      "postcss.config.mjs",
      ".gitignore",
      "init",
      "1.js",
      "frontend/package.json",
      "frontend/postcss.config.mjs",
      "frontend/init",
      "backend/package.json",
      "backend/init",
    ]) {
      if (!files.includes(always) && existsSync(path.join(root, always))) {
        files.push(always);
      }
    }
    for (const file of files) {
      const abs = path.join(root, file);
      if (!existsSync(abs)) continue;
      const content = readFileSync(abs, "utf8");
      scannedCount++;
      scanFileContent(file, content, findings);
    }
    console.log(`[security-check] Scanned ${scannedCount} working-tree/critical file(s)`);
  }

  if (findings.length > 0) {
    console.error("\n==================================================================");
    console.error("  SECURITY CHECKPOINT BLOCKED: MALICIOUS / SUSPICIOUS CHANGES");
    console.error("==================================================================");
    for (const f of findings) {
      console.error(`  [BLOCK] ${f.file}`);
      console.error(`          -> ${f.rule}`);
    }
    console.error("==================================================================");
    if (mode === "incoming") {
      console.error("  DO NOT pull/merge this ref directly! Inspect or cherry-pick clean files only.");
    } else if (mode === "range") {
      console.error("  If this was triggered by git pull/merge, run: git reset --hard ORIG_HEAD");
    } else {
      console.error("  Remove malicious files/payloads before committing or running npm scripts.");
    }
    process.exit(1);
  }

  console.log("[security-check] PASS — No malicious scripts, droppers, or obfuscated payloads detected.");
}

main();
