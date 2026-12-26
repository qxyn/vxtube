"use strict";

const PIPED_INSTANCES = [
  "https://api.piped.private.coffee",
  "https://pipedapi.kavin.rocks",
  "https://pipedapi.reallyaweso.me",
  "https://pipedapi.darkness.services"
];

const INVIDIOUS_INSTANCES = [
  "https://yt.chocolatemoo53.com",
  "https://inv.nadeko.net",
  "https://invidious.nerdvpn.de",
  "https://invidious.tiekoetter.com"
];

const DEFAULTS = {
  mode: "stream",
  backend: "piped",
  instance: "",
  region: "US",
  history: true,
  sponsor: false
};

const app = document.getElementById("app");
const statusEl = document.getElementById("status");
const toastEl = document.getElementById("toast");
let currentInstance = "";
let currentBackend = "";
let sponsorSegments = [];
let toastTimer = null;

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

let settings = { ...DEFAULTS, ...loadJSON("vxt:settings", {}) };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function fmtDuration(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  if (!sec) return "";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function fmtViews(n) {
  n = Number(n);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B views";
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M views";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K views";
  return n + " views";
}

function fmtAgo(ts) {
  const t = Number(ts);
  if (!t) return "";
  const ms = t > 1e12 ? t : t * 1000;
  const diff = Date.now() - ms;
  const units = [[31536e6, "year"], [2592e6, "month"], [6048e5, "week"], [864e5, "day"], [36e5, "hour"], [6e4, "minute"]];
  for (const [size, name] of units) {
    const v = Math.floor(diff / size);
    if (v >= 1) return `${v} ${name}${v > 1 ? "s" : ""} ago`;
  }
  return "just now";
}

function setStatus(msg, isError = false) {
  if (!msg) {
    statusEl.hidden = true;
    statusEl.textContent = "";
    return;
  }
  statusEl.hidden = false;
  statusEl.textContent = msg;
  statusEl.classList.toggle("error", isError);
}

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
}

function extractVideoId(input) {
  const s = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname === "youtu.be") {
      const id = u.pathname.slice(1, 12);
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
    }
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(u.hostname)) {
      const v = u.searchParams.get("v");
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[2];
    }
  } catch {}
  return null;
}

function instancesFor(backend) {
  const list = backend === "invidious" ? INVIDIOUS_INSTANCES : PIPED_INSTANCES;
  if (settings.instance && backend === settings.backend) {
    return [settings.instance.replace(/\/+$/, "")];
  }
  if (currentInstance && list.includes(currentInstance)) {
    return [currentInstance, ...list.filter((i) => i !== currentInstance)];
  }
  return list;
}

function backendsOrder() {
  if (settings.instance) return [settings.backend];
  return settings.backend === "invidious" ? ["invidious", "piped"] : ["piped", "invidious"];
}

function viaStatus() {
  if (!currentInstance) return "";
  const host = currentInstance.replace("https://", "");
  if (currentBackend && currentBackend !== settings.backend && !settings.instance) {
    return `via ${host} (${settings.backend} failed, fell back to ${currentBackend})`;
  }
  return `via ${host}`;
}

function humanizeError(err) {
  const msgs = (err && err.errors ? err.errors : [err && err.message]).filter(Boolean).join(" | ");
  if (/SignInConfirmNotBot|not a bot|too short|ParsingException/i.test(msgs)) {
    return "youtube is bot-blocking the public instances right now";
  }
  if (/http 403|http 429/i.test(msgs)) return "the instances are rate-limited or bot-walled right now";
  if (/AbortError|aborted/i.test(msgs)) return "the instances timed out";
  return "no instance could load this";
}

