'use strict';

// 自动更新纯函数模块：版本比较、Release 资产选择、SHA256SUMS 解析、
// 哈希校验与下载地址白名单。不依赖 daemon 状态，便于单元测试。
// 包名以 profiles.js 为唯一来源：新增或改名时只需要改一处，避免 daemon /
// 更新服务 / 构建脚本各自维护一份映射而漂移。

const fs = require('fs');
const crypto = require('crypto');
const { PACKAGE_NAMES, packageNameFor } = require('./profiles.js');

// 历史 Release 仍在使用带连字符的资产名；新客户端必须能同时识别旧名，
// 否则升级到 5.2.0.5 之后的版本时会报“没有适用安装包”。
const LEGACY_ASSET_PREFIXES = {
  workdaddyai: ['WorkDaddy-AI', 'WorkDaddyAI'],
  codedaddycn: ['CodeDaddy-CN', 'CodeDaddyCN'],
};

const ALLOWED_ASSET_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'gitee.com',
]);

function versionParts(version) {
  return String(version == null ? '' : version)
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((part) => {
      const value = parseInt(part, 10);
      return Number.isFinite(value) ? value : 0;
    });
}

// x.y.z / x.y.z.w 比较；忽略前导 v 与预发布后缀，返回 -1 / 0 / 1。
function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  const length = Math.max(3, left.length, right.length);
  for (let i = 0; i < length; i++) {
    const x = left[i] || 0;
    const y = right[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function releaseVersion(release) {
  const raw = String((release && (release.tag_name || release.name)) || '').trim();
  const match = raw.match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : raw.replace(/^v/i, '');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// macOS 发布资产可能带架构后缀（<包名>-<版本>-arm64.dmg）。构建脚本给 app 写入
// LSArchitecturePriority=arm64，但历史 Release 与未来多架构发布都可能并存，
// 选错架构会让 Apple Silicon 装上 Rosetta 版本甚至完全无法启动。
function normalizeArch(arch) {
  const value = String(arch == null ? '' : arch).trim().toLowerCase();
  if (value === 'arm64' || value === 'aarch64') return 'arm64';
  if (value === 'x64' || value === 'x86_64' || value === 'amd64') return 'x64';
  return '';
}

/**
 * 判定本次更新要选哪一类资产。
 * 显式 dmg / portable 始终优先（保持既有调用方与测试契约）。
 * 只有调用方**显式声明 platform** 时才按平台自动判定 —— 不传 platform 时一律保持
 * 历史默认（Setup），否则 mac 上的 daemon 调用 `selectReleaseAsset(rel, { profileId })`
 * 会突然开始找 dmg，把 Windows 链路与既有测试一起打碎。
 */
function resolveAssetKind(options) {
  const opts = options || {};
  const declared = typeof opts.platform === 'string' && opts.platform.trim() ? opts.platform.trim() : '';
  const platform = declared || process.platform;
  if (opts.dmg === true) return { kind: 'dmg', ext: 'dmg', suffix: '', platform };
  if (opts.portable === true) return { kind: 'portable', ext: 'zip', suffix: 'Portable', platform };
  if (opts.dmg === false || opts.portable === false) return { kind: 'setup', ext: 'exe', suffix: 'Setup', platform };
  if (declared && platform === 'darwin') return { kind: 'dmg', ext: 'dmg', suffix: '', platform };
  return { kind: 'setup', ext: 'exe', suffix: 'Setup', platform };
}

/**
 * macOS dmg 名称匹配模式，按优先级排列：
 *   1) 与宿主架构一致的显式后缀（arm64 / x64）
 *   2) universal
 *   3) 无架构后缀（当前 build-mac-dmg.sh 的产物命名）
 * 其它架构的后缀一律不匹配 —— 宁可不更新，也不能装错架构。
 */
function macDmgPatterns(prefixes, version, hostArch) {
  const head = '^(?:' + prefixes.map(escapeRegExp).join('|') + ')-' + escapeRegExp(version);
  const arch = normalizeArch(hostArch);
  const tails = [];
  if (arch) tails.push('-' + arch);
  tails.push('-universal', '');
  return tails.map((tail) => new RegExp(head + tail + '\\.dmg$', 'i'));
}

// 按 profile 选择 Release 资产：
//   安装版 *-Setup-<version>.exe；便携版 *-Portable-<version>.zip；
//   macOS *-<version>.dmg（可带 -arm64 / -x64 / -universal 架构后缀）。
function selectReleaseAsset(release, options) {
  const opts = options || {};
  const packageName = packageNameFor(opts.profileId);
  if (!packageName) return null;
  const version = releaseVersion(release);
  if (!version || !Array.isArray(release && release.assets)) return null;
  const kind = resolveAssetKind(opts);
  const prefixes = [packageName].concat(LEGACY_ASSET_PREFIXES[packageName] || []);
  const usable = release.assets.filter((asset) =>
    asset && typeof asset.name === 'string' &&
    typeof asset.browser_download_url === 'string'
  );
  if (kind.kind === 'dmg') {
    // 逐级降级匹配：架构精确 > universal > 无后缀，任一级别内按 Release 顺序取第一个。
    // 显式传 arch（哪怕是空串表示「未知」）时不回退到 process.arch，避免在跨平台
    // 校验场景里用宿主架构去猜目标架构。
    const hostArch = Object.hasOwn(opts, 'arch') ? opts.arch : process.arch;
    for (const pattern of macDmgPatterns(prefixes, version, hostArch)) {
      const hit = usable.find((asset) => pattern.test(asset.name));
      if (hit) return hit;
    }
    return null;
  }
  const pattern = new RegExp(
    '^(?:' + prefixes.map(escapeRegExp).join('|') + ')-' +
    kind.suffix + '-' + escapeRegExp(version) + '\\.' + kind.ext + '$',
    'i'
  );
  return usable.find((asset) => pattern.test(asset.name)) || null;
}

// 解析 SHA256SUMS.txt（`<hash>  <filename>`，兼容 sha256sum 的 `*` 前缀与 CRLF）。
function parseChecksums(text) {
  const map = {};
  for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
    const match = line.match(/^\s*([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/);
    if (!match) continue;
    const name = match[2].trim();
    if (!name || name === '__proto__') continue;
    map[name] = match[1].toLowerCase();
  }
  return map;
}

function normalizeExpectedHex(expectedHex) {
  const text = String(expectedHex == null ? '' : expectedHex).trim().replace(/^sha256:/i, '');
  return /^[a-fA-F0-9]{64}$/.test(text) ? text.toLowerCase() : null;
}

// 校验 Buffer / Uint8Array / 文件路径的 SHA-256 是否与 expectedHex 一致。
// 文件路径走分块读取：安装包上限 500MB，整文件 readFileSync 会让常驻 daemon
// 在更新瞬间吃掉几百 MB 堆内存。
function verifySha256(bufferOrPath, expectedHex) {
  const expected = normalizeExpectedHex(expectedHex);
  if (!expected) return false;
  if (typeof bufferOrPath === 'string' && fs.existsSync(bufferOrPath)) {
    let fd;
    try {
      const hash = crypto.createHash('sha256');
      fd = fs.openSync(bufferOrPath, 'r');
      const buf = Buffer.allocUnsafe(1024 * 1024);
      let read = 0;
      while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        hash.update(buf.subarray(0, read));
      }
      return hash.digest('hex') === expected;
    } catch (_) {
      return false;
    } finally {
      if (typeof fd === 'number') { try { fs.closeSync(fd); } catch (_) {} }
    }
  }
  let content;
  try {
    if (Buffer.isBuffer(bufferOrPath)) {
      content = bufferOrPath;
    } else if (bufferOrPath instanceof Uint8Array) {
      content = Buffer.from(bufferOrPath.buffer, bufferOrPath.byteOffset, bufferOrPath.byteLength);
    } else if (typeof bufferOrPath === 'string') {
      content = Buffer.from(bufferOrPath);
    } else {
      return false;
    }
  } catch (_) {
    return false;
  }
  const digest = crypto.createHash('sha256').update(content).digest('hex');
  return digest === expected;
}

// 仅允许 GitHub / Gitee 官方下载链路的 https 地址。
function validateAssetUrl(url) {
  try {
    const parsed = new URL(String(url == null ? '' : url));
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const hostname = parsed.hostname.toLowerCase();
    // Release 资产会重定向到 GitHub/Gitee 控制的 CDN；只接受官方子域，
    // 避免放行任意第三方域名。
    return ALLOWED_ASSET_HOSTS.has(hostname) ||
      hostname.endsWith('.githubusercontent.com') ||
      hostname.endsWith('.gitee.com');
  } catch (_) {
    return false;
  }
}

// Windows 更新尝试的统一契约。daemon、面板与独立更新脚本都以此为准：
// 前端不再使用 180 秒、后台不再使用 240 秒，安装器也不再独立写死 600 秒。
const UPDATE_STAGES = Object.freeze({
  PRECHECK: 'precheck',
  STOP: 'stop',
  BACKUP: 'backup',
  INSTALL: 'install',
  EXTRACT: 'extract',
  COPY: 'copy',
  RESTART: 'restart',
  VERIFY: 'verify',
  ROLLBACK: 'rollback',
  DONE: 'done',
});

const UPDATE_STAGE_TIMEOUT_MS = Object.freeze({
  [UPDATE_STAGES.PRECHECK]: 30000,
  [UPDATE_STAGES.STOP]: 60000,
  [UPDATE_STAGES.BACKUP]: 300000,
  [UPDATE_STAGES.INSTALL]: 600000,
  [UPDATE_STAGES.EXTRACT]: 180000,
  [UPDATE_STAGES.COPY]: 300000,
  [UPDATE_STAGES.RESTART]: 60000,
  [UPDATE_STAGES.VERIFY]: 60000,
  [UPDATE_STAGES.ROLLBACK]: 180000,
  [UPDATE_STAGES.DONE]: 0,
});

// 总截止时间必须覆盖各阶段预算之和；阶段截止时间取“阶段预算”和“总截止时间”的较早者。
const UPDATE_ATTEMPT_TIMEOUT_MS = 30 * 60 * 1000;

// null 表示进度未知。安装/复制等耗时操作没有可信总量，不能伪造百分比。
const UPDATE_STAGE_PROGRESS = Object.freeze({
  [UPDATE_STAGES.PRECHECK]: null,
  [UPDATE_STAGES.STOP]: null,
  [UPDATE_STAGES.BACKUP]: null,
  [UPDATE_STAGES.INSTALL]: null,
  [UPDATE_STAGES.EXTRACT]: null,
  [UPDATE_STAGES.COPY]: null,
  [UPDATE_STAGES.RESTART]: null,
  [UPDATE_STAGES.VERIFY]: null,
  [UPDATE_STAGES.ROLLBACK]: null,
  [UPDATE_STAGES.DONE]: 100,
});

const UPDATE_FAILURE_POLICY = Object.freeze({
  'no-receipt': Object.freeze({ retryable: false, manualRequired: true }),
  timeout: Object.freeze({ retryable: true, manualRequired: false }),
  'directory-busy': Object.freeze({ retryable: true, manualRequired: false }),
  'spawn-error': Object.freeze({ retryable: true, manualRequired: false }),
  'install-failed': Object.freeze({ retryable: true, manualRequired: false }),
  'rollback-failed': Object.freeze({ retryable: false, manualRequired: true }),
  'permission-denied': Object.freeze({ retryable: false, manualRequired: true }),
  'integrity-error': Object.freeze({ retryable: false, manualRequired: true }),
  unknown: Object.freeze({ retryable: false, manualRequired: true }),
});

const UPDATE_ATTEMPT_RECEIPT_PREFIX = 'ATTEMPT ';

function updateTimestampMs(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const time = value.getTime();
    if (Number.isFinite(time)) return time;
  }
  if (typeof value === 'string' && value.trim()) {
    const time = Date.parse(value);
    if (Number.isFinite(time)) return time;
  }
  return fallback;
}

function updateIsoTimestamp(value) {
  return new Date(value).toISOString();
}

function createUpdateAttempt(options) {
  const opts = options || {};
  const now = updateTimestampMs(opts.now, Date.now());
  const timeoutMs = Math.max(0, updateTimestampMs(opts.timeoutMs, UPDATE_ATTEMPT_TIMEOUT_MS));
  const deadlineMs = updateTimestampMs(opts.deadlineAt, now + timeoutMs);
  return {
    attemptId: String(opts.attemptId || ''),
    status: 'installing',
    stage: UPDATE_STAGES.PRECHECK,
    stageStartedAt: updateIsoTimestamp(now),
    stageDeadlineAt: updateIsoTimestamp(Math.min(deadlineMs, now + UPDATE_STAGE_TIMEOUT_MS.precheck)),
    deadlineAt: updateIsoTimestamp(deadlineMs),
    pid: Number(opts.pid) || null,
    error: null,
    errorCode: null,
    retryable: true,
    manualRequired: false,
    progressKnown: false,
    progress: null,
  };
}

function transitionUpdateAttempt(attempt, stage, options) {
  const current = attempt || {};
  if (!Object.prototype.hasOwnProperty.call(UPDATE_STAGE_TIMEOUT_MS, stage)) {
    throw new Error('未知更新阶段: ' + stage);
  }
  const opts = options || {};
  const now = updateTimestampMs(opts.now, Date.now());
  const deadlineMs = updateTimestampMs(current.deadlineAt, now + UPDATE_ATTEMPT_TIMEOUT_MS);
  const configuredTimeout = updateTimestampMs(opts.timeoutMs, UPDATE_STAGE_TIMEOUT_MS[stage]);
  const timeoutMs = Math.max(0, configuredTimeout);
  // 回滚发生在正常截止时间之后也要执行；其它阶段仍受总截止时间约束。
  const stageDeadlineMs = stage === UPDATE_STAGES.ROLLBACK
    ? now + timeoutMs
    : Math.min(deadlineMs, now + timeoutMs);
  const progress = UPDATE_STAGE_PROGRESS[stage];
  return {
    ...current,
    status: stage === UPDATE_STAGES.DONE ? 'done' : 'installing',
    stage,
    stageStartedAt: updateIsoTimestamp(updateTimestampMs(opts.stageStartedAt, now)),
    stageDeadlineAt: updateIsoTimestamp(stageDeadlineMs),
    deadlineAt: updateIsoTimestamp(deadlineMs),
    error: null,
    errorCode: null,
    retryable: stage !== UPDATE_STAGES.DONE,
    manualRequired: false,
    progressKnown: typeof progress === 'number',
    progress,
  };
}

function classifyUpdateFailure(errorCode, options) {
  const opts = options || {};
  const code = String(errorCode || 'unknown');
  if (opts.rollbackSucceeded === false) return { ...UPDATE_FAILURE_POLICY['rollback-failed'] };
  return { ...(UPDATE_FAILURE_POLICY[code] || UPDATE_FAILURE_POLICY.unknown) };
}

function failUpdateAttempt(attempt, error, options) {
  const current = attempt || createUpdateAttempt();
  const opts = options || {};
  const now = updateTimestampMs(opts.now, Date.now());
  const errorCode = opts.rollbackSucceeded === false ? 'rollback-failed' : String(opts.errorCode || 'unknown');
  const policy = classifyUpdateFailure(errorCode, opts);
  return {
    ...current,
    status: 'error',
    stage: opts.stage || current.stage || UPDATE_STAGES.PRECHECK,
    stageStartedAt: current.stageStartedAt || updateIsoTimestamp(now),
    stageDeadlineAt: current.stageDeadlineAt || current.deadlineAt || updateIsoTimestamp(now),
    deadlineAt: current.deadlineAt || updateIsoTimestamp(now),
    finishedAt: updateIsoTimestamp(now),
    error: String((error && error.message) || error || '未知更新错误'),
    errorCode,
    retryable: policy.retryable,
    manualRequired: policy.manualRequired,
    progressKnown: false,
    progress: null,
  };
}

function getUpdateAttemptTiming(attempt, now) {
  const current = attempt || {};
  const nowMs = updateTimestampMs(now, Date.now());
  const startedMs = updateTimestampMs(current.stageStartedAt, nowMs);
  const deadlineMs = updateTimestampMs(current.deadlineAt, null);
  const stageDeadlineMs = updateTimestampMs(current.stageDeadlineAt, deadlineMs);
  return {
    waitedMs: Math.max(0, nowMs - startedMs),
    remainingMs: deadlineMs == null ? null : Math.max(0, deadlineMs - nowMs),
    expired: deadlineMs != null && nowMs >= deadlineMs,
    stageRemainingMs: stageDeadlineMs == null ? null : Math.max(0, stageDeadlineMs - nowMs),
    stageExpired: stageDeadlineMs != null && nowMs >= stageDeadlineMs,
  };
}

function getUpdateAttemptProgress(attempt) {
  const stage = attempt && attempt.stage;
  const percent = Object.prototype.hasOwnProperty.call(UPDATE_STAGE_PROGRESS, stage)
    ? UPDATE_STAGE_PROGRESS[stage]
    : null;
  return {
    percent,
    known: typeof percent === 'number',
    indeterminate: typeof percent !== 'number',
  };
}

function isUpdateAttemptActive(attempt, now) {
  if (!attempt || attempt.status !== 'installing') return false;
  const timing = getUpdateAttemptTiming(attempt, now);
  return attempt.stage === UPDATE_STAGES.ROLLBACK ? !timing.stageExpired : !timing.expired;
}

function parseUpdateAttemptReceipts(text, attemptId) {
  const expected = String(attemptId || '');
  let latest = null;
  for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
    const index = line.indexOf(UPDATE_ATTEMPT_RECEIPT_PREFIX);
    if (index < 0) continue;
    try {
      const receipt = JSON.parse(line.slice(index + UPDATE_ATTEMPT_RECEIPT_PREFIX.length).trim());
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) continue;
      if (expected && receipt.attemptId !== expected) continue;
      latest = receipt;
    } catch (_) {}
  }
  return latest;
}

module.exports = {
  PACKAGE_NAMES,
  UPDATE_STAGES,
  UPDATE_STAGE_TIMEOUT_MS,
  UPDATE_ATTEMPT_TIMEOUT_MS,
  UPDATE_STAGE_PROGRESS,
  UPDATE_FAILURE_POLICY,
  UPDATE_ATTEMPT_RECEIPT_PREFIX,
  compareVersions,
  releaseVersion,
  resolveAssetKind,
  normalizeArch,
  macDmgPatterns,
  selectReleaseAsset,
  parseChecksums,
  verifySha256,
  validateAssetUrl,
  createUpdateAttempt,
  transitionUpdateAttempt,
  classifyUpdateFailure,
  failUpdateAttempt,
  getUpdateAttemptTiming,
  getUpdateAttemptProgress,
  isUpdateAttemptActive,
  parseUpdateAttemptReceipts,
};
