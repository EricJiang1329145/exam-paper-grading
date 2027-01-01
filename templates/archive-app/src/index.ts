/**
 * 个人试卷复盘库：Cloudflare Worker API + D1
 * - 未设置 ACCESS_PASSWORD：公开只读，写入接口关闭
 * - 设置了 ACCESS_PASSWORD：所有 /api/reviews 接口都需要登录后的会话 Cookie
 */

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ACCESS_PASSWORD?: string;
}

type ReviewRow = {
  id: number;
  title: string;
  subject: string;
  paper_type: string;
  date: string;
  score: number | null;
  full_score: number | null;
  duration_min: number | null;
  summary: string;
  tags: string;
  images: string;
  content_md?: string;
  created_at: string;
  updated_at: string;
};

type ReviewImage = { src: string; caption: string; notes?: string };

type ReviewInput = {
  title: string;
  subject: string;
  paper_type: string;
  date: string;
  score: number | null;
  full_score: number | null;
  duration_min: number | null;
  summary: string;
  tags: string[];
  images: ReviewImage[];
  content_md: string;
};

const SESSION_COOKIE = "paper_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_BODY_CHARS = 600_000;
const MAX_CONTENT_CHARS = 500_000;
const MAX_LIST_ITEMS = 1000;

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = "BAD_REQUEST") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const baseHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...baseHeaders, ...extraHeaders },
  });
}

function fail(status: number, message: string, code: string): Response {
  return json({ error: message, code }, status);
}

function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

function sessionCookie(request: Request, token: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest);
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = await sha256Bytes(value);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function passwordMatches(input: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Bytes(input), sha256Bytes(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function clientIp(request: Request): string {
  return (
    request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

// 单 isolate 内的轻量防爆破；数据库里不保存密码明文或失败记录。
const loginFailures = new Map<string, number[]>();
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 8;

function recentFailures(ip: string): number[] {
  const now = Date.now();
  const times = (loginFailures.get(ip) ?? []).filter((t) => now - t < FAILURE_WINDOW_MS);
  if (times.length) loginFailures.set(ip, times);
  else loginFailures.delete(ip);
  if (loginFailures.size > 2000) loginFailures.clear();
  return times;
}

async function hashSessionToken(token: string): Promise<string> {
  return sha256Hex(token);
}

async function createSession(env: Env): Promise<string> {
  const token = randomToken();
  const tokenHash = await hashSessionToken(token);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + SESSION_TTL_SECONDS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token, expires_at, created_at) VALUES (?, ?, ?)").bind(
      tokenHash,
      expiresAt,
      now,
    ),
  ]);
  return token;
}

async function getSession(request: Request, env: Env): Promise<string | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await hashSessionToken(token);
  const row = await env.DB.prepare("SELECT expires_at FROM sessions WHERE token = ?")
    .bind(tokenHash)
    .first<{ expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= Math.floor(Date.now() / 1000)) {
    await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(tokenHash).run();
    return null;
  }
  return tokenHash;
}

async function requireRead(request: Request, env: Env): Promise<Response | null> {
  if (!env.ACCESS_PASSWORD) return null;
  const session = await getSession(request, env);
  if (!session) return fail(401, "请先输入访问口令登录", "UNAUTHORIZED");
  return null;
}

async function requireWrite(request: Request, env: Env): Promise<Response | null> {
  if (!env.ACCESS_PASSWORD) {
    return fail(403, "尚未设置访问口令，当前为只读模式，无法新增或修改复盘", "READ_ONLY");
  }
  const session = await getSession(request, env);
  if (!session) return fail(401, "请先登录", "UNAUTHORIZED");
  return null;
}

async function readJson(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_CHARS) {
    throw new HttpError(413, "请求体过大", "PAYLOAD_TOO_LARGE");
  }
  const text = await request.text();
  if (text.length > MAX_BODY_CHARS) {
    throw new HttpError(413, "请求体过大", "PAYLOAD_TOO_LARGE");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "请求体不是合法的 JSON", "BAD_JSON");
  }
}

function parseTags(value: unknown): string[] {
  let raw: unknown[] = [];
  if (Array.isArray(value)) raw = value;
  else if (typeof value === "string") raw = value.split(/[,，、;；\n]+/);
  else if (value !== null && value !== undefined) throw new HttpError(400, "标签格式不正确", "BAD_TAGS");

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().replace(/^#/, "");
    if (!tag || seen.has(tag)) continue;
    if (tag.length > 30) throw new HttpError(400, "单个标签不能超过 30 个字符", "BAD_TAGS");
    seen.add(tag);
    tags.push(tag);
    if (tags.length > 20) throw new HttpError(400, "标签最多 20 个", "BAD_TAGS");
  }
  return tags;
}

