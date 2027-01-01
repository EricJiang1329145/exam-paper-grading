import { marked } from "./vendor/marked.esm.js";
import DOMPurify from "./vendor/purify.es.js";

marked.setOptions({ gfm: true, breaks: false });

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    const href = node.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer nofollow");
    }
  }
});

const app = document.getElementById("app");
const state = {
  auth: { authRequired: false, authenticated: false, writesEnabled: false },
  reviews: [],
  facets: { subjects: [], types: [] },
  loaded: false,
  error: null,
  currentReview: null,
};
let renderSeq = 0;
const STATIC_MODE = Boolean(window.__ARCHIVE_STATIC__);
const STATIC_DATA = window.__ARCHIVE_DATA__ || { items: [] };

/* ---------- Small utilities ---------- */

const escapeHtml = (value = "") =>
  String(value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });

const escapeAttr = escapeHtml;

const pad = (value) => String(value).padStart(2, "0");

function todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function dateParts(dateString) {
  const [year, month, day] = String(dateString || "").split("-").map(Number);
  return { year, month, day };
}

function formatDate(dateString, short = false) {
  const { year, month, day } = dateParts(dateString);
  if (!year || !month || !day) return String(dateString || "");
  return short ? `${month}月${day}日` : `${year}年${month}月${day}日`;
}

function formatNumber(value) {
  if (value === null || value === undefined || value === "") return "";
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value);
  return Number.isInteger(number) ? String(number) : String(Math.round(number * 10) / 10);
}

function formatDuration(minutes) {
  if (minutes === null || minutes === undefined) return "";
  const total = Number(minutes);
  if (!Number.isFinite(total) || total <= 0) return "";
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours && rest) return `${hours} 小时 ${rest} 分钟`;
  if (hours) return `${hours} 小时`;
  return `${rest} 分钟`;
}

function scorePercent(review) {
  if (review.score === null || review.score === undefined || !review.full_score) return null;
  const ratio = (Number(review.score) / Number(review.full_score)) * 100;
  if (!Number.isFinite(ratio)) return null;
  return Math.max(0, Math.min(100, Math.round(ratio)));
}

function scoreText(review) {
  if (review.score === null || review.score === undefined) return "未填分数";
  return `${formatNumber(review.score)}${review.full_score ? ` / ${formatNumber(review.full_score)}` : " 分"}`;
}

function scoreRing(review, size = "") {
  const percent = scorePercent(review);
  const sizeClass = size ? ` ${size}` : "";
  if (percent === null) {
    return `<div class="score-ring${sizeClass} none" aria-label="未填写分数"><div class="score-ring-inner"><strong>—</strong><span>未填分</span></div></div>`;
  }
  return `<div class="score-ring${sizeClass}" style="--p:${percent}%" aria-label="得分率 ${percent}%"><div class="score-ring-inner"><strong>${escapeHtml(formatNumber(review.score))}</strong><span>${review.full_score ? `/ ${escapeHtml(formatNumber(review.full_score))}` : "分"}</span></div></div>`;
}

function toast(message, type = "") {
  const element = document.getElementById("toast");
  if (!element) return;
  element.textContent = message;
  element.className = `toast show${type === "error" ? " error" : ""}`;
  window.clearTimeout(toast._timer);
  toast._timer = window.setTimeout(() => {
    element.classList.remove("show");
  }, 2800);
}

