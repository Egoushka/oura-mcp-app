import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { METRICS } from "./db.ts"
import { redact } from "./doctor.ts"

const root = import.meta.dirname
const built = fs.existsSync(path.join(root, "dist", "main.js")) && fs.existsSync(path.join(root, "dist", "mcp-app.html"))

function run(env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, "doctor.ts")], {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (out += d))
    child.on("close", (code) => resolve({ code, out }))
  })
}

// Just enough of the Postgres wire protocol (simple query) for doctor's two statements.
function fakePostgres(columns: string[]): Promise<net.Server> {
  const msg = (type: string, body: Buffer) => {
    const head = Buffer.alloc(5)
    head.write(type, 0)
    head.writeInt32BE(body.length + 4, 1)
    return Buffer.concat([head, body])
  }
  const cstr = (s: string) => Buffer.from(`${s}\0`)
  const ready = msg("Z", Buffer.from("I"))
  const server = net.createServer((socket) => {
    let started = false
    socket.on("error", () => {})
    socket.on("data", (data: Buffer) => {
      if (!started) {
        if (data.readInt32BE(4) === 80877103) return void socket.write("N") // SSLRequest
        started = true
        return void socket.write(Buffer.concat([msg("R", Buffer.alloc(4)), ready]))
      }
      if (data[0] !== 0x51) return void socket.end() // anything but a simple Query
      const sql = data.subarray(5).toString()
      const rows = sql.includes("information_schema") ? columns : ["1"]
      const desc = Buffer.alloc(2)
      desc.writeInt16BE(1)
      const field = Buffer.concat([cstr("column_name"), Buffer.alloc(18)])
      const out = [msg("T", Buffer.concat([desc, field]))]
      for (const row of rows) {
        const cell = Buffer.from(row)
        const head = Buffer.alloc(6)
        head.writeInt16BE(1)
        head.writeInt32BE(cell.length, 2)
        out.push(msg("D", Buffer.concat([head, cell])))
      }
      out.push(msg("C", cstr(`SELECT ${rows.length}`)), ready)
      socket.write(Buffer.concat(out))
    })
  })
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)))
}

test("planted secrets never reach the report, and a failed check exits 1", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-home-"))
  const secrets = [
    "Sup3rSecretPassw0rd",
    "ghp_PlantedFakeToken0123456789abcdef",
    "sk-plantedfakekey0123456789",
    "db.planted-warehouse.lab",
    "oura.planted-node.ts.net",
    "100.64.7.9",
    "192.168.50.20",
    "10.9.8.7",
    "planted_role",
  ]
  const { code, out } = await run({
    HOME: home,
    DATABASE_URL: "postgres://planted_role:Sup3rSecretPassw0rd@db.planted-warehouse.lab:5432/oura",
    ALLOWED_HOSTS: "oura.planted-node.ts.net,100.64.7.9",
    OURA_TOKEN: "ghp_PlantedFakeToken0123456789abcdef",
    OPENAI_API_KEY: "sk-plantedfakekey0123456789",
    SOME_PEER: "192.168.50.20 10.9.8.7",
    DB_CONNECT_TIMEOUT_MS: "3000",
  })
  assert.equal(code, 1, out)
  for (const secret of secrets) assert.ok(!out.includes(secret), `report leaked ${secret}:\n${out}`)
  assert.ok(!out.includes(home), "home directory not shortened")
  for (const heading of ["## Tool", "## Platform", "## Configuration", "## Checks"]) assert.ok(out.includes(heading), heading)
  assert.match(out, /- DATABASE_URL: set/)
  assert.match(out, /- \[fail\] database-connect:/)
})

test("an unset DATABASE_URL fails the database checks and names them", async () => {
  const { code, out } = await run({})
  assert.equal(code, 1, out)
  assert.match(out, /- DATABASE_URL: unset/)
  assert.match(out, /- \[fail\] database-url: DATABASE_URL is not set/)
})

test("redact covers each shape the contract lists", () => {
  const input = [
    "home /home/alice/code and /Users/bob/code",
    "url https://user:pw@example.com/x",
    "tokens eyJhbGciOi.eyJzdWIiOi.sig and ghp_abcdefghijklmnop and sk-abcdefghijklmnop",
    "long Abcdefghij0123456789Abcdefghij0123",
    "hosts a.lab b.example.ts.net 172.20.1.1 169.254.1.1 fd12:3456:789a::1",
  ].join("\n")
  const out = redact(input)
  for (const leaked of ["alice", "bob", "user:pw", "eyJhbGciOi", "ghp_abc", "sk-abc", "Abcdefghij0123", "a.lab", "ts.net", "172.20", "169.254", "fd12"]) {
    assert.ok(!out.includes(leaked), `${leaked} survived:\n${out}`)
  }
  assert.ok(out.includes("https://<redacted>@example.com/x"))
})

test("all checks pass against a warehouse with the expected columns", { skip: !built && "run npm run build first" }, async () => {
  const server = await fakePostgres(Object.values(METRICS).map((m) => m.column))
  try {
    const { port } = server.address() as net.AddressInfo
    const { code, out } = await run({ DATABASE_URL: `postgres://reader:pw@127.0.0.1:${port}/oura` })
    assert.equal(code, 0, out)
    assert.ok(!out.includes("[fail]"), out)
  } finally {
    server.close()
  }
})

test("a warehouse missing a column exits 1 and names it", { skip: !built && "run npm run build first" }, async () => {
  const columns = Object.values(METRICS).map((m) => m.column).filter((c) => c !== "steps")
  const server = await fakePostgres(columns)
  try {
    const { port } = server.address() as net.AddressInfo
    const { code, out } = await run({ DATABASE_URL: `postgres://reader:pw@127.0.0.1:${port}/oura` })
    assert.equal(code, 1, out)
    assert.match(out, /\[fail\] database-schema: table daily lacks: steps/)
  } finally {
    server.close()
  }
})
