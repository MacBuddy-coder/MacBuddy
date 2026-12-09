/**
 * 上下文遥测（capsule 能力并入 workdaddy 的实现）。
 *
 * 数据来源与取舍（实测结论，不要再改方向）：
 *   - `projects/<项目>/<id>.jsonl` 是唯一能拿到「5 类构成 / 缓存命中率 / 生成速率」的数据源，
 *     sqlite（session_usage）只有 used / size / credit_json 三项。换成 sqlite 会砍掉仪表盘核心功能。
 *   - 因此保留 jsonl 解析，只把「路径硬编码」重写为「按 profile 注入 dataRoot」。
 *
 * 与 capsule 原实现的差异：
 *   1. 路径不再写死 ~/.workbuddy，改由调用方传 dataRoot / sessionDb（支持 4 个 profile）。
 *   2. db 查询按 profile.kind 分支：WorkBuddy 系查 sessions + session_usage；
 *      CodeBuddy 的 codebuddy.db 里没有这两张表（conversations 表也不含任何用量字段），
 *      因此 CodeBuddy 只用 jsonl，db 部分优雅返回 null。
 *   3. 任何环节缺失（无 projects 目录、无 jsonl、无 db、无 node:sqlite）都降级为 hasData:false，
 *      绝不抛错 —— 空环境（刚装的客户端）必须能正常跑。
 *   4. CommonJS（原实现为 .mjs），以便与 workdaddy 的其余模块一致。
 *
 * 许可：解析算法源自 wb-capsule（MIT，Copyright wb-capsule contributors）。
 */

const fs = require('node:fs');
const path = require('node:path');

// node:sqlite 是实验特性，缺失时全部 db 能力降级而不是崩溃。
let DatabaseSync = null;
try {
  // eslint-disable-next-line global-require
  DatabaseSync = require('node:sqlite').DatabaseSync || null;
} catch (_) {
  DatabaseSync = null;
}

/** 5 类构成的固定展示顺序与配色（与 capsule UI 的圆点清单一致）。 */
const CATEGORY_DEFS = [
  { key: 'systemPrompt', label: '系统', color: '#d4940a' },
  { key: 'conversation', label: '对话', color: '#388bfd' },
  { key: 'tools', label: '工具', color: '#00b386' },
  { key: 'mcp', label: 'MCP', color: '#e86a24' },
  { key: 'skills', label: '技能', color: '#a855f7' },
];

const DEFAULT_MAX_TOKENS = 300000;
const INDEX_SCAN_TTL_MS = 15000;
const PARSED_CACHE_LIMIT = 40;
/** 单个 jsonl 超过该体积就不整文件读入（会话文件理论上不会这么大，防御异常文件）。 */
const MAX_JSONL_BYTES = 64 * 1024 * 1024;

/**
 * 每个 dataRoot 一份文件索引与解析缓存。
 * 多 profile 同时运行时（例如同时开 WorkBuddy 与 CodeBuddy）不能共用一份索引，
 * 否则会互相覆盖 sessionId → 路径映射。
 */
const stateByRoot = new Map();

function stateFor(dataRoot) {
  const key = path.resolve(dataRoot);
  let state = stateByRoot.get(key);
  if (!state) {
    state = {
      fileIndex: new Map(), // sessionId -> 绝对路径
      lastIndexScan: 0,
      parsedCache: new Map(), // filePath -> { key, data }
    };
    stateByRoot.set(key, state);
  }
  return state;
}

/** 测试用：清空全部索引与缓存。 */
function resetTelemetryState() {
  stateByRoot.clear();
}