function staticFacets(items) {
  const countBy = (key) => {
    const counts = new Map();
    for (const item of items) counts.set(item[key], (counts.get(item[key]) || 0) + 1);
    return [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
  };
  return { subjects: countBy("subject"), types: countBy("paper_type") };
}

function staticApi(path, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const url = new URL(path, "http://static.local");
  const items = Array.isArray(STATIC_DATA.items) ? STATIC_DATA.items : [];
  if (method === "GET" && url.pathname === "/api/auth/status") {
    return { authRequired: false, authenticated: false, writesEnabled: false };
  }
  if (method === "GET" && url.pathname === "/api/reviews") {
    const q = (url.searchParams.get("q") || "").trim().toLowerCase();
    const subject = (url.searchParams.get("subject") || "").trim();
    const type = (url.searchParams.get("type") || "").trim();
    const filtered = items.filter((item) => {
      if (subject && item.subject !== subject) return false;
      if (type && item.paper_type !== type) return false;
      if (!q) return true;
      const haystack = [item.title, item.subject, item.paper_type, item.summary, ...(item.tags || []), item.content_md]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
    return {
      items: filtered.map(({ content_md, ...rest }) => rest),
      total: filtered.length,
      facets: staticFacets(items),
    };
  }
  const detail = /^\/api\/reviews\/(\d+)$/.exec(url.pathname);
  if (method === "GET" && detail) {
    const item = items.find((entry) => entry.id === Number(detail[1]));
    if (!item) throw Object.assign(new Error("没有找到这份复盘"), { status: 404, code: "NOT_FOUND" });
    return { item };
  }
  throw Object.assign(new Error("分享版是只读的，不能修改内容。"), { status: 403, code: "READ_ONLY" });
}

async function api(path, options = {}) {
  if (STATIC_MODE) return staticApi(path, options);
  const headers = { Accept: "application/json", ...(options.headers || {}) };
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

/* ---------- Routing ---------- */

function parseRoute() {
  const hashPath = STATIC_MODE ? location.hash.replace(/^#/, "") || "/" : "";
  const pathname = (STATIC_MODE ? hashPath.split("?")[0] : location.pathname).replace(/\/+$/, "") || "/";
  const params = STATIC_MODE
    ? new URLSearchParams(hashPath.includes("?") ? hashPath.slice(hashPath.indexOf("?") + 1) : "")
    : new URLSearchParams(location.search);
  if (pathname === "/") return { name: "home", params };
  if (pathname === "/papers") return { name: "papers", params };
  if (pathname === "/admin") return { name: "admin", params };
  const reviewMatch = /^\/review\/(\d+)$/.exec(pathname);
  if (reviewMatch) return { name: "review", id: Number(reviewMatch[1]), params };
  return { name: "notfound", params };
}

function navigate(path, replace = false) {
  const url = STATIC_MODE ? `#${path}` : path;
  if (replace) history.replaceState(null, "", url);
  else history.pushState(null, "", url);
  window.scrollTo(0, 0);
  void render();
}

function replaceUrl(path) {
  history.replaceState(null, "", STATIC_MODE ? `#${path}` : path);
}

function setActiveNav(route) {
  document.querySelectorAll(".main-nav a").forEach((link) => {
    const nav = link.dataset.nav;
    const active =
      (route.name === "home" && nav === "/") ||
      ((route.name === "papers" || route.name === "review") && nav === "/papers") ||
      (route.name === "admin" && nav === "/admin");
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

/* ---------- Auth / data ---------- */

function renderAuthChip() {
  const slot = document.getElementById("authSlot");
  if (!slot) return;
  if (STATIC_MODE) {
    slot.innerHTML = `<span class="auth-chip" title="只读分享版，不能修改内容"><span class="dot readonly"></span><span class="chip-label">只读分享版</span></span>`;
    return;
  }
  if (!state.auth.authRequired) {
    slot.innerHTML = `<span class="auth-chip" title="尚未设置访问口令，当前只能浏览"><span class="dot readonly"></span><span class="chip-label">只读浏览</span></span>`;
    return;
  }
  if (state.auth.authenticated) {
    slot.innerHTML = `<span class="auth-chip"><span class="dot"></span><span class="chip-label">已登录</span><button type="button" class="auth-link" id="logoutBtn">退出</button></span>`;
    const button = document.getElementById("logoutBtn");
    button?.addEventListener("click", logout);
  } else {
    slot.innerHTML = `<span class="auth-chip"><span class="dot readonly"></span><span class="chip-label">未登录</span><a class="auth-link" href="/admin" data-link>登录</a></span>`;
  }
}

async function refreshAuth() {
  state.auth = await api("/api/auth/status");
  return state.auth;
}

async function loadReviews() {
  const data = await api("/api/reviews");
  state.reviews = Array.isArray(data.items) ? data.items : [];
  state.facets = data.facets || { subjects: [], types: [] };
  state.loaded = true;
  state.error = null;
}

async function handleAuthError(error) {
  if (error?.status !== 401) return false;
  try {
    await refreshAuth();
  } catch {
    // 保持未登录状态，下面重新渲染会回到登录页。
  }
  state.currentReview = null;
  await render();
  return true;
}

async function logout() {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {
    // 即使网络失败也清掉本地状态。
  }
  state.currentReview = null;
  state.reviews = [];
  state.loaded = false;
  try {
    await refreshAuth();
  } catch {
    state.auth = { authRequired: true, authenticated: false, writesEnabled: true };
  }
  if (!state.auth.authRequired || state.auth.authenticated) {
    try {
      await loadReviews();
    } catch (error) {
      state.error = error;
    }
  }
  history.pushState(null, "", "/admin");
  toast("已退出登录");
  await render();
}

/* ---------- Home ---------- */

function computeStats(reviews) {
  const scored = reviews.filter((review) => scorePercent(review) !== null);
  const average =
    scored.length > 0
      ? Math.round(scored.reduce((sum, review) => sum + scorePercent(review), 0) / scored.length)
      : null;
  const subjects = new Set(reviews.map((review) => review.subject));
  const durationMinutes = reviews.reduce((sum, review) => sum + (Number(review.duration_min) || 0), 0);
  return {
    total: reviews.length,
    scoredCount: scored.length,
    average,
    subjectCount: subjects.size,
    durationMinutes,
  };
}

function computeSubjectBars(reviews) {
  const map = new Map();
  for (const review of reviews) {
    if (!map.has(review.subject)) {
      map.set(review.subject, { subject: review.subject, count: 0, totalPercent: 0, scored: 0 });
    }
    const item = map.get(review.subject);
    item.count += 1;
    const percent = scorePercent(review);
    if (percent !== null) {
      item.totalPercent += percent;
      item.scored += 1;
    }
  }
  return [...map.values()]
    .map((item) => ({
      subject: item.subject,
      count: item.count,
      avgPercent: item.scored ? Math.round(item.totalPercent / item.scored) : null,
    }))
    .sort((a, b) => b.count - a.count || (b.avgPercent ?? 0) - (a.avgPercent ?? 0));
}

function computeTypeCounts(reviews) {
  const map = new Map();
  for (const review of reviews) map.set(review.paper_type, (map.get(review.paper_type) || 0) + 1);
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count);
}

function renderHome() {
  const reviews = state.reviews;
  const stats = computeStats(reviews);
  const latest = reviews[0];
  const recent = reviews.slice(0, 4);
  const subjectBars = computeSubjectBars(reviews);
  const typeCounts = computeTypeCounts(reviews);
  const maxCount = Math.max(1, ...subjectBars.map((item) => item.count));
  const hours = Math.round((stats.durationMinutes / 60) * 10) / 10;

  const heroActions = latest
    ? `<a class="btn btn-primary" href="/papers" data-link>浏览全部复盘</a>
       <a class="btn" href="/review/${latest.id}" data-link>看最新一份</a>`
    : `<a class="btn btn-primary" href="/admin" data-link>添加第一份复盘</a>`;

  const recentHtml = recent.length
    ? recent
        .map((review) => {
          const date = dateParts(review.date);
          return `<a class="recent-item" href="/review/${review.id}" data-link>
            <span class="recent-date"><strong>${pad(date.day || 0)}</strong><span>${date.year || ""}.${pad(date.month || 0)}</span></span>
            <span class="recent-main">
              <span class="recent-title">${escapeHtml(review.title)}</span>
              <span class="recent-meta">
                <span class="chip chip-subject">${escapeHtml(review.subject)}</span>
                <span class="chip chip-type">${escapeHtml(review.paper_type)}</span>
              </span>
            </span>
            <span class="recent-score"><strong>${review.score === null ? "—" : escapeHtml(formatNumber(review.score))}</strong><span>${review.full_score ? `满分 ${escapeHtml(formatNumber(review.full_score))}` : "未填分"}</span></span>
          </a>`;
        })
        .join("")
    : `<div class="empty-state">
        <div class="empty-mark">复</div>
        <h2>档案还是空的</h2>
        <p>保存第一份周测、周末作业、日常作业或考试复盘，这里就会开始记录你的进步。</p>
        <a class="btn btn-primary" href="/admin" data-link>去添加第一份</a>
      </div>`;

  const subjectHtml = subjectBars.length
    ? subjectBars
        .slice(0, 7)
        .map((item) => {
          const width = item.avgPercent ?? Math.round((item.count / maxCount) * 100);
          return `<div class="subject-row">
            <div class="subject-row-top"><strong>${escapeHtml(item.subject)}</strong><span>${item.count} 份${item.avgPercent !== null ? ` · 平均 ${item.avgPercent}%` : ""}</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.max(width, 4)}%"></div></div>
          </div>`;
        })
        .join("")
    : `<p class="mini-note">还没有学科数据。添加复盘并填写得分后，这里会显示各科的平均得分率。</p>`;

  const typeHtml = typeCounts.length
    ? `<div class="filter-chips">${typeCounts.map((item) => `<a class="chip chip-plain" href="/papers?type=${encodeURIComponent(item.value)}" data-link>${escapeHtml(item.value)} · ${item.count}</a>`).join("")}</div>`
    : "";

  app.innerHTML = `
    <section class="hero">
      <p class="eyebrow">Study Review Archive</p>
      <h1>把每一次<em>复盘</em>，<br />变成下一次的底气。</h1>
      <p class="hero-lead">这里收着你的周测、周末作业、日常作业和每一场考试。分数会过去，但错题、时间分配和心态留下的经验，可以一直用。</p>
      <div class="hero-actions">${heroActions}</div>
      <div class="hero-facts"><span>完成度与错题</span><span>时间线复盘</span><span>可打印归档</span><span>持续补充</span></div>
    </section>

    <section class="stats-grid" aria-label="档案统计">
      <div class="stat-card">
        <div class="stat-label"><span>已归档</span><span class="stat-icon">档</span></div>
        <div class="stat-value">${stats.total}<small>份</small></div>
        <div class="stat-hint">${latest ? `最近 ${escapeHtml(formatDate(latest.date))}` : "等待第一份复盘"}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label"><span>平均得分率</span><span class="stat-icon">率</span></div>
        <div class="stat-value">${stats.average === null ? "—" : `${stats.average}<small>%</small>`}</div>
        <div class="stat-hint">${stats.scoredCount} 份填写了分数</div>
      </div>
      <div class="stat-card">
        <div class="stat-label"><span>覆盖学科</span><span class="stat-icon">科</span></div>
        <div class="stat-value">${stats.subjectCount}<small>科</small></div>
        <div class="stat-hint">${subjectBars.slice(0, 3).map((item) => escapeHtml(item.subject)).join("、") || "还没有学科"}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label"><span>累计时长</span><span class="stat-icon">时</span></div>
        <div class="stat-value">${stats.durationMinutes > 0 ? `${hours}<small>小时</small>` : "—"}</div>
        <div class="stat-hint">已记录的考试 / 作业时长</div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h2>最近复盘</h2><p>先看最重要的那一份，再慢慢补齐档案。</p></div>
        <a class="link-more" href="/papers" data-link>全部复盘 →</a>
      </div>
      <div class="dashboard-grid">
        <div class="panel">
          <div class="panel-head"><h3>刚刚归档</h3><span>${recent.length} / ${reviews.length}</span></div>
          <div class="panel-body recent-list">${recentHtml}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>学科分布</h3><span>按平均得分率</span></div>
          <div class="panel-body">
            <div class="subject-bars">${subjectHtml}</div>
            ${typeHtml ? `<p class="mini-note" style="margin-top:16px">按类型浏览：</p>${typeHtml}` : ""}
          </div>
        </div>
      </div>
    </section>`;
}

/* ---------- Papers archive ---------- */

function filterAndSort(reviews, { q, subject, type, sort }) {
  const keyword = q.trim().toLowerCase();
  const filtered = reviews.filter((review) => {
    if (subject && review.subject !== subject) return false;
    if (type && review.paper_type !== type) return false;
    if (keyword) {
      const haystack = [review.title, review.subject, review.paper_type, review.summary, ...(review.tags || [])]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  const byDateDesc = (a, b) => b.date.localeCompare(a.date) || b.id - a.id;
  const byScore = (desc) => (a, b) => {
    const pa = scorePercent(a);
    const pb = scorePercent(b);
    if (pa === null && pb === null) return byDateDesc(a, b);
    if (pa === null) return 1;
    if (pb === null) return -1;
    if (pa === pb) return byDateDesc(a, b);
    return desc ? pb - pa : pa - pb;
  };

  switch (sort) {
    case "date-asc":
      return filtered.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    case "score-desc":
      return filtered.sort(byScore(true));
    case "score-asc":
      return filtered.sort(byScore(false));
    default:
      return filtered.sort(byDateDesc);
  }
}

function paperCard(review) {
  const imageCount = Array.isArray(review.images) ? review.images.length : 0;
  const tags = (review.tags || [])
    .slice(0, 4)
    .map((tag) => `<span class="chip chip-tag">#${escapeHtml(tag)}</span>`)
    .join("");
  return `<a class="paper-card" href="/review/${review.id}" data-link>
    <div class="paper-card-top">
      <div>
        <div class="paper-card-meta">
          <span class="chip chip-subject">${escapeHtml(review.subject)}</span>
          <span class="chip chip-type">${escapeHtml(review.paper_type)}</span>
          <span class="paper-card-date">${escapeHtml(formatDate(review.date))}</span>
          ${imageCount ? `<span class="chip chip-images">材料图 ${imageCount}</span>` : ""}
        </div>
      </div>
      ${scoreRing(review, "small")}
    </div>
    <h2>${escapeHtml(review.title)}</h2>
    <p class="paper-card-summary">${escapeHtml(review.summary || "还没有写摘要，点开看看完整复盘。")}</p>
    <div class="paper-card-bottom">
      <div class="paper-card-tags">${tags}</div>
      <span class="paper-card-read">查看复盘 →</span>
    </div>
  </a>`;
}

function renderPaperGrid(filtered) {
  if (!filtered.length) {
    return `<div class="empty-state" style="grid-column:1/-1">
      <div class="empty-mark">?</div>
      <h2>没有找到匹配的复盘</h2>
      <p>换个关键词，或者清空筛选看看全部归档。</p>
    </div>`;
  }
  return filtered.map(paperCard).join("");
}

function renderPapers(params) {
  const reviews = state.reviews;
  if (!reviews.length) {
    app.innerHTML = `
      <div class="page-head"><div><p class="eyebrow">All Reviews</p><h1>全部复盘</h1><p>周测、周末作业、日常作业、月考、期中期末，都收在这里。</p></div></div>
      <div class="empty-state"><div class="empty-mark">复</div><h2>还没有归档</h2><p>先添加一份复盘，档案就会从这一页开始生长。</p><a class="btn btn-primary" href="/admin" data-link>去添加复盘</a></div>`;
    return;
  }

  const q = params.get("q") ?? "";
  const subject = params.get("subject") ?? "";
  const type = params.get("type") ?? "";
  const sort = params.get("sort") ?? "date-desc";

  const subjectCounts = computeSubjectBars(reviews);
  const typeCounts = computeTypeCounts(reviews);
  const allSubjectNames = [...new Set([...subjectCounts.map((item) => item.subject), ...(state.facets.subjects || []).map((item) => item.value)])];
  const allTypeNames = [...new Set([...typeCounts.map((item) => item.value), ...(state.facets.types || []).map((item) => item.value)])];
  const subjectOptions = allSubjectNames.map((name) => `<option value="${escapeAttr(name)}"${name === subject ? " selected" : ""}>${escapeHtml(name)}</option>`).join("");
  const typeOptions = allTypeNames.map((name) => `<option value="${escapeAttr(name)}"${name === type ? " selected" : ""}>${escapeHtml(name)}</option>`).join("");
  const subjectChips = subjectCounts
    .map((item) => `<button type="button" class="chip${item.subject === subject ? " active" : ""}" data-subject="${escapeAttr(item.subject)}">${escapeHtml(item.subject)} <span>${item.count}</span></button>`)
    .join("");

  app.innerHTML = `
    <div class="page-head">
      <div>
        <p class="eyebrow">All Reviews</p>
        <h1>全部复盘</h1>
        <p>周测、周末作业、日常作业、月考、期中期末，都收在这里。按科目、类型或关键词找一份看看。</p>
      </div>
    </div>

    <form id="filterForm" class="filters" role="search" autocomplete="off">
      <div class="filter-grid">
        <div class="filter-search">
          <label class="field-label" for="q">搜索</label>
          <input id="q" class="input" type="search" placeholder="标题、摘要、标签…" value="${escapeAttr(q)}" />
        </div>
        <div>
          <label class="field-label" for="subjectFilter">科目</label>
          <select id="subjectFilter" class="select"><option value="">全部科目</option>${subjectOptions}</select>
        </div>
        <div>
          <label class="field-label" for="typeFilter">类型</label>
          <select id="typeFilter" class="select"><option value="">全部类型</option>${typeOptions}</select>
        </div>
        <div>
          <label class="field-label" for="sortFilter">排序</label>
          <select id="sortFilter" class="select">
            <option value="date-desc"${sort === "date-desc" ? " selected" : ""}>日期：最新优先</option>
            <option value="date-asc"${sort === "date-asc" ? " selected" : ""}>日期：最早优先</option>
            <option value="score-desc"${sort === "score-desc" ? " selected" : ""}>得分率：从高到低</option>
            <option value="score-asc"${sort === "score-asc" ? " selected" : ""}>得分率：从低到高</option>
          </select>
        </div>
      </div>
      <div class="filter-chips">
        <button type="button" class="chip${!subject ? " active" : ""}" data-subject="">全部学科</button>
        ${subjectChips}
      </div>
    </form>

    <div class="results-bar">
      <span id="resultsCount"></span>
      <button type="button" id="clearFilters" class="btn btn-sm btn-ghost">清空筛选</button>
    </div>
    <div id="papersGrid" class="papers-grid"></div>`;

  bindPaperFilters();
  updatePaperResults();
}

function updatePaperResults() {
  const form = document.getElementById("filterForm");
  if (!form) return;
  const q = form.querySelector("#q").value.trim();
  const subject = form.querySelector("#subjectFilter").value;
  const type = form.querySelector("#typeFilter").value;
  const sort = form.querySelector("#sortFilter").value;

  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (subject) params.set("subject", subject);
  if (type) params.set("type", type);
  if (sort && sort !== "date-desc") params.set("sort", sort);
  const query = params.toString();
  replaceUrl(`/papers${query ? `?${query}` : ""}`);

  const filtered = filterAndSort(state.reviews, { q, subject, type, sort });
  const grid = document.getElementById("papersGrid");
  const count = document.getElementById("resultsCount");
  if (grid) grid.innerHTML = renderPaperGrid(filtered);
  if (count) {
    count.innerHTML = `找到 <strong>${filtered.length}</strong> 份复盘${filtered.length !== state.reviews.length ? `（共 ${state.reviews.length} 份）` : ""}`;
  }
  document.querySelectorAll(".filter-chips [data-subject]").forEach((button) => {
    button.classList.toggle("active", (button.dataset.subject || "") === subject);
  });
}

function bindPaperFilters() {
  const form = document.getElementById("filterForm");
  if (!form) return;
  const search = form.querySelector("#q");
  let timer = null;
  search?.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(updatePaperResults, 180);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    updatePaperResults();
  });
  form.querySelectorAll("select").forEach((select) => select.addEventListener("change", updatePaperResults));
  document.querySelectorAll(".filter-chips [data-subject]").forEach((button) => {
    button.addEventListener("click", () => {
      form.querySelector("#subjectFilter").value = button.dataset.subject || "";
      updatePaperResults();
    });
  });
  document.getElementById("clearFilters")?.addEventListener("click", () => {
    form.querySelector("#q").value = "";
    form.querySelector("#subjectFilter").value = "";
    form.querySelector("#typeFilter").value = "";
    form.querySelector("#sortFilter").value = "date-desc";
    updatePaperResults();
    search?.focus();
  });
}

/* ---------- Detail ---------- */

async function renderReview(route, token) {
  if (state.currentReview && state.currentReview.id === route.id) {
    paintDetail(state.currentReview);
    return;
  }
  app.innerHTML = `<div class="loading-panel"><span class="spinner" aria-hidden="true"></span><p>正在翻开这份复盘…</p></div>`;
  try {
    const data = await api(`/api/reviews/${route.id}`);
    if (token !== renderSeq) return;
    state.currentReview = data.item;
    paintDetail(data.item);
  } catch (error) {
    if (token !== renderSeq) return;
    if (await handleAuthError(error)) return;
    app.innerHTML = `<div class="empty-state"><div class="empty-mark">!</div><h2>这份复盘打不开</h2><p>${escapeHtml(error.message || "读取失败")}</p><a class="btn" href="/papers" data-link>返回全部复盘</a></div>`;
  }
}


function materialCopy(review) {
  const type = String(review.paper_type || "");
  const isExam = /周测|月考|期中|期末|考试|模拟|联考|测评/.test(type);
  const isHomework = /作业|练习|任务|项目|实践|训练/.test(type) && !isExam;
  if (isHomework) {
    return {
      eyebrow: "Homework &amp; Process",
      title: "作业原页与批注",
      desc: "批改后的作业、过程稿与草稿截图，点击可放大查看；支持拖动、滚轮/双指缩放。",
    };
  }
  if (isExam) {
    return {
      eyebrow: "Marked Papers &amp; Scratch",
      title: "批改原卷与草稿",
      desc: "批改后的试卷、答题卡与草稿截图，点击可放大查看；支持拖动、滚轮/双指缩放。",
    };
  }
  return {
    eyebrow: "Source Materials",
    title: "原始材料与批注",
    desc: "批改后的作业、试卷、过程稿与草稿截图，点击可放大查看；支持拖动、滚轮/双指缩放。",
  };
}

function galleryHtml(review) {
  const images = Array.isArray(review.images) ? review.images : [];
  if (!images.length) return "";
  const copy = materialCopy(review);
  return `<section class="gallery-card" aria-label="${escapeAttr(copy.title)}图片">
    <div class="gallery-head">
      <div>
        <p class="eyebrow">${copy.eyebrow}</p>
        <h2>${copy.title}</h2>
        <p>${copy.desc}</p>
      </div>
      <span class="gallery-count">${images.length} 张</span>
    </div>
    <div class="gallery-grid">
      ${images.map((image, index) => {
        const caption = image.caption || `材料图 ${index + 1}`;
        return `<button type="button" class="gallery-item" data-gallery-index="${index}" aria-label="查看大图：${escapeAttr(caption)}">
          <img src="${escapeAttr(image.src)}" alt="${escapeAttr(caption)}" loading="lazy" decoding="async" />
          <span class="gallery-caption"><span class="gallery-num">${pad(index + 1)}</span><span>${escapeHtml(caption)}</span></span>
        </button>`;
      }).join("")}
    </div>
  </section>`;
}

function bindGallery(review) {
  const images = Array.isArray(review.images) ? review.images : [];
  const lightbox = document.getElementById("lightbox");
  if (!images.length || !lightbox) return;
  const imageEl = document.getElementById("lightboxImg");
  const captionEl = document.getElementById("lightboxCaption");
  const closeBtn = document.getElementById("lightboxClose");
  const prevBtn = document.getElementById("lightboxPrev");
  const nextBtn = document.getElementById("lightboxNext");
  const prevTool = document.getElementById("lightboxPrevTool");
  const nextTool = document.getElementById("lightboxNextTool");
  const zoomInBtn = document.getElementById("lightboxZoomIn");
  const zoomOutBtn = document.getElementById("lightboxZoomOut");
  const resetBtn = document.getElementById("lightboxReset");
  const originalBtn = document.getElementById("lightboxOriginal");
  const zoomLabel = document.getElementById("lightboxZoomLabel");
  const stage = document.getElementById("lightboxStage");
  if (!stage) return;
  const MIN_SCALE = 1;
  const MAX_SCALE = 5;
  const STEP = 1.6;
  let current = 0;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragStart = null;
  let pinchStart = null;
  let moved = false;
  let tapCandidate = false;
  const pointers = new Map();
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const stageCenter = () => {
    const rect = stage.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };
  const clampPan = () => {
    const maxX = Math.max(0, (imageEl.clientWidth * scale - stage.clientWidth) / 2);
    const maxY = Math.max(0, (imageEl.clientHeight * scale - stage.clientHeight) / 2);
    tx = clamp(tx, -maxX, maxX);
    ty = clamp(ty, -maxY, maxY);
  };
  const applyTransform = () => {
    if (scale <= 1.001) {
      scale = 1;
      tx = 0;
      ty = 0;
    }
    clampPan();
    imageEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    stage.classList.toggle("is-zoomed", scale > 1.001);
    zoomOutBtn.disabled = scale <= 1.001;
    resetBtn.disabled = scale <= 1.001;
  };
  const resetZoom = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    pointers.clear();
    dragStart = null;
    pinchStart = null;
    moved = false;
    stage.classList.remove("is-dragging", "is-pinching");
    applyTransform();
  };
  const zoomAt = (nextScale, clientX, clientY) => {
    const next = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    if (Math.abs(next - scale) < 0.001) return;
    const center = stageCenter();
    const x = (clientX ?? center.x) - center.x;
    const y = (clientY ?? center.y) - center.y;
    const ratio = next / scale;
    tx = x - (x - tx) * ratio;
    ty = y - (y - ty) * ratio;
    scale = next;
    if (scale <= 1.001) {
      scale = 1;
      tx = 0;
      ty = 0;
    }
    applyTransform();
  };
  const toggleZoom = (clientX, clientY) => {
    if (scale > 1.001) resetZoom();
    else zoomAt(2.4, clientX, clientY);
  };
  const openOriginal = () => {
    const src = imageEl.src;
    if (!src) return;
    const win = window.open("", "_blank");
    fetch(src)
      .then((response) => response.blob())
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        if (win) win.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 120000);
      })
      .catch(() => {
        if (win) win.location.href = src;
      });
  };
  const show = (index) => {
    current = (index + images.length) % images.length;
    const image = images[current];
    const caption = image.caption || `材料图 ${current + 1}`;
    const wasOpen = !lightbox.hidden;
    imageEl.src = image.src;
    imageEl.alt = caption;
    captionEl.textContent = `${current + 1} / ${images.length} · ${caption}`;
    lightbox.hidden = false;
    document.body.classList.add("lightbox-open");
    resetZoom();
    if (!wasOpen) {
      document.addEventListener("keydown", onKeyDown);
      window.addEventListener("resize", applyTransform);
    }
  };
  const close = () => {
    lightbox.hidden = true;
    imageEl.removeAttribute("src");
    document.body.classList.remove("lightbox-open");
    resetZoom();
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", applyTransform);
  };
  const onKeyDown = (event) => {
    if (lightbox.hidden) return;
    if (event.key === "Escape") close();
    else if (event.key === "ArrowLeft") show(current - 1);
    else if (event.key === "ArrowRight") show(current + 1);
    else if (event.key === "+" || event.key === "=") zoomAt(scale * STEP);
    else if (event.key === "-" || event.key === "_") zoomAt(scale / STEP);
    else if (event.key === "0") resetZoom();
  };
  document.querySelectorAll(".gallery-item").forEach((button) => {
    button.addEventListener("click", () => show(Number(button.dataset.galleryIndex) || 0));
  });
  closeBtn?.addEventListener("click", close);
  prevBtn?.addEventListener("click", () => show(current - 1));
  nextBtn?.addEventListener("click", () => show(current + 1));
  prevTool?.addEventListener("click", () => show(current - 1));
  nextTool?.addEventListener("click", () => show(current + 1));
  zoomInBtn?.addEventListener("click", () => zoomAt(scale * STEP));
  zoomOutBtn?.addEventListener("click", () => zoomAt(scale / STEP));
  resetBtn?.addEventListener("click", resetZoom);
  originalBtn?.addEventListener("click", openOriginal);
  lightbox.addEventListener("click", (event) => {
    if (event.target === lightbox) close();
  });
  // 轻点图片切换放大/还原；拖动查看局部；滚轮和双指按指针位置缩放。
  stage.addEventListener("wheel", (event) => {
    if (lightbox.hidden) return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0018);
    zoomAt(scale * factor, event.clientX, event.clientY);
  }, { passive: false });
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  stage.addEventListener("pointerdown", (event) => {
    if (lightbox.hidden) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    moved = false;
    if (pointers.size === 1) tapCandidate = event.target === imageEl || imageEl.contains(event.target);
    try { stage.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
    if (pointers.size === 1) {
      dragStart = { x: event.clientX, y: event.clientY, tx, ty };
      if (scale > 1.001) stage.classList.add("is-dragging");
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const center = stageCenter();
      pinchStart = {
        dist: distance(a, b),
        scale,
        tx,
        ty,
        centerX: center.x,
        centerY: center.y,
        mid: midpoint(a, b),
      };
      dragStart = null;
      stage.classList.add("is-pinching");
    }
  });
  stage.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    if (event.pointerType === "mouse" && event.buttons === 0) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2 && pinchStart) {
      const [a, b] = [...pointers.values()];
      const nextScale = clamp(pinchStart.scale * (distance(a, b) / Math.max(1, pinchStart.dist)), MIN_SCALE, MAX_SCALE);
      const mid = midpoint(a, b);
      const px = (pinchStart.mid.x - pinchStart.centerX - pinchStart.tx) / pinchStart.scale;
      const py = (pinchStart.mid.y - pinchStart.centerY - pinchStart.ty) / pinchStart.scale;
      scale = nextScale;
      tx = (mid.x - pinchStart.centerX) - px * scale;
      ty = (mid.y - pinchStart.centerY) - py * scale;
      applyTransform();
      moved = true;
    } else if (dragStart && scale > 1.001) {
      const dx = event.clientX - dragStart.x;
      const dy = event.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 3) moved = true;
      tx = dragStart.tx + dx;
      ty = dragStart.ty + dy;
      applyTransform();
    } else if (dragStart) {
      if (Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y) > 6) moved = true;
    }
  });
  const endPointer = (event) => {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) {
      pinchStart = null;
      stage.classList.remove("is-pinching");
    }
    if (pointers.size === 0) {
      dragStart = null;
      stage.classList.remove("is-dragging");
      const shouldToggle = tapCandidate && !moved && event.type === "pointerup";
      tapCandidate = false;
      if (shouldToggle) toggleZoom(event.clientX, event.clientY);
      if (moved) setTimeout(() => { moved = false; }, 80);
    } else if (pointers.size === 1) {
      const [point] = [...pointers.values()];
      dragStart = { x: point.x, y: point.y, tx, ty };
    }
  };
  stage.addEventListener("pointerup", endPointer);
  stage.addEventListener("pointercancel", endPointer);
  stage.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse" && pointers.has(event.pointerId)) endPointer(event);
  });
  imageEl.addEventListener("dragstart", (event) => event.preventDefault());
}