async function fetchJSON(url, timeoutMs = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { "Accept": "application/json" }
    });
    if (!res.ok) throw new Error("http " + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function apiFor(backend, pathFn, errors) {
  for (const base of instancesFor(backend)) {
    try {
      const data = await fetchJSON(base + pathFn(base));
      if (data && data.error) throw new Error(String(data.error));
      currentInstance = base;
      currentBackend = backend;
      return { data, base, backend };
    } catch (err) {
      errors.push(`${base.replace("https://", "")}: ${err.message || err}`);
    }
  }
  return null;
}

async function apiAny(pathFnFor) {
  const errors = [];
  for (const backend of backendsOrder()) {
    const result = await apiFor(backend, (base) => pathFnFor(backend, base), errors);
    if (result) return result;
  }
  const err = new Error(humanizeError({ errors }));
  err.errors = errors;
  throw err;
}

function pipedId(url) {
  const m = String(url || "").match(/[?&]v=([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

function normPipedItem(item, base) {
  if (!item || item.type === "channel" || item.type === "playlist") return null;
  const id = pipedId(item.url);
  if (!id) return null;
  return {
    id,
    title: item.title || "untitled",
    author: item.uploaderName || item.uploader || "",
    authorId: String(item.uploaderUrl || "").replace(/^\/channel\//, ""),
    duration: item.duration,
    views: item.views,
    uploaded: item.uploaded,
    thumbnail: item.thumbnail || `${base}/vi/${id}/mqdefault.jpg`
  };
}

function normInvidiousItem(item, base) {
  if (!item || (item.type && item.type !== "video") || !item.videoId) return null;
  let thumb = "";
  if (Array.isArray(item.videoThumbnails) && item.videoThumbnails.length) {
    const pick = item.videoThumbnails.find((t) => t.quality === "medium") || item.videoThumbnails[0];
    thumb = pick.url || "";
    if (thumb.startsWith("/")) thumb = base + thumb;
  }
  return {
    id: item.videoId,
    title: item.title || "untitled",
    author: item.author || "",
    authorId: item.authorId || "",
    duration: item.lengthSeconds,
    views: item.viewCount,
    uploaded: item.published,
    thumbnail: thumb
  };
}

function normItems(items, base, backend) {
  const fn = backend === "invidious" ? normInvidiousItem : normPipedItem;
  return (items || []).map((i) => fn(i, base)).filter(Boolean);
}

async function fetchTrending() {
  const { data, base, backend } = await apiAny((b) => b === "invidious"
    ? `/api/v1/trending?region=${encodeURIComponent(settings.region)}`
    : `/trending?region=${encodeURIComponent(settings.region)}`);
  return normItems(data, base, backend);
}

async function fetchSearch(q) {
  const { data, base, backend } = await apiAny((b) => b === "invidious"
    ? `/api/v1/search?q=${encodeURIComponent(q)}&type=video`
    : `/search?q=${encodeURIComponent(q)}&filter=videos`);
  return normItems(backend === "invidious" ? data : (data.items || data), base, backend);
}

async function fetchChannel(id) {
  const { data, base, backend } = await apiAny((b) => b === "invidious"
    ? `/api/v1/channels/${encodeURIComponent(id)}`
    : `/channel/${encodeURIComponent(id)}`);
  if (backend === "invidious") {
    return { name: data.author || "channel", items: normItems(data.latestVideos, base, backend) };
  }
  return { name: data.name || "channel", items: normItems(data.relatedStreams, base, backend) };
}

function parseInvidiousVideo(data, base, id) {
  const progressive = (data.formatStreams || [])
    .filter((s) => s.url)
    .map((s) => ({
      url: s.url.startsWith("/") ? base + s.url : s.url,
      quality: s.qualityLabel || s.resolution || "auto",
      height: parseInt(s.resolution, 10) || 0
    }))
    .sort((a, b) => b.height - a.height);
  return {
    id,
    title: data.title || "untitled",
    author: data.author || "",
    authorId: data.authorId || "",
    description: data.description || "",
    views: data.viewCount,
    uploaded: data.published,
    thumbnail: (data.videoThumbnails && data.videoThumbnails[0] && data.videoThumbnails[0].url) || "",
    hls: data.hlsUrl ? (data.hlsUrl.startsWith("/") ? base + data.hlsUrl : data.hlsUrl) : "",
    dash: (data.adaptiveFormats || []).length || progressive.length
      ? `${base}/api/manifest/dash/id/${id}?local=true`
      : "",
    streams: progressive,
    captions: (data.captions || []).map((c) => ({
      label: c.label || c.languageCode || "captions",
      lang: c.languageCode || "en",
      url: c.url ? (c.url.startsWith("/") ? base + c.url : c.url) : ""
    })).filter((c) => c.url),
    related: normItems(data.recommendedVideos, base, "invidious")
  };
}

function parsePipedVideo(data, base, id) {
  const progressive = (data.videoStreams || [])
    .filter((s) => s.url && !s.videoOnly)
    .map((s) => ({
      url: s.url,
      quality: s.quality || "auto",
      height: parseInt(s.quality, 10) || 0
    }))
    .sort((a, b) => b.height - a.height);
  return {
    id,
    title: data.title || "untitled",
    author: data.uploader || "",
    authorId: String(data.uploaderUrl || "").replace(/^\/channel\//, ""),
    description: data.description || "",
    views: data.views,
    uploaded: data.uploadDate ? Date.parse(data.uploadDate) : data.uploaded,
    thumbnail: data.thumbnailUrl || "",
    hls: data.hls || "",
    dash: "",
    streams: progressive,
    captions: (data.subtitles || []).map((c) => ({
      label: c.name || c.code || "captions",
      lang: c.code || "en",
      url: c.url || ""
    })).filter((c) => c.url),
    related: normItems(data.relatedStreams, base, "piped")
  };
}

async function fetchVideo(id) {
  const errors = [];
  let metadataOnly = null;
  for (const backend of backendsOrder()) {
    const result = await apiFor(backend, () => backend === "invidious"
      ? `/api/v1/videos/${encodeURIComponent(id)}?local=true`
      : `/streams/${encodeURIComponent(id)}`, errors);
    if (!result) continue;
    const video = backend === "invidious"
      ? parseInvidiousVideo(result.data, result.base, id)
      : parsePipedVideo(result.data, result.base, id);
    if (video.streams.length || video.hls || video.dash) {
      if (metadataOnly && !video.related.length) video.related = metadataOnly.related;
      return video;
    }
    if (!metadataOnly) metadataOnly = video;
    errors.push(`${result.base.replace("https://", "")}: no playable streams in response`);
  }
  if (metadataOnly) return metadataOnly;
  const err = new Error(humanizeError({ errors }));
  err.errors = errors;
  throw err;
}

function cardHTML(v) {
  const meta = [fmtViews(v.views), fmtAgo(v.uploaded)].filter(Boolean).join(" · ");
  const author = v.author
    ? (v.authorId
      ? `<a href="#/channel/${encodeURIComponent(v.authorId)}">${esc(v.author)}</a>`
      : esc(v.author))
    : "";
  return `
  <a class="card" href="#/watch/${v.id}">
    <div class="thumb">
      ${v.thumbnail ? `<img src="${esc(v.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
      ${v.duration ? `<span class="dur">${fmtDuration(v.duration)}</span>` : ""}
    </div>
    <div>
      <h3>${esc(v.title)}</h3>
      <div class="meta">${author}${author && meta ? "<br>" : ""}${esc(meta)}</div>
    </div>
  </a>`;
}

function renderGrid(title, items) {
  document.title = title ? `${title} · vxtube` : "vxtube";
  if (!items.length) {
    app.innerHTML = `<h1 class="page">${esc(title)}</h1><div class="empty">nothing here</div>`;
    return;
  }
  app.innerHTML = `${title ? `<h1 class="page">${esc(title)}</h1>` : ""}<div class="grid">${items.map(cardHTML).join("")}</div>`;
}

function renderError(err, retryHash) {
  const msg = err && err.message ? err.message : String(err);
  app.innerHTML = `
    <div class="empty">
      <p>${esc(msg)}.</p>
      <p>both piped and invidious instances were tried. public instances get bot-walled by youtube a lot, so retrying in a bit or pointing settings at an instance you trust are the main moves.</p>
      ${retryHash ? `<button id="retry-btn" type="button">retry</button>` : ""}
    </div>`;
  const btn = document.getElementById("retry-btn");
  if (btn) btn.addEventListener("click", () => route(true));
}

function getList(key) {
  const list = loadJSON(key, []);
  return Array.isArray(list) ? list : [];
}

function pushHistory(video) {
  if (!settings.history) return;
  const entry = {
    id: video.id,
    title: video.title,
    author: video.author,
    authorId: video.authorId,
    thumbnail: video.thumbnail,
    views: video.views,
    uploaded: video.uploaded,
    duration: video.duration || 0
  };
  const list = getList("vxt:history").filter((v) => v.id !== video.id);
  list.unshift(entry);
  saveJSON("vxt:history", list.slice(0, 200));
}

function isSaved(id) {
  return getList("vxt:saved").some((v) => v.id === id);
}

function toggleSaved(video) {
  let list = getList("vxt:saved");
  if (list.some((v) => v.id === video.id)) {
    list = list.filter((v) => v.id !== video.id);
    saveJSON("vxt:saved", list);
    toast("removed from saved");
    return false;
  }
  list.unshift({
    id: video.id,
    title: video.title,
    author: video.author,
    authorId: video.authorId,
    thumbnail: video.thumbnail,
    views: video.views,
    uploaded: video.uploaded,
    duration: video.duration || 0
  });
  saveJSON("vxt:saved", list.slice(0, 500));
  toast("saved locally");
  return true;
}

async function loadSponsorSegments(id) {
  sponsorSegments = [];
  if (!settings.sponsor) return;
  try {
    const cats = encodeURIComponent(JSON.stringify(["sponsor", "selfpromo", "interaction", "intro", "outro", "preview"]));
    const data = await fetchJSON(`https://sponsor.ajay.app/api/skipSegments?videoID=${id}&categories=${cats}`, 6000);
    if (Array.isArray(data)) {
      sponsorSegments = data
        .filter((s) => Array.isArray(s.segment) && s.actionType === "skip")
        .map((s) => s.segment);
    }
  } catch {}
}

function linkify(text) {
  return esc(text).replace(/https?:\/\/[^\s<]+/g, (url) =>
    `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
}

function embedHTML(id) {
  const src = `https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1&playsinline=1&origin=${encodeURIComponent(location.origin)}`;
  return `<iframe src="${src}" title="video player" referrerpolicy="strict-origin"
    sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
    allow="accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen"
    allowfullscreen></iframe>`;
}

async function renderWatch(id) {
  setStatus("loading…");
  app.innerHTML = "";
  sponsorSegments = [];
  let video = null;
  try {
    video = await fetchVideo(id);
  } catch (err) {
    if (settings.mode === "stream") {
      setStatus(`stream mode failed: ${err.message}. showing the nocookie embed instead`, true);
      video = { id, title: id, author: "", authorId: "", description: "", views: null, uploaded: null, thumbnail: "", hls: "", dash: "", streams: [], captions: [], related: [], embedOnly: true };
    } else {
      setStatus("");
      renderError(err, location.hash);
      return;
    }
  }
  if (!video.embedOnly) setStatus(viaStatus());
  document.title = `${video.title} · vxtube`;
  pushHistory(video);

  const useEmbed = settings.mode === "embed" || video.embedOnly || (!video.streams.length && !video.hls && !video.dash);
  const qualityOptions = video.streams
    .map((s, i) => `<option value="${i}">${esc(s.quality)}</option>`)
    .join("");

  app.innerHTML = `
  <div class="watch">
    <div>
      <div class="player-wrap" id="player-wrap">
        ${useEmbed
          ? embedHTML(id)
          : `<video id="player" controls autoplay playsinline preload="metadata" crossorigin="anonymous"
               ${video.thumbnail ? `poster="${esc(video.thumbnail)}"` : ""}>${(video.captions || []).map((c) =>
                 `<track kind="subtitles" label="${esc(c.label)}" srclang="${esc(c.lang)}" src="${esc(c.url)}">`).join("")}</video>`}
      </div>
      <h1>${esc(video.title)}</h1>
      <div class="meta">
        ${video.authorId ? `<a href="#/channel/${encodeURIComponent(video.authorId)}">${esc(video.author)}</a>` : esc(video.author)}
        ${[fmtViews(video.views), fmtAgo(video.uploaded)].filter(Boolean).length ? " · " + esc([fmtViews(video.views), fmtAgo(video.uploaded)].filter(Boolean).join(" · ")) : ""}
      </div>
      <div class="actions">
        ${!useEmbed && (video.dash || video.streams.length > 1) ? `<select id="quality" aria-label="quality">${video.dash ? `<option value="auto">auto quality</option>` : qualityOptions}</select>` : ""}
        ${!useEmbed ? `<select id="speed" aria-label="playback speed">${[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((r) =>
          `<option value="${r}"${r === loadJSON("vxt:speed", 1) ? " selected" : ""}>${r}x</option>`).join("")}</select>` : ""}
        <button id="mode-btn" type="button">${useEmbed ? "try stream player" : "use embed player"}</button>
        <button id="save-btn" type="button">${isSaved(id) ? "saved ✓" : "save"}</button>
        <span class="spacer"></span>
        <button id="copy-btn" type="button">copy clean link</button>
        <a href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener noreferrer"><button type="button">open on youtube</button></a>
      </div>
      ${video.description ? `<div class="desc">${linkify(video.description)}</div>` : ""}
    </div>
    <aside class="side">
      <h2>up next</h2>
      ${video.related.length ? video.related.map(cardHTML).join("") : `<div class="meta">none loaded</div>`}
    </aside>
  </div>`;

  document.getElementById("save-btn").addEventListener("click", (e) => {
    e.target.textContent = toggleSaved(video) ? "saved ✓" : "save";
  });
  document.getElementById("copy-btn").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}${location.pathname}#/watch/${id}`);
      toast("link copied");
    } catch {
      toast("clipboard blocked");
    }
  });
  document.getElementById("mode-btn").addEventListener("click", (e) => {
    settings.mode = e.target.textContent.includes("stream") ? "stream" : "embed";
    saveJSON("vxt:settings", settings);
    route(true);
  });

  if (useEmbed) return;

  const player = document.getElementById("player");
  let dashPlayer = null;
  let dashActive = false;
  let streamIndex = -1;

  function giveUp() {
    if (dashPlayer) {
      try { dashPlayer.destroy(); } catch {}
      dashPlayer = null;
    }
    dashActive = false;
    setStatus("the instance gave metadata but none of its streams would load, so this is the nocookie embed", true);
    document.getElementById("player-wrap").innerHTML = embedHTML(id);
    const modeBtn = document.getElementById("mode-btn");
    if (modeBtn) modeBtn.textContent = "try stream player";
  }

  function tryProgressive() {
    streamIndex += 1;
    if (streamIndex < video.streams.length) {
      player.src = video.streams[streamIndex].url;
      player.play().catch(() => {});
      return;
    }
    if (video.hls && !player.dataset.triedHls) {
      player.dataset.triedHls = "1";
      player.src = video.hls;
      player.play().catch(() => {});
      return;
    }
    giveUp();
  }

  player.addEventListener("error", () => {
    if (dashActive) return;
    tryProgressive();
  }, true);

  function startDash() {
    const script = document.createElement("script");
    script.src = "dash.all.min.js";
    script.onload = () => {
      try {
        dashPlayer = dashjs.MediaPlayer().create();
        dashPlayer.updateSettings({
          streaming: {
            abr: { autoSwitchBitrate: { video: true, audio: true } },
            buffer: { fastSwitchEnabled: true }
          }
        });
        dashActive = true;
        let settled = false;
        const fail = () => {
          if (settled) return;
          settled = true;
          dashActive = false;
          if (dashPlayer) {
            try { dashPlayer.destroy(); } catch {}
            dashPlayer = null;
          }
          player.removeAttribute("src");
          tryProgressive();
        };
        dashPlayer.on(dashjs.MediaPlayer.events.ERROR, fail);
        dashPlayer.on(dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => {
          const speed = document.getElementById("speed");
  if (speed) {
    player.playbackRate = Number(speed.value) || 1;
    speed.addEventListener("change", () => {
      player.playbackRate = Number(speed.value) || 1;
      saveJSON("vxt:speed", player.playbackRate);
    });
  }

  const quality = document.getElementById("quality");
          if (!quality || !dashPlayer) return;
          const list = dashPlayer.getBitrateInfoListFor("video") || [];
          const sorted = [...list].sort((a, b) => (b.height || 0) - (a.height || 0));
          for (const info of sorted) {
            const opt = document.createElement("option");
            opt.value = String(info.qualityIndex);
            opt.textContent = info.height ? `${info.height}p` : `${Math.round(info.bitrate / 1000)} kbps`;
            quality.appendChild(opt);
          }
        });
        setTimeout(() => {
          if (!settled && player.readyState < 2) fail();
          settled = true;
        }, 15000);
        dashPlayer.initialize(player, video.dash, true);
      } catch {
        dashActive = false;
        tryProgressive();
      }
    };
    script.onerror = () => tryProgressive();
    document.head.appendChild(script);
  }

  if (video.dash && window.MediaSource) {
    startDash();
  } else {
    tryProgressive();
  }

  const quality = document.getElementById("quality");
  if (quality) {
    quality.addEventListener("change", () => {
      if (dashPlayer && dashActive) {
        if (quality.value === "auto") {
          dashPlayer.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: true } } } });
        } else {
          dashPlayer.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: false } } } });
          dashPlayer.setQualityFor("video", Number(quality.value), true);
        }
        return;
      }
      const t = player.currentTime;
      const wasPlaying = !player.paused;
      streamIndex = Number(quality.value);
      if (!video.streams[streamIndex]) return;
      player.src = video.streams[streamIndex].url;
      player.addEventListener("loadedmetadata", () => {
        player.currentTime = t;
        if (wasPlaying) player.play().catch(() => {});
      }, { once: true });
    });
  }

  loadSponsorSegments(id).then(() => {
    if (!sponsorSegments.length) return;
    player.addEventListener("timeupdate", () => {
      for (const [start, end] of sponsorSegments) {
        if (player.currentTime >= start && player.currentTime < end - 0.3) {
          player.currentTime = end;
          toast("skipped a segment");
          break;
        }
      }
    });
  });
}