function parseStoredImages(value: string | null | undefined): ReviewImage[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const src = typeof (item as { src?: unknown }).src === "string" ? (item as { src: string }).src : "";
        const caption = typeof (item as { caption?: unknown }).caption === "string" ? (item as { caption: string }).caption : "";
        const notes = typeof (item as { notes?: unknown }).notes === "string" ? (item as { notes: string }).notes : "";
        return src ? { src, caption, ...(notes ? { notes } : {}) } : null;
      })
      .filter((item): item is ReviewImage => Boolean(item));
  } catch {
    return [];
  }
}

function normalizeImages(value: unknown): ReviewImage[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new HttpError(400, "材料图片格式不正确", "BAD_IMAGES");
  if (value.length > 30) throw new HttpError(400, "材料图片最多 30 张", "BAD_IMAGES");
  const images: ReviewImage[] = [];
  for (const item of value) {
    const raw = typeof item === "string" ? { src: item, caption: "" } : item;
    if (!raw || typeof raw !== "object") throw new HttpError(400, "材料图片格式不正确", "BAD_IMAGES");
    const src = typeof (raw as { src?: unknown }).src === "string" ? (raw as { src: string }).src.trim() : "";
    const caption = typeof (raw as { caption?: unknown }).caption === "string" ? (raw as { caption: string }).caption.trim() : "";
    if (!src) throw new HttpError(400, "材料图片缺少地址", "BAD_IMAGES");
    if (src.length > 500) throw new HttpError(400, "材料图片地址过长", "BAD_IMAGES");
    if (caption.length > 120) throw new HttpError(400, "图片说明不能超过 120 个字符", "BAD_IMAGES");
    if (notes.length > 6000) throw new HttpError(400, "图片网页批注不能超过 6000 个字符", "BAD_IMAGES");
    if (src.includes("..") || src.includes("\\") || src.includes('"') || src.includes("'")) {
      throw new HttpError(400, "材料图片地址不合法", "BAD_IMAGES");
    }
    if (!src.startsWith("/uploads/") && !/^https:\/\//i.test(src)) {
      throw new HttpError(400, "材料图片必须放在 /uploads/ 下，或使用 https 图片地址", "BAD_IMAGES");
    }
    images.push({ src, caption, ...(notes ? { notes } : {}) });
  }
  return images;
}

function normalizeOptionalNumber(
  value: unknown,
  label: string,
  options: { integer?: boolean; min?: number; max?: number } = {},
): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) throw new HttpError(400, `${label}必须是数字`, "BAD_NUMBER");
  if (options.integer && !Number.isInteger(number)) throw new HttpError(400, `${label}必须是整数`, "BAD_NUMBER");
  if (options.min !== undefined && number < options.min) throw new HttpError(400, `${label}不能小于 ${options.min}`, "BAD_NUMBER");
  if (options.max !== undefined && number > options.max) throw new HttpError(400, `${label}不能大于 ${options.max}`, "BAD_NUMBER");
  return number;
}

function validateDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new HttpError(400, "日期格式应为 YYYY-MM-DD", "BAD_DATE");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new HttpError(400, "日期不存在，请检查", "BAD_DATE");
  }
  return value;
}

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string") throw new HttpError(400, `${label}不能为空`, "REQUIRED");
  const text = value.trim();
  if (!text) throw new HttpError(400, `${label}不能为空`, "REQUIRED");
  if (text.length > maxLength) throw new HttpError(400, `${label}不能超过 ${maxLength} 个字符`, "TOO_LONG");
  return text;
}

function normalizeReview(input: unknown, fallbackImages: ReviewImage[] = []): ReviewInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "请求体格式不正确", "BAD_BODY");
  }
  const data = input as Record<string, unknown>;
  const title = requiredText(data.title, "标题", 200);
  const subject = requiredText(data.subject, "科目", 50);
  const paperType = requiredText(data.paper_type, "类型", 50);
  const date = validateDate(requiredText(data.date, "日期", 10));

  const score = normalizeOptionalNumber(data.score, "得分", { min: 0, max: 1000 });
  const fullScore = normalizeOptionalNumber(data.full_score, "满分", { min: 0.01, max: 1000 });
  if (score !== null && fullScore !== null && score > fullScore) {
    throw new HttpError(400, "得分不能高于满分", "SCORE_RANGE");
  }
  const durationMin = normalizeOptionalNumber(data.duration_min, "用时", {
    integer: true,
    min: 0,
    max: 600,
  });

  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  if (summary.length > 2000) throw new HttpError(400, "摘要不能超过 2000 个字符", "TOO_LONG");
  const contentMd = typeof data.content_md === "string" ? data.content_md : "";
  if (contentMd.length > MAX_CONTENT_CHARS) {
    throw new HttpError(400, `正文不能超过 ${MAX_CONTENT_CHARS} 个字符`, "TOO_LONG");
  }
  const tags = parseTags(data.tags);
  const images = data.images === undefined ? fallbackImages : normalizeImages(data.images);

  return {
    title,
    subject,
    paper_type: paperType,
    date,
    score,
    full_score: fullScore,
    duration_min: durationMin,
    summary,
    tags,
    images,
    content_md: contentMd,
  };
}