function paintDetail(review) {
  const duration = formatDuration(review.duration_min);
  const updated = review.updated_at ? formatDate(String(review.updated_at).slice(0, 10)) : "";
  const tags = (review.tags || []).map((tag) => `<span class="chip chip-tag">#${escapeHtml(tag)}</span>`).join("");
  const imageCount = Array.isArray(review.images) ? review.images.length : 0;
  const facts = [
    imageCount ? `<span class="fact-pill">材料图 <strong>${imageCount} 张</strong></span>` : "",
    duration ? `<span class="fact-pill">用时 <strong>${escapeHtml(duration)}</strong></span>` : "",
    updated ? `<span class="fact-pill">更新于 <strong>${escapeHtml(updated)}</strong></span>` : "",
    `<span class="fact-pill">编号 <strong>#${review.id}</strong></span>`,
  ].join("");

  app.innerHTML = `
    <div class="detail-top">
      <a class="back-link" href="/papers" data-link>← 返回全部复盘</a>
      <button type="button" class="btn btn-sm print-hide" id="printBtn">打印 / 存为 PDF</button>
    </div>
    <header class="detail-header">
      <div>
        <div class="detail-meta">
          <span class="chip chip-subject">${escapeHtml(review.subject)}</span>
          <span class="chip chip-type">${escapeHtml(review.paper_type)}</span>
          <span class="paper-card-date">${escapeHtml(formatDate(review.date))}</span>
        </div>
        <h1>${escapeHtml(review.title)}</h1>
        ${review.summary ? `<p class="detail-summary">${escapeHtml(review.summary)}</p>` : ""}
        ${tags ? `<div class="detail-tags">${tags}</div>` : ""}
        <div class="detail-facts">${facts}</div>
      </div>
      <div class="detail-score-box">
        ${scoreRing(review, "large")}
        <span class="score-caption">${review.score === null ? "未填写分数" : `分数 ${escapeHtml(scoreText(review))}`}</span>
      </div>
    </header>
    ${galleryHtml(review)}
    <div class="detail-layout">
      <article class="prose-card"><div id="prose" class="prose"></div></article>
      <aside class="toc" id="toc" aria-label="本页目录"></aside>
    </div>
    <div class="lightbox" id="lightbox" hidden role="dialog" aria-modal="true" aria-label="复盘材料预览">
      <button type="button" class="lightbox-close" id="lightboxClose" aria-label="关闭预览">×</button>
      <button type="button" class="lightbox-nav prev" id="lightboxPrev" aria-label="上一张">‹</button>
      <figure class="lightbox-figure">
        <div class="lightbox-stage" id="lightboxStage" title="点击图片放大；放大后可拖动，滚轮或双指缩放">
          <img id="lightboxImg" alt="" draggable="false" />
        </div>
        <figcaption class="lightbox-caption" id="lightboxCaption"></figcaption>
        <div class="lightbox-toolbar" role="toolbar" aria-label="图片查看工具">
          <button type="button" class="lightbox-tool" id="lightboxPrevTool" aria-label="上一张">‹</button>
          <button type="button" class="lightbox-tool" id="lightboxZoomOut" aria-label="缩小">−</button>
          <span class="lightbox-zoom" id="lightboxZoomLabel" aria-live="polite">100%</span>
          <button type="button" class="lightbox-tool" id="lightboxZoomIn" aria-label="放大">＋</button>
          <button type="button" class="lightbox-tool" id="lightboxReset" aria-label="还原大小">重置</button>
          <button type="button" class="lightbox-tool" id="lightboxNextTool" aria-label="下一张">›</button>
          <button type="button" class="lightbox-tool" id="lightboxOriginal" aria-label="在新窗口打开原图">原图 ↗</button>
        </div>
      </figure>
      <button type="button" class="lightbox-nav next" id="lightboxNext" aria-label="下一张">›</button>
    </div>`;

  const prose = document.getElementById("prose");
  const toc = document.getElementById("toc");
  const content = (review.content_md || "").trim();
  if (!content) {
    prose.innerHTML = `<div class="empty-state"><div class="empty-mark">空</div><h2>还没有正文</h2><p>可以在管理页继续补充这份复盘的正文。</p></div>`;
  } else {
    const rawHtml = marked.parse(content);
    prose.innerHTML = DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } });
  }

  const headings = [...prose.querySelectorAll("h2, h3")];
  if (headings.length > 0 && toc) {
    toc.innerHTML = `<p class="toc-title">本页目录</p>${headings
      .map((heading, index) => {
        const id = `section-${index + 1}`;
        heading.id = id;
        return `<a class="${heading.tagName === "H3" ? "toc-h3" : ""}" href="#${id}">${escapeHtml(heading.textContent || "")}</a>`;
      })
      .join("")}`;
  } else if (toc) {
    toc.style.display = "none";
  }

  document.getElementById("printBtn")?.addEventListener("click", () => window.print());
  bindGallery(review);
}