async function route(force = false) {
  const hash = location.hash || "#/";
  const parts = hash.replace(/^#\//, "").split("/").filter(Boolean);
  const page = parts[0] || "home";
  const arg = parts.slice(1).join("/");
  setStatus("");
  window.scrollTo(0, 0);

  try {
    if (page === "home") {
      setStatus("loading trending…");
      const items = await fetchTrending();
      setStatus(viaStatus());
      renderGrid(`trending · ${settings.region}`, items);
    } else if (page === "search") {
      const q = decodeURIComponent(arg);
      document.getElementById("search-input").value = q;
      setStatus("searching…");
      const items = await fetchSearch(q);
      setStatus(viaStatus());
      renderGrid(`results for “${q}”`, items);
    } else if (page === "watch") {
      const id = extractVideoId(decodeURIComponent(arg));
      if (!id) {
        app.innerHTML = `<div class="empty">that doesn't look like a video id</div>`;
        return;
      }
      await renderWatch(id);
    } else if (page === "channel") {
      setStatus("loading channel…");
      const { name, items } = await fetchChannel(decodeURIComponent(arg));
      setStatus(viaStatus());
      renderGrid(name, items);
    } else if (page === "saved") {
      renderGrid("saved (local only)", getList("vxt:saved"));
    } else if (page === "history") {
      const items = getList("vxt:history");
      renderGrid("history (local only)", items);
      if (items.length) {
        const btn = document.createElement("button");
        btn.textContent = "clear history";
        btn.addEventListener("click", () => {
          localStorage.removeItem("vxt:history");
          route(true);
        });
        app.appendChild(btn);
      }
    } else {
      location.hash = "#/";
    }
  } catch (err) {
    setStatus("");
    renderError(err, hash);
  }
}

document.getElementById("search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = document.getElementById("search-input").value.trim();
  if (!q) return;
  const id = extractVideoId(q);
  location.hash = id ? `#/watch/${id}` : `#/search/${encodeURIComponent(q)}`;
});