function serializeReview(row: ReviewRow) {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags);
    if (Array.isArray(parsed)) tags = parsed.filter((item): item is string => typeof item === "string");
  } catch {
    tags = [];
  }
  return { ...row, tags, images: parseStoredImages(row.images) };
}

async function getReview(env: Env, id: number): Promise<Response> {
  const row = await env.DB.prepare("SELECT * FROM reviews WHERE id = ?")
    .bind(id)
    .first<ReviewRow>();
  if (!row) return fail(404, "没有找到这份复盘", "NOT_FOUND");
  return json({ item: serializeReview(row) });
}

const LIKE_ESCAPE = "LIKE ? ESCAPE '\\'";

async function listReviews(request: Request, env: Env, url: URL): Promise<Response> {
  const where: string[] = [];
  const params: unknown[] = [];

  const subject = (url.searchParams.get("subject") ?? "").trim();
  if (subject) {
    where.push("subject = ?");
    params.push(subject);
  }
  const paperType = (url.searchParams.get("type") ?? "").trim();
  if (paperType) {
    where.push("paper_type = ?");
    params.push(paperType);
  }
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q) {
    if (q.length > 100) throw new HttpError(400, "搜索词不能超过 100 个字符", "TOO_LONG");
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    where.push(
      `(title ${LIKE_ESCAPE} OR summary ${LIKE_ESCAPE} OR tags ${LIKE_ESCAPE} OR content_md ${LIKE_ESCAPE})`,
    );
    params.push(like, like, like, like);
  }

  let sql =
    "SELECT id, title, subject, paper_type, date, score, full_score, duration_min, summary, tags, images, created_at, updated_at FROM reviews";
  if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
  sql += ` ORDER BY date DESC, id DESC LIMIT ${MAX_LIST_ITEMS}`;

  const statement = params.length
    ? env.DB.prepare(sql).bind(...params)
    : env.DB.prepare(sql);
  const { results } = await statement.all<ReviewRow>();

  const facets = await env.DB.batch<{ value: string; count: number }>([
    env.DB.prepare("SELECT subject AS value, COUNT(*) AS count FROM reviews GROUP BY subject ORDER BY count DESC, value ASC"),
    env.DB.prepare("SELECT paper_type AS value, COUNT(*) AS count FROM reviews GROUP BY paper_type ORDER BY count DESC, value ASC"),
  ]);

  return json({
    items: results.map(serializeReview),
    total: results.length,
    facets: {
      subjects: facets[0]?.results ?? [],
      types: facets[1]?.results ?? [],
    },
  });
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  if (!env.ACCESS_PASSWORD) {
    return fail(400, "尚未设置访问口令，当前为只读模式，无需登录", "READ_ONLY");
  }
  const ip = clientIp(request);
  if (recentFailures(ip).length >= MAX_FAILURES) {
    return fail(429, "尝试次数过多，请 10 分钟后再试", "RATE_LIMITED");
  }
  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    if (error instanceof HttpError) return fail(error.status, error.message, error.code);
    throw error;
  }
  const password =
    body && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).password === "string"
      ? ((body as Record<string, unknown>).password as string)
      : "";
  if (!password || password.length > 200) {
    return fail(400, "请输入访问口令", "BAD_PASSWORD");
  }
  if (!(await passwordMatches(password, env.ACCESS_PASSWORD))) {
    const times = recentFailures(ip);
    times.push(Date.now());
    loginFailures.set(ip, times);
    return fail(401, "口令不正确", "BAD_PASSWORD");
  }
  loginFailures.delete(ip);
  const token = await createSession(env);
  return json(
    { ok: true, authenticated: true },
    200,
    { "Set-Cookie": sessionCookie(request, token, SESSION_TTL_SECONDS) },
  );
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) {
    const tokenHash = await hashSessionToken(token);
    await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(tokenHash).run();
  }
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request, "", 0) });
}