/* ---------- Admin ---------- */

function renderLoginGate() {
  app.innerHTML = `
    <section class="gate">
      <div class="login-card">
        <span class="seal-big" aria-hidden="true">复</span>
        <h1>先对一下口令</h1>
        <p>这个复盘库设置了访问口令。输入后即可浏览全部周测、作业和考试复盘。</p>
        <form id="loginForm" autocomplete="off">
          <label class="field-label" for="loginPassword">访问口令</label>
          <input id="loginPassword" class="input" type="password" autocomplete="current-password" required autofocus placeholder="请输入访问口令" />
          <p class="form-error" id="loginError" role="alert"></p>
          <button class="btn btn-accent" type="submit" id="loginBtn">进入复盘库</button>
        </form>
      </div>
    </section>`;
  bindLoginForm();
}

function bindLoginForm() {
  const form = document.getElementById("loginForm");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = document.getElementById("loginPassword");
    const errorElement = document.getElementById("loginError");
    const button = document.getElementById("loginBtn");
    errorElement.textContent = "";
    button.disabled = true;
    button.textContent = "核对中…";
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ password: input.value }),
      });
      await refreshAuth();
      await loadReviews();
      state.loaded = true;
      state.error = null;
      toast("口令正确，欢迎回来");
      await render();
    } catch (error) {
      errorElement.textContent = error.message || "登录失败";
      button.disabled = false;
      button.textContent = "进入复盘库";
      input.select();
    }
  });
}

