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
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = `${months[month - 1]} ${day}`;
  return short ? label : `${label}, ${year}`;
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
  if (hours && rest) return `${hours}h ${rest}m`;
  if (hours) return `${hours}h`;
  return `${rest}m`;
}

function scorePercent(review) {
  if (review.score === null || review.score === undefined || !review.full_score) return null;
  const ratio = (Number(review.score) / Number(review.full_score)) * 100;
  if (!Number.isFinite(ratio)) return null;
  return Math.max(0, Math.min(100, Math.round(ratio)));
}

function scoreText(review) {
  if (review.score === null || review.score === undefined) return "Not scored";
  return `${formatNumber(review.score)}${review.full_score ? ` / ${formatNumber(review.full_score)}` : " pts"}`;
}

function scoreRing(review, size = "") {
  const percent = scorePercent(review);
  const sizeClass = size ? ` ${size}` : "";
  if (percent === null) {
    return `<div class="score-ring${sizeClass} none" aria-label="Score not provided"><div class="score-ring-inner"><strong>—</strong><span>No score</span></div></div>`;
  }
  return `<div class="score-ring${sizeClass}" style="--p:${percent}%" aria-label="Score rate ${percent}%"><div class="score-ring-inner"><strong>${escapeHtml(formatNumber(review.score))}</strong><span>${review.full_score ? `/ ${escapeHtml(formatNumber(review.full_score))}` : "pts"}</span></div></div>`;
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
    if (!item) throw Object.assign(new Error("Review not found"), { status: 404, code: "NOT_FOUND" });
    return { item };
  }
  throw Object.assign(new Error("The share edition is read-only and cannot be changed."), { status: 403, code: "READ_ONLY" });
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
    const error = new Error(data?.error || `Request failed (${response.status})`);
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
    slot.innerHTML = `<span class="auth-chip" title="Read-only share — editing is disabled"><span class="dot readonly"></span><span class="chip-label">Read-only share</span></span>`;
    return;
  }
  if (!state.auth.authRequired) {
    slot.innerHTML = `<span class="auth-chip" title="No access password set — browsing only"><span class="dot readonly"></span><span class="chip-label">Read-only</span></span>`;
    return;
  }
  if (state.auth.authenticated) {
    slot.innerHTML = `<span class="auth-chip"><span class="dot"></span><span class="chip-label">Signed in</span><button type="button" class="auth-link" id="logoutBtn">Sign out</button></span>`;
    const button = document.getElementById("logoutBtn");
    button?.addEventListener("click", logout);
  } else {
    slot.innerHTML = `<span class="auth-chip"><span class="dot readonly"></span><span class="chip-label">Signed out</span><a class="auth-link" href="/admin" data-link>Sign in</a></span>`;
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
  toast("Signed out");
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
    ? `<a class="btn btn-primary" href="/papers" data-link>Browse all reviews</a>
       <a class="btn" href="/review/${latest.id}" data-link>Open latest review</a>`
    : `<a class="btn btn-primary" href="/admin" data-link>Add your first review</a>`;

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
            <span class="recent-score"><strong>${review.score === null ? "—" : escapeHtml(formatNumber(review.score))}</strong><span>${review.full_score ? `Max ${escapeHtml(formatNumber(review.full_score))}` : "No score"}</span></span>
          </a>`;
        })
        .join("")
    : `<div class="empty-state">
        <div class="empty-mark">R</div>
        <h2>Your archive is empty</h2>
        <p>Save your first quiz, weekend assignment, daily homework, or exam review — your progress starts here.</p>
        <a class="btn btn-primary" href="/admin" data-link>Add the first review</a>
      </div>`;

  const subjectHtml = subjectBars.length
    ? subjectBars
        .slice(0, 7)
        .map((item) => {
          const width = item.avgPercent ?? Math.round((item.count / maxCount) * 100);
          return `<div class="subject-row">
            <div class="subject-row-top"><strong>${escapeHtml(item.subject)}</strong><span>${item.count} ${item.count === 1 ? "review" : "reviews"}${item.avgPercent !== null ? ` · avg ${item.avgPercent}%` : ""}</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.max(width, 4)}%"></div></div>
          </div>`;
        })
        .join("")
    : `<p class="mini-note">No subject data yet. Add reviews with scores and average score rates will appear here.</p>`;

  const typeHtml = typeCounts.length
    ? `<div class="filter-chips">${typeCounts.map((item) => `<a class="chip chip-plain" href="/papers?type=${encodeURIComponent(item.value)}" data-link>${escapeHtml(item.value)} · ${item.count}</a>`).join("")}</div>`
    : "";

  app.innerHTML = `
    <section class="hero">
      <p class="eyebrow">Study Review Archive</p>
      <h1>Turn every<em> review</em><br />into your next edge.</h1>
      <p class="hero-lead">A home for quizzes, weekend assignments, daily homework, and every exam. Scores fade, but the lessons in each mistake, each minute, and each mindset last.</p>
      <div class="hero-actions">${heroActions}</div>
      <div class="hero-facts"><span>Completion & mistakes</span><span>Timeline review</span><span>Print-ready archive</span><span>Always growing</span></div>
    </section>

    <section class="stats-grid" aria-label="Archive statistics">
      <div class="stat-card">
        <div class="stat-label"><span>Archived</span><span class="stat-icon">N</span></div>
        <div class="stat-value">${stats.total}<small>${stats.total === 1 ? "review" : "reviews"}</small></div>
        <div class="stat-hint">${latest ? `Latest ${escapeHtml(formatDate(latest.date))}` : "Waiting for the first review"}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label"><span>Average score</span><span class="stat-icon">%</span></div>
        <div class="stat-value">${stats.average === null ? "—" : `${stats.average}<small>%</small>`}</div>
        <div class="stat-hint">${stats.scoredCount} scored ${stats.scoredCount === 1 ? "review" : "reviews"}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label"><span>Subjects</span><span class="stat-icon">S</span></div>
        <div class="stat-value">${stats.subjectCount}<small>${stats.subjectCount === 1 ? "subject" : "subjects"}</small></div>
        <div class="stat-hint">${subjectBars.slice(0, 3).map((item) => escapeHtml(item.subject)).join("、") || "None yet"}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label"><span>Total time</span><span class="stat-icon">T</span></div>
        <div class="stat-value">${stats.durationMinutes > 0 ? `${hours}<small>h</small>` : "—"}</div>
        <div class="stat-hint">Recorded exam & homework time</div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h2>Recent reviews</h2><p>Start with the one that matters most, then fill in the archive over time.</p></div>
        <a class="link-more" href="/papers" data-link>All reviews →</a>
      </div>
      <div class="dashboard-grid">
        <div class="panel">
          <div class="panel-head"><h3>Just archived</h3><span>${recent.length} / ${reviews.length}</span></div>
          <div class="panel-body recent-list">${recentHtml}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>Subjects</h3><span>By average score</span></div>
          <div class="panel-body">
            <div class="subject-bars">${subjectHtml}</div>
            ${typeHtml ? `<p class="mini-note" style="margin-top:16px">Browse by type:</p>${typeHtml}` : ""}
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
          ${imageCount ? `<span class="chip chip-images">Images ${imageCount}</span>` : ""}
        </div>
      </div>
      ${scoreRing(review, "small")}
    </div>
    <h2>${escapeHtml(review.title)}</h2>
    <p class="paper-card-summary">${escapeHtml(review.summary || "No summary yet — open to read the full review.")}</p>
    <div class="paper-card-bottom">
      <div class="paper-card-tags">${tags}</div>
      <span class="paper-card-read">Open review →</span>
    </div>
  </a>`;
}

function renderPaperGrid(filtered) {
  if (!filtered.length) {
    return `<div class="empty-state" style="grid-column:1/-1">
      <div class="empty-mark">?</div>
      <h2>No matching reviews</h2>
      <p>Try another keyword, or clear the filters to see the whole archive.</p>
    </div>`;
  }
  return filtered.map(paperCard).join("");
}

function renderPapers(params) {
  const reviews = state.reviews;
  if (!reviews.length) {
    app.innerHTML = `
      <div class="page-head"><div><p class="eyebrow">All Reviews</p><h1>All reviews</h1><p>Quizzes, weekend assignments, daily homework, monthly exams, midterms and finals — all in one place.</p></div></div>
      <div class="empty-state"><div class="empty-mark">R</div><h2>Nothing archived yet</h2><p>Add a review and this page will start to grow.</p><a class="btn btn-primary" href="/admin" data-link>Add a review</a></div>`;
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
        <h1>All reviews</h1>
        <p>Quizzes, weekend assignments, daily homework, monthly exams, midterms and finals — all in one place. Find one by subject, type, or keyword.</p>
      </div>
    </div>

    <form id="filterForm" class="filters" role="search" autocomplete="off">
      <div class="filter-grid">
        <div class="filter-search">
          <label class="field-label" for="q">Search</label>
          <input id="q" class="input" type="search" placeholder="Title, summary, tag..." value="${escapeAttr(q)}" />
        </div>
        <div>
          <label class="field-label" for="subjectFilter">Subject</label>
          <select id="subjectFilter" class="select"><option value="">All subjects</option>${subjectOptions}</select>
        </div>
        <div>
          <label class="field-label" for="typeFilter">Type</label>
          <select id="typeFilter" class="select"><option value="">All types</option>${typeOptions}</select>
        </div>
        <div>
          <label class="field-label" for="sortFilter">Sort</label>
          <select id="sortFilter" class="select">
            <option value="date-desc"${sort === "date-desc" ? " selected" : ""}>Date: newest first</option>
            <option value="date-asc"${sort === "date-asc" ? " selected" : ""}>Date: oldest first</option>
            <option value="score-desc"${sort === "score-desc" ? " selected" : ""}>Score %: high to low</option>
            <option value="score-asc"${sort === "score-asc" ? " selected" : ""}>Score %: low to high</option>
          </select>
        </div>
      </div>
      <div class="filter-chips">
        <button type="button" class="chip${!subject ? " active" : ""}" data-subject="">All subjects</button>
        ${subjectChips}
      </div>
    </form>

    <div class="results-bar">
      <span id="resultsCount"></span>
      <button type="button" id="clearFilters" class="btn btn-sm btn-ghost">Clear filters</button>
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
    count.innerHTML = `Found <strong>${filtered.length}</strong> ${filtered.length === 1 ? "review" : "reviews"}${filtered.length !== state.reviews.length ? ` (of ${state.reviews.length})` : ""}`;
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
  app.innerHTML = `<div class="loading-panel"><span class="spinner" aria-hidden="true"></span><p>Opening this review...</p></div>`;
  try {
    const data = await api(`/api/reviews/${route.id}`);
    if (token !== renderSeq) return;
    state.currentReview = data.item;
    paintDetail(data.item);
  } catch (error) {
    if (token !== renderSeq) return;
    if (await handleAuthError(error)) return;
    app.innerHTML = `<div class="empty-state"><div class="empty-mark">!</div><h2>Couldn't open this review</h2><p>${escapeHtml(error.message || "Failed to load")}</p><a class="btn" href="/papers" data-link>Back to all reviews</a></div>`;
  }
}