const dialog = document.getElementById("settings");

function fillSettings() {
  document.getElementById("set-mode").value = settings.mode;
  document.getElementById("set-backend").value = settings.backend;
  document.getElementById("set-instance").value = settings.instance;
  document.getElementById("set-region").value = settings.region;
  document.getElementById("set-history").checked = settings.history;
  document.getElementById("set-sponsor").checked = settings.sponsor;
  document.getElementById("instance-status").textContent = currentInstance
    ? `last working instance: ${currentInstance}`
    : "no instance contacted yet this session";
}

document.getElementById("settings-btn").addEventListener("click", () => {
  fillSettings();
  dialog.showModal();
});

document.getElementById("settings-cancel").addEventListener("click", () => dialog.close());

dialog.addEventListener("click", (e) => {
  if (e.target === dialog) dialog.close();
});

document.getElementById("settings-form").addEventListener("submit", () => {
  const next = {
    mode: document.getElementById("set-mode").value,
    backend: document.getElementById("set-backend").value,
    instance: document.getElementById("set-instance").value.trim(),
    region: (document.getElementById("set-region").value.trim().toUpperCase() || "US").slice(0, 2),
    history: document.getElementById("set-history").checked,
    sponsor: document.getElementById("set-sponsor").checked
  };
  if (JSON.stringify(next) === JSON.stringify(settings)) return;
  const needsReload = next.mode !== settings.mode
    || next.backend !== settings.backend
    || next.instance !== settings.instance
    || next.region !== settings.region;
  settings = next;
  currentInstance = "";
  saveJSON("vxt:settings", settings);
  toast("settings saved");
  if (needsReload) route(true);
});

document.getElementById("wipe-btn").addEventListener("click", () => {
  localStorage.removeItem("vxt:history");
  localStorage.removeItem("vxt:saved");
  localStorage.removeItem("vxt:settings");
  settings = { ...DEFAULTS };
  fillSettings();
  toast("local data wiped");
});

document.addEventListener("keydown", (e) => {
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  const player = document.getElementById("player");
  if (e.key === "/") {
    e.preventDefault();
    document.getElementById("search-input").focus();
  } else if (player && e.key === " ") {
    e.preventDefault();
    if (player.paused) player.play().catch(() => {});
    else player.pause();
  } else if (player && e.key === "ArrowRight") {
    player.currentTime += 10;
  } else if (player && e.key === "ArrowLeft") {
    player.currentTime -= 10;
  } else if (player && e.key.toLowerCase() === "f") {
    if (document.fullscreenElement) document.exitFullscreen();
    else player.requestFullscreen().catch(() => {});
  }
});

window.addEventListener("hashchange", () => route());
route();