function reviewFormHtml(editing) {
  const value = (key) => escapeAttr(editing?.[key] ?? "");
  const numberValue = (key) => (editing?.[key] === null || editing?.[key] === undefined ? "" : escapeAttr(formatNumber(editing[key])));
  return `<section class="card card-pad">
    <h2>${editing ? "编辑复盘" : "新增复盘"}</h2>
    <form id="reviewForm" autocomplete="off">
      <div class="form-grid">
        <div class="span-2">
          <label for="f-title">标题 <span class="req">*</span></label>
          <input id="f-title" class="input" maxlength="200" required placeholder="例如：数学周测：解析几何专项 / 周末作业：函数与导数" value="${value("title")}" />
        </div>
        <div>
          <label for="f-subject">科目 <span class="req">*</span></label>
          <input id="f-subject" class="input" list="subjectOptions" maxlength="50" required placeholder="数学" value="${value("subject")}" />
        </div>
        <div>
          <label for="f-type">类型 <span class="req">*</span></label>
          <input id="f-type" class="input" list="typeOptions" maxlength="50" required placeholder="周末作业 / 周测 / 日常作业" value="${value("paper_type")}" />
        </div>
        <div>
          <label for="f-date">日期 <span class="req">*</span></label>
          <input id="f-date" class="input" type="date" required value="${value("date") || todayISO()}" />
        </div>
        <div>
          <label for="f-duration">用时（分钟，可留空）</label>
          <input id="f-duration" class="input" type="number" min="0" max="1440" step="1" placeholder="例如 60" value="${numberValue("duration_min")}" />
        </div>
        <div>
          <label for="f-score">得分（可留空）</label>
          <input id="f-score" class="input" type="number" min="0" max="1000" step="0.5" placeholder="例如 127" value="${numberValue("score")}" />
        </div>
        <div>
          <label for="f-full">满分（可留空）</label>
          <input id="f-full" class="input" type="number" min="0.5" max="1000" step="0.5" placeholder="例如 150" value="${numberValue("full_score")}" />
        </div>
        <div class="span-2">
          <p class="hint">没有分数的日常作业可以留空得分与满分；可用摘要或正文写完成度、正确率、订正情况。只填得分不填满分时按“分数”显示，不计算得分率。</p>
        </div>
        <div class="span-2">
          <label for="f-summary">一句话摘要</label>
          <textarea id="f-summary" class="textarea textarea-summary" maxlength="2000" placeholder="完成度、最可惜的丢分、最大的问题……">${escapeHtml(editing?.summary ?? "")}</textarea>
          <p class="hint">显示在卡片上，建议写清楚完成情况 / 估分和这次最大的问题。</p>
        </div>
        <div class="span-2">
          <label for="f-tags">标签</label>
          <input id="f-tags" class="input" maxlength="400" placeholder="数学, 周测, 时间分配" value="${escapeAttr((editing?.tags || []).join(", "))}" />
          <p class="hint">用逗号分隔，最多 20 个；会自动去掉开头的 #。</p>
        </div>
        <div class="span-3">
          <label for="f-images">复盘材料图片（每行一条：地址 | 说明，可留空）</label>
          <textarea id="f-images" class="textarea" rows="3" placeholder="/uploads/review-1/01-homework-page-1.jpg | 作业第 1 页 · 批注">${escapeHtml((editing?.images || []).map((image) => image.caption ? `${image.src} | ${image.caption}` : image.src).join("\n"))}</textarea>
          <p class="hint">可以是作业原页、试卷、答题卡、过程稿或草稿纸；图片放在本地复盘库的 <code>public/uploads/</code> 下，导入脚本的 <code>--images-dir</code> 会自动复制并填写。留空则不显示材料画廊。</p>
        </div>
        <div class="span-3">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px">
            <label for="f-content" style="margin:0">复盘正文（Markdown）</label>
            <label class="import-label" for="mdFile">导入 .md 文件<input id="mdFile" type="file" accept=".md,.markdown,text/markdown,text/plain" /></label>
          </div>
          <textarea id="f-content" class="textarea markdown-editor" placeholder="## 本次复盘&#10;&#10;写清楚完成情况、错题 / 卡点、时间分配和下次动作……">${escapeHtml(editing?.content_md ?? "")}</textarea>
          <p class="hint">支持标题、表格、引用、列表、代码块；保存后自动生成右侧目录。</p>
        </div>
      </div>
      <p class="form-error" id="formError" role="alert"></p>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary" id="saveBtn">${editing ? "保存修改" : "保存复盘"}</button>
        ${editing ? `<a class="btn" href="/review/${editing.id}" data-link>查看详情</a>` : ""}
        <a class="btn btn-ghost" href="/admin" data-link>取消</a>
        <span class="spacer"></span>
        ${editing ? `<button type="button" class="btn btn-danger" id="deleteBtn">删除这份复盘</button>` : ""}
      </div>
    </form>
    <datalist id="subjectOptions">
      <option value="数学"></option><option value="语文"></option><option value="英语"></option>
      <option value="物理"></option><option value="化学"></option><option value="生物"></option>
      <option value="政治"></option><option value="历史"></option><option value="地理"></option>
    </datalist>
    <datalist id="typeOptions">
      <option value="周测"></option><option value="周末作业"></option><option value="日常作业"></option>
      <option value="课后作业"></option><option value="课堂练习"></option><option value="月考"></option>
      <option value="期中"></option><option value="期末"></option><option value="假期作业"></option>
      <option value="专题训练"></option><option value="限时训练"></option><option value="项目 / 实践作业"></option>
      <option value="其他"></option>
    </datalist>
  </section>`;
}