function materialCopy(review) {
  const type = String(review.paper_type || "");
  const isExam = /周测|月考|期中|期末|考试|模拟|联考|测评|quiz|test|exam|midterm|final|assessment|mock/i.test(type);
  const isHomework = /作业|练习|任务|项目|实践|训练|homework|assignment|exercise|practice|project|task|training/i.test(type) && !isExam;
  if (isHomework) {
    return {
      eyebrow: "Homework &amp; Process",
      title: "Homework pages & feedback",
      desc: "Marked homework, working pages, and drafts. Click an image to enlarge; drag, scroll, or pinch to zoom.",
    };
  }
  if (isExam) {
    return {
      eyebrow: "Marked Papers &amp; Scratch",
      title: "Marked papers & scratch work",
      desc: "Marked exam sheets, answer cards, and scratch work. Click an image to enlarge; drag, scroll, or pinch to zoom.",
    };
  }
  return {
    eyebrow: "Source Materials",
    title: "Source materials & feedback",
    desc: "Marked homework, exam pages, working pages, and drafts. Click an image to enlarge; drag, scroll, or pinch to zoom.",
  };
}

function galleryHtml(review) {
  const images = Array.isArray(review.images) ? review.images : [];
  if (!images.length) return "";
  const copy = materialCopy(review);
  return `<section class="gallery-card" aria-label="${escapeAttr(copy.title)} images">
    <div class="gallery-head">
      <div>
        <p class="eyebrow">${copy.eyebrow}</p>
        <h2>${copy.title}</h2>
        <p>${copy.desc}</p>
      </div>
      <span class="gallery-count">${images.length} images</span>
    </div>
    <div class="gallery-grid">
      ${images.map((image, index) => {
        const caption = image.caption || `Material ${index + 1}`;
        return `<button type="button" class="gallery-item" data-gallery-index="${index}" aria-label="View image: ${escapeAttr(caption)}">
          <img src="${escapeAttr(image.src)}" alt="${escapeAttr(caption)}" loading="lazy" decoding="async" />
          <span class="gallery-caption"><span class="gallery-num">${pad(index + 1)}</span><span>${escapeHtml(caption)}</span></span>
        </button>`;
      }).join("")}
    </div>
  </section>`;
}


