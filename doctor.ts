import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import pg from "pg"
import { METRICS } from "./db.ts"

// `npm run doctor`: one paste-able markdown report for a bug report. It sends nothing anywhere;
// the only network call is the database connection you configured, and its errors are redacted
// before printing. Exit 0 when every check passes, 1 when one fails.

const root = import.meta.dirname
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8")) as {
  name: string
  version: string
  engines?: { node?: string }
}

// Configuration the service reads. Only names and whether they are set are ever printed.
const SETTINGS = ["DATABASE_URL", "PORT", "HOST", "ALLOWED_HOSTS", "DB_CONNECT_TIMEOUT_MS"] as const

const PRIVATE_SUFFIXES = "lab|ts\\.net|internal|local|lan|home|corp|intranet|localdomain"

/** Strips what must not leave the machine. `literals` are exact values known to be private. */
export function redact(text: string, literals: string[] = []): string {
  let out = text
  // Credentials inside any URL.
  out = out.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1<redacted>@")
  // Database errors quote the role name.
  out = out.replace(/\b(user|role) "[^"]*"/g, '$1 "<redacted>"')
  // Values the caller knows are private, longest first so a password inside a URL goes whole.
  for (const value of [...new Set(literals)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.split(value).join("<redacted>")
  }
  // Home directories.
  const home = os.homedir()
  if (home && home !== "/") out = out.split(home).join("~")
  out = out.replace(/(?:\/home|\/Users)\/[^/\s:'"]+/g, "~").replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, "~")
  // Private and tailnet addresses: 10/8, 172.16/12, 192.168/16, 100.64/10, link-local, IPv6 ULA.
  out = out
    .replace(/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, "<private-address>")
    .replace(/\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/g, "<private-address>")
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, "<private-address>")
    .replace(/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, "<private-address>")
    .replace(/\b169\.254\.\d{1,3}\.\d{1,3}\b/g, "<private-address>")
    .replace(/\bf[cd][0-9a-f]{2}(?::[0-9a-f]{0,4}){2,7}\b/gi, "<private-address>")
  // Non-public host names.
  out = out.replace(new RegExp(`\\b(?:[a-z0-9-]+\\.)+(?:${PRIVATE_SUFFIXES})\\b`, "gi"), "<private-host>")
  // Token-shaped strings: well-known prefixes, JWTs, then any long mixed letter-and-digit run.
  out = out
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "<redacted-token>")
    .replace(/\b(?:gh[pousr]|github_pat|glpat|xox[abprs]|sk|pk|rk)[-_][A-Za-z0-9_-]{8,}/g, "<redacted-token>")
    .replace(/\b(?:AKIA|ASIA|AIza)[A-Za-z0-9_-]{12,}/g, "<redacted-token>")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, "<redacted-token>")
  return out
}

interface Check { name: string; ok: boolean; detail: string }

