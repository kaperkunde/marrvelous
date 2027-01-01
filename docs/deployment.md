# First deployment to Bazzite

Follow [OpenCode's release workflow](https://github.com/kaperkunde/opencode-sessions-mcp/blob/main/.github/workflows/image.yml) and the [Common release helper](https://github.com/kaperkunde/common-public/tree/main/packages/config). GitHub publishes the artifacts. PCP runs the service. GitHub needs no host credentials.

1. Supply a Dockerfile, pnpm lockfile and package with a pinned packageManager, lint, typecheck and test scripts. The image must include cat, listen on 3000, persist app data under /state, and serve health before setup. Unauthenticated MCP requests must return 401 with OAuth discovery.
2. On main, checks gate the signed, attested amd64 and arm64 build. The release helper pins docs/pcp-service.yaml to its digest, checks anonymous reads and runs scripts/check-service.sh before promoting latest and pcp-service. If GHCR creates a private package, make the intended public image readable and rerun. Never install the unpinned source template.
3. Inspect the released definition with `docker run --rm ghcr.io/kaperkunde/marrvelous:pcp-service`. In PCP propose that digest as a service on Bazzite through register_server. Confirm the host, persistent storage, browser address and port in PCP before installation. Complete first-run setup on a trusted network, authorize /mcp through OAuth, then verify tools/list, browser access and restart persistence. Verify OAuth discovery works with PCP before considering registration complete.
4. Use the installed service's PCP update action for later releases. Publishing alone does not update the host.

## Storage constraint

PCP currently provisions named volumes only. A new media volume at /data is empty. It cannot see an existing Bazzite host directory. Use it for an isolated smoke test. Before a real import, arrange supported access to the existing media, such as a host-managed container with an explicit media mount and its OAuth MCP endpoint registered in PCP, or add approved host mount support to PCP. Do not copy or relocate the library as a deployment side effect.
