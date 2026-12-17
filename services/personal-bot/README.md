# Personal Meet bot pilot

The EzNoting account owns its schedules and recordings. A separate Chromium profile on the VPS stores the Google session used to enter Meet. The production allowlist limits this pilot to provisioned EzNoting accounts. A single worker processes one room at a time.

## Server

Build the Docker image on the VPS. Save the same random worker secret in the VPS file `worker.env` and the `PERSONAL_BOT_WORKER_SECRET` Worker secret. Set Cloudflare's `PERSONAL_BOT_PILOT_UIDS` to the comma-separated Firebase UIDs of pilot accounts. Keep the VPS environment file at mode 600. Store the Docker seccomp profile linked in the [Playwright Docker guide](https://playwright.dev/docs/docker) as `seccomp.json` next to the Compose file.

Create both `/var/lib/eznoting-personal-bot` and its `profiles` subdirectory with owner UID and GID 10001 and mode 700, then start the service with `sudo docker compose --env-file worker.env up -d --build`. The dashboard lists schedules under `/personal-bots`. Set `PERSONAL_BOT_API_URL` in `worker.env` only when using another trusted HTTPS route for this same endpoint.

## Link a pilot account

1. Copy the profile ID shown on the pilot page. Verify there is no active bot for the account.
2. Create `/var/lib/eznoting-personal-bot/profiles/<profile-id>` with owner UID and GID 10001 and mode 700. Start a temporary login container with that directory mounted at `/data/profiles/<profile-id>`, port `127.0.0.1:5901:5901`, the same seccomp profile, a random eight-character `PERSONAL_BOT_VNC_PASSWORD`, and the command `login <profile-id>`. Mount only this profile into the login container.
3. Use an SSH tunnel and a VNC client to open the session. The account owner signs in directly in Chromium and closes the browser. The login container closes automatically after 15 minutes.
4. Verify the Google account in Chromium before closing it. Run `sudo docker compose --env-file worker.env exec worker python3 /app/worker.py link <firebase-uid> <google-email>` as the VPS operator. Ask the organizer to invite that Google account.

A successful recording becomes an audio draft in the owner's EzNoting account. Use the meeting's existing transcription workflow for the draft. If a storage upload fails, the Ogg file remains under the VPS recording directory for recovery.
