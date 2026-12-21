# Local Supabase for Afterhours

This is a separate PostgreSQL/Auth instance in Docker. No hosted project linking or production credentials are needed. Use Node 22.23.4 and keep Docker Desktop running.

One-time setup from the repository root:

```sh
npm ci
docker network create -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 afterhours-local
```

If that network already exists, reuse it. On macOS, if Docker is installed but the terminal cannot find it, open a new terminal or run `export PATH="$HOME/.docker/bin:$PATH"`.

Start and test:

```sh
npm run db:local:start
npm run test:e2e:local
```

The first start downloads Docker images and applies all room migrations to a new database. Later starts retain local data. Studio is available at http://127.0.0.1:54323 while running. The API uses port 54321 and PostgreSQL uses 54322.

**Observed CLI limitation:** with Supabase CLI 3.6.0 and Docker Desktop 29.10.1, the network's localhost binding option was not honored: Docker published ports on `0.0.0.0` and `[::]`. The stack was stopped after verification, preserving data. Run it only on a trusted network with appropriate host firewall protection, and stop it when finished. Do not assume that a localhost URL means the service is accessible only from this laptop. A reproducible loopback-only binding solution remains unresolved; do not expose this stack to an untrusted network.

The test runner reads local API keys directly from `supabase status`, checks that its API address is loopback, and passes credentials to child processes without printing them or writing an environment file. It overrides E2E credentials in the child process and does not change the app's existing `.env` files. `npm run test:e2e` still uses the HTTP fixture unless E2E credentials are explicitly supplied.

Anonymous sign-ins are enabled, with a higher **local-only** rate limit for independent test identities. Unused Realtime, Storage, Edge Functions, SMTP and analytics services are disabled. PostgreSQL 17 is configured locally; compare the hosted database version before relying on this setup for future version-specific migrations.

Stop without deleting local data:

```sh
npm run db:local:stop
```

Do not use database reset commands on a local database containing work you want to keep. Browser tests create local anonymous users and rooms. The database authorization/concurrency test removes only its own newly created users (and their room via existing foreign-key cascades).

See [browser testing](../e2e/README.md) and the [official local development guide](https://supabase.com/docs/guides/local-development).

## Testing the durable schema

With `initdb`, `pg_ctl` and `psql` on PATH, run `npm run test:database` as a non-root user. This starts a fresh cluster on a private Unix socket, stubs the Auth users table and roles, applies every migration in order, runs [transactional checks](tests/durable.sql) and removes only the generated cluster. It ignores app connection settings. The [durable migration](migrations/20261221084204_durable_rooms.sql) keeps existing rooms temporary. Check custom anonymous-user deletion jobs before rollout. Deleting an owner account cascades to its persistent rooms.
