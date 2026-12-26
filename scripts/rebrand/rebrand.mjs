#!/usr/bin/env node
// Mechanical T3 -> T4 rebrand. Re-run after every upstream sync instead of merging rename conflicts.
// Usage: node scripts/rebrand/rebrand.mjs [--apply] [--report <file>]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const reportIndex = args.indexOf("--report");
const reportPath = reportIndex === -1 ? undefined : args[reportIndex + 1];

const EXCLUDED = [
  /^\.repos\//,
  /^scripts\/rebrand\//,
  /(^|\/)pnpm-lock\.yaml$/,
  /third-party-licenses/,
  /^LICENSE$/,
  /^TRADEMARK\.md$/,
  /^AGENTS\.md$/,
  /^CLAUDE\.md$/,
  /^\.agents\//,
  /^\.github\//,
  /^apps\/marketing\//,
  /^apps\/docs\//,
  /^infra\//,
  /^evals\//,
  /^docs\/(internals|operations)\//,
  /^apps\/mobile\/deps\//,
  /^release\//,
  // Internal lint namespace (`t3code/<rule>`), referenced from unquoted disable comments.
  /^oxlint-plugin-t3code\/(index\.ts|test\/)/,
];

const CLI_SUBCOMMANDS =
  "acp-mcp-bridge|acp-mcp-call|app|auth|browser|connect|doctor|environment|feedback|hooks|install|issue|pair|policy|project|serve|service|session|settings|setup|status|theme|thread|trace|triage|uninstall|up|update|usage|workflow";

