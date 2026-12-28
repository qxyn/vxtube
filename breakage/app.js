"use strict";

const PIPED_INSTANCES = [
  "https://api.piped.private.coffee",
  "https://pipedapi.ducks.party",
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
  sponsor: false,
  dearrow: false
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

function backendsOrder(preferred) {
  if (preferred) return [preferred, preferred === "invidious" ? "piped" : "invidious"];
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

async function apiAny(pathFnFor, preferred) {
  const errors = [];
  for (const backend of backendsOrder(preferred)) {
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

async function fetchSearch(q, filters = {}) {
  const sort = filters.sort || "relevance";
  const type = filters.type || "video";
  const filtered = sort !== "relevance" || Boolean(filters.duration) || Boolean(filters.date);
  const { data, base, backend } = await apiAny((b) => {
    if (b === "invidious") {
      const params = new URLSearchParams({ q, type, sort_by: sort });
      if (filters.duration) params.set("duration", filters.duration);
      if (filters.date) params.set("date", filters.date);
      return `/api/v1/search?${params}`;
    }
    const pipedFilter = type === "channel" ? "channels" : type === "playlist" ? "playlists" : "videos";
    return `/search?q=${encodeURIComponent(q)}&filter=${pipedFilter}`;
  }, filtered ? "invidious" : undefined);
  return { items: normItems(backend === "invidious" ? data : (data.items || data), base, backend), backend, filtered };
}

function localSearch(q) {
  const needle = q.toLowerCase();
  const seen = new Set();
  const results = [];
  const add = (v, source) => {
    if (!v || !v.id || seen.has(v.id)) return;
    if ((v.title || "").toLowerCase().includes(needle) || (v.author || "").toLowerCase().includes(needle)) {
      seen.add(v.id);
      results.push({ ...v, localSource: source });
    }
  };
  getPlaylists().forEach((pl) => (pl && Array.isArray(pl.videos) ? pl.videos : []).forEach((v) => add(v, pl.name)));
  getList("vxt:history").forEach((v) => add(v, "history"));
  const cache = loadJSON("vxt:feedcache", null);
  if (cache && Array.isArray(cache.items)) cache.items.forEach((v) => add(v, "feed"));
  const channels = getSubs().filter((c) => (c.name || "").toLowerCase().includes(needle));
  return { videos: results.slice(0, 24), channels };
}

let searchSeq = 0;

async function renderSearch(q) {
  const seq = ++searchSeq;
  const stored = loadJSON("vxt:search-filters", {});
  const filters = stored && typeof stored === "object" ? stored : {};
  document.title = `${q} · vxtube`;
  const local = localSearch(q);
  app.innerHTML = `
    <h1 class="page">results for “${esc(q)}”</h1>
    <div class="filter-bar">
      <label>sort
        <select id="filter-sort">
          ${["relevance", "upload_date", "view_count", "rating"].map((o) =>
            `<option value="${o}"${filters.sort === o ? " selected" : ""}>${o.replace("_", " ")}</option>`).join("")}
        </select>
      </label>
      <label>duration
        <select id="filter-duration">
          <option value="">any</option>
          ${["short", "medium", "long"].map((o) =>
            `<option value="${o}"${filters.duration === o ? " selected" : ""}>${o}</option>`).join("")}
        </select>
      </label>
      <label>uploaded
        <select id="filter-date">
          <option value="">any time</option>
          ${[["hour", "last hour"], ["today", "today"], ["week", "this week"], ["month", "this month"], ["year", "this year"]].map(([v, label]) =>
            `<option value="${v}"${filters.date === v ? " selected" : ""}>${label}</option>`).join("")}
        </select>
      </label>
    </div>
    ${local.channels.length || local.videos.length ? `
      <h2 class="section-title">from your stuff</h2>
      ${local.channels.length ? `<div class="channel-rows">${local.channels.map((c) => `
        <div class="channel-row">
          ${c.avatar ? `<img class="channel-avatar small" src="${esc(c.avatar)}" alt="" referrerpolicy="no-referrer">` : ""}
          <a href="#/channel/${encodeURIComponent(c.id)}">${esc(c.name)}</a>
          <span class="meta">subscribed</span>
        </div>`).join("")}</div>` : ""}
      ${local.videos.length ? `<div class="grid">${local.videos.map((v) => cardHTML(v)).join("")}</div>` : ""}
      <h2 class="section-title">from youtube</h2>` : ""}
    <div id="search-results"><div class="empty">searching…</div></div>`;
  const applyFilters = () => {
    saveJSON("vxt:search-filters", {
      sort: document.getElementById("filter-sort").value,
      duration: document.getElementById("filter-duration").value,
      date: document.getElementById("filter-date").value
    });
    renderSearch(q);
  };
  ["filter-sort", "filter-duration", "filter-date"].forEach((id) =>
    document.getElementById(id).addEventListener("change", applyFilters));
  setStatus("searching…");
  let result;
  try {
    result = await fetchSearch(q, filters);
  } catch (err) {
    if (seq !== searchSeq) return;
    setStatus("");
    const box = document.getElementById("search-results");
    if (box) {
      box.innerHTML = `<div class="empty"><p>youtube search failed: ${esc(err.message)}.</p><button id="search-retry" type="button">retry</button></div>`;
      document.getElementById("search-retry").addEventListener("click", () => renderSearch(q));
    }
    return;
  }
  if (seq !== searchSeq) return;
  setStatus(result.filtered
    ? (result.backend === "invidious"
      ? `filters applied via invidious · via ${currentInstance.replace("https://", "")}`
      : `invidious failed, piped results ignore the filters · ${viaStatus()}`)
    : viaStatus());
  const box = document.getElementById("search-results");
  if (box) {
    box.innerHTML = result.items.length
      ? `<div class="grid">${result.items.map((v) => cardHTML(v)).join("")}</div>`
      : `<div class="empty">nothing came back</div>`;
  }
}

async function fetchChannel(id) {
  const { data, base, backend } = await apiAny((b) => b === "invidious"
    ? `/api/v1/channels/${encodeURIComponent(id)}`
    : `/channel/${encodeURIComponent(id)}`);
  if (backend === "invidious") {
    const thumbs = data.authorThumbnails || [];
    const avatar = thumbs.length ? (thumbs[thumbs.length - 1].url || "") : "";
    return { name: data.author || "channel", avatar, items: normItems(data.latestVideos, base, backend) };
  }
  return { name: data.name || "channel", avatar: data.avatarUrl || "", items: normItems(data.relatedStreams, base, backend) };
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

const cardRegistry = new Map();

function getProgress() {
  const progress = loadJSON("vxt:progress", {});
  return progress && typeof progress === "object" ? progress : {};
}

function progressBarHTML(id) {
  const entry = getProgress()[id];
  if (!entry || !entry.d) return "";
  const pct = Math.min(100, Math.max(0, (entry.t / entry.d) * 100));
  if (pct < 1 || pct > 97) return "";
  return `<span class="progress-bar"><span style="width:${pct.toFixed(1)}%"></span></span>`;
}

function parseChapters(description) {
  const chapters = [];
  for (const line of String(description || "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:\d+\.\s*)?\[?((?:\d{1,2}:)?\d{1,2}:\d{2})\]?\s*[-–—:]?\s+(.+)$/);
    if (!m) continue;
    const parts = m[1].split(":").map(Number);
    const seconds = parts.reduce((acc, n) => acc * 60 + n, 0);
    const title = m[2].trim();
    if (title && (!chapters.length || seconds > chapters[chapters.length - 1].seconds)) {
      chapters.push({ seconds, title });
    }
  }
  return chapters.length >= 3 && chapters[0].seconds === 0 ? chapters : [];
}

async function fetchComments(id) {
  const { data, backend } = await apiAny((b) => b === "invidious"
    ? `/api/v1/comments/${encodeURIComponent(id)}`
    : `/comments/${encodeURIComponent(id)}`);
  const raw = data.comments || [];
  return raw.map((c) => ({
    author: c.author || "",
    authorId: c.authorId || String(c.commentorUrl || "").replace(/^\/channel\//, ""),
    text: c.content || c.commentText || "",
    likes: c.likeCount ?? c.likes ?? null,
    published: c.publishedText || (c.commentedTime ? fmtAgo(c.commentedTime) : ""),
    pinned: Boolean(c.isPinned || c.pinned),
    hearted: Boolean(c.creatorHeart || c.hearted)
  })).filter((c) => c.text);
}

async function applyDeArrow(video) {
  if (!settings.dearrow) return;
  try {
    const data = await fetchJSON(`https://sponsor.ajay.app/api/branding?videoID=${video.id}`, 6000);
    const title = data.titles && data.titles.find((t) => !t.locked) || (data.titles || [])[0];
    if (title && title.title) {
      const heading = document.querySelector(".watch h1");
      if (heading) heading.textContent = title.title.replace(/\s+/g, " ").trim();
      document.title = `${title.title} · vxtube`;
    }
  } catch {}
}

function cardHTML(v, opts = {}) {
  cardRegistry.set(v.id, v);
  const meta = [fmtViews(v.views), fmtAgo(v.uploaded)].filter(Boolean).join(" · ");
  const author = v.author
    ? (v.authorId
      ? `<a href="#/channel/${encodeURIComponent(v.authorId)}">${esc(v.author)}</a>`
      : esc(v.author))
    : "";
  return `
  <div class="card${opts.watched && opts.watched.has(v.id) ? " watched" : ""}">
    <a class="card-main" href="#/watch/${v.id}">
      <div class="thumb">
        ${v.thumbnail ? `<img src="${esc(v.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
        ${v.duration ? `<span class="dur">${fmtDuration(v.duration)}</span>` : ""}
        ${opts.isNew && opts.isNew(v) ? `<span class="new-badge">new</span>` : ""}
      ${progressBarHTML(v.id)}
      </div>
      <div>
        <h3>${esc(v.title)}</h3>
        <div class="meta">${author}${author && meta ? " · " : ""}${esc(meta)}</div>
      </div>
    </a>
    <button type="button" class="card-add" data-add="${v.id}" title="add to playlist" aria-label="add to playlist"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></button>
  </div>`;
}

function renderGrid(title, items, opts = {}) {
  document.title = title ? `${title} · vxtube` : "vxtube";
  if (!items.length) {
    app.innerHTML = `<h1 class="page">${esc(title)}</h1><div class="empty">nothing here</div>`;
    return;
  }
  app.innerHTML = `${title ? `<h1 class="page">${esc(title)}</h1>` : ""}<div class="grid">${items.map((v) => cardHTML(v, opts)).join("")}</div>`;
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

function videoEntry(video) {
  return {
    id: video.id,
    title: video.title,
    author: video.author || "",
    authorId: video.authorId || "",
    thumbnail: video.thumbnail || "",
    views: video.views ?? null,
    uploaded: video.uploaded ?? null,
    duration: video.duration || 0
  };
}

function getPlaylists() {
  let list = loadJSON("vxt:playlists", null);
  if (!Array.isArray(list)) {
    list = [
      { id: "favorites", name: "favorites", builtin: true, videos: getList("vxt:saved"), createdAt: Date.now() },
      { id: "watchlater", name: "watch later", builtin: true, videos: [], createdAt: Date.now() }
    ];
    saveJSON("vxt:playlists", list);
  }
  return list;
}

function savePlaylists(list) {
  saveJSON("vxt:playlists", list);
}

function getPlaylist(id) {
  return getPlaylists().find((pl) => pl.id === id) || null;
}

function createPlaylist(name) {
  const list = getPlaylists();
  const playlist = {
    id: "pl-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    name: name.trim() || "untitled playlist",
    builtin: false,
    videos: [],
    createdAt: Date.now()
  };
  list.push(playlist);
  savePlaylists(list);
  return playlist;
}

function toggleInPlaylist(playlistId, video) {
  const list = getPlaylists();
  const playlist = list.find((pl) => pl.id === playlistId);
  if (!playlist) return false;
  const existing = playlist.videos.findIndex((v) => v.id === video.id);
  if (existing >= 0) {
    playlist.videos.splice(existing, 1);
    savePlaylists(list);
    toast(`removed from ${playlist.name}`);
    return false;
  }
  playlist.videos.unshift(videoEntry(video));
  savePlaylists(list);
  toast(`added to ${playlist.name}`);
  return true;
}

function isSaved(id) {
  const favorites = getPlaylist("favorites");
  return Boolean(favorites && favorites.videos.some((v) => v.id === id));
}

function toggleSaved(video) {
  return toggleInPlaylist("favorites", video);
}

let playlistDialogVideo = null;

function openPlaylistDialog(video) {
  playlistDialogVideo = video;
  const dialog = document.getElementById("playlist-dialog");
  const choices = document.getElementById("playlist-choices");
  choices.innerHTML = getPlaylists().map((pl) => {
    const has = pl.videos.some((v) => v.id === video.id);
    return `<button type="button" class="playlist-choice${has ? " subbed" : ""}" data-playlist="${esc(pl.id)}">
      <span>${esc(pl.name)}</span><span class="meta">${pl.videos.length} videos${has ? " · added" : ""}</span>
    </button>`;
  }).join("");
  choices.querySelectorAll(".playlist-choice").forEach((btn) => {
    btn.addEventListener("click", () => {
      toggleInPlaylist(btn.dataset.playlist, playlistDialogVideo);
      openPlaylistDialog(playlistDialogVideo);
    });
  });
  document.getElementById("playlist-new-name").value = "";
  if (!dialog.open) dialog.showModal();
}

function getQueue() {
  const queue = loadJSON("vxt:queue", null);
  return queue && Array.isArray(queue.items) && queue.items.length ? queue : null;
}

function setQueue(items, index, name, shuffle = false, loop = false) {
  const queue = { items: items.map(videoEntry), index, name, shuffle, loop };
  saveJSON("vxt:queue", queue);
  return queue;
}

function playQueue(items, startIndex, name, shuffle = false) {
  let ordered = [...items];
  let index = startIndex;
  if (shuffle) {
    ordered = ordered
      .map((v) => [Math.random(), v])
      .sort((a, b) => a[0] - b[0])
      .map((pair) => pair[1]);
    index = 0;
  }
  const queue = setQueue(ordered, index, name, shuffle, getQueue()?.loop || false);
  location.hash = `#/watch/${queue.items[queue.index].id}`;
}

function queueAdvance(delta) {
  const queue = getQueue();
  if (!queue) return false;
  let next = queue.index + delta;
  if (next >= queue.items.length) {
    if (!queue.loop) return false;
    next = 0;
  }
  if (next < 0) next = queue.loop ? queue.items.length - 1 : 0;
  queue.index = next;
  saveJSON("vxt:queue", queue);
  location.hash = `#/watch/${queue.items[next].id}`;
  return true;
}

async function fetchRemotePlaylist(id) {
  const { data, base, backend } = await apiAny((b) => b === "invidious"
    ? `/api/v1/playlists/${encodeURIComponent(id)}`
    : `/playlists/${encodeURIComponent(id)}`);
  if (backend === "invidious") {
    return {
      name: data.title || "playlist",
      author: data.author || "",
      items: normItems(data.videos, base, backend)
    };
  }
  return {
    name: data.name || "playlist",
    author: data.uploader || "",
    items: normItems(data.relatedStreams, base, backend)
  };
}

function extractPlaylistId(input) {
  const s = String(input || "").trim();
  if (/^(PL|UU|OL|RD)[A-Za-z0-9_-]{10,}$/.test(s)) return s;
  try {
    const u = new URL(s);
    const list = u.searchParams.get("list");
    if (list && /^[A-Za-z0-9_-]{10,}$/.test(list)) return list;
  } catch {}
  return null;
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

function queuePanelHTML(currentId) {
  const queue = getQueue();
  if (!queue || !queue.items.some((v) => v.id === currentId)) return "";
  const index = queue.items.findIndex((v) => v.id === currentId);
  if (index !== queue.index) {
    queue.index = index;
    saveJSON("vxt:queue", queue);
  }
  return `
  <div class="queue-panel">
    <div class="queue-head">
      <strong>${esc(queue.name || "queue")}</strong>
      <span class="meta">${index + 1} / ${queue.items.length}</span>
      <span class="spacer"></span>
      <button type="button" id="queue-loop" class="${queue.loop ? "subbed" : ""}">loop</button>
      <button type="button" id="queue-clear">clear</button>
    </div>
    <div class="queue-list">
      ${queue.items.map((v, i) => `
        <a class="queue-item${i === index ? " current" : ""}" href="#/watch/${v.id}">
          <span class="meta">${i === index ? "▶" : i + 1}</span>
          <span class="queue-title">${esc(v.title)}</span>
        </a>`).join("")}
    </div>
    <div class="queue-nav">
      <button type="button" id="queue-prev">prev</button>
      <button type="button" id="queue-next">next</button>
    </div>
  </div>`;
}

function wireQueuePanel() {
  const loopBtn = document.getElementById("queue-loop");
  if (loopBtn) loopBtn.addEventListener("click", () => {
    const queue = getQueue();
    if (!queue) return;
    queue.loop = !queue.loop;
    saveJSON("vxt:queue", queue);
    loopBtn.classList.toggle("subbed", queue.loop);
    toast(queue.loop ? "queue loop on" : "queue loop off");
  });
  const clearBtn = document.getElementById("queue-clear");
  if (clearBtn) clearBtn.addEventListener("click", () => {
    localStorage.removeItem("vxt:queue");
    route(true);
  });
  const prevBtn = document.getElementById("queue-prev");
  if (prevBtn) prevBtn.addEventListener("click", () => queueAdvance(-1));
  const nextBtn = document.getElementById("queue-next");
  if (nextBtn) nextBtn.addEventListener("click", () => queueAdvance(1));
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
  const chapters = parseChapters(video.description);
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
        <button id="save-btn" type="button">${isSaved(id) ? "saved" : "save"}</button>
        ${subButtonHTML({ id: video.authorId, name: video.author, avatar: "" })}
        <button id="add-playlist-btn" type="button">add to playlist</button>
        ${!useEmbed ? `<button id="theatre-btn" type="button">theatre</button>
        <button id="pip-btn" type="button">pip</button>` : ""}
        <button id="comments-btn" type="button">comments</button>
        <span class="spacer"></span>
        <button id="copy-btn" type="button">copy clean link</button>
        <a href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener noreferrer"><button type="button">open on youtube</button></a>
      </div>
      ${chapters.length ? `<div class="chapters">${chapters.map((c, i) =>
        `<button type="button" class="chapter" data-seconds="${c.seconds}" data-index="${i}"><span class="meta">${fmtDuration(c.seconds)}</span> ${esc(c.title)}</button>`).join("")}</div>` : ""}
      ${video.description ? `<div class="desc">${linkify(video.description)}</div>` : ""}
      <div id="comments" hidden></div>
    </div>
    <aside class="side">
      ${queuePanelHTML(id)}
      <h2>up next</h2>
      ${video.related.length ? video.related.map(cardHTML).join("") : `<div class="meta">none loaded</div>`}
    </aside>
  </div>`;

  wireSubButton({ id: video.authorId, name: video.author, avatar: "" });
  document.getElementById("add-playlist-btn").addEventListener("click", () => openPlaylistDialog(video));
  wireQueuePanel();
  applyDeArrow(video);

  const theatreBtn = document.getElementById("theatre-btn");
  if (theatreBtn) theatreBtn.addEventListener("click", () => {
    document.querySelector(".watch").classList.toggle("theatre");
  });
  const pipBtn = document.getElementById("pip-btn");
  if (pipBtn) pipBtn.addEventListener("click", async () => {
    const player = document.getElementById("player");
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (player) await player.requestPictureInPicture();
    } catch {
      toast("pip not available here");
    }
  });
  const commentsBtn = document.getElementById("comments-btn");
  if (commentsBtn) commentsBtn.addEventListener("click", async () => {
    const box = document.getElementById("comments");
    if (!box.hidden) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML = `<div class="meta">loading comments…</div>`;
    try {
      const comments = await fetchComments(id);
      box.innerHTML = comments.length ? comments.map((c) => `
        <div class="comment">
          <div class="meta">${c.authorId ? `<a href="#/channel/${encodeURIComponent(c.authorId)}">${esc(c.author)}</a>` : esc(c.author)}${c.published ? " · " + esc(c.published) : ""}${c.likes !== null ? " · " + Number(c.likes).toLocaleString() + " likes" : ""}${c.pinned ? " · pinned" : ""}${c.hearted ? " · hearted" : ""}</div>
          <div class="comment-text">${linkify(c.text)}</div>
        </div>`).join("")
        : `<div class="meta">no comments came back</div>`;
    } catch (err) {
      box.innerHTML = `<div class="meta">comments failed: ${esc(err.message)}</div>`;
    }
  });
  document.getElementById("save-btn").addEventListener("click", (e) => {
    e.target.textContent = toggleSaved(video) ? "saved" : "save";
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
          const savedProgress = getProgress()[id];
  let resumed = false;
  player.addEventListener("loadedmetadata", () => {
    if (resumed || !savedProgress) return;
    resumed = true;
    if (savedProgress.t > 10 && player.duration && savedProgress.t < player.duration - 30) {
      player.currentTime = savedProgress.t;
      toast(`resumed at ${fmtDuration(savedProgress.t)}`);
    }
  });
  let lastProgressSave = 0;
  player.addEventListener("timeupdate", () => {
    const now = Date.now();
    if (now - lastProgressSave > 5000 && player.duration) {
      lastProgressSave = now;
      const progress = getProgress();
      if (player.currentTime > 5 && player.currentTime < player.duration - 15) {
        progress[id] = { t: Math.floor(player.currentTime), d: Math.floor(player.duration), ts: now };
      } else {
        delete progress[id];
      }
      const entries = Object.entries(progress).sort((a, b) => b[1].ts - a[1].ts).slice(0, 300);
      saveJSON("vxt:progress", Object.fromEntries(entries));
    }
    if (chapters.length) {
      let current = 0;
      chapters.forEach((c, i) => {
        if (player.currentTime >= c.seconds) current = i;
      });
      document.querySelectorAll(".chapter").forEach((el, i) => {
        el.classList.toggle("current", i === current);
      });
    }
  });
  document.querySelectorAll(".chapter").forEach((el) => {
    el.addEventListener("click", () => {
      player.currentTime = Number(el.dataset.seconds);
      player.play().catch(() => {});
    });
  });

  player.addEventListener("ended", () => {
    const queue = getQueue();
    if (queue && queue.items[queue.index] && queue.items[queue.index].id === id) {
      if (!queueAdvance(1)) toast("queue finished");
    }
  });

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

function validSubs(list) {
  return Array.isArray(list)
    ? list.filter((c) => c && typeof c === "object" && typeof c.id === "string" && c.id)
    : [];
}

function mergeSubs(primary, extra) {
  const seen = new Set();
  return [...primary, ...extra].filter((c) => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
}

function sortSubs(list) {
  return list.sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
}

function getProfiles() {
  let profiles = loadJSON("vxt:profiles", null);
  if (Array.isArray(profiles)) {
    profiles = profiles.filter((pr) => pr && typeof pr === "object" && typeof pr.id === "string" && pr.id);
  }
  if (!Array.isArray(profiles) || !profiles.length) {
    profiles = [{ id: "default", name: "default", subs: validSubs(loadJSON("vxt:subs", [])) }];
    saveJSON("vxt:profiles", profiles);
  }
  return profiles;
}

function defaultProfile(profiles) {
  return profiles.find((pr) => pr.id === "default") || profiles[0];
}

function activeProfile(profiles) {
  const id = localStorage.getItem("vxt:active-profile");
  return profiles.find((pr) => pr.id === id) || profiles[0];
}

function activeProfileId() {
  return activeProfile(getProfiles()).id;
}

function getSubs() {
  const profiles = getProfiles();
  const profile = activeProfile(profiles);
  const own = mergeSubs(validSubs(profile.subs), []);
  if (profile !== defaultProfile(profiles)) return own;
  const main = validSubs(loadJSON("vxt:subs", []));
  const merged = mergeSubs(own, main);
  const ownIds = new Set(own.map((c) => c.id));
  const mainIds = new Set(main.map((c) => c.id));
  if (merged.some((c) => !ownIds.has(c.id)) || merged.some((c) => !mainIds.has(c.id))) {
    sortSubs(merged);
    profile.subs = merged;
    saveJSON("vxt:profiles", profiles);
    saveJSON("vxt:subs", merged);
  }
  return merged;
}

function saveSubs(list) {
  const profiles = getProfiles();
  const profile = activeProfile(profiles);
  let next = mergeSubs(validSubs(list), []);
  if (profile === defaultProfile(profiles)) {
    const before = new Set(validSubs(profile.subs).map((c) => c.id));
    const mainOnly = validSubs(loadJSON("vxt:subs", [])).filter((c) => !before.has(c.id));
    if (mainOnly.length) next = sortSubs(mergeSubs(next, mainOnly));
    profile.subs = next;
    saveJSON("vxt:profiles", profiles);
    saveJSON("vxt:subs", next);
  } else {
    profile.subs = next;
    saveJSON("vxt:profiles", profiles);
  }
  localStorage.removeItem("vxt:feedcache");
}

function createProfile(name) {
  const profiles = getProfiles();
  const profile = {
    id: "profile-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    name: name.trim() || "untitled profile",
    subs: []
  };
  profiles.push(profile);
  saveJSON("vxt:profiles", profiles);
  localStorage.setItem("vxt:active-profile", profile.id);
  return profile;
}

function isSubscribed(id) {
  return getSubs().some((c) => c.id === id);
}

function toggleSub(channel) {
  let list = getSubs();
  if (list.some((c) => c.id === channel.id)) {
    list = list.filter((c) => c.id !== channel.id);
    saveSubs(list);
    toast(`unsubscribed from ${channel.name || "channel"}`);
    return false;
  }
  list.push({
    id: channel.id,
    name: channel.name || channel.id,
    avatar: channel.avatar || "",
    addedAt: Date.now()
  });
  list.sort((a, b) => a.name.localeCompare(b.name));
  saveSubs(list);
  toast(`subscribed to ${channel.name || "channel"}`);
  return true;
}

function subButtonHTML(channel) {
  if (!channel.id) return "";
  const on = isSubscribed(channel.id);
  return `<button id="sub-btn" type="button" class="${on ? "subbed" : ""}">${on ? "subscribed" : "subscribe"}</button>`;
}

function wireSubButton(channel) {
  const btn = document.getElementById("sub-btn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    const on = toggleSub(channel);
    btn.textContent = on ? "subscribed" : "subscribe";
    btn.classList.toggle("subbed", on);
  });
}

async function fetchFeed(force = false) {
  const subs = getSubs();
  const cache = loadJSON("vxt:feedcache", null);
  const subIds = subs.map((c) => c.id).sort();
  if (!force && cache && Array.isArray(cache.items) && Array.isArray(cache.subIds)
      && cache.subIds.join("\n") === subIds.join("\n") && Date.now() - cache.ts < 3 * 3600e3) {
    return { items: cache.items, cachedAt: cache.ts, failures: cache.failures || 0 };
  }
  const items = [];
  let failures = 0;
  let index = 0;
  async function worker() {
    while (index < subs.length) {
      const channel = subs[index];
      index += 1;
      try {
        const { items: videos } = await fetchChannel(channel.id);
        for (const v of videos.slice(0, 15)) items.push(v);
      } catch {
        failures += 1;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, subs.length) }, worker));
  const seen = new Set();
  const deduped = items.filter((v) => {
    if (seen.has(v.id)) return false;
    seen.add(v.id);
    return true;
  });
  deduped.sort((a, b) => (Number(b.uploaded) || 0) - (Number(a.uploaded) || 0));
  const trimmed = deduped.slice(0, 200);
  saveJSON("vxt:feedcache", { ts: Date.now(), subIds, items: trimmed, failures });
  return { items: trimmed, cachedAt: Date.now(), failures };
}

function parseSubsImport(text) {
  const found = new Map();
  const add = (id, name) => {
    if (id && /^UC[A-Za-z0-9_-]{22}$/.test(id) && !found.has(id)) {
      found.set(id, { id, name: name || id, avatar: "", addedAt: Date.now() });
    }
  };
  try {
    const data = JSON.parse(text);
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      const id = node.id || node.channelId || node._id || "";
      const url = node.url || node.channelUrl || "";
      const name = node.name || node.title || node.channelTitle || "";
      if (typeof id === "string") add(id, name);
      if (typeof url === "string") {
        const m = url.match(/UC[A-Za-z0-9_-]{22}/);
        if (m) add(m[0], name);
      }
      Object.values(node).forEach(walk);
    };
    walk(data);
  } catch {}
  if (!found.size) {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/UC[A-Za-z0-9_-]{22}/);
      if (!m) continue;
      const titleMatch = line.match(/title="([^"]+)"/) || line.match(/text="([^"]+)"/);
      let name = titleMatch ? titleMatch[1] : "";
      if (!name && line.includes(",")) {
        const parts = line.split(",").map((x) => x.trim().replace(/^"|"$/g, ""));
        name = parts.find((x) => x && !x.includes("UC") && !x.startsWith("http")) || "";
      }
      add(m[0], name);
    }
  }
  return [...found.values()];
}

function downloadFile(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function exportSubs(format) {
  const subs = getSubs();
  if (format === "opml") {
    const outlines = subs.map((c) =>
      `    <outline text="${esc(c.name)}" title="${esc(c.name)}" type="rss" xmlUrl="https://www.youtube.com/feeds/videos.xml?channel_id=${c.id}" htmlUrl="https://www.youtube.com/channel/${c.id}"/>`
    ).join("\n");
    downloadFile("vxtube-subscriptions.opml",
      `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="1.1">\n  <head><title>vxtube subscriptions</title></head>\n  <body>\n${outlines}\n  </body>\n</opml>\n`,
      "text/x-opml");
  } else {
    downloadFile("vxtube-subscriptions.json", JSON.stringify(subs, null, 2), "application/json");
  }
  toast(`exported ${subs.length} subscriptions`);
}

async function renderSubs() {
  const subs = getSubs();
  document.title = "feed · vxtube";
  if (!subs.length) {
    app.innerHTML = `
      <h1 class="page">subscription feed</h1>
      <div class="empty">
        <p>no subscriptions yet. hit subscribe on any channel or video, or import a list.</p>
        <p><label class="import-label">import subscriptions<input id="import-file" type="file" accept=".json,.opml,.xml,.csv,.txt" hidden></label></p>
        <p><a href="#/channels"><button type="button">channels and profiles</button></a></p>
      </div>`;
    wireImport();
    return;
  }
  setStatus(`loading feed from ${subs.length} channels…`);
  const { items, cachedAt, failures } = await fetchFeed();
  const lastVisit = loadJSON("vxt:feedseen", 0);
  const watched = new Set(getList("vxt:history").map((v) => v.id));
  const ageMin = Math.round((Date.now() - cachedAt) / 60000);
  setStatus(`feed updated ${ageMin < 1 ? "just now" : ageMin + "m ago"}${failures ? `, ${failures} channels failed` : ""}`);
  app.innerHTML = `
    <div class="page-head">
      <h1 class="page">subscription feed</h1>
      <span class="spacer"></span>
      <button id="feed-refresh" type="button">refresh</button>
      <a href="#/channels"><button type="button">channels (${subs.length})</button></a>
    </div>
    ${items.length
      ? `<div class="grid">${items.map((v) => cardHTML(v, {
          watched,
          isNew: (x) => lastVisit && Number(x.uploaded) * (Number(x.uploaded) > 1e12 ? 1 : 1000) > lastVisit
        })).join("")}</div>`
      : `<div class="empty">no videos came back. instances may be struggling, try refresh.</div>`}`;
  saveJSON("vxt:feedseen", Date.now());
  document.getElementById("feed-refresh").addEventListener("click", async () => {
    localStorage.removeItem("vxt:feedcache");
    await renderSubs();
  });
}

function wireImport() {
  const input = document.getElementById("import-file");
  if (!input) return;
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    const text = await file.text();
    const imported = parseSubsImport(text);
    if (!imported.length) {
      toast("no channel ids found in that file");
      return;
    }
    const existing = getSubs();
    const known = new Set(existing.map((c) => c.id));
    const fresh = imported.filter((c) => !known.has(c.id));
    const merged = [...existing, ...fresh].sort((a, b) => a.name.localeCompare(b.name));
    saveSubs(merged);
    toast(`imported ${fresh.length} new subscriptions`);
    route(true);
  });
}

function renderChannels() {
  const subs = getSubs();
  const profiles = getProfiles();
  const activeId = activeProfileId();
  document.title = "channels · vxtube";
  app.innerHTML = `
    <div class="page-head">
      <h1 class="page">channels (${subs.length})</h1>
      <span class="spacer"></span>
      <label class="import-label">import<input id="import-file" type="file" accept=".json,.opml,.xml,.csv,.txt" hidden></label>
      <button id="export-json" type="button">export json</button>
      <button id="export-opml" type="button">export opml</button>
    </div>
    <div class="filter-bar">
      <label class="profile-picker">profile
        <select id="profile-select">${profiles.map((pr) =>
          `<option value="${esc(pr.id)}"${pr.id === activeId ? " selected" : ""}>${esc(pr.name || pr.id)}</option>`).join("")}</select>
      </label>
      <label class="profile-picker">new profile
        <input id="profile-name" type="text" placeholder="name" autocomplete="off">
      </label>
      <button id="profile-create" type="button">create profile</button>
    </div>
    ${subs.length ? `<div class="channel-list">${subs.map((c) => `
      <div class="channel-row">
        ${c.avatar ? `<img src="${esc(c.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="avatar-fallback">${esc((c.name || "?").slice(0, 1).toUpperCase())}</span>`}
        <a href="#/channel/${encodeURIComponent(c.id)}">${esc(c.name)}</a>
        <span class="spacer"></span>
        <button type="button" class="unsub-btn" data-id="${esc(c.id)}">unsubscribe</button>
      </div>`).join("")}</div>`
      : `<div class="empty">no subscriptions yet</div>`}`;
  wireImport();
  document.getElementById("profile-select").addEventListener("change", (e) => {
    localStorage.setItem("vxt:active-profile", e.target.value);
    renderChannels();
  });
  document.getElementById("profile-create").addEventListener("click", () => {
    const name = document.getElementById("profile-name").value.trim();
    if (!name) {
      toast("name the profile first");
      return;
    }
    createProfile(name);
    toast(`profile ${name} created`);
    renderChannels();
  });
  document.getElementById("export-json").addEventListener("click", () => exportSubs("json"));
  document.getElementById("export-opml").addEventListener("click", () => exportSubs("opml"));
  app.querySelectorAll(".unsub-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const channel = getSubs().find((c) => c.id === btn.dataset.id);
      if (channel) toggleSub(channel);
      renderChannels();
    });
  });
}

function playlistCover(pl) {
  const first = pl.videos.find((v) => v.thumbnail);
  return first ? first.thumbnail : "";
}

function renderPlaylists() {
  const playlists = getPlaylists();
  document.title = "playlists · vxtube";
  app.innerHTML = `
    <div class="page-head">
      <h1 class="page">playlists</h1>
      <span class="spacer"></span>
      <button id="new-playlist" type="button">new playlist</button>
    </div>
    <div class="grid">${playlists.map((pl) => `
      <div class="card">
        <a class="card-main" href="#/playlist/${encodeURIComponent(pl.id)}">
          <div class="thumb">
            ${playlistCover(pl) ? `<img src="${esc(playlistCover(pl))}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
            <span class="dur">${pl.videos.length} videos</span>
          </div>
          <div><h3>${esc(pl.name)}</h3></div>
        </a>
      </div>`).join("")}
    </div>`;
  document.getElementById("new-playlist").addEventListener("click", () => {
    const name = prompt("playlist name");
    if (name && name.trim()) {
      const pl = createPlaylist(name);
      location.hash = `#/playlist/${pl.id}`;
    }
  });
}

function renderPlaylist(id) {
  const pl = getPlaylist(id);
  if (!pl) {
    app.innerHTML = `<div class="empty">playlist not found</div>`;
    return;
  }
  document.title = `${pl.name} · vxtube`;
  const watched = new Set(getList("vxt:history").map((v) => v.id));
  app.innerHTML = `
    <div class="page-head">
      <h1 class="page">${esc(pl.name)}</h1>
      <span class="meta">${pl.videos.length} videos</span>
      <span class="spacer"></span>
      ${pl.videos.length ? `
        <button id="pl-play" type="button">play all</button>
        <button id="pl-shuffle" type="button">shuffle</button>` : ""}
      ${pl.builtin ? "" : `
        <button id="pl-rename" type="button">rename</button>
        <button id="pl-delete" type="button">delete</button>`}
    </div>
    ${pl.videos.length ? `<div class="playlist-rows">${pl.videos.map((v, i) => `
      <div class="playlist-row">
        <span class="meta">${i + 1}</span>
        <a class="playlist-row-main" href="#/watch/${v.id}">
          ${v.thumbnail ? `<img src="${esc(v.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
          <span>
            <span class="playlist-row-title${watched.has(v.id) ? " watched-title" : ""}">${esc(v.title)}</span>
            <span class="meta">${esc(v.author || "")}${v.duration ? " · " + fmtDuration(v.duration) : ""}</span>
          </span>
        </a>
        <button type="button" class="row-btn" data-move="-1" data-index="${i}" title="move up">↑</button>
        <button type="button" class="row-btn" data-move="1" data-index="${i}" title="move down">↓</button>
        <button type="button" class="row-btn" data-remove="${i}" title="remove">✕</button>
      </div>`).join("")}</div>`
      : `<div class="empty">empty. use the + on any video card or add to playlist on the watch page.</div>`}`;
  const playBtn = document.getElementById("pl-play");
  if (playBtn) playBtn.addEventListener("click", () => playQueue(pl.videos, 0, pl.name));
  const shuffleBtn = document.getElementById("pl-shuffle");
  if (shuffleBtn) shuffleBtn.addEventListener("click", () => playQueue(pl.videos, 0, pl.name, true));
  const renameBtn = document.getElementById("pl-rename");
  if (renameBtn) renameBtn.addEventListener("click", () => {
    const name = prompt("playlist name", pl.name);
    if (name && name.trim()) {
      const list = getPlaylists();
      list.find((x) => x.id === id).name = name.trim();
      savePlaylists(list);
      renderPlaylist(id);
    }
  });
  const deleteBtn = document.getElementById("pl-delete");
  if (deleteBtn) deleteBtn.addEventListener("click", () => {
    if (!confirm(`delete playlist "${pl.name}"?`)) return;
    savePlaylists(getPlaylists().filter((x) => x.id !== id));
    location.hash = "#/playlists";
  });
  app.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const list = getPlaylists();
      list.find((x) => x.id === id).videos.splice(Number(btn.dataset.remove), 1);
      savePlaylists(list);
      renderPlaylist(id);
    });
  });
  app.querySelectorAll("[data-move]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const list = getPlaylists();
      const videos = list.find((x) => x.id === id).videos;
      const from = Number(btn.dataset.index);
      const to = from + Number(btn.dataset.move);
      if (to < 0 || to >= videos.length) return;
      [videos[from], videos[to]] = [videos[to], videos[from]];
      savePlaylists(list);
      renderPlaylist(id);
    });
  });
}

async function renderRemotePlaylist(id) {
  setStatus("loading playlist…");
  const { name, author, items } = await fetchRemotePlaylist(id);
  setStatus(viaStatus());
  document.title = `${name} · vxtube`;
  app.innerHTML = `
    <div class="page-head">
      <h1 class="page">${esc(name)}</h1>
      ${author ? `<span class="meta">${esc(author)}</span>` : ""}
      <span class="meta">${items.length} videos</span>
      <span class="spacer"></span>
      ${items.length ? `
        <button id="remote-play" type="button">play all</button>
        <button id="remote-shuffle" type="button">shuffle</button>
        <button id="remote-save" type="button">save copy</button>` : ""}
    </div>
    ${items.length ? `<div class="grid">${items.map((v) => cardHTML(v)).join("")}</div>`
      : `<div class="empty">no videos came back for that playlist</div>`}`;
  const playBtn = document.getElementById("remote-play");
  if (playBtn) playBtn.addEventListener("click", () => playQueue(items, 0, name));
  const shuffleBtn = document.getElementById("remote-shuffle");
  if (shuffleBtn) shuffleBtn.addEventListener("click", () => playQueue(items, 0, name, true));
  const saveBtn = document.getElementById("remote-save");
  if (saveBtn) saveBtn.addEventListener("click", () => {
    const pl = createPlaylist(name);
    const list = getPlaylists();
    list.find((x) => x.id === pl.id).videos = items.map(videoEntry);
    savePlaylists(list);
    toast(`saved as ${name}`);
    location.hash = `#/playlist/${pl.id}`;
  });
}

async function fetchChannelTab(id, tab) {
  if (tab === "videos") return fetchChannel(id);
  const paths = {
    shorts: (b) => b === "invidious" ? `/api/v1/channels/${encodeURIComponent(id)}/shorts` : `/channel/tabs?data=${encodeURIComponent(JSON.stringify({ id, tab: "shorts" }))}`,
    live: (b) => b === "invidious" ? `/api/v1/channels/${encodeURIComponent(id)}/streams` : `/channel/tabs?data=${encodeURIComponent(JSON.stringify({ id, tab: "livestreams" }))}`,
    playlists: (b) => b === "invidious" ? `/api/v1/channels/${encodeURIComponent(id)}/playlists` : `/channel/tabs?data=${encodeURIComponent(JSON.stringify({ id, tab: "playlists" }))}`
  };
  const { data, base, backend } = await apiAny(paths[tab]);
  const raw = backend === "invidious" ? (data.videos || data.playlists || []) : (data.content || []);
  if (tab === "playlists") {
    return {
      playlists: raw.map((pl) => ({
        id: pl.playlistId || String(pl.url || "").split("list=")[1] || "",
        name: pl.title || pl.name || "playlist",
        count: pl.videoCount ?? pl.videos ?? null,
        thumbnail: pl.playlistThumbnail || pl.thumbnail || ""
      })).filter((pl) => pl.id)
    };
  }
  return { items: normItems(raw, base, backend) };
}

async function renderChannelPage(id, tab = "videos") {
  setStatus("loading channel…");
  const { name, avatar, items } = await fetchChannel(id);
  setStatus(viaStatus());
  document.title = `${name} · vxtube`;
  const tabs = ["videos", "shorts", "live", "playlists", "about"];
  app.innerHTML = `
    <div class="page-head">
      ${avatar ? `<img class="channel-avatar" src="${esc(avatar)}" alt="" referrerpolicy="no-referrer">` : ""}
      <h1 class="page">${esc(name)}</h1>
      ${subButtonHTML({ id, name, avatar })}
    </div>
    <div class="tabs">${tabs.map((t) =>
      `<button type="button" class="tab${t === tab ? " current" : ""}" data-tab="${t}">${t}</button>`).join("")}
    </div>
    <div id="channel-tab-body">
      ${tab === "videos"
        ? (items.length ? `<div class="grid">${items.map((v) => cardHTML(v)).join("")}</div>` : `<div class="empty">no videos loaded</div>`)
        : `<div class="empty">loading ${tab}…</div>`}
    </div>`;
  wireSubButton({ id, name, avatar });
  app.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => renderChannelPage(id, btn.dataset.tab));
  });
  if (tab === "videos") return;
  const body = document.getElementById("channel-tab-body");
  try {
    if (tab === "about") {
      body.innerHTML = `<div class="desc">channel id: ${esc(id)}\n\n<a href="https://www.youtube.com/channel/${encodeURIComponent(id)}" target="_blank" rel="noopener noreferrer">open on youtube</a></div>`;
      return;
    }
    const result = await fetchChannelTab(id, tab);
    if (tab === "playlists") {
      body.innerHTML = result.playlists.length ? `<div class="grid">${result.playlists.map((pl) => `
        <div class="card">
          <a class="card-main" href="#/remote-playlist/${encodeURIComponent(pl.id)}">
            <div class="thumb">
              ${pl.thumbnail ? `<img src="${esc(pl.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}
              ${pl.count !== null ? `<span class="dur">${pl.count} videos</span>` : ""}
            </div>
            <div><h3>${esc(pl.name)}</h3></div>
          </a>
        </div>`).join("")}</div>` : `<div class="empty">no playlists came back</div>`;
      return;
    }
    body.innerHTML = result.items.length
      ? `<div class="grid">${result.items.map((v) => cardHTML(v)).join("")}</div>`
      : `<div class="empty">nothing came back for ${tab}</div>`;
  } catch (err) {
    body.innerHTML = `<div class="empty">${tab} failed: ${esc(err.message)}</div>`;
  }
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
      await renderSearch(q);
    } else if (page === "watch") {
      const id = extractVideoId(decodeURIComponent(arg));
      if (!id) {
        app.innerHTML = `<div class="empty">that doesn't look like a video id</div>`;
        return;
      }
      await renderWatch(id);
    } else if (page === "subs") {
      await renderSubs();
    } else if (page === "channels") {
      setStatus("");
      renderChannels();
    } else if (page === "channel") {
      await renderChannelPage(decodeURIComponent(arg));
    } else if (page === "playlists") {
      setStatus("");
      renderPlaylists();
    } else if (page === "playlist") {
      setStatus("");
      renderPlaylist(decodeURIComponent(arg));
    } else if (page === "remote-playlist") {
      await renderRemotePlaylist(decodeURIComponent(arg));
    } else if (page === "saved") {
      location.hash = "#/playlist/favorites";
      return;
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
  const playlistId = extractPlaylistId(q);
  if (id) location.hash = `#/watch/${id}`;
  else if (playlistId) location.hash = `#/remote-playlist/${playlistId}`;
  else location.hash = `#/search/${encodeURIComponent(q)}`;
});

document.addEventListener("click", (e) => {
  const btn = e.target.closest(".card-add");
  if (!btn) return;
  e.preventDefault();
  const video = cardRegistry.get(btn.dataset.add);
  if (video) openPlaylistDialog(video);
});

document.getElementById("playlist-cancel").addEventListener("click", () => {
  document.getElementById("playlist-dialog").close();
});

document.getElementById("playlist-dialog").addEventListener("click", (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});

document.getElementById("playlist-form").addEventListener("submit", () => {
  const name = document.getElementById("playlist-new-name").value.trim();
  if (!name || !playlistDialogVideo) return;
  const pl = createPlaylist(name);
  toggleInPlaylist(pl.id, playlistDialogVideo);
});

function exportAllData() {
  const data = { app: "vxtube", version: 1, exportedAt: new Date().toISOString(), keys: {} };
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.startsWith("vxt:")) data.keys[key] = localStorage.getItem(key);
  }
  downloadFile("vxtube-backup.json", JSON.stringify(data, null, 2), "application/json");
}

function importAllData(file) {
  file.text().then((text) => {
    const data = JSON.parse(text);
    if (!data || data.app !== "vxtube" || !data.keys || typeof data.keys !== "object" || Array.isArray(data.keys)) {
      throw new Error("not a vxtube backup");
    }
    const entries = Object.entries(data.keys)
      .filter(([key, value]) => key.startsWith("vxt:") && typeof value === "string")
      .map(([key, value]) => {
        if (key !== "vxt:profiles" && key !== "vxt:subs" && key !== "vxt:playlists") return [key, value];
        let parsed = null;
        try { parsed = JSON.parse(value); } catch {}
        if (!Array.isArray(parsed)) return [key, "[]"];
        if (key === "vxt:profiles") {
          parsed = parsed
            .filter((pr) => pr && typeof pr === "object")
            .map((pr) => ({ ...pr, subs: Array.isArray(pr.subs) ? pr.subs : [] }));
        }
        if (key === "vxt:playlists") {
          parsed = parsed
            .filter((pl) => pl && typeof pl === "object")
            .map((pl) => ({ ...pl, videos: Array.isArray(pl.videos) ? pl.videos : [] }));
        }
        return [key, JSON.stringify(parsed)];
      });
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("vxt:")) localStorage.removeItem(key);
    }
    entries.forEach(([key, value]) => localStorage.setItem(key, value));
    toast("backup restored");
    location.reload();
  }).catch((err) => toast(`import failed: ${err.message}`));
}

if ("serviceWorker" in navigator && location.pathname.includes("/breakage")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

const dialog = document.getElementById("settings");

function fillSettings() {
  document.getElementById("set-mode").value = settings.mode;
  document.getElementById("set-backend").value = settings.backend;
  document.getElementById("set-instance").value = settings.instance;
  document.getElementById("set-region").value = settings.region;
  document.getElementById("set-history").checked = settings.history;
  document.getElementById("set-sponsor").checked = settings.sponsor;
  document.getElementById("set-dearrow").checked = settings.dearrow;
  document.getElementById("instance-status").textContent = currentInstance
    ? `last working instance: ${currentInstance}`
    : "no instance contacted yet this session";
}

document.getElementById("settings-btn").addEventListener("click", () => {
  fillSettings();
  dialog.showModal();
});

document.getElementById("settings-cancel").addEventListener("click", () => dialog.close());

document.getElementById("backup-export").addEventListener("click", exportAllData);

document.getElementById("backup-file").addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) importAllData(file);
});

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
    sponsor: document.getElementById("set-sponsor").checked,
    dearrow: document.getElementById("set-dearrow").checked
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
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("vxt:")) localStorage.removeItem(key);
  }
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