function commit(): string {
  try {
    return execFileSync("git", ["-C", root, "rev-parse", "--short=12", "HEAD"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    // A release tarball unpacks to <owner>-<repo>-<sha>.
    return /-([0-9a-f]{7,12})[0-9a-f]*$/.exec(path.basename(root))?.[1] ?? "unknown (not a git checkout)"
  }
}

function minNodeMajor(): number | undefined {
  const match = /(\d+)/.exec(manifest.engines?.node ?? "")
  return match ? Number(match[1]) : undefined
}

function envCheck(): Check[] {
  const checks: Check[] = []
  const wanted = minNodeMajor()
  const major = Number(process.versions.node.split(".")[0])
  checks.push({
    name: "node-version",
    ok: wanted === undefined || major >= wanted,
    detail: wanted === undefined ? `node ${process.versions.node}` : `node ${process.versions.node}, package.json wants >=${wanted}`,
  })
  const missing = ["dist/main.js", "dist/mcp-app.html"].filter((f) => !fs.existsSync(path.join(root, f)))
  checks.push({
    name: "build-output",
    ok: missing.length === 0,
    detail: missing.length === 0 ? "dist/main.js and dist/mcp-app.html present" : `missing ${missing.join(", ")}: run npm run build`,
  })
  const port = process.env.PORT
  const portOk = port === undefined || (/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)
  checks.push({ name: "port", ok: portOk, detail: portOk ? "PORT is unset or a valid port number" : "PORT is not a number from 1 to 65535" })
  return checks
}

async function databaseChecks(url: string | undefined): Promise<Check[]> {
  if (!url) {
    const detail = "DATABASE_URL is not set"
    return [
      { name: "database-url", ok: false, detail },
      { name: "database-connect", ok: false, detail: "needs DATABASE_URL" },
      { name: "database-schema", ok: false, detail: "needs DATABASE_URL" },
    ]
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return [
      { name: "database-url", ok: false, detail: "DATABASE_URL is not a valid URL" },
      { name: "database-connect", ok: false, detail: "needs a valid DATABASE_URL" },
      { name: "database-schema", ok: false, detail: "needs a valid DATABASE_URL" },
    ]
  }
  const schemeOk = parsed.protocol === "postgres:" || parsed.protocol === "postgresql:"
  const checks: Check[] = [
    { name: "database-url", ok: schemeOk, detail: schemeOk ? "DATABASE_URL is a postgres URL" : "DATABASE_URL must start with postgres:// or postgresql://" },
  ]
  const timeout = Number(process.env.DB_CONNECT_TIMEOUT_MS)
  const client = new pg.Client({
    connectionString: url,
    // derive: the service pool in db.ts fails fast the same way; DB_CONNECT_TIMEOUT_MS overrides it.
    connectionTimeoutMillis: Number.isFinite(timeout) && timeout > 0 ? timeout : 5_000,
  })
  // A refused or reset connection emits 'error' on the client as well as rejecting.
  client.on("error", () => {})
  try {
    await client.connect()
    checks.push({ name: "database-connect", ok: true, detail: "connected" })
  } catch (error) {
    const reason = error instanceof Error ? (("code" in error && error.code) || error.message) : String(error)
    checks.push({ name: "database-connect", ok: false, detail: `could not connect: ${String(reason)}` })
    checks.push({ name: "database-schema", ok: false, detail: "needs a database connection" })
    return checks
  }
  try {
    const { rows } = await client.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_name = 'daily'",
    )
    const have = new Set(rows.map((r) => r.column_name))
    const missing = Object.values(METRICS).map((m) => m.column).filter((c) => !have.has(c))
    checks.push({
      name: "database-schema",
      ok: missing.length === 0,
      detail: missing.length === 0 ? "table daily has every metric column" : `table daily lacks: ${missing.join(", ") || "all columns"}`,
    })
  } catch (error) {
    checks.push({ name: "database-schema", ok: false, detail: `query failed: ${error instanceof Error ? error.message : String(error)}` })
  } finally {
    await client.end().catch(() => {})
  }
  return checks
}

/** Known-private values from the environment, for exact-match redaction. */
function privateLiterals(): string[] {
  const values = [os.hostname()]
  const url = process.env.DATABASE_URL
  if (url) {
    values.push(url)
    try {
      const u = new URL(url)
      values.push(decodeURIComponent(u.password), u.password, u.hostname)
    } catch {
      // Not a URL: the whole value is already listed.
    }
  }
  values.push(...(process.env.ALLOWED_HOSTS?.split(",").map((h) => h.trim()) ?? []))
  const loopback = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])
  return values.filter((v) => v && !loopback.has(v))
}

export async function report(): Promise<{ text: string; ok: boolean }> {
  const checks = [...envCheck(), ...(await databaseChecks(process.env.DATABASE_URL))]
  const lines = [
    `# ${manifest.name} doctor`,
    "",
    "## Tool",
    `- name: ${manifest.name}`,
    `- version: ${manifest.version}`,
    `- commit: ${commit()}`,
    "",
    "## Platform",
    `- os: ${os.type()} ${os.release()}`,
    `- arch: ${process.arch}`,
    `- runtime: node ${process.versions.node}`,
    "",
    "## Configuration",
    ...SETTINGS.map((name) => `- ${name}: ${process.env[name] ? "set" : "unset"}`),
    "",
    "## Checks",
    ...checks.map((c) => `- [${c.ok ? "ok" : "fail"}] ${c.name}: ${c.detail}`),
    "",
  ]
  return { text: redact(lines.join("\n"), privateLiterals()), ok: checks.every((c) => c.ok) }
}

if (import.meta.main) {
  const { text, ok } = await report()
  process.stdout.write(text)
  process.exit(ok ? 0 : 1)
}
