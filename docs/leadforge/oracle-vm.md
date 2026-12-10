# Run the LeadForge portfolio backend on Oracle Always Free

For accounts that already have OCI access, this optional setup uses Vercel for the frontend, an Oracle Cloud Infrastructure (OCI) VM for Express, BullMQ, Redis, and Caddy, and a dedicated Supabase project for PostgreSQL, Auth, and private Storage. The worker keeps its existing job, retry, indexing, automation, and workspace-expiry behavior.

The [default public portfolio setup](public-portfolio.md) uses Render Free.

## Oracle VM and DNS

1. In your OCI **home region**, open **Compute → Instances → Create instance**. Use an **Always Free Eligible** Ubuntu ARM64 image and the `VM.Standard.A1.Flex` shape with **1 OCPU, 4 GB of RAM, and a 50 GB boot volume**. Verify the console labels the resources Always Free before creating them. Keep the tenancy on the Free Tier. If OCI reports insufficient capacity, check another availability domain in the same home region or retry later. Idle Always Free instances can be reclaimed. [Oracle Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
2. Attach a public IPv4 address and use an internet-routed public subnet. Allow inbound **TCP 80 and 443** for HTTP and HTTPS. Restrict **TCP 22** to the administrator's IP or network. Docker publishes only Caddy's ports. Leave ports 4000 and 6379 unexposed to the internet. [OCI public IPs](https://docs.oracle.com/en-us/iaas/Content/Network/Tasks/managingpublicIPs.htm) · [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)
3. Point a DNS hostname you control at the VM's public IP. Use an existing domain or a no-cost DNS subdomain. Configure `LEADFORGE_API_HOST` with the hostname alone. Caddy issues and renews the public certificate once DNS and ports 80 and 443 reach the VM. Keep Caddy directly reachable from clients so the verified client IP reaches Express for demo rate limits. [Caddy HTTPS](https://caddyserver.com/docs/automatic-https) · [Caddy proxy headers](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults)
4. Install Docker Engine and the Compose plugin for Ubuntu ARM64. On the VM, run `sudo docker compose version` to confirm Compose is installed. [Docker installation on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

## Supabase and Vercel

Choose the intended Vercel production origin and use a dedicated Supabase project near the VM. Follow the shared [Supabase setup](public-portfolio.md#supabase) to disable self-signups, configure the private bucket, apply migrations, and create the three database roles. Run `npm run demo:setup` from a trusted operator machine. Keep the admin database URL and operator passwords there. Use the same Supabase Session pooler on port 5432 for all three runtime connections and copy the project CA to the runtime configuration. [Supabase session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres#shared-pooler-session-mode) · [Supabase TLS](https://supabase.com/docs/guides/platform/ssl-enforcement)

Vercel serves a static Vite build using the existing `vercel.json`. Set `VITE_API_ORIGIN` to `https://<api-hostname>` before building, and set `APP_ORIGIN` on the VM to the exact Vercel production origin. See [Vercel build settings](public-portfolio.md#vercel) for install, build, output, and SPA routing settings.

## Configure and start the backend

From the repository root on the VM, copy the [environment template](../../deploy/oracle/runtime.env.example) and fill in `.env.oracle`. This file is ignored by Git and excluded from the image build. The API and worker receive separate database credentials and share the restricted provisioner credentials, Supabase settings, and rate-limit secret. Generate `DEMO_RATE_SECRET` with `openssl rand -hex 32`.

```bash
umask 077
cp deploy/oracle/runtime.env.example .env.oracle
chmod 600 .env.oracle
# Edit .env.oracle before starting the containers.
sudo docker compose --env-file .env.oracle -f deploy/oracle/compose.yaml config --quiet
sudo docker compose --env-file .env.oracle -f deploy/oracle/compose.yaml build api
sudo docker compose --env-file .env.oracle -f deploy/oracle/compose.yaml up -d --no-build --wait
sudo docker compose --env-file .env.oracle -f deploy/oracle/compose.yaml ps
curl -fsS "https://<api-hostname>/api/v1/health/ready"
```

The API and worker use the same Node image with separate startup commands. Redis uses a private Docker network and a named volume with append-only persistence and `noeviction`. Caddy stores its certificates in a named volume. The public demo uses sample generation and embeddings, simulated delivery, a two-hour lifetime, and a default cap of eight workspaces. [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)

## Verify before sharing

- Confirm HTTPS and the expected Vercel origin, then open two independent demo sessions. Review CRM changes, document search and citations, qualification, simulated delivery, opt-outs, and cross-workspace isolation.
- Restart the worker during a queued test and verify the work completes once. Check that the demo limit uses the real client IP and expiry clears temporary workspace data and Storage objects.
- Monitor the worker, Redis queue, VM disk and memory, and Supabase Free usage. Record the source commit used for deployment to make rollbacks repeatable. The local soak remains a separate release gate.

For updates, build the API image from the intended source commit and rerun `up -d --no-build --wait`. Preserve the named volumes during routine updates and review any migrations before rolling back an app image. Check worker logs with `sudo docker compose --env-file .env.oracle -f deploy/oracle/compose.yaml logs --tail=100 worker`.