function adminListHtml(editing) {
  const canEdit = Boolean(state.auth.authRequired && state.auth.authenticated && state.auth.writesEnabled);
  const rows = state.reviews
    .map((review) => {
      const meta = [formatDate(review.date), review.subject, review.paper_type, review.score !== null ? scoreText(review) : ""]
        .filter(Boolean)
        .join(" · ");
      const editingMark = editing && editing.id === review.id ? `<span class="chip chip-tag">编辑中</span>` : "";
      const actions = canEdit
        ? `<a class="btn btn-sm btn-ghost" href="/review/${review.id}" data-link>查看</a>
           <a class="btn btn-sm" href="/admin?edit=${review.id}" data-link>编辑</a>
           <button type="button" class="btn btn-sm btn-danger" data-action="delete-review" data-id="${review.id}">删除</button>`
        : `<a class="btn btn-sm btn-ghost" href="/review/${review.id}" data-link>查看</a>`;
      return `<div class="admin-row">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(review.title)} ${editingMark}</span>
          <div class="admin-row-meta">${escapeHtml(meta)}</div>
        </div>
        <div class="admin-row-actions">${actions}</div>
      </div>`;
    })
    .join("");
  return `<section class="card card-pad">
    <h2>已归档复盘 <span style="color:var(--muted);font-size:.78rem;font-family:var(--sans);font-weight:500">${state.reviews.length} 份</span></h2>
    <div class="admin-list">${rows || `<div class="admin-empty">还没有复盘，先添加第一份吧。</div>`}</div>
  </section>`;
}

