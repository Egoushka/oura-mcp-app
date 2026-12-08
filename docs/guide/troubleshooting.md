---
title: "Troubleshooting"
description: "Fix the failures Oura MCP App reports: 403 from another machine, 406, a database error, a missing build, an unhealthy container and an empty chart."
order: 5
section: "Guides"
---

Each problem below is a message or behaviour you can see, found in the source or in [selftest.sh](../../selftest.sh). A tool call that fails still returns HTTP 200 with `"isError":true`; the other problems are HTTP errors or a message from the process.

## HTTP 403 from a client on another machine

The server refuses any request whose `Host` header is not a loopback name and not in `ALLOWED_HOSTS`. This is the guard against DNS rebinding ([main.ts](../../main.ts)). A client that connects with a name such as `oura.internal` gets 403 until you list the name.

Set `ALLOWED_HOSTS` to the names clients use, comma-separated, without ports:

```bash title="Allow one extra name"
ALLOWED_HOSTS=oura.internal HOST=0.0.0.0 DATABASE_URL="postgres://<user>:<password>@<host>:5432/<database>" npm start
```

With the default `HOST=127.0.0.1`, only this machine can connect at all, so a client elsewhere also needs `HOST=0.0.0.0` (the Docker image already sets it). Listing a name is not authentication: keep the port on a private network ([Network exposure](reference.md#network-exposure)).

## Connection refused on port 5010

The server listens on `HOST`, default `127.0.0.1`, and on `PORT`, default 5010. From another machine, or from outside a container, nothing answers until you set `HOST=0.0.0.0`. In a container publish the port (`-p 5010:5010`). Check the process first:

```bash title="Health check"
curl -s http://127.0.0.1:5010/healthz
```

`{"status":"ok"}` means the process is up.

## `Failed to start:` and the process exits

`main.ts` prints `Failed to start:` with the error and exits with status 1 when `listen` fails. The usual cause is that `PORT` is already in use. Set another `PORT`, or stop the other process.

## HTTP 406 `Not Acceptable`

The reply is `Not Acceptable: Client must accept both application/json and text/event-stream`. Send both types in the `Accept` header:

```text title="Accept header"
Accept: application/json, text/event-stream
```

## `Input validation error`

The tool call came back with `isError` and this text. `metric` must be one of the [eight metrics](reference.md#metrics) and `days` a whole number from 2 to 365. Both have defaults (`sleep_score`, 30), so leave one out rather than send a wrong value.

## `connect ECONNREFUSED` or another database error

Nothing connects to the database until the first tool call, so a wrong `DATABASE_URL` shows only then. The text is node-postgres's own message and the call returns it as an `isError` result. Check these:

- the host and port in `DATABASE_URL` accept connections from the machine that runs the server (in a container, `127.0.0.1` is the container, not your host);
- the user and password are right;
- the connection attempt stops after 5 seconds, so a host that drops packets fails after that time ([db.ts](../../db.ts)).

If the connection works but one metric fails, the `daily` table lacks that metric's column. The query reads only the column asked for, so the other metrics still work ([The daily table](reference.md#the-daily-table)).

## HTTP 500 `Internal server error`

The reply is the JSON-RPC error `-32603`. It means connecting the server or handling the request threw before a reply started. The cause is on the server's stderr after `MCP error:`. A failing tool handler does not come here: it returns an `isError` result.

## `bun: not found` during `npm run build`

`npm run build` bundles the server with `bun build` ([package.json](../../package.json)). Install [Bun](https://bun.sh/) and run it again. Node alone runs the built server, but it cannot build it.

## `docker build` fails on `COPY dist`

The Dockerfile copies `dist/` and builds nothing. Run `npm run build` first, then `docker build -t oura-mcp-app .`.

## The container is reported unhealthy

The image's healthcheck fetches `http://127.0.0.1:5010/healthz` whatever `PORT` says. If you set `PORT` to another value, the check fails and the container shows as unhealthy. Leave `PORT` at 5010 and change the published port instead (`-p 8080:5010`).

## The chart does not appear

- The host must implement MCP Apps. A host that does not shows the text summary only. A comment in [server.ts](../../server.ts) names Claude Code and LibreChat as hosts that cannot render the app.
- The chart is read from `dist/mcp-app.html`. If `dist/` is missing, the resource read fails. Run `npm run build`. With `npm run dev`, run `npm run build:ui` once first.

## The chart says `No data in range.`, `Only one day in range.` or `Query failed.`

- `No data in range.`: the query returned no rows with a value for that metric in the last days. Check that `daily` is filled (oura-platform fills it) and try a longer range.
- `Only one day in range.`: the chart needs two points to draw a line.
- `Query failed.`: the app's call to `oura_trend` raised an error. The browser console has the error; the likely cause is the database, as above.
- `No data returned.`: the call succeeded but carried no `structuredContent`.

If the model's own first call fails, the app shows its controls over an empty chart and no message; call the tool again from the controls.

## Report a problem

Open an issue at <https://github.com/Egoushka/oura-mcp-app/issues/new/choose>. Include:

- the version (`version` in [package.json](../../package.json)) or the commit,
- your OS, the Node version, and whether you run the server directly or in a container,
- the command you ran, the request you sent and the full output,
- which MCP host you use, if the problem is the chart.

Remove `DATABASE_URL` and any health data from what you paste. To report a security problem, use GitHub private vulnerability reporting, as [SECURITY.md](../../SECURITY.md) says.
