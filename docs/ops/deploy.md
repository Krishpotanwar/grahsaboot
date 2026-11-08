# Deploying GrahSaboot

The app is one Cloudflare Worker, `grahsaboot`, serving the built site from `dist/` (static assets) and `/api/tle`. Its address
is https://grahsaboot.in (a Custom Domain: `routes` in `wrangler.jsonc`). https://www.grahsaboot.in is a second Custom Domain of the
same Worker and serves nothing: it answers every path, plain http included, with a permanent 301 to the same path and query on
https://grahsaboot.in. The first address, https://grahsaboot.grahsaboot.workers.dev,
stays on and answers every path, except the fingerprinted files under `/assets/` and `/gallery/`, with a permanent 301 to the same path and query on the own domain. Pushing to GitHub deploys
nothing; a deploy is a command, run by the owner (or by someone the owner told to, for that deploy).

## One time

`npx wrangler login` on the machine that deploys (browser approval). The zone `grahsaboot.in` must be on the same Cloudflare
account as the Worker (the registrar's nameservers pointed at Cloudflare); the deploy then attaches the hostnames from `routes`
(the apex and `www`), creating the DNS record and the certificate of each.
Nothing else is needed: the Worker has no secrets and no variables today (`wrangler.jsonc` has no `vars` and no cron trigger).

## Each deploy

1. `npm run tle:snapshot` so the bundled orbit snapshot (`public/tle-snapshot.json`) is fresh. At most once every 2 hours:
   CelesTrak answers a repeat with 403. Commit the changed file if it changed.
2. `npm run deploy`. It runs `npm run check` (types, unit and database tests, the build without accounts and its bundle and
   content security policy guards, then the build with accounts and its guards) and then `wrangler deploy`. Never deploy
   straight after `npm run e2e` without it: the e2e builds into `dist-e2e/` and `dist-accounts-e2e/`, but only `check` rebuilds
   `dist/`.
   Before the first deploy of this version (it adds the Custom Domain, the 301 from the old address, the move from plain http and
   the gallery), the zone `grahsaboot.in` shows Active in Cloudflare. Right after `npm run deploy`, look first with
   `curl -sI https://grahsaboot.in/`, before any browser (a browser keeps a 301 it has seen): it must answer 200 with no `location`
   line. Then open https://grahsaboot.in/ in a browser: it must show the page with a valid certificate. If either fails, roll back
   at once. The 301 carries no cache lifetime, so a browser that was moved keeps the move, and a rollback does not undo that.
   The first deploy that carries the `www` route creates its record and certificate (look for `www.grahsaboot.in` in the deploy
   output), and the new hostname can take a few minutes to answer over https: a certificate error or a missing record on `www` in
   that time is the wait, not a fault, so look again before rolling back (the apex must answer 200 throughout).
3. Smoke the live site (below). On a failure, roll back at once.

`npm run deploy` always ships the build WITHOUT accounts. Switching accounts on is a different, owner-only procedure
(`docs/ops/accounts-test.md`, section D); never run `npm run deploy` for it.

## Smoke checklist

- On https://grahsaboot.in, every route answers 200 with HTML: `/`, `/new`, `/limits`, `/privacy`, `/explore?lat=18.99135&lon=73.06575&name=Navi%20Mumbai%20airport`,
  and an unknown path such as `/i/anything` (the Worker gives it the home page). Not `/api/*`.
- The old address moves: `curl -sI https://grahsaboot.grahsaboot.workers.dev/explore` answers `301` with
  `location: https://grahsaboot.in/explore` (every path does, `/api/tle` too, and the query is kept), while a hashed file under
  `/assets/` (one the page's HTML names) is still answered 200 there, not moved. `curl -sI https://grahsaboot.in/ | grep -i content-security-policy`
  prints the policy: the headers survive the Worker running first. That was seen under local `wrangler dev` and is not yet
  checked in production: look at the first deploy.
- `curl -sI http://grahsaboot.in/explore` answers 301 with `location: https://grahsaboot.in/explore`. Not yet seen in production:
  if https://grahsaboot.in/ ever answers 301, roll back at once.
- `curl -sI https://www.grahsaboot.in/` answers `301` with `location: https://grahsaboot.in/`, and
  `curl -sI "https://www.grahsaboot.in/explore?lat=18.99135&lon=73.06575"` keeps the path and the query in its `location`.
  `curl -sI http://www.grahsaboot.in/explore` moves to `https://grahsaboot.in/explore` in this one step. Not yet seen in production:
  if https://grahsaboot.in/ itself answers 301 after this deploy, the www rule is matching the apex: roll back at once.
- The fingerprinted files are kept for a year: `curl -sI` one gallery picture (a `file` of `src/data/gallery-frames.ts`, under
  `/gallery/`) and one hashed file under `/assets/` (one the page's HTML names) each print `cache-control: public, max-age=31536000,
  immutable`, once, while `curl -sI https://grahsaboot.in/` still prints `max-age=0, must-revalidate`. On the old address a gallery
  picture is answered 200 there, not moved, like a hashed file. A name under those two folders that is not there
  (`/gallery/gerd-ethiopia/nope.webp`, `/assets/Gone-12345678.js`) is a real 404 with no body, never the home page; because the rule
  goes by the path, that 404 carries the same year-long header too (a browser may keep it for that name). All of it was seen under
  local `wrangler dev` (the old address with `--local-upstream grahsaboot.grahsaboot.workers.dev`) and is not yet checked in
  production: look at the first deploy.
- `/robots.txt` and `/sitemap.xml` answer with their own text (`User-agent: *`, and a `<urlset` of three pages, all on
  `https://grahsaboot.in`), and `/og.png` is an image (`content-type: image/png`, 1280 x 640, `grahsaboot.in` at the bottom left,
  and "Contains modified Copernicus Sentinel data 2018, 2025" under the picture: one credit for each of the two years it shows). A
  missing file outside `/assets/` and `/gallery/` is answered with the app's HTML by the Worker's fallback, so look at the body, not
  only the status.
- `/api/tle` returns a JSON array of 5 objects. `/api/nothing` is a JSON 404 `{"error":"NOT_FOUND"}`; `POST /api/tle` is 405. On the
  own domain, re-check that the Worker's `cache.put` works for `/api/tle` (the note on custom domains in TODOS.md, under "Put place
  search behind the Worker with a cache and a second geocoder").
- In a real browser, at 1440 px and 390 px: no page error and no console message about the content security policy; the
  satellites panel says `Live` (or `Orbits from ...` when it is on the snapshot). On a device that builds the globe (tier 2 and
  up) the page also asks NASA for the daily Earth's tiles, on every route (the map is built behind the pages that do not show it),
  and the browser logs a red 404 for each tile NASA does not have (roughly a fifth to two fifths of them). That is NASA's data:
  expected, not a regression. Any other red line is a regression.
- The eye button next to "Start an investigation" hides the satellites panel and shows it again, and the choice survives a reload.
- On the globe (tier 2 and up) a caption reads "Earth on <date>", in capitals (a day or two back, never today), with its note
  ("From the VIIRS instrument on NOAA-21, served by NASA GIBS ... For looking."). It goes when the view zooms in to a place.
- Search a place (`Nagpur`, or `21.1458, 79.0882`): the Live satellites panel shows "Latest picture here", in capitals, and in a few
  seconds a date and a satellite (for example "28 Oct 2026 · Sentinel-2B") with "A catalogue picture: this place may be under cloud
  in it.", or "No picture of this area in the last 30 days." Either is a pass. No line at all means the catalogue could not be asked.
- The time-lapse opens (the `/explore` address above, then "Load the pictures"): six pictures, 2021 to 2026, appear in about 20 s,
  play by themselves, and no page error shows (the NASA 404 lines above are expected). Before the first picture the start screen
  shows a small line drawing of six prints; it goes when the first picture is drawn.
- "Save as video" (in Firefox "Save as WebM video (some apps do not play it)") makes a short video: the page says "Making the
  video, n of N", then "Video saved.", and a file named `grahsaboot-<lat>-<lon>.mp4` (`.webm` in Firefox) arrives, or the share
  sheet opens on a phone. Play it: the pictures in order, each with its place, its date and satellite, the site's address and
  "Contains modified Copernicus Sentinel data" on every frame.
- Open the Google Earth older-photos link once from Look closer; if the history timeline does not open, remove the link (the plain Google Earth link stays).
- At 1440 px and 390 px the home page shows "Real places, before and after" below the first screen: 14 cards (two marked "A place to
  compare with"), 28 pictures answering 200 `image/webp` from `/gallery/`, no console error. "Run it live" on one card opens
  `/new?example=<id>` with its before and after. Nothing is asked of Earth Search or Planetary Computer before "Open the workbench".
- The worked example opens (`/new?example=navi-mumbai-airport`, then the review step's open button): both photos appear in
  about 10 s and the whole list of passes follows.
- The map opens in the workbench (tier 2 and up), the report page shows its preview and downloads.

The scripts used in the project's own deploys are kept with the plan notes, not in the repository; the checklist is what they
do.

## Roll back

`npx wrangler rollback` returns to the previous version. Versions: `npx wrangler versions list`. A browser that has followed the
old address's 301 remembers it, so a rollback does not bring those visitors back to the old address.

After a rollback, purge the site's cache in Cloudflare. A deleted hashed name answers a real 404 that carries the year-long header,
and the older version brings that name back. The purge clears Cloudflare's copies only: a browser that already holds the 404 keeps
it until a hard reload (Ctrl or Cmd + Shift + R), so tell anyone who sees a blank page after a rollback to hard-reload.

## Logs

`npx wrangler tail grahsaboot` (observability is on in `wrangler.jsonc`).

## What the Worker does (and why)

A request for the old address (`grahsaboot.grahsaboot.workers.dev`) is answered first, whatever its path, with a 301 to the same
path and query on `config.siteOrigin`, `/api/tle` included; a request for `www.` plus the own domain's hostname, over https or plain
http, gets the same answer (one 301, straight to https on the own domain; as on the old address, a hashed `/assets/*` or `/gallery/*`
file asked for on `www` goes straight to the assets, `run_worker_first` having no host in it, so that is a 200, not a move). A plain-http request for the own domain is answered next with a 301 to
the same path and query on https: the app needs a secure page (`crypto.randomUUID`, `crypto.subtle`), and this keeps that true
whatever Cloudflare's "Always Use HTTPS" setting is.
`wrangler.jsonc` runs the Worker first for every path except the fingerprinted files, the hashed `/assets/*` and the gallery's
pictures `/gallery/*` (`run_worker_first: ["/*", "!/assets/*", "!/gallery/*"]`), so the old address can be moved; those stay off
the Worker because each Worker request counts toward the free plan's daily limit, and a page still open from the old address may
ask for the assets. For the same reason the http move does not touch them: a page on https asks for them over https.
`/api/tle` answers from the edge cache. Past 0.8 s of waiting for CelesTrak (from some regions its origin
never answers), it answers from the bundled snapshot with `x-gs-stale: 1` and lets the refresh finish in the background for the
next visitor, so nobody waits on a spinner. Everything else goes to the static assets. Its JSON answers carry
`X-Content-Type-Options: nosniff`.

`not_found_handling` is `none`: the assets answer a name that is not there with a 404. The two excluded folders never reach the
Worker, so a deleted hashed file or picture there is a real 404 and never the home page under the year-long header those folders
carry. An address of the app (`/new`, `/privacy`, one typed in) is no file: the Worker asks the assets for it and, on a 404 for GET
or HEAD, serves the home page (`/`), as the single page mode did. A tab opened before a deploy that asks for a chunk the deploy
deleted gets that 404; `src/main.tsx` reloads it once (`vite:preloadError`).

## Headers and the content security policy

`dist/_headers` is generated at build time (`scripts/write-headers.ts`, run by `npm run build`) from `scripts/csp.ts`, which
takes the allowed hosts from `src/config.ts` (its defaults and `ASSET_HOSTS`): a host the code talks to is a host in the policy,
nothing else is. The inline theme script is allowed by the hash of the BUILT `index.html`, so the file cannot go stale by
hand. `npm run check` runs `scripts/check-csp.ts` on both builds: every inline script is covered, no wildcard, no
`unsafe-eval`, no `data:` in `connect-src`, no `frame-ancestors` or `Cross-Origin-Opener-Policy` (ruled out: the site may be
embedded), no EOX host, and only the build with accounts names (one) Supabase origin.

To see a violation locally, serve `dist/` with the headers applied to every same-origin response and watch for
`securitypolicyviolation`; a host dropped from the policy shows up as a refused connection.

## Record

| Date | What | Version |
|---|---|---|
| 2026-10-09 | The report screen | ac88dcf5-3eb4-4528-94cd-58eb46799dff |
| 2026-10-11 | Workbench look, part 1 | 831537dd-fa06-48b9-bc50-f0778515a4d2 |
| 2026-10-12 | Workbench look, part 2 (barcode, pinned dates, road grid) | 4809bf9b-ded1-4a2d-8a0a-920529708d87 |
| 2026-10-12 | Tier-0 and accessibility checks, steadier notes, the content security policy | b21adcfb-d9fb-457b-a3c8-2e59f98d485b |
| 2026-10-18 | A map you can read, drawing aids and a size note | ccf42f10-c512-46cc-8f7d-7f602148fa73 |
| 2026-10-19 | The satellite view of the outline step, and its lines on the limits and privacy pages | ffe08aed-8db6-4f77-a18d-9328b8455dd0 |
| 2026-10-23 | Phase F stage 1: Look closer, Sharper, strict dates, the faster picture reader, the stale-tab reload, and the report's "What we measured" block | 242fa57b-175b-4b5f-8382-f3a0e7baf00c |
| 2026-10-24 | Phase F stage 2: Watch it change (the time-lapse, with its two links on the home screen) and a switch that hides the satellites | 8eedae18-8f94-46bb-9479-d883cf714943 |
| 2026-10-24 | A small line drawing of six prints on the start screen of Watch it change (the Hairline engine, lazy, still unless the pointer moves it) | c66f28ae-2af1-4c58-ac17-b252e8579b17 |
| 2026-11-03 | UI polish: even headings and no lone last words, the home page's two quiet links in one aligned group, hover and press on its buttons, an edge on the timeline previews | bc7c6494-cada-48b8-bfce-69ccd6bdd27a |
| 2026-11-03 | A play button on the photo timeline: the clear and partly clear passes from the first to the last, as previews that load as they play, one every 700 ms at most | 0a772c54-ef93-41a0-a74a-a746168f9d01 |
| 2026-11-08 | The own domain https://grahsaboot.in (custom domain, certificate by Cloudflare; the workers.dev address and plain http answer with a permanent 301 there, hashed `/assets/` and `/gallery/` files excepted), the home gallery, the daily globe, the time-lapse video, one processing version per capture (6455c14) with saved investigations kept on the picture they verified (d4a7ecb), and the report and timeline fixes of the release matrix (354c799, b1e0102). Deployed from the Mac qa worktree at b1e0102 (the VM clock was about 19 h behind); full matrix 1650 passed, 0 failed; curl and smoke checklist passed | 5fed5d6d-a704-4c04-8a52-901f753dd93c |
