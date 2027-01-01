# Shared packages for V1

This is a design review of the [common-public workspace](https://github.com/kaperkunde/common-public/tree/main/packages) and its 19 package READMEs. The names below use the `@kaperkunde/` scope. Check the published exports and peer versions when scaffolding. No dependencies have been installed yet.

## Start with these six

| Package | Reuse | Marrvelous owns |
| --- | --- | --- |
| [config](https://github.com/kaperkunde/common-public/tree/main/packages/config) | TypeScript, ESLint, Prettier, Vitest, Playwright and Renovate presets | Enforce PCP's framework-free core boundary and test Docker and Podman startup |
| [ui](https://github.com/kaperkunde/common-public/tree/main/packages/ui) | Tailwind v4 base, responsive gutters, safe areas, inputs, fields, buttons, dialogs and disclosures | Map design/tokens.css to a local theme. Compose the poster rows, import questions, version chooser and player. Check touch targets, focus and narrow screens |
| [next-kit](https://github.com/kaperkunde/common-public/tree/main/packages/next-kit) | Result, ActionState, guarded, file and form helpers, health checks and compatible Prisma helpers | SQLite adapter, migrations, authenticated range responses and media validation |
| [auth](https://github.com/kaperkunde/common-public/tree/main/packages/auth) | Better Auth mcpAuthPreset, OAuth 2.1 discovery, consent checks and sign-in form helpers | SQLite tables and lookups, administrator sign-in, device sessions, profile selection, PINs and role mapping |
| [mcp](https://github.com/kaperkunde/common-public/tree/main/packages/mcp) | defineTool, catalogue tests and compatible request, bearer and JWKS helpers from mcp/next | App Router adapter, tool definitions and current role checks. Use auth's discovery implementation once. Keep the same core operations behind the UI and MCP |
| [security](https://github.com/kaperkunde/common-public/tree/main/packages/security) | Rate limits, safe redirects, same-origin checks, secret boxes, redaction and bounded public fetches | Protect PIN attempts, persist the TMDB key securely, validate artwork and constrain filesystem access to approved roots |

## First integration test

Before building the full library, connect a real MCP client to the container through Better Auth using SQLite. Verify discovery, consent, token refresh and revocation. Check the installed MCP SDK and Zod peer versions together. Test that changing the active viewer cannot grant administrator access.

Use the same small import fixture from the UI and MCP. Compare proposed paths and outcomes. An authorized assistant can review, approve and execute the plan autonomously. A viewer cannot. A changed source invalidates the plan through either interface.

## Other packages

- **jobs, hasura** require a different database stack. Keep SQLite. Reuse the jobs design for deduplication, leases, heartbeats and recovery after a worker dies. Evaluate next-kit/scheduler for periodic maintenance only. Imports remain manual after setup.
- **jwt-auth** handles outbound service authentication. Better Auth covers incoming MCP authorization. TMDB uses the installation's own key.
- **ai, agent-sessions** support hosted model calls and coding sessions. External assistants can already match metadata through MCP.
- **pcpgg-protocol** provides a tunnel. V1 needs no relay.
- **legal, mail, kaido** become relevant if hosted legal documents, email or issue reporting enter scope.
- **stats, stripe, tokens, waitlist** add analytics, payments, Token Center or beta enrollment outside V1.

PCP's develop lockfile also references `@kaperkunde/backoff@0.1.0`. It is absent from the reviewed common-public main workspace. Verify its published API before adopting it for TMDB retries.

The private common repository covers infrastructure. ios-common targets Swift, and pcp-gg-common distributes PCP catalog items. None is needed in the web container.

Keep scanning, hashing, ffprobe, matching, safe file operations and browser playback in Marrvelous. Check shared exports before writing helpers. Propose generic improvements upstream when another application can use them.