function pageNotesHtml(review) {
  const images = Array.isArray(review.images) ? review.images : [];
  const items = images
    .map((image, index) => ({ image, index }))
    .filter(({ image }) => typeof image.notes === "string" && image.notes.trim());
  if (!items.length) return "";
  const cards = items
    .map(({ image, index }) => {
      const caption = image.caption || `Material ${index + 1}`;
      const body = DOMPurify.sanitize(marked.parse(image.notes || ""), { USE_PROFILES: { html: true } });
      return `<article class="page-note" id="page-note-${index + 1}">
        <div class="page-note-head"><span class="gallery-num">${pad(index + 1)}</span><h3>${escapeHtml(caption)}</h3></div>
        <div class="page-note-body">${body}</div>
      </article>`;
    })
    .join("");
  return `<section class="page-notes-card" aria-label="Page-by-page notes">
    <div class="gallery-head">
      <div>
        <p class="eyebrow">Page Notes</p>
        <h2>Page-by-page notes</h2>
        <p>The notes formerly shown at the bottom of each image are now web text — easier to read, search, and copy. The images keep only marks drawn directly on the pages.</p>
      </div>
      <span class="gallery-count">${items.length} pages</span>
    </div>
    <div class="page-notes-grid">${cards}</div>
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
    const caption = image.caption || `Material ${current + 1}`;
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
    imageCount ? `<span class="fact-pill">Images <strong>${imageCount}</strong></span>` : "",
    duration ? `<span class="fact-pill">Time <strong>${escapeHtml(duration)}</strong></span>` : "",
    updated ? `<span class="fact-pill">Updated <strong>${escapeHtml(updated)}</strong></span>` : "",
    `<span class="fact-pill">ID <strong>#${review.id}</strong></span>`,
  ].join("");

  app.innerHTML = `
    <div class="detail-top">
      <a class="back-link" href="/papers" data-link>← Back to all reviews</a>
      <button type="button" class="btn btn-sm print-hide" id="printBtn">Print / Save as PDF</button>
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
        <span class="score-caption">${review.score === null ? "Not scored" : `Score ${escapeHtml(scoreText(review))}`}</span>
      </div>
    </header>
    ${galleryHtml(review)}
    ${pageNotesHtml(review)}
    <div class="detail-layout">
      <article class="prose-card"><div id="prose" class="prose"></div></article>
      <aside class="toc" id="toc" aria-label="On this page"></aside>
    </div>
    <div class="lightbox" id="lightbox" hidden role="dialog" aria-modal="true" aria-label="Review materials preview">
      <button type="button" class="lightbox-close" id="lightboxClose" aria-label="Close preview">×</button>
      <button type="button" class="lightbox-nav prev" id="lightboxPrev" aria-label="Previous">‹</button>
      <figure class="lightbox-figure">
        <div class="lightbox-stage" id="lightboxStage" title="Click the image to zoom; drag to pan, scroll or pinch to zoom">
          <img id="lightboxImg" alt="" draggable="false" />
        </div>
        <figcaption class="lightbox-caption" id="lightboxCaption"></figcaption>
        <div class="lightbox-toolbar" role="toolbar" aria-label="Image viewer controls">
          <button type="button" class="lightbox-tool" id="lightboxPrevTool" aria-label="Previous">‹</button>
          <button type="button" class="lightbox-tool" id="lightboxZoomOut" aria-label="Zoom out">−</button>
          <span class="lightbox-zoom" id="lightboxZoomLabel" aria-live="polite">100%</span>
          <button type="button" class="lightbox-tool" id="lightboxZoomIn" aria-label="Zoom in">＋</button>
          <button type="button" class="lightbox-tool" id="lightboxReset" aria-label="Reset zoom">Reset</button>
          <button type="button" class="lightbox-tool" id="lightboxNextTool" aria-label="Next">›</button>
          <button type="button" class="lightbox-tool" id="lightboxOriginal" aria-label="Open original in a new tab">Original ↗</button>
        </div>
      </figure>
      <button type="button" class="lightbox-nav next" id="lightboxNext" aria-label="Next">›</button>
    </div>`;

  const prose = document.getElementById("prose");
  const toc = document.getElementById("toc");
  const content = (review.content_md || "").trim();
  if (!content) {
    prose.innerHTML = `<div class="empty-state"><div class="empty-mark">—</div><h2>No write-up yet</h2><p>You can add the full write-up from the manage page.</p></div>`;
  } else {
    const rawHtml = marked.parse(content);
    prose.innerHTML = DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } });
  }

  const headings = [...prose.querySelectorAll("h2, h3")];
  if (headings.length > 0 && toc) {
    toc.innerHTML = `<p class="toc-title">On this page</p>${headings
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
        <span class="seal-big" aria-hidden="true">R</span>
        <h1>Enter the access password</h1>
        <p>This archive is password-protected. Enter the password to browse all quizzes, assignments, and exam reviews.</p>
        <form id="loginForm" autocomplete="off">
          <label class="field-label" for="loginPassword">Access password</label>
          <input id="loginPassword" class="input" type="password" autocomplete="current-password" required autofocus placeholder="Enter password" />
          <p class="form-error" id="loginError" role="alert"></p>
          <button class="btn btn-accent" type="submit" id="loginBtn">Open archive</button>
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
    button.textContent = "Checking...";
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ password: input.value }),
      });
      await refreshAuth();
      await loadReviews();
      state.loaded = true;
      state.error = null;
      toast("Welcome back");
      await render();
    } catch (error) {
      errorElement.textContent = error.message || "Sign-in failed";
      button.disabled = false;
      button.textContent = "Open archive";
      input.select();
    }
  });
}

function reviewFormHtml(editing) {
  const value = (key) => escapeAttr(editing?.[key] ?? "");
  const numberValue = (key) => (editing?.[key] === null || editing?.[key] === undefined ? "" : escapeAttr(formatNumber(editing[key])));
  return `<section class="card card-pad">
    <h2>${editing ? "Edit review" : "New review"}</h2>
    <form id="reviewForm" autocomplete="off">
      <div class="form-grid">
        <div class="span-2">
          <label for="f-title">Title <span class="req">*</span></label>
          <input id="f-title" class="input" maxlength="200" required placeholder="e.g. Math quiz: analytic geometry / Weekend assignment: derivatives" value="${value("title")}" />
        </div>
        <div>
          <label for="f-subject">Subject <span class="req">*</span></label>
          <input id="f-subject" class="input" list="subjectOptions" maxlength="50" required placeholder="Mathematics" value="${value("subject")}" />
        </div>
        <div>
          <label for="f-type">Type <span class="req">*</span></label>
          <input id="f-type" class="input" list="typeOptions" maxlength="50" required placeholder="Weekend assignment / Quiz / Daily homework" value="${value("paper_type")}" />
        </div>
        <div>
          <label for="f-date">Date <span class="req">*</span></label>
          <input id="f-date" class="input" type="date" required value="${value("date") || todayISO()}" />
        </div>
        <div>
          <label for="f-duration">Time (minutes, optional)</label>
          <input id="f-duration" class="input" type="number" min="0" max="1440" step="1" placeholder="e.g. 60" value="${numberValue("duration_min")}" />
        </div>
        <div>
          <label for="f-score">Score (optional)</label>
          <input id="f-score" class="input" type="number" min="0" max="1000" step="0.5" placeholder="e.g. 127" value="${numberValue("score")}" />
        </div>
        <div>
          <label for="f-full">Max score (optional)</label>
          <input id="f-full" class="input" type="number" min="0.5" max="1000" step="0.5" placeholder="e.g. 150" value="${numberValue("full_score")}" />
        </div>
        <div class="span-2">
          <p class="hint">Homework without a score can leave both fields blank; use the summary or write-up for completion, accuracy, and corrections. If you enter a score without a max score, it is shown as "score" and no percentage is calculated.</p>
        </div>
        <div class="span-2">
          <label for="f-summary">One-line summary</label>
          <textarea id="f-summary" class="textarea textarea-summary" maxlength="2000" placeholder="Completion, the most painful lost points, the biggest issue...">${escapeHtml(editing?.summary ?? "")}</textarea>
          <p class="hint">Shown on cards. Include completion / estimated score and the main issue.</p>
        </div>
        <div class="span-2">
          <label for="f-tags">Tags</label>
          <input id="f-tags" class="input" maxlength="400" placeholder="Math, quiz, time management" value="${escapeAttr((editing?.tags || []).join(", "))}" />
          <p class="hint">Comma-separated, up to 20; a leading # is removed automatically.</p>
        </div>
        <div class="span-3">
          <label for="f-images">Review material images (one per line: src | caption; optional)</label>
          <textarea id="f-images" class="textarea" rows="3" placeholder="/uploads/review-1/01-homework-page-1.jpg | Homework page 1 · Marked">${escapeHtml((editing?.images || []).map((image) => image.caption ? `${image.src} | ${image.caption}` : image.src).join("\n"))}</textarea>
          <p class="hint">Can be homework pages, exam sheets, answer cards, working pages, or scratch paper. Place images under <code>public/uploads/</code> in the archive; the import script's <code>--images-dir</code> copies them automatically and fills this in. Leave empty to hide the gallery.</p>
        </div>
        <div class="span-3">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px">
            <label for="f-content" style="margin:0">Review write-up (Markdown)</label>
            <label class="import-label" for="mdFile">Import .md<input id="mdFile" type="file" accept=".md,.markdown,text/markdown,text/plain" /></label>
          </div>
          <textarea id="f-content" class="textarea markdown-editor" placeholder="## Review&#10;&#10;What went well, where you got stuck, how you spent the time, and what to do next...">${escapeHtml(editing?.content_md ?? "")}</textarea>
          <p class="hint">Headings, tables, quotes, lists, and code blocks are supported; the sidebar outline is generated on save.</p>
        </div>
      </div>
      <p class="form-error" id="formError" role="alert"></p>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary" id="saveBtn">${editing ? "Save changes" : "Save review"}</button>
        ${editing ? `<a class="btn" href="/review/${editing.id}" data-link>View details</a>` : ""}
        <a class="btn btn-ghost" href="/admin" data-link>Cancel</a>
        <span class="spacer"></span>
        ${editing ? `<button type="button" class="btn btn-danger" id="deleteBtn">Delete this review</button>` : ""}
      </div>
    </form>
    <datalist id="subjectOptions">
      <option value="Mathematics"></option><option value="Chinese"></option><option value="English"></option>
      <option value="Physics"></option><option value="Chemistry"></option><option value="Biology"></option>
      <option value="Politics"></option><option value="History"></option><option value="Geography"></option>
    </datalist>
    <datalist id="typeOptions">
      <option value="Quiz"></option><option value="Weekend assignment"></option><option value="Daily homework"></option>
      <option value="After-class assignment"></option><option value="Classwork"></option><option value="Monthly exam"></option>
      <option value="Midterm"></option><option value="Final"></option><option value="Holiday assignment"></option>
      <option value="Topic practice"></option><option value="Timed practice"></option><option value="Project / Practical assignment"></option>
      <option value="Other"></option>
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
      const editingMark = editing && editing.id === review.id ? `<span class="chip chip-tag">Editing</span>` : "";
      const actions = canEdit
        ? `<a class="btn btn-sm btn-ghost" href="/review/${review.id}" data-link>View</a>
           <a class="btn btn-sm" href="/admin?edit=${review.id}" data-link>Edit</a>
           <button type="button" class="btn btn-sm btn-danger" data-action="delete-review" data-id="${review.id}">Delete</button>`
        : `<a class="btn btn-sm btn-ghost" href="/review/${review.id}" data-link>View</a>`;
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
    <h2>Archived reviews <span style="color:var(--muted);font-size:.78rem;font-family:var(--sans);font-weight:500">${state.reviews.length} ${state.reviews.length === 1 ? "review" : "reviews"}</span></h2>
    <div class="admin-list">${rows || `<div class="admin-empty">No reviews yet. Add the first one.</div>`}</div>
  </section>`;
}

function readReviewForm(form, existingImages = []) {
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
    images: (() => {
      const previous = new Map((existingImages || []).map((image) => [image.src, image]));
      return value("#f-images")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const index = line.indexOf("|");
          const parsed = index >= 0
            ? { src: line.slice(0, index).trim(), caption: line.slice(index + 1).trim() }
            : { src: line, caption: "" };
          const old = previous.get(parsed.src);
          return old && old.notes ? { ...parsed, notes: old.notes } : parsed;
        });
    })(),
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
      if (!window.confirm(`Delete "${review?.title || "this review"}"? This cannot be undone.`)) return;
      button.disabled = true;
      try {
        await api(`/api/reviews/${id}`, { method: "DELETE" });
        state.currentReview = null;
        await loadReviews();
        toast("Review deleted");
        if (new URLSearchParams(location.search).get("edit") === String(id)) {
          history.replaceState(null, "", "/admin");
        }
        await render();
      } catch (error) {
        if (await handleAuthError(error)) return;
        toast(error.message || "Delete failed", "error");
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
      if (errorElement) errorElement.textContent = "File too large. Keep the write-up under 500,000 characters.";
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
    toast("Write-up imported. You can keep editing.");
    fileInput.value = "";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (errorElement) errorElement.textContent = "";
    const button = document.getElementById("saveBtn");
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "Saving...";
    try {
      const payload = readReviewForm(form, editing?.images || []);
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
      toast(editing ? "Changes saved" : "Review archived");
      await render();
      window.scrollTo(0, 0);
    } catch (error) {
      if (await handleAuthError(error)) return;
      if (errorElement) errorElement.textContent = error.message || "Save failed";
      button.disabled = false;
      button.textContent = originalText;
    }
  });

  const deleteButton = document.getElementById("deleteBtn");
  deleteButton?.addEventListener("click", async () => {
    if (!editing) return;
    if (!window.confirm(`Delete "${editing.title}"? This cannot be undone.`)) return;
    deleteButton.disabled = true;
    try {
      await api(`/api/reviews/${editing.id}`, { method: "DELETE" });
      state.currentReview = null;
      await loadReviews();
      toast("Review deleted");
      replaceUrl("/admin");
      await render();
    } catch (error) {
      if (await handleAuthError(error)) return;
      if (errorElement) errorElement.textContent = error.message || "Delete failed";
      deleteButton.disabled = false;
    }
  });
}

function renderAdminHtml(editing) {
  const canEdit = Boolean(state.auth.authRequired && state.auth.authenticated && state.auth.writesEnabled);
  const head = `<div class="admin-head">
    <div>
      <p class="eyebrow">Manage Archive</p>
      <h1>Manage reviews</h1>
      <p>${canEdit ? "Add, edit, or delete reviews. Write-ups use Markdown and get an automatic outline on save." : "View the archive list."}</p>
    </div>
  </div>`;
  const notice = canEdit
    ? ""
    : `<div class="notice"><div><strong>Read-only mode.</strong> This site has no access password (<code>ACCESS_PASSWORD</code>) set, so it is publicly readable and add/edit/delete are disabled. The deployer can set <code>ACCESS_PASSWORD</code> in Cloudflare Worker variables or secrets, then reopen this page to sign in.</div></div>`;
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
        toast("The review to edit does not exist", "error");
      replaceUrl("/admin");
        editing = null;
      } else {
        app.innerHTML = `<div class="empty-state"><div class="empty-mark">!</div><h2>Editor could not open</h2><p>${escapeHtml(error.message || "Failed to load")}</p><a class="btn" href="/admin" data-link>Back to manage</a></div>`;
        return;
      }
    }
  }
  renderAdminHtml(editing);
}

/* ---------- Error / boot ---------- */

function renderNotFound() {
  app.innerHTML = `<div class="empty-state"><div class="empty-mark">?</div><h2>Page not found</h2><p>The link may be wrong, or this review has been deleted.</p><a class="btn btn-primary" href="/" data-link>Back to home</a></div>`;
}

function renderError() {
  const message = state.error?.message || "Unknown error";
  app.innerHTML = `<div class="empty-state"><div class="empty-mark">!</div><h2>Archive unavailable</h2><p>${escapeHtml(message)}</p><button type="button" class="btn" id="retryBtn">Retry</button></div>`;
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
    app.innerHTML = `<div class="loading-panel"><span class="spinner" aria-hidden="true"></span><p>Opening your review archive...</p></div>`;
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
