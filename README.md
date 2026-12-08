<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/banner-dark.svg">
  <img alt="oura-mcp-app: An MCP App that answers in chat with an interactive Oura Ring trend chart, read from your own Postgres warehouse." src=".github/readme/banner-light.svg" width="100%">
</picture>

<p>
  <a href="https://github.com/Egoushka/oura-mcp-app/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Egoushka/oura-mcp-app/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-5f5a51"></a>
</p>

An MCP App that answers in chat with an interactive Oura Ring trend chart, read from your own Postgres warehouse.

If you keep your Oura data in your own database, asking a chat model about it usually gets you a table of numbers or
prose. This server gives the model one tool, `oura_trend`, that returns the daily series and a chart: hosts that
implement [MCP Apps](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/) draw the chart inline, and hosts
that do not still get a one-line text summary from the same call.

<img alt="The oura_trend chart as an MCP Apps host renders it: sleep score, last 30 days, generated sample data" src=".github/readme/demo.png" width="100%">

<sub>A real render: the built server on <code>main</code> answering <code>oura_trend(sleep_score, 30)</code> from a Postgres <code>daily</code> table filled with 90 days of generated sample data, its UI resource shown in a minimal MCP Apps host. Not my health data.</sub>

## Quickstart

This needs Node.js 24 or newer and nothing else: it builds the server and runs its tests, which start it twice, check
the network guards and check the `npm run doctor` report. No database and no Oura account.

```sh
git clone https://github.com/Egoushka/oura-mcp-app && cd oura-mcp-app
npm ci
npm run build
npm test
```

### Run it against your data

This part needs a Postgres database with the `daily` table (one row per day, a column per metric), which
[oura-platform](https://github.com/Egoushka/oura-platform) fills from the Oura API, and an MCP client:

```text
DATABASE_URL="postgres://<user>:<password>@<host>:5432/<database>" npm start
# Oura MCP App listening on http://127.0.0.1:5010/mcp
```

Add `http://127.0.0.1:5010/mcp` to your client as a remote MCP server; the chart appears when the model calls
`oura_trend`. To reach it from another machine, set `HOST=0.0.0.0` and list the name clients use in `ALLOWED_HOSTS`
([Network exposure](docs/guide/reference.md#network-exposure)). The [quickstart guide](docs/guide/quickstart.md) also
calls the tool once with `curl`.

## What it does

- **One tool, eight metrics.** `oura_trend(metric, days)` reads `sleep_score`, `readiness_score`, `activity_score`,
  `hrv_avg`, `rhr_lowest`, `temp_deviation`, `spo2_avg` or `steps` for the last 2 to 365 days from the `daily` table.
- **Chart and text from one call.** The result carries the series as structured content and a summary line (latest,
  average, range) as text, so hosts without MCP Apps still get an answer.
- **Switches without another model turn.** The chart's metric menu and 7/30/90-day buttons call the tool directly
  over the host bridge.
- **Read-only, guarded by default.** Column names come from a fixed map, never from tool input. The server listens on
  `127.0.0.1` unless you set `HOST`, refuses a `Host` header outside `ALLOWED_HOSTS` (DNS rebinding) and sends no CORS
  headers; `npm test` checks all three.

## What it does not do

- It has no authentication and returns health data: keep it on loopback or a private network.
- It does not talk to the Oura API or fill the database; [oura-platform](https://github.com/Egoushka/oura-platform)
  does that.
- No test exercises the tool or the chart yet; `npm test` covers the HTTP guards and the doctor report ([status](docs/guide/status.md)).
- It is a personal data tool, not a medical device, and nothing it shows is medical advice.

## How it works

| File | Role |
|---|---|
| `server.ts` | `registerAppTool` with `_meta.ui.resourceUri`, plus `registerAppResource` serving the UI |
| `db.ts` | Read-only Postgres access; column names come from a fixed map |
| `main.ts` | Streamable HTTP transport, stateless (one server per request), and `/healthz` |
| `mcp-app.html` + `src/` | The UI, bundled by Vite into one inlined HTML file, the only resource a host fetches |

The app reads the host's theme and style variables, so it follows the client that renders it.

## Docs

- [Quickstart guide](docs/guide/quickstart.md) · [Reference](docs/guide/reference.md) · [Architecture](docs/guide/architecture.md)
- [Status](docs/guide/status.md) · [Troubleshooting](docs/guide/troubleshooting.md)
- Also published at <https://hrabovskyi.online/projects/oura-mcp-app/docs/>

## Contributing

Before committing, enable the hooks: `git config core.hooksPath .githooks`, then copy
`.private-terms.example` to `.private-terms` and list what must never appear here.

## Help and feedback

- **Something broke or surprised you:** [open an issue](https://github.com/Egoushka/oura-mcp-app/issues/new/choose)
  with the output of `npm run doctor` (it masks paths, hosts and secrets, and sends nothing anywhere) and the host
  you connected.
- **A question or an idea:** [Discussions](https://github.com/Egoushka/oura-mcp-app/discussions).
- **A security problem:** follow [SECURITY.md](SECURITY.md), not a public issue.

## Licence

Apache-2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE).

Not affiliated with or endorsed by Oura; "Oura" is a trademark of its owner.