// Order matters: specific identifiers before the generic brand rule.
const RULES = [
  { id: "app-id", re: /com\.t3tools\.t3code/g, to: "com.example.t4code" },
  { id: "app-id", re: /com\.t3tools\.T3Code/g, to: "com.example.T4Code" },
  // RFC 2606 `.example` placeholder; plain example.com would collide with tests' generic external URLs.
  { id: "domain", re: /\b((?:[a-z0-9-]+\.)*)t3\.codes\b/gi, to: "$1t4code.example" },
  { id: "scheme", re: /\bt3code(-dev|-preview)?(?=:\/\/)/g, to: "t4code$1" },
  { id: "scheme", re: /\bT3CODE(?=:\/\/)/g, to: "T4CODE" },
  // Scheme regexes such as `/^t3code(?:-[a-z]+)?:$/`.
  { id: "scheme", re: /(?<=\/\^)t3code(?=[(:-])/g, to: "t4code" },
  // Quoted names/prefixes (userData dirs, service and task names, partitions) so T4 never shares
  // state with an installed T3 Code.
  { id: "app-name", re: /(?<!repo: )(["'`])t3code(?![A-Za-z0-9_/])/g, to: "$1t4code" },
  { id: "app-name", re: /(?<![\w/.-])t3code(?=\.service\b)/g, to: "t4code" },
  // Distinct default port keeps T3 and T4 on separate localhost origins (separate browser storage).
  { id: "port", re: /(?<![\d.])3773(?![\d.])/g, to: "3874" },
  { id: "data-dir", re: /(?<![A-Za-z0-9_.-])\.t3(?![A-Za-z0-9_.-])/g, to: ".t4" },
  { id: "cli", re: /(["'`])t3(\.cmd|\.exe|\.mjs)?\1/g, to: "$1t4$2$1" },
  { id: "cli", re: /(\/bin\/)t3\b/g, to: "$1t4" },
  // The runtime executable and npm launcher as a final path segment: `versions/<v>/t3`, `$dir/t3.mjs`.
  { id: "cli", re: /(?<=\/)t3(?=(?:\.mjs|\.exe|\.cmd)?(?:["'`\s)\\]|$))/gm, to: "t4" },
  // Effect service keys are derived from the package name (`t3` -> `t4`); also the worktree branch prefix.
  { id: "cli", re: /(["'`])t3\//g, to: "$1t4/" },
  { id: "cli", re: new RegExp(`(?<![\\w@/.-])t3 (?=(?:${CLI_SUBCOMMANDS})\\b)`, "g"), to: "t4 " },
  // The same names inside regex literals (`\/t3$`, `node_modules\/t3\/`, `[\\/]t3\.exe`).
  { id: "cli", re: /(\\\/|\[\\\\\/\])t3(?![\w-])/g, to: "$1t4" },
  // The npm package directory (the server package is now named `t4`) and Windows paths.
  { id: "cli", re: /(node_modules\/|install\/cache\/)t3(?=\/)/g, to: "$1t4" },
  { id: "cli", re: /(\\\\)t3(?=\.(?:exe|cmd)\b)/g, to: "$1t4" },
  { id: "cli", re: /\\`t3\\`/g, to: "\\`t4\\`" },
  // The npm manifest's `bin.t3` key, `--filter=t3` / `--filter t3` workspace selectors, and Windows scheduled task name.
  { id: "cli", re: /(?<=bin\.)t3\b|(?<=\{ )t3(?=: Schema\.String)/g, to: "t4" },
  { id: "cli", re: /(--filter[= ])t3\b/g, to: "$1t4" },
  { id: "app-name", re: /(?<![\w/.@-])t3code(?=-\$\{|-PC-)/g, to: "t4code" },
  // Unquoted app identity in fixtures: `Application Support/t3code-v2`, `x-scheme-handler/t3code`,
  // CSP `t3code-dev:`, spinner window titles `⠋ t3code`, `/t3code-certificate-approvals.json`.
  {
    id: "app-name",
    re: /(?<=\/)t3code(?=-v2\b|-dev\b|-certificate)|(?<=x-scheme-handler\/)t3code\b|(?<=\s)t3code(?=-dev:)|(?<=[⠀-⣿] )t3code\b/g,
    to: "t4code",
  },
  // `t3@<version>` is left alone on purpose: it names upstream's npm package, and `t4` on npm is not ours.
  { id: "cli", re: /(?<![\w@/.-])t3 (?=\$\{|--help\b|is uninstalled\b|cli\b)/g, to: "t4 " },
  { id: "brand", re: /\bT3 home\b/g, to: "T4 home" },
  { id: "brand", re: /\bT3 team\b/g, to: "T4 team" },
  { id: "brand", re: /T3 Connect/g, to: "T4 Connect" },
  { id: "brand", re: /T3 Code/g, to: "T4 Code" },
  { id: "brand", re: /T3Code/g, to: "T4Code" },
];

const PATH_RULES = [
  { re: /com\.t3tools\.t3code/g, to: "com.example.t4code" },
  { re: /^scripts\/npm-launcher\/t3\.mjs$/, to: "scripts/npm-launcher/t4.mjs" },
];

const git = (...a) =>
  NodeChildProcess.execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const files = git("ls-files", "-z")
  .split("\0")
  .filter((f) => f && !EXCLUDED.some((re) => re.test(f)));

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);
const totals = new Map();
const report = [];

for (const file of files) {
  let text;
  try {
    const buf = NodeFS.readFileSync(file);
    if (isBinary(buf)) continue;
    text = buf.toString("utf8");
  } catch {
    continue;
  }
  let next = text;
  const hits = [];
  for (const rule of RULES) {
    next = next.replace(rule.re, (...m) => {
      const match = m[0];
      const replaced = rule.to.replace(/\$(\d)/g, (_, n) => m[Number(n)] ?? "");
      hits.push({ id: rule.id, from: match, to: replaced });
      return replaced;
    });
  }
  if (hits.length === 0) continue;
  for (const h of hits) totals.set(h.id, (totals.get(h.id) ?? 0) + 1);
  report.push({ file, hits });
  if (apply) NodeFS.writeFileSync(file, next);
}

const renames = [];
for (const file of git("ls-files", "-z").split("\0").filter(Boolean)) {
  if (EXCLUDED.some((re) => re.test(file))) continue;
  let target = file;
  for (const rule of PATH_RULES) target = target.replace(rule.re, rule.to);
  if (target !== file && NodeFS.existsSync(file)) renames.push([file, target]);
}
if (apply) for (const [from, to] of renames) git("mv", from, to);

const lines = [`# Rebrand ${apply ? "applied" : "dry run"}`, ""];
lines.push(`Files changed: ${report.length}`, "");
for (const [id, n] of [...totals].sort()) lines.push(`- ${id}: ${n}`);
lines.push("", "## Path renames", ...renames.map(([a, b]) => `- ${a} -> ${b}`));
const byRule = new Map();
for (const { file, hits } of report)
  for (const h of hits) {
    const key = `${h.id}\t${h.from} -> ${h.to}`;
    const entry = byRule.get(key) ?? new Set();
    entry.add(file);
    byRule.set(key, entry);
  }
lines.push("", "## Distinct replacements (count, sample files)");
for (const [key, set] of [...byRule].sort()) {
  const [id, change] = key.split("\t");
  const sample = [...set].slice(0, 4).join(", ");
  lines.push(`- [${id}] \`${change}\` x${set.size} — ${sample}${set.size > 4 ? ", …" : ""}`);
}
lines.push("", "## Files", ...report.map(({ file, hits }) => `- ${file} (${hits.length})`));
const out = lines.join("\n") + "\n";
if (reportPath) NodeFS.writeFileSync(reportPath, out);
else process.stdout.write(out);
console.error(
  `${apply ? "Applied" : "Dry run"}: ${report.length} files, ${renames.length} path renames.`,
);