async function handleCreate(request: Request, env: Env): Promise<Response> {
  const authError = await requireWrite(request, env);
  if (authError) return authError;
  let input: ReviewInput;
  try {
    input = normalizeReview(await readJson(request));
  } catch (error) {
    if (error instanceof HttpError) return fail(error.status, error.message, error.code);
    throw error;
  }
  const result = await env.DB.prepare(
    `INSERT INTO reviews (title, subject, paper_type, date, score, full_score, duration_min, summary, tags, images, content_md)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.title,
      input.subject,
      input.paper_type,
      input.date,
      input.score,
      input.full_score,
      input.duration_min,
      input.summary,
      JSON.stringify(input.tags),
      JSON.stringify(input.images),
      input.content_md,
    )
    .run();
  const id = Number(result.meta.last_row_id);
  const row = await env.DB.prepare("SELECT * FROM reviews WHERE id = ?").bind(id).first<ReviewRow>();
  if (!row) return fail(500, "保存后读取失败", "INTERNAL");
  return json({ item: serializeReview(row) }, 201);
}

async function handleUpdate(request: Request, env: Env, id: number): Promise<Response> {
  const authError = await requireWrite(request, env);
  if (authError) return authError;
  const existing = await env.DB.prepare("SELECT images FROM reviews WHERE id = ?").bind(id).first<{ images: string }>();
  if (!existing) return fail(404, "没有找到这份复盘", "NOT_FOUND");
  let input: ReviewInput;
  try {
    input = normalizeReview(await readJson(request), parseStoredImages(existing.images));
  } catch (error) {
    if (error instanceof HttpError) return fail(error.status, error.message, error.code);
    throw error;
  }
  const result = await env.DB.prepare(
    `UPDATE reviews
        SET title = ?, subject = ?, paper_type = ?, date = ?, score = ?, full_score = ?,
            duration_min = ?, summary = ?, tags = ?, images = ?, content_md = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ?`
  )
    .bind(
      input.title,
      input.subject,
      input.paper_type,
      input.date,
      input.score,
      input.full_score,
      input.duration_min,
      input.summary,
      JSON.stringify(input.tags),
      JSON.stringify(input.images),
      input.content_md,
      id,
    )
    .run();
  if (!result.meta.changes) return fail(404, "没有找到这份复盘", "NOT_FOUND");
  return getReview(env, id);
}

async function handleDelete(request: Request, env: Env, id: number): Promise<Response> {
  const authError = await requireWrite(request, env);
  if (authError) return authError;
  const result = await env.DB.prepare("DELETE FROM reviews WHERE id = ?").bind(id).run();
  if (!result.meta.changes) return fail(404, "没有找到这份复盘", "NOT_FOUND");
  return json({ ok: true });
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  }

  const { pathname } = url;
  const method = request.method;

  if (pathname === "/api/auth/status") {
    if (method !== "GET") return fail(405, "方法不允许", "METHOD_NOT_ALLOWED");
    const authRequired = Boolean(env.ACCESS_PASSWORD);
    const session = authRequired ? await getSession(request, env) : null;
    return json({
      authRequired,
      authenticated: Boolean(session),
      writesEnabled: authRequired,
    });
  }

  if (pathname === "/api/auth/login") {
    if (method !== "POST") return fail(405, "方法不允许", "METHOD_NOT_ALLOWED");
    return handleLogin(request, env);
  }

  if (pathname === "/api/auth/logout") {
    if (method !== "POST") return fail(405, "方法不允许", "METHOD_NOT_ALLOWED");
    return handleLogout(request, env);
  }

  if (pathname === "/api/reviews") {
    if (method !== "GET" && method !== "POST") return fail(405, "方法不允许", "METHOD_NOT_ALLOWED");
    const authError = await requireRead(request, env);
    if (authError) return authError;
    if (method === "GET") return listReviews(request, env, url);
    return handleCreate(request, env);
  }

  const match = /^\/api\/reviews\/(\d+)$/.exec(pathname);
  if (match) {
    const id = Number(match[1]);
    const authError = await requireRead(request, env);
    if (authError) return authError;
    if (method === "GET") return getReview(env, id);
    if (method === "PUT") return handleUpdate(request, env, id);
    if (method === "DELETE") return handleDelete(request, env, id);
    return fail(405, "方法不允许", "METHOD_NOT_ALLOWED");
  }

  return fail(404, "接口不存在", "NOT_FOUND");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (error) {
        if (error instanceof HttpError) return fail(error.status, error.message, error.code);
        console.error("Unhandled API error", error);
        return fail(500, "服务器开小差了，请稍后再试", "INTERNAL");
      }
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