function refreshFileIndex(state, projectsDir, force) {
  const now = Date.now();
  if (!force && now - state.lastIndexScan < INDEX_SCAN_TTL_MS && state.fileIndex.size > 0) return;
  state.lastIndexScan = now;
  try {
    if (!fs.existsSync(projectsDir)) return;
    const dirs = fs.readdirSync(projectsDir, { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const fullDir = path.join(projectsDir, d.name);
      let entries;
      try {
        entries = fs.readdirSync(fullDir);
      } catch (_) {
        continue;
      }
      for (const name of entries) {
        if (!name.endsWith('.jsonl')) continue;
        state.fileIndex.set(name.slice(0, -6), path.join(fullDir, name));
      }
    }
  } catch (_) {
    /* 目录瞬时不可读：保留上一轮索引，等下次扫描 */
  }
}

function findSessionFile(state, projectsDir, sessionId) {
  if (!sessionId) return null;
  const cached = state.fileIndex.get(sessionId);
  if (cached && fs.existsSync(cached)) return cached;
  refreshFileIndex(state, projectsDir, true);
  const fresh = state.fileIndex.get(sessionId);
  return fresh && fs.existsSync(fresh) ? fresh : null;
}

/**
 * 读取 db 里的会话元信息。
 * WorkBuddy 系：sessions + session_usage。
 * CodeBuddy：两张表都不存在（实测 codebuddy.db 只有 conversations，且不含任何用量字段），返回 null。
 */
function queryDbSession(sessionDb, kind, sessionId) {
  if (!DatabaseSync || !sessionId || !sessionDb || !fs.existsSync(sessionDb)) return null;
  if (kind === 'codebuddy') return null;
  let db;
  try {
    db = new DatabaseSync(sessionDb, { readOnly: true });
    const sRow = db
      .prepare('SELECT id, title, custom_title, model, thought_level, context_window, updated_at FROM sessions WHERE id = ?')
      .get(sessionId);
    const uRow = db
      .prepare('SELECT used, size, updated_at, credit_json FROM session_usage WHERE session_id = ?')
      .get(sessionId);
    let creditsTotal = null;
    if (uRow && uRow.credit_json) {
      try {
        const obj = JSON.parse(uRow.credit_json);
        if (obj && typeof obj === 'object') {
          let sum = 0;
          let count = 0;
          for (const v of Object.values(obj)) {
            if (typeof v === 'number' && Number.isFinite(v)) {
              sum += v;
              count++;
            }
          }
          if (count > 0) creditsTotal = Math.round(sum * 100) / 100;
        }
      } catch (_) {
        /* credit_json 损坏：当作没有积分，不影响其余字段 */
      }
    }
    return {
      title: (sRow && (sRow.custom_title || sRow.title)) || '',
      model: (sRow && sRow.model) || null,
      thoughtLevel: (sRow && sRow.thought_level) || null,
      contextWindow: (sRow && sRow.context_window) || (uRow && uRow.size) || null,
      used: (uRow && uRow.used) || null,
      updatedAt: Math.max((sRow && sRow.updated_at) || 0, (uRow && uRow.updated_at) || 0) || null,
      creditsTotal,
    };
  } catch (_) {
    return null;
  } finally {
    try {
      if (db) db.close();
    } catch (_) {}
  }
}

/**
 * 解析会话 jsonl，产出 token 构成 / 缓存 / 速率。
 * 算法与 capsule 原实现保持一致（已实测在 WorkBuddy 与 CodeBuddy 两种 jsonl 上均可用）。
 */
function parseJsonlSession(state, filePath) {
  if (!filePath) return null;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_JSONL_BYTES) return null;

  const key = `${stat.ino}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  const cached = state.parsedCache.get(filePath);
  if (cached && cached.key === key) return cached.data;

  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (_) {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  let contextTokens = 0;
  let usageByCategory = null;
  let lastUsage = null;
  let lastActivityAt = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let cacheMissCount = 0;
  let requestCount = 0;
  let lastModel = null;

  let prevStepTs = 0;
  let lastTps = null;
  let lastDurationSec = null;
  const tpsSamples = [];
  let lastUserSendTs = 0;

  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_) {
      continue;
    }
    const ts = typeof obj.timestamp === 'number' ? obj.timestamp : 0;
    if (ts > lastActivityAt) lastActivityAt = ts;

    const baggage = obj && obj._meta && obj._meta.baggage;
    if (typeof baggage === 'string') {
      const m = /workbuddy\.client_send_time=(\d+)/.exec(baggage);
      if (m) {
        const sendTs = Number(m[1]);
        if (sendTs > lastUserSendTs) lastUserSendTs = sendTs;
      }
    }

    if (obj.type === 'message' && obj.role === 'user' && ts > 0) {
      prevStepTs = ts;
    } else if (obj.type === 'function_call_result' && ts > 0) {
      prevStepTs = ts;
    }

    if (obj.providerData && typeof obj.providerData === 'object') {
      const m = obj.providerData.model || obj.providerData.modelId || obj.providerData.modelName;
      if (typeof m === 'string' && m) lastModel = m;
    }

    if (obj.type === 'context-usage') {
      if (typeof obj.contextTokens === 'number' && obj.contextTokens > 0) {
        contextTokens = obj.contextTokens;
      }
      if (obj.usageByCategory && typeof obj.usageByCategory === 'object') {
        usageByCategory = obj.usageByCategory;
      }
    }

    const msg = obj.message;
    if (msg && typeof msg === 'object') {
      if (typeof msg.model === 'string' && msg.model) lastModel = msg.model;
      const u = msg.usage;
      if (u && typeof u === 'object') {
        const inp = Number(u.input_tokens || 0);
        const out = Number(u.output_tokens || 0);
        const cacheRead = Number(u.cache_read_input_tokens || 0);
        if (inp > 0 || out > 0) {
          requestCount++;
          totalInput += inp;
          totalCacheRead += cacheRead;
          totalOutput += out;
          // 大请求几乎没命中缓存：计入「未命中次数」，UI 用它提示冷热。
          if (inp >= 2000 && cacheRead / inp < 0.1) cacheMissCount++;
          lastUsage = { input: inp, output: out, cacheRead, ts };
          if (inp > 0 && contextTokens === 0) contextTokens = inp;

          const startTs = prevStepTs > 0 && ts > prevStepTs
            ? prevStepTs
            : (lastUserSendTs > 0 && ts > lastUserSendTs ? lastUserSendTs : 0);
          if (startTs > 0 && out >= 15) {
            const durSec = (ts - startTs) / 1000;
            // 过滤异常样本：太快/太慢都说明时间戳对不上这一段生成。
            if (durSec >= 0.25 && durSec <= 240) {
              const tps = out / durSec;
              if (tps >= 1 && tps <= 400) {
                lastTps = Math.round(tps * 10) / 10;
                lastDurationSec = Math.round(durSec * 10) / 10;
                tpsSamples.push(tps);
              }
            }
          }
          if (ts > 0) prevStepTs = ts;
        }
      }
    }
  }

  // context-usage 缺失或过期时，用最近一次请求的 input 兜底（它就是当前上下文规模）。
  if (lastUsage && lastUsage.input > 0 && (!usageByCategory || lastUsage.ts > lastActivityAt - 10000)) {
    contextTokens = Math.max(contextTokens, lastUsage.input);
  }

  const avgTps = tpsSamples.length
    ? Math.round((tpsSamples.reduce((a, b) => a + b, 0) / tpsSamples.length) * 10) / 10
    : null;

  const data = {
    contextTokens,
    usageByCategory,
    lastUsage,
    totalInput,
    totalCacheRead,
    totalOutput,
    cacheMissCount,
    requestCount,
    lastActivityAt,
    lastTps,
    avgTps,
    lastDurationSec,
    lastModel,
  };

  if (state.parsedCache.size > PARSED_CACHE_LIMIT) {
    const oldest = state.parsedCache.keys().next().value;
    state.parsedCache.delete(oldest);
  }
  state.parsedCache.set(filePath, { key, data });
  return data;
}

function buildCategories(usageByCategory, maxTokens, usedTokens) {
  if (!usageByCategory || typeof usageByCategory !== 'object') return null;
  const items = CATEGORY_DEFS
    .map((def) => ({ ...def, tokens: Number(usageByCategory[def.key] || 0) }))
    .filter((item) => item.tokens > 0);
  if (!items.length) return null;
  const denom = Math.max(maxTokens, usedTokens, 1);
  return items.map((item) => ({
    ...item,
    pctOfWindow: Math.round((item.tokens / denom) * 1000) / 10,
  }));
}

/**
 * 读取指定会话的上下文遥测。
 *
 * @param {string|null} sessionId 当前会话 id（由页面侧 React fiber 探测得到）
 * @param {object} [options]
 * @param {string} [options.dataRoot] profile 的数据根（含 projects/ 与 db）
 * @param {string} [options.sessionDb] 会话 db 绝对路径
 * @param {string} [options.kind] 'workbuddy' | 'codebuddy'
 * @param {number} [options.fallbackMaxTokens] 页面侧拿到的上下文窗口，db 无值时用
 * @returns {object} 遥测快照；任何数据源缺失都返回 hasData:false 的完整结构，不抛错
 */
function readSessionTelemetry(sessionId, options) {
  const opts = options || {};
  const dataRoot = opts.dataRoot ? String(opts.dataRoot) : '';
  const fallbackMaxTokens = Number(opts.fallbackMaxTokens) > 0
    ? Number(opts.fallbackMaxTokens)
    : DEFAULT_MAX_TOKENS;

  const base = {
    sessionId: sessionId || null,
    hasData: false,
    title: '',
    model: null,
    thoughtLevel: null,
    usedTokens: 0,
    maxTokens: fallbackMaxTokens,
    remainingTokens: fallbackMaxTokens,
    usedPct: 0,
    categories: null,
    lastCachePct: null,
    lastCacheRead: 0,
    cacheMissCount: 0,
    totalCachePct: null,
    totalCacheRead: 0,
    totalInput: 0,
    totalOutput: 0,
    requestCount: 0,
    lastActivityAt: 0,
    lastTps: null,
    avgTps: null,
    lastDurationSec: null,
    creditsTotal: null,
    now: Date.now(),
  };

  if (!sessionId || !dataRoot) return base;

  const state = stateFor(dataRoot);
  const projectsDir = path.join(dataRoot, 'projects');
  const dbInfo = queryDbSession(opts.sessionDb, opts.kind, sessionId);
  const jl = parseJsonlSession(state, findSessionFile(state, projectsDir, sessionId));

  const maxTokens = (dbInfo && dbInfo.contextWindow) || fallbackMaxTokens;
  const usedTokens = (jl && jl.contextTokens) || (dbInfo && dbInfo.used) || 0;

  return {
    ...base,
    hasData: Boolean(usedTokens > 0 || (jl && jl.requestCount > 0)),
    title: (dbInfo && dbInfo.title) || '',
    model: (dbInfo && dbInfo.model) || (jl && jl.lastModel) || null,
    thoughtLevel: (dbInfo && dbInfo.thoughtLevel) || null,
    usedTokens,
    maxTokens,
    remainingTokens: Math.max(0, maxTokens - usedTokens),
    usedPct: maxTokens > 0 && usedTokens > 0
      ? Math.min(100, Math.round((usedTokens / maxTokens) * 1000) / 10)
      : 0,
    categories: buildCategories(jl && jl.usageByCategory, maxTokens, usedTokens),
    lastCachePct: jl && jl.lastUsage && jl.lastUsage.input > 0
      ? Math.min(100, Math.round((jl.lastUsage.cacheRead / jl.lastUsage.input) * 1000) / 10)
      : null,
    lastCacheRead: (jl && jl.lastUsage && jl.lastUsage.cacheRead) || 0,
    cacheMissCount: (jl && jl.cacheMissCount) || 0,
    totalCachePct: jl && jl.totalInput > 0
      ? Math.min(100, Math.round((jl.totalCacheRead / jl.totalInput) * 1000) / 10)
      : null,
    totalCacheRead: (jl && jl.totalCacheRead) || 0,
    totalInput: (jl && jl.totalInput) || 0,
    totalOutput: (jl && jl.totalOutput) || 0,
    requestCount: (jl && jl.requestCount) || 0,
    lastActivityAt: (jl && jl.lastActivityAt) || (dbInfo && dbInfo.updatedAt) || 0,
    lastTps: jl ? jl.lastTps : null,
    avgTps: jl ? jl.avgTps : null,
    lastDurationSec: jl ? jl.lastDurationSec : null,
    creditsTotal: dbInfo ? dbInfo.creditsTotal : null,
    now: Date.now(),
  };
}

module.exports = {
  CATEGORY_DEFS,
  DEFAULT_MAX_TOKENS,
  parseJsonlSession,
  readSessionTelemetry,
  resetTelemetryState,
};