function readReviewForm(form) {
  const value = (selector) => form.querySelector(selector)?.value ?? "";
  const numberOrNull = (selector) => {
    const raw = value(selector).trim();
    return raw === "" ? null : Number(raw);
  };
  return {
    title: value("#f-title").trim(),
    subject: value("#f-subject").trim(),
    paper_type: value("#f-type").trim(),
    date: value("#f-date").trim(),
    score: numberOrNull("#f-score"),
    full_score: numberOrNull("#f-full"),
    duration_min: numberOrNull("#f-duration"),
    summary: value("#f-summary").trim(),
    tags: value("#f-tags").trim(),
    images: value("#f-images")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf("|");
        return index >= 0
          ? { src: line.slice(0, index).trim(), caption: line.slice(index + 1).trim() }
          : { src: line, caption: "" };
      }),
    content_md: value("#f-content"),
  };
}

function showFormError(message) {
  const errorElement = document.getElementById("formError");
  if (errorElement) errorElement.textContent = message || "";
}

function bindAdminListActions() {
  document.querySelectorAll('[data-action="delete-review"]').forEach((button) => {
    button.addEventListener("click", async () => {
      const id = Number(button.dataset.id);
      const review = state.reviews.find((item) => item.id === id);
      if (!window.confirm(`确定删除《${review?.title || "这份复盘"}》吗？此操作不可恢复。`)) return;
      button.disabled = true;
      try {
        await api(`/api/reviews/${id}`, { method: "DELETE" });
        state.currentReview = null;
        await loadReviews();
        toast("已删除这份复盘");
        if (new URLSearchParams(location.search).get("edit") === String(id)) {
          history.replaceState(null, "", "/admin");
        }
        await render();
      } catch (error) {
        if (await handleAuthError(error)) return;
        toast(error.message || "删除失败", "error");
        button.disabled = false;
      }
    });
  });
}

