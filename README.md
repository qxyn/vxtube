# vxtube

a static youtube browser/player for cloudflare pages. no build step, no backend, no accounts, no analytics, no cookies set by the app itself.

relies on public instances, which aren't very reliable. expect it to not work or fall back a lot.

## why?

i was watching youtube on my xbox and thought "god, this is genuinely horrible. so many ads."

that's it. literally.

## deploy on your own

option a, dashboard: cloudflare => workers & pages => create => pages => upload assets => drop this folder (or the zip contents) in.

option b, wrangler:

```sh
npx wrangler pages deploy . --project-name vxtube-remixed
```

turn **off** web analytics for the project in the cloudflare dashboard if it asks. that's the only telemetry switch that matters here.

## how the ad-blocking actually works

a web page cannot block ads inside a youtube iframe. it's cross-origin, the page can't see or touch anything in there. anyone selling you that is lying.

so the default player mode is **stream**: search, metadata, thumbnails and the actual video stream come from a piped or invidious instance (alternative youtube frontends), played in a plain html5 `<video>` tag. no youtube page, no ad slots, no tracking scripts. if every instance fails, it falls back to a `youtube-nocookie.com` embed, which is lower-tracking but can still show ads because youtube serves them.

## privacy, honestly

what this removes:
- no youtube account, no watch history on google's side, no recommendation profiling
- no cookies, no analytics, no third-party fonts/scripts. everything is same-origin except the instance you talk to and thumbnails/streams it serves
- history and saved videos live in your browser's localstorage only, can be turned off or wiped in settings
- `referrer-policy: no-referrer`, strict csp, and `credentials: omit` on every api call
- sponsorblock is opt-in and off by default, because it sends the video id to sponsor.ajay.app

what it can't remove:
- cloudflare still sees requests for the static files (that's true of any host). static-only means there's no worker code and nothing per-video hits cloudflare at all. your searches and watch requests go browser => instance directly, never through your pages deployment
- the piped/invidious instance sees your ip and what you search/watch, same as any website. public instances rotate automatically on failure, and you can point settings at a self-hosted instance if you don't trust public ones. a vpn or tor in front of this covers the ip part
- in embed fallback mode, youtube-nocookie sees your ip and the video id (origin-only referrer, no cookies until playback). that's the tradeoff for reliability

## known limits

- public piped/invidious instances get rate-limited and bot-checked by youtube regularly. the app auto-rotates through a list and lets you switch backend (piped ⇄ invidious) or set a custom instance in settings, but if all of them are down, search/trending won't load. pasting a video url still works via the embed fallback
- stream mode quality tops out at whatever progressive (audio+video combined) format the instance offers, which these days is often only 360p (sometimes a higher lbry mirror shows up in the quality picker). higher resolutions on youtube are separate audio/video tracks and need dash/hls tooling this deliberately doesn't bundle. embed mode is the higher-quality option, ads and all
- age-restricted, private, and some region-locked videos often won't stream through instances. embed mode sometimes handles those
- live streams may only work in embed mode

## files

- `index.html`, `style.css`, `app.js` — the whole app
- `_headers` — csp + privacy headers, picked up automatically by pages
- `wrangler.toml` — only needed for cli deploys

## keyboard

`/` focus search · `space` play/pause · `←`/`=>` seek 10s · `f` fullscreen (stream mode)
