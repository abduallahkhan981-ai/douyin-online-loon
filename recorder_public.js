// 抖音互关好友在线记录 · 公开版（零配置）
// 流程：装插件 → 浏览器打开 douyin.com（自动桌面版）扫码登录 → 点开「消息」停留半分钟
//       → 插件自动抓凭证、生成专属 ID、弹通知带看板链接。
// 原理：网页版接口 spotlight/relation 拿互关名单，im/user/active/status 查 last_active_time，
//       距今 <=5 分钟判定在线。抖音 App 不用开，Loon 开着即可。
// 隐私：抖音登录凭证只存手机本地，绝不上传；后端只存好友昵称/头像/在线时段。
const BACKEND = "https://douyin.leemby.us.ci";
const TEMPLATE_KEY = "douyin_pub_template";
const STATE_KEY = "douyin_pub_state";
const LOG_KEY = "douyin_pub_log";
const ID_KEY = "douyin_pub_id";
const READY_KEY = "douyin_pub_ready_notified";
const LAST_UPLOAD_KEY = "douyin_pub_last_upload";
const FRIENDS_CACHE_KEY = "douyin_pub_friends_cache";
const FAIL_KEY = "douyin_pub_fail_count";
const ALERT_DAY_KEY = "douyin_pub_expire_alert_day";
const ONLINE_WINDOW_SEC = 300;
const POLL_MIN_INTERVAL_MS = 50 * 1000;
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function arg(name) {
  try { if (typeof $argument === "object" && $argument && $argument[name] != null) return String($argument[name]).trim(); } catch (e) {}
  return "";
}
function isTrue(v) { return v === true || v === "true" || v === 1 || v === "1"; }
function store(k) { try { return ($persistentStore.read(k) || "").toString(); } catch (e) { return ""; } }
function save(k, v) { try { $persistentStore.write(String(v), k); } catch (e) {} }
function notify(t, b, url) {
  try {
    if (url) $notification.post(t, "", b, { openUrl: url });
    else $notification.post(t, "", b);
  } catch (e) { try { $notification.post(t, "", b); } catch (e2) {} }
}
function pad(n) { return String(n).padStart(2, "0"); }
function fmt(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h > 0 ? (h + "小时" + m + "分钟") : (m + "分钟");
}
function dayKey(ts) { const d = new Date(ts); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function loadJSON(k, dft) { try { const v = JSON.parse(store(k) || ""); return v == null ? dft : v; } catch (e) { return dft; } }

function getOrCreateId() {
  let id = store(ID_KEY).trim();
  if (/^[A-Za-z0-9_-]{16,64}$/.test(id)) return id;
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  id = "";
  try {
    const buf = new Uint8Array(24);
    crypto.getRandomValues(buf);
    for (let i = 0; i < 24; i++) id += chars[buf[i] % chars.length];
  } catch (e) {
    const seed = Date.now() + Math.random() * 1e9;
    for (let i = 0; i < 24; i++) id += chars[Math.floor((Math.random() * 1e6 + seed + i * 7919) % chars.length)];
  }
  save(ID_KEY, id);
  return id;
}
function boardUrl() { return BACKEND + "/?id=" + getOrCreateId(); }

function handleUaRewrite() {
  try {
    const headers = Object.assign({}, ($request && $request.headers) || {});
    Object.keys(headers).forEach((k) => { if (k.toLowerCase() === "user-agent") delete headers[k]; });
    headers["User-Agent"] = DESKTOP_UA;
    $done({ headers: headers });
  } catch (e) { $done({}); }
}

function handleCapture() {
  try {
    const url = ($request && $request.url) || "";
    let name = "";
    if (url.indexOf("spotlight/relation") !== -1) name = "spotlight_relation";
    else if (url.indexOf("im/user/info") !== -1) name = "im_user_info";
    if (name) {
      const tpl = loadJSON(TEMPLATE_KEY, {});
      const first = !tpl[name];
      tpl[name] = { url: url, method: ($request.method || "GET"), headers: $request.headers || {}, body: $request.body || "", at: fmt(Date.now()) };
      save(TEMPLATE_KEY, JSON.stringify(tpl));
      if (first && !store(READY_KEY)) {
        notify("抖音在线记录", "凭证已抓到，正在生成你的看板，约 1 分钟后弹「已就绪」通知。");
      }
    }
  } catch (e) {}
  $done({});
}

function httpReq(opt) {
  return new Promise((resolve) => {
    const cb = (err, resp, body) => resolve({ err: err, status: resp && (resp.status || resp.statusCode), body: body || "" });
    try {
      const m = (opt.method || "GET").toUpperCase();
      if (m === "POST") $httpClient.post(opt, cb);
      else if (m === "PUT" && $httpClient.put) $httpClient.put(opt, cb);
      else $httpClient.get(opt, cb);
    } catch (e) { resolve({ err: String(e), status: 0, body: "" }); }
  });
}

function cookieFromTemplate(tpl) {
  const h = (tpl && tpl.headers) || {};
  for (const k of Object.keys(h)) if (k.toLowerCase() === "cookie") return h[k];
  return "";
}

async function fetchFriends(tpl) {
  const variants = [tpl.url];
  try {
    const u = tpl.url.replace(/([?&]count=)\d+/, "$1100");
    if (u !== tpl.url) variants.push(u);
  } catch (e) {}
  let best = null;
  for (const url of variants) {
    const r = await httpReq({ url: url, method: tpl.method || "GET", headers: tpl.headers || {}, body: tpl.body || undefined });
    try {
      const j = JSON.parse(r.body);
      const arr = j.followings || j.data || [];
      if (Array.isArray(arr) && arr.length && (!best || arr.length > best.length)) best = arr;
    } catch (e) {}
  }
  return best || [];
}

async function fetchActive(cookie, secUids) {
  const out = {};
  for (let i = 0; i < secUids.length; i += 20) {
    const chunk = secUids.slice(i, i + 20);
    const body = "source=heartbeat&sec_user_ids=" + encodeURIComponent(JSON.stringify(chunk));
    const r = await httpReq({
      url: "https://www.douyin.com/aweme/v1/web/im/user/active/status/?aid=6383",
      method: "POST",
      headers: { "Cookie": cookie, "Content-Type": "application/x-www-form-urlencoded", "User-Agent": DESKTOP_UA, "Referer": "https://www.douyin.com/" },
      body: body
    });
    try {
      const j = JSON.parse(r.body);
      (j.data || []).forEach((d) => {
        const id = d.sec_user_id || d.sec_uid;
        if (id && d.last_active_time != null) out[id] = Number(d.last_active_time);
      });
    } catch (e) {}
  }
  return out;
}

function avatarOf(f) {
  try {
    if (f.avatar && typeof f.avatar === "string") return f.avatar;
    for (const k of Object.keys(f)) {
      if (!/avatar|pic|image/i.test(k)) continue;
      const v = f[k];
      if (typeof v === "string" && /^https?:/.test(v)) return v;
      if (v && Array.isArray(v.url_list) && v.url_list[0]) return v.url_list[0];
      if (v && typeof v.url === "string") return v.url;
    }
    return "";
  } catch (e) { return ""; }
}

function parseTs(str) {
  const m = /^(\d+)-(\d+)-(\d+) (\d+):(\d+)/.exec(str || "");
  if (!m) return 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
}

async function upload(log, state, friends, onlineNow, force) {
  const now = Date.now();
  const lastUp = Number(store(LAST_UPLOAD_KEY) || 0);
  if (!force && now - lastUp < 10 * 60 * 1000) return false; // 心跳上传 10 分钟一次，省后端写额度；上下线变化立即上传
  const sessions = log.map((e) => ({ name: e.name, start: e.startTs || parseTs(e.start), end: e.endTs || parseTs(e.end) }))
    .filter((e) => e.start && e.end);
  Object.keys(state.users || {}).forEach((id) => {
    const u = state.users[id];
    if (u.online && u.since) sessions.push({ name: u.name, start: u.since, end: now, ongoing: true });
  });
  const payload = JSON.stringify({
    updatedAt: now,
    friends: friends.map((f) => ({ name: f.nickname || "?", avatar: avatarOf(f) })), // 只用昵称，不上传你给好友的备注名
    onlineNow: onlineNow,
    sessions: sessions.slice(0, 3000)
  });
  const r = await httpReq({
    url: BACKEND + "/api/data?id=" + encodeURIComponent(getOrCreateId()),
    method: "PUT",
    headers: { "Content-Type": "application/json", "User-Agent": "douyin-online-public" },
    body: payload
  });
  if (r.status >= 200 && r.status < 300) { save(LAST_UPLOAD_KEY, String(now)); return true; }
  return false;
}

async function poll(manual) {
  const tplAll = loadJSON(TEMPLATE_KEY, {});
  const tpl = tplAll.spotlight_relation || tplAll.im_user_info;
  if (!tpl) {
    if (manual) notify("抖音在线记录", "还没抓到凭证：浏览器打开 douyin.com 扫码登录，点「消息」停留半分钟。看板链接：" + boardUrl(), boardUrl());
    $done({}); return;
  }
  const state = loadJSON(STATE_KEY, { users: {}, lastPoll: 0 });
  const now = Date.now();
  if (!manual && now - (state.lastPoll || 0) < POLL_MIN_INTERVAL_MS) { $done({}); return; }
  state.lastPoll = now;

  const allFriends = await fetchFriends(tpl);
  let friends = allFriends.filter((f) => Number(f.social_relation_type) > 0);
  if (!friends.length) friends = allFriends.filter((f) => Number(f.follow_status) === 1 && Number(f.follower_status) === 1);
  // 识别不出互关就宁可不记，不把全部关注都上传
  if (friends.length) {
    save(FRIENDS_CACHE_KEY, JSON.stringify(friends.map((f) => ({ sec_uid: f.sec_uid, nickname: f.nickname, avatar: avatarOf(f) }))));
  } else {
    const cached = loadJSON(FRIENDS_CACHE_KEY, []);
    if (Array.isArray(cached) && cached.length) friends = cached;
  }
  if (!friends.length) {
    const fails = (parseInt(store(FAIL_KEY) || "0", 10) || 0) + 1;
    save(FAIL_KEY, String(fails));
    if (manual || (fails >= 3 && store(ALERT_DAY_KEY) !== dayKey(now))) {
      save(ALERT_DAY_KEY, dayKey(now));
      notify("抖音在线记录凭证过期", "浏览器打开 douyin.com，扫码登录后点「消息」停留半分钟，凭证会自动刷新。");
    }
    save(STATE_KEY, JSON.stringify(state));
    $done({}); return;
  }
  const cookie = cookieFromTemplate(tpl);
  const secUids = friends.map((f) => f.sec_uid).filter(Boolean);
  const active = await fetchActive(cookie, secUids);
  const nowSec = Math.floor(now / 1000);
  const log = loadJSON(LOG_KEY, []);
  save(FAIL_KEY, "0");
  const onlineNow = [];
  const transitions = [];

  friends.forEach((f) => {
    const id = f.sec_uid; if (!id) return;
    const name = f.nickname || id.slice(0, 8);
    const lastActive = active[id];
    const isOnline = lastActive != null && (nowSec - lastActive) <= ONLINE_WINDOW_SEC && lastActive <= nowSec + 60;
    const prev = state.users[id] || { online: false, since: 0, name: name };
    prev.name = name;
    if (isOnline && !prev.online) {
      prev.online = true; prev.since = now;
      transitions.push(name + " 上线");
    } else if (!isOnline && prev.online) {
      prev.online = false;
      const dur = (now - prev.since) / 1000;
      log.unshift({ name: name, start: fmt(prev.since), end: fmt(now), durSec: Math.round(dur), startTs: prev.since, endTs: now });
      transitions.push(name + " 下线，本次在线 " + fmtDur(dur));
      prev.since = 0;
    }
    prev.lastActive = lastActive || prev.lastActive || 0;
    state.users[id] = prev;
    if (isOnline) onlineNow.push(name + "（已在线" + fmtDur((now - prev.since) / 1000) + "）");
  });

  save(STATE_KEY, JSON.stringify(state));
  save(LOG_KEY, JSON.stringify(log.slice(0, 3000)));

  if (transitions.length && isTrue(arg("notifyChange"))) {
    notify("抖音好友上下线", transitions.join("\n"), boardUrl());
  }
  const uploaded = await upload(log, state, friends, onlineNow, manual || transitions.length > 0 || !store(READY_KEY));
  if (uploaded && !store(READY_KEY)) {
    save(READY_KEY, "1");
    notify("抖音在线记录已就绪 ✅", "互关好友 " + friends.length + " 人，当前在线 " + onlineNow.length + " 人。点这条通知进看板，建议添加到主屏幕。看板链接：" + boardUrl(), boardUrl());
  }
  if (manual) {
    notify("抖音在线记录", "互关好友 " + friends.length + " 人，当前在线 " + onlineNow.length + " 人" +
      (onlineNow.length ? "：" + onlineNow.join("、") : "") +
      "。点通知进看板。把「看板链接」开关关掉。看板链接：" + boardUrl(), boardUrl());
  }
  $done({});
}

(function main() {
  let name = "";
  try { name = ($script && $script.name) || ""; } catch (e) {}
  if (typeof $request !== "undefined" && typeof $response === "undefined") {
    const url = ($request && $request.url) || "";
    if (name.indexOf("UA") !== -1 || (url.indexOf("spotlight/relation") === -1 && url.indexOf("im/user/info") === -1)) { handleUaRewrite(); return; }
    handleCapture(); return;
  }
  if (name.indexOf("看板") !== -1) { poll(true); return; }
  poll(false);
})();
