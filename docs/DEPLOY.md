# Deploy SiteLedger

This guide is the setup only. It does not create a hosting account, and nothing in this repository deploys the app by itself.

## What you need

- A machine that can run Docker
- PostgreSQL 16, either the compose service or a database you already run
- The two database URLs and the sign-in setting from `.env.example`

The passwords in `docker-compose.yml` and `.env.example` are local placeholders. Replace them before the app is reachable by anyone else. Do not commit a real `.env`.

## Run it locally with Docker

```bash
docker compose up -d --build
```

The app listens on port 43123. The container applies migrations when it starts. It does not load the example firms. To load them, run the seed against the same database:

```bash
docker compose exec app ./node_modules/.bin/prisma db seed
```

Open http://127.0.0.1:43123.

For day-to-day development you can still run only Postgres and start the app with `npm run dev`, as the README describes.

## Run it on a server

1. Build the image from the `Dockerfile`.
2. Point `DATABASE_URL` at the database owner and `APP_DATABASE_URL` at the `siteledger_app` role. The security migration creates that role with the local placeholder password. Change the password on the server.
3. Set `AUTH_EXPOSE_SIGNIN_TOKEN` to `false`. The sign-in page must not show the one-time token outside a local machine.
4. Put the app behind HTTPS. Sign-in sends a one-time token by email. This repository does not include a mail sender, so a real deployment needs one before people outside the office can sign in.
5. Keep Postgres backups. The audit log and the hash chains are the record of what changed.

Do not publish the database port. Do not reuse the placeholder passwords.

## What this step does not do

- It does not create a cloud account.
- It does not push an image to a registry.
- It does not send email.
- Redis, file storage, and background jobs are still later. The app runs without them.