function bindAdminForm(editing) {
  const form = document.getElementById("reviewForm");
  if (!form) return;
  const errorElement = document.getElementById("formError");
  const fileInput = document.getElementById("mdFile");

  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (file.size > 600_000) {
      if (errorElement) errorElement.textContent = "文件过大，正文请控制在 500,000 字符以内。";
      fileInput.value = "";
      return;
    }
    const text = await file.text();
    const titleMatch = /^#\s+(.+)$/m.exec(text);
    const body = text.replace(/^#\s+[^\n]*\n+/, "").trim();
    const contentField = form.querySelector("#f-content");
    const titleField = form.querySelector("#f-title");
    contentField.value = body || text.trim();
    if (!titleField.value.trim()) {
      titleField.value = titleMatch ? titleMatch[1].trim() : file.name.replace(/\.(md|markdown|txt)$/i, "");
    }
    if (errorElement) errorElement.textContent = "";
    toast("已导入正文，可以继续修改");
    fileInput.value = "";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (errorElement) errorElement.textContent = "";
    const button = document.getElementById("saveBtn");
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "保存中…";
    try {
      const payload = readReviewForm(form);
      const data = editing
        ? await api(`/api/reviews/${editing.id}`, { method: "PUT", body: JSON.stringify(payload) })
        : await api("/api/reviews", { method: "POST", body: JSON.stringify(payload) });
      state.currentReview = null;
      try {
        await loadReviews();
      } catch {
        // 保存已经成功；列表刷新失败不阻塞跳转。
      }
      replaceUrl(`/review/${data.item.id}`);
      toast(editing ? "修改已保存" : "复盘已归档");
      await render();
      window.scrollTo(0, 0);
    } catch (error) {
      if (await handleAuthError(error)) return;
      if (errorElement) errorElement.textContent = error.message || "保存失败";
      button.disabled = false;
      button.textContent = originalText;
    }
  });

  const deleteButton = document.getElementById("deleteBtn");
  deleteButton?.addEventListener("click", async () => {
    if (!editing) return;
    if (!window.confirm(`确定删除《${editing.title}》吗？此操作不可恢复。`)) return;
    deleteButton.disabled = true;
    try {
      await api(`/api/reviews/${editing.id}`, { method: "DELETE" });
      state.currentReview = null;
      await loadReviews();
      toast("已删除这份复盘");
      replaceUrl("/admin");
      await render();
    } catch (error) {
      if (await handleAuthError(error)) return;
      if (errorElement) errorElement.textContent = error.message || "删除失败";
      deleteButton.disabled = false;
    }
  });
}

function renderAdminHtml(editing) {
  const canEdit = Boolean(state.auth.authRequired && state.auth.authenticated && state.auth.writesEnabled);
  const head = `<div class="admin-head">
    <div>
      <p class="eyebrow">Manage Archive</p>
      <h1>管理复盘</h1>
      <p>${canEdit ? "新增、修改或删除复盘。正文使用 Markdown，保存后会自动生成目录。" : "查看归档列表。"}</p>
    </div>
  </div>`;
  const notice = canEdit
    ? ""
    : `<div class="notice"><div><strong>当前是只读模式。</strong> 这个站点还没有设置访问口令（<code>ACCESS_PASSWORD</code>），所以可以公开浏览，但新增、修改和删除入口已关闭。部署者在 Cloudflare Worker 的变量或机密里设置 <code>ACCESS_PASSWORD</code> 后，重新打开本页即可登录录入。</div></div>`;
  if (!canEdit) {
    app.innerHTML = `${head}${notice}${adminListHtml(editing)}`;
    bindAdminListActions();
    return;
  }
  app.innerHTML = `${head}<div class="admin-layout">${reviewFormHtml(editing)}${adminListHtml(editing)}</div>`;
  bindAdminForm(editing);
  bindAdminListActions();
}

async function renderAdmin(route, token) {
  const editId = Number(route.params.get("edit") || 0);
  let editing = null;
  if (editId) {
    try {
      const data = await api(`/api/reviews/${editId}`);
      if (token !== renderSeq) return;
      editing = data.item;
    } catch (error) {
      if (token !== renderSeq) return;
      if (await handleAuthError(error)) return;
      if (error.status === 404) {
        toast("要编辑的复盘不存在", "error");
      replaceUrl("/admin");
        editing = null;
      } else {
        app.innerHTML = `<div class="empty-state"><div class="empty-mark">!</div><h2>编辑器打不开</h2><p>${escapeHtml(error.message || "读取失败")}</p><a class="btn" href="/admin" data-link>返回管理页</a></div>`;
        return;
      }
    }
  }
  renderAdminHtml(editing);
}

/* ---------- Error / boot ---------- */

function renderNotFound() {
  app.innerHTML = `<div class="empty-state"><div class="empty-mark">?</div><h2>这一页不存在</h2><p>可能是链接写错了，或者这份复盘已经被删除。</p><a class="btn btn-primary" href="/" data-link>回到首页</a></div>`;
}

function renderError() {
  const message = state.error?.message || "未知错误";
  app.innerHTML = `<div class="empty-state"><div class="empty-mark">!</div><h2>档案暂时打不开</h2><p>${escapeHtml(message)}</p><button type="button" class="btn" id="retryBtn">重试</button></div>`;
  document.getElementById("retryBtn")?.addEventListener("click", () => void boot());
}

async function render() {
  const token = ++renderSeq;
  const route = parseRoute();
  setActiveNav(route);
  renderAuthChip();

  if (state.error) {
    renderError();
    return;
  }
  if (state.auth.authRequired && !state.auth.authenticated) {
    renderLoginGate();
    return;
  }
  if (!state.loaded) {
    app.innerHTML = `<div class="loading-panel"><span class="spinner" aria-hidden="true"></span><p>正在打开你的复盘档案…</p></div>`;
    return;
  }

  switch (route.name) {
    case "home":
      renderHome();
      break;
    case "papers":
      renderPapers(route.params);
      break;
    case "review":
      await renderReview(route, token);
      break;
    case "admin":
      await renderAdmin(route, token);
      break;
    default:
      renderNotFound();
  }
}

async function boot() {
  if (STATIC_MODE) {
    document.body.classList.add("static-mode");
    document.querySelectorAll('[data-nav="/admin"]').forEach((element) => element.remove());
  }
  state.loaded = false;
  state.error = null;
  try {
    await refreshAuth();
    if (state.auth.authRequired && !state.auth.authenticated) {
      state.loaded = true;
      await render();
      return;
    }
    await loadReviews();
  } catch (error) {
    state.error = error;
    state.loaded = true;
  }
  await render();
}

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-link]");
  if (!link) return;
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.target === "_blank") return;
  const href = link.getAttribute("href");
  if (!href || !href.startsWith("/")) return;
  event.preventDefault();
  navigate(href);
});

window.addEventListener("popstate", () => void render());

void boot();
