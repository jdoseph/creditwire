# creditwire

creditwire is a read-only MCP server for your own credit report. Connect it to Claude Desktop, claude.ai, Cursor, ChatGPT or any other MCP client, then ask things like "why did my score drop 30 points?" or "what's still dinging me?". It reads report data from a provider, works out utilization, inquiries, late payments, collections and account age, and tells the model what changed between two pulls. It cannot file disputes, order new reports or change anything on your accounts. The shape is borrowed from [Ledgerwire](https://ledgerwire.io), which does the same for bank data.

It ships with a fixture provider full of clearly labeled fictional data, so you can try every tool without credentials. The real adapter targets [Array](https://array.com) and needs partner credentials (see [Compliance notes](#compliance-notes)).

> Educational information from your report data, not financial advice. Not a credit repair service. Not legal advice.

## Quickstart

Requires Node 20 or newer.

```sh
git clone https://github.com/jdoseph/creditwire.git
cd creditwire
npm install
npm run build
```

With no configuration the server uses the fixture provider (twelve monthly pulls, a score that drops about 30 points in the latest one). Every response says it is example data.

### Claude Desktop (stdio)

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "creditwire": {
      "command": "node",
      "args": ["/absolute/path/to/creditwire/dist/cli.js", "stdio"]
    }
  }
}
```

### Cursor (stdio)

Add the same block to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project).

### Claude Code (stdio)

```sh
claude mcp add creditwire -- node /absolute/path/to/creditwire/dist/cli.js stdio
```

### claude.ai and ChatGPT (streamable HTTP)

Remote clients need an HTTPS URL they can reach. Run the HTTP server, put a TLS-terminating reverse proxy or tunnel in front of it, and give the client a bearer token.

```sh
node dist/cli.js token create --label claude-ai    # prints the token once
node dist/cli.js http --port 8787                  # serves http://127.0.0.1:8787/mcp
```

The client sends `Authorization: Bearer <token>`. Clients that only support OAuth cannot connect yet; see the [roadmap](#roadmap). Check which tokens exist or revoke one with `token list` and `token revoke <id>`.

### Using Array

```sh
export CREDITWIRE_PROVIDER=array
export ARRAY_ENV=sandbox            # or production
export ARRAY_CLIENT_TOKEN=...       # server-side client token
export ARRAY_REPORT_KEY=...         # from your order call
export ARRAY_DISPLAY_TOKEN=...      # from your order call
```

This adapter has never run against a real Array account. See the warning in [Compliance notes](#compliance-notes).

## Tools

All twelve tools are read-only and carry the MCP annotations `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`.

| Tool | Answers |
| --- | --- |
| `get_scores` | Score per bureau and model, with the bureau's reason factors |
| `score_history` | Score over time per bureau, with min, max and net change |
| `explain_score_change` | Diffs two pulls and ranks likely drivers: utilization, new hard inquiries, new late payments, new collections, account age |
| `list_snapshots` | Which report pulls exist |
| `list_accounts` | Tradelines, filterable by open or closed |
| `get_account` | One tradeline with 24 months of payment history |
| `utilization_summary` | Overall and per-card utilization, and what paying down to 30% or 10% would take |
| `negative_items` | Late payments, charge-offs, collections, public records |
| `hard_inquiries` | Hard inquiries in the last 24 months and when each ages off |
| `upcoming_dropoffs` | Negative items and inquiries that will leave the report within N months, plus closed accounts in good standing aging off after 10 years |
| `account_age_summary` | Average, oldest and newest open account |
| `data_sources` | Which provider is in use, last pull date, and what is not exposed |

Explanations are computed from the report data. Only the observed score change is a number; drivers are ranked as high, medium or low impact by a heuristic, and the server never invents point values. It does not model the scoring formula.

## Security model

- **Read-only by construction.** The provider interface has two methods, `listSnapshots` and `getSnapshot`. There is no code path that disputes, orders, or writes. A test pins the tool names and annotations so a mutating tool cannot be added by accident.
- **Minimal data.** The report model has no SSN, date of birth or address, and no full account numbers.
- **Tokens are hashed.** Bearer tokens are 32 random bytes. Only a SHA-256 hash, a label and timestamps are stored, in `~/.creditwire/tokens.json` (mode 0600, override with `CREDITWIRE_HOME`). The plaintext is shown once at creation. Verification uses a constant-time compare and revoked tokens fail immediately.
- **HTTP hardening.** The server binds to 127.0.0.1 and refuses other addresses unless you pass `--allow-remote`. Loopback is matched exactly (`localhost`, `::1`, or a real `127.0.0.0/8` IPv4 address; lookalikes such as `127.evil.com` are rejected). Browser `Origin` headers must be http(s) loopback unless listed in `CREDITWIRE_ALLOWED_ORIGINS`. The `Host` header must also be loopback or listed in `CREDITWIRE_ALLOWED_HOSTS` (comma-separated hostnames) to defeat DNS rebinding, including for `/healthz`; with `--allow-remote` the Host check is skipped but bearer auth still applies. Request bodies are capped at 1 MB. `/healthz` is the only unauthenticated route and returns `{"ok":true}`. The server speaks plain HTTP, so terminate TLS in front of it.
- **No report contents in logs.** Logs go to stderr and contain only startup lines, request method, path and status, and auth failures (missing, invalid or revoked token; never the token or header value). A test runs the stdio server and checks that creditor names never reach stderr.
- **The model provider sees your data.** Whatever a tool returns is sent to the AI service behind your client. Read that service's retention and training settings before you connect a real report.

## Compliance notes

This is a summary of what I found, not legal advice.

- **Why a person can pull their own report.** The Fair Credit Reporting Act lets a consumer get their own file from a consumer reporting agency (15 U.S.C. §1681g), including a free report from each nationwide bureau through [annualcreditreport.com](https://www.annualcreditreport.com) (§1681j). Scores are not part of the free disclosure and are sold or provided separately. A bureau may also release a report on the consumer's written instructions (§1681b(a)(2)), which is the basis aggregators rely on when you authorize them.
- **Permissible purpose.** Without a consumer's own authorization, a report can be furnished only for listed purposes such as credit, insurance or employment. creditwire does not pull anything itself, so it does not decide purpose. The provider and your authorization to it do.
- **Array is B2B.** Array sells embedded credit products to companies, and the developer docs sit behind a password. An individual cannot just sign up for an API key; you need a partner agreement, and Array and the bureaus will have their own terms about who may receive reports and how they are stored. Check those before running this against real data.
- **Single user, self-hosted.** creditwire is built for one person running it for themselves. Running it as a hosted service for other people would raise separate issues: provider agreements, data-security duties under the Gramm-Leach-Bliley Act and state privacy laws, breach notification, and possibly the Credit Repair Organizations Act if you charge to help people improve scores.
- **Disputes stay out.** The right to dispute an error (§1681i) is deliberately not wired in. If an explanation points at something wrong, dispute it with the bureau directly.
- **Array adapter status.** The mapper in `src/providers/array-mapper.ts` is written against an assumed report shape. Publicly verifiable facts are only the hosts, the auth header names and the `reportKey` and `displayToken` parameters on `GET /api/report/v2`. Expect to adjust the mapper once you can read Array's reference.

## Prior art

- [zavora-ai/mcp-credit-bureau](https://github.com/zavora-ai/mcp-credit-bureau) is a simulated credit bureau for bank agents. Its 14 tools include permissible-purpose-gated pulls that record hard inquiries and FCRA disputes, over fictitious consumers. It sits on the lender side; creditwire sits on the consumer side and is read-only.
- [Credit Karma's official MCP server](https://mcpservers.org/servers/credit-karma-mcp) (`https://anthropic.mcp.creditkarma.com/mcp`) lets assistants reference a member's credit picture. It is listed as official, but I could not verify its authentication or tool list. It is hosted and tied to a Credit Karma account; creditwire is self-hosted and provider-agnostic.
- [Ledgerwire](https://ledgerwire.io) is the model for this project: a read-only bank-data MCP over Quiltt, with OAuth 2.1 for remote clients and revocable bearer tokens.
- Credit data providers I looked at: [Array](https://array.com/developers) (consumer-permissioned, embedded, sandbox host at `sandbox.array.io`, docs gated), plus lender-oriented APIs such as [Experian Connect](https://connectapi.experian.com/) and [CRS Credit API](https://crscreditapi.com). I did not sign up for any of them.

## Roadmap

- OAuth 2.1 with dynamic client registration, so claude.ai and ChatGPT can connect without a pasted token.
- Verify and finish the Array mapper against real sandbox data; add a recorded, scrubbed sample.
- More providers behind the same interface (a bureau-direct adapter, a CSV or PDF import of an annualcreditreport.com download).
- Score-factor explanations for FICO Score 9 and VantageScore 4.0.
- Optional encryption at rest for cached snapshots.

## Development

```sh
npm run typecheck
npm test        # builds first, then runs unit tests and real-MCP-client tests over memory, stdio and HTTP
npm run smoke   # real MCP client against the built stdio server: lists tools, calls three
```

## License

MIT
