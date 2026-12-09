'use strict';

// macOS 客户端发现模块（对标 win-launcher.js 的多源发现能力）。
//
// 背景：daemon 过去把 macOS 客户端路径写死成 profiles.js 里的 `/Applications/<X>.app`，
// 一旦客户端被装到 ~/Applications、外接卷 /Volumes 或企业版自定义目录，整条链路
// （进程探测 / 退出 / 重启 / 注入目标校验）都会静默失效。Windows 侧靠 win-launcher.js
// 的「进程 → 注册表 → 常见路径 → 盘根扫描」多级探测解决，macOS 侧此前缺失。
//
// 设计约束：
//   1. 只做「有界扫描」：每个根目录只扫自身与一级子目录，与 Windows 端
//      scanDriveRootsForClient 的代价模型一致（几十次 readdir），绝不全盘遍历。
//   2. 候选必须通过 .app 结构校验（Contents/Info.plist + 可执行主程序），避免把
//      普通目录或损坏的包当成客户端。
//   3. 按 profile 精确过滤：WorkBuddy / WorkBuddy AI / CodeBuddy CN / CodeBuddy
//      互为单实例，装错目标会让 daemon 注入到另一个产品的页面里。
//   4. 发现是只读的：daemon 只用结果解析路径，绝不自动写 workbuddy-target.json；
//      持久化仍由 workbuddy-target.js --configure 显式完成。

const fs = require('fs');
const os = require('os');
const path = require('path');

// profiles.js 里登记的官方 .app 名（不含 .app 后缀）。企业版可能改名，
// 因此它只用于「优先级排序」，不作为唯一合法名。
const OFFICIAL_APP_NAMES = Object.freeze({
  'workbuddy-cn': 'WorkBuddy',
  'workbuddy-ai': 'WorkBuddy AI',
  'codebuddy-cn': 'CodeBuddy CN',
  'codebuddy-intl': 'CodeBuddy',
});

const DEFAULT_MAX_DEPTH = 1;

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function isExecutableFile(file, fsApi = fs) {
  try {
    if (!fsApi.statSync(file).isFile()) return false;
    fsApi.accessSync(file, fsApi.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 解析 .app 包内的主程序路径。
 * 官方包与企业包绝大多数是 Contents/MacOS/Electron；改名包则取与 .app 同名的
 * 可执行文件，唯一可执行文件时直接采用它。返回 null 表示这不是可用的客户端包。
 */
function resolveMacAppBinary(appPath, deps = {}) {
  const fsApi = deps.fs || fs;
  const root = clean(appPath);
  if (!root) return null;
  const contents = path.join(root, 'Contents');
  try {
    if (!fsApi.existsSync(path.join(contents, 'Info.plist'))) return null;
  } catch (_) {
    return null;
  }
  const macOsDir = path.join(contents, 'MacOS');
  const electron = path.join(macOsDir, 'Electron');
  if (isExecutableFile(electron, fsApi)) return electron;
  let entries;
  try {
    entries = fsApi.readdirSync(macOsDir, { withFileTypes: true });
  } catch (_) {
    return null;
  }
  const executables = entries
    .map((entry) => entry.name)
    .filter((name) => isExecutableFile(path.join(macOsDir, name), fsApi));
  if (!executables.length) return null;
  const base = path.basename(root).replace(/\.app$/i, '').toLowerCase();
  const named = executables.find((name) => name.toLowerCase() === base);
  if (named) return path.join(macOsDir, named);
  if (executables.length === 1) return path.join(macOsDir, executables[0]);
  return null;
}

/** .app 结构是否完整可用（供 daemon 判断「官方路径是否真的存在」）。 */
function isMacClientApp(appPath, deps = {}) {
  return resolveMacAppBinary(appPath, deps) !== null;
}

/**
 * 按 profile 过滤 .app 名。规则与 relaunch-with-cdp.sh 的 discover_workbuddy_app
 * 保持一致并补齐了 codebuddy 两个 profile（脚本原先只处理 workbuddy-cn / workbuddy-ai）。
 */
function appNameMatchesProfile(appName, profileId) {
  const name = clean(appName);
  const profile = clean(profileId);
  if (!name || !profile) return false;
  const lower = name.toLowerCase();
  const hasToken = (token) => new RegExp(`(^|[^a-z0-9])${token}([^a-z0-9]|$)`, 'i').test(name);
  const isCodeBuddy = /codebuddy/i.test(name);
  switch (profile) {
    case 'workbuddy-cn':
      // WorkBuddy AI 与 WorkBuddyAI 都是另一个 profile 的单实例；CodeBuddy 属 IDE 产品线。
      if (isCodeBuddy) return false;
      if (/^workbuddy\s*ai/i.test(name) || /^workbuddyai/i.test(name)) return false;
      return /^workbuddy/i.test(name);
    case 'workbuddy-ai':
      if (isCodeBuddy) return false;
      // 裸 WorkBuddy / WorkBuddy CN 是国内版，绝不能被 AI 版认领。
      if (!hasToken('ai') && !/^workbuddyai/i.test(lower)) return false;
      return /^workbuddy/i.test(name);
    case 'codebuddy-cn':
      return isCodeBuddy && hasToken('cn');
    case 'codebuddy-intl':
      return isCodeBuddy && !hasToken('cn');
    default:
      return false;
  }
}

function listVolumes(deps = {}) {
  const fsApi = deps.fs || fs;
  const volumesDir = deps.volumesDir || '/Volumes';
  let entries;
  try {
    entries = fsApi.readdirSync(volumesDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    const full = path.join(volumesDir, entry.name);
    try {
      if (fsApi.statSync(full).isDirectory()) out.push(full);
    } catch (_) {}
  }
  return out;
}

/** 候选所在的卷根目录（非 /Volumes 下返回空串）。 */
function volumeRootFor(appPath, volumesDir = '/Volumes') {
  const prefix = volumesDir.endsWith('/') ? volumesDir : `${volumesDir}/`;
  const value = clean(appPath);
  if (!value.startsWith(prefix)) return '';
  const name = value.slice(prefix.length).split('/')[0];
  return name ? prefix + name : '';
}

/**
 * 候选是否位于只读卷。
 * 挂载中的 dmg 安装镜像（/Volumes/WorkBuddy 5.12.3）与系统卷（/Volumes/Macintosh HD）
 * 都是只读的：前者是「还没安装」的镜像，随时会被卸载；后者只是 / 的 firmlink 副本。
 * 从只读卷启动客户端会让 pgrep/pkill 与重启链路指向一个装完就消失的路径，必须排除。
 */
function isReadOnlyVolume(appPath, deps = {}) {
  const fsApi = deps.fs || fs;
  const root = volumeRootFor(appPath, deps.volumesDir);
  if (!root) return false;
  try {
    fsApi.accessSync(root, fsApi.constants.W_OK);
    return false;
  } catch (_) {
    return true;
  }
}

/**
 * 扫描根目录（优先级从高到低）：
 *   1. WBSWITCH_MAC_APP_ROOTS 显式覆盖（测试与高级用户用；给出时不再追加默认根）
 *   2. /Applications
 *   3. ~/Applications
 *   4. /Volumes/<卷>（外接盘 / 挂载的企业分发卷）
 */
function macScanRoots(options = {}) {
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const explicit = clean(env.WBSWITCH_MAC_APP_ROOTS);
  const roots = [];
  const add = (value) => {
    const root = clean(value);
    if (root && !roots.includes(root)) roots.push(root);
  };
  if (explicit) {
    for (const item of explicit.split(path.delimiter)) add(item);
    return roots;
  }
  add('/Applications');
  add(path.join(home, 'Applications'));
  for (const volume of listVolumes(options)) add(volume);
  return roots;
}

/**
 * 在单个根目录内做有界扫描：根目录自身 + 一级子目录里的 *.app。
 * 返回该根目录命中的候选（未做 profile 过滤）。
 */
function scanRootForApps(root, deps = {}) {
  const fsApi = deps.fs || fs;
  const maxDepth = Number.isInteger(deps.maxDepth) ? deps.maxDepth : DEFAULT_MAX_DEPTH;
  const hits = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fsApi.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let isDir;
      try {
        isDir = fsApi.statSync(full).isDirectory();
      } catch (_) {
        continue;
      }
      if (!isDir) continue;
      if (/\.app$/i.test(entry.name)) {
        hits.push({ appPath: full, depth });
        continue;
      }
      // 只下探一级：绿色版常见形态是 /Volumes/Data/Apps/WorkBuddy.app，
      // 再往下就是全盘遍历，代价不可接受。
      if (depth < maxDepth) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return hits;
}

/**
 * 候选优先级：可写卷 > 官方包名 > 根目录顺序 > 扫描深度 > 路径字典序。
 * 与 Windows 端 selectPreferredDiscoveredBinary 的「发现顺序即优先级」一致：
 * 休眠副本不应该让启动失败，只要第一个有效候选不歧义就采用它。
 * 只读卷（挂载中的 dmg 镜像）永远排在最后，因为它不是一次真实安装。
 */
function selectPreferredMacClient(candidates) {
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
  if (!list.length) return null;
  const sorted = list.slice().sort((a, b) => {
    const writable = Number(!!a.readOnlyVolume) - Number(!!b.readOnlyVolume);
    if (writable) return writable;
    const official = Number(!!b.official) - Number(!!a.official);
    if (official) return official;
    const root = (a.rootIndex ?? 0) - (b.rootIndex ?? 0);
    if (root) return root;
    const depth = (a.depth ?? 0) - (b.depth ?? 0);
    if (depth) return depth;
    return String(a.appPath).localeCompare(String(b.appPath));
  });
  return sorted[0];
}

/**
 * 发现当前 profile 的 macOS 客户端。
 * 返回 { candidates, preferred, ambiguous, roots, errors }：
 *   preferred  —— 按优先级选出的唯一目标（无候选时为 null）
 *   ambiguous  —— 存在多个有效候选，调用方应提示用户确认而不是静默挑一个
 */
function discoverMacClients(options = {}) {
  const profileId = clean(options.profileId) || 'workbuddy-cn';
  const deps = { fs: options.fs || fs, volumesDir: options.volumesDir };
  const roots = Array.isArray(options.roots) ? options.roots.slice() : macScanRoots(options);
  const errors = [];
  const seen = new Map();
  const candidates = [];
  const officialName = OFFICIAL_APP_NAMES[profileId] || '';

  roots.forEach((root, rootIndex) => {
    let hits;
    try {
      hits = scanRootForApps(root, { ...deps, maxDepth: options.maxDepth });
    } catch (error) {
      errors.push({ root, message: String((error && error.message) || error) });
      return;
    }
    for (const hit of hits) {
      const name = path.basename(hit.appPath).replace(/\.app$/i, '');
      if (!appNameMatchesProfile(name, profileId)) continue;
      const binary = resolveMacAppBinary(hit.appPath, deps);
      if (!binary) continue;
      let realPath = hit.appPath;
      try { realPath = deps.fs.realpathSync(hit.appPath); } catch (_) {}
      // 同一 .app 可能通过符号链接出现在多个根目录里；按真实路径去重。
      if (seen.has(realPath)) continue;
      seen.set(realPath, true);
      candidates.push({
        appPath: hit.appPath,
        realPath,
        binary,
        name,
        root,
        rootIndex,
        depth: hit.depth,
        official: !!officialName && name === officialName,
        readOnlyVolume: isReadOnlyVolume(hit.appPath, deps),
      });
    }
  });

  const writable = candidates.filter((candidate) => !candidate.readOnlyVolume);
  return {
    profileId,
    roots,
    candidates,
    // 只读卷上的候选（挂载中的 dmg 镜像）只用于诊断，绝不作为启动目标。
    preferred: selectPreferredMacClient(writable),
    ambiguous: writable.length > 1,
    readOnlyCandidates: candidates.length - writable.length,
    errors,
  };
}

/** 便捷入口：只要优先级最高的那个客户端（无候选返回 null）。 */
function discoverMacClient(options = {}) {
  const result = discoverMacClients(options);
  return result.preferred;
}

// 只读诊断入口：node mac-client-discovery.js --discover --profile=workbuddy-cn [--json]
if (require.main === module && process.argv.slice(2).includes('--discover')) {
  const argv = process.argv.slice(2);
  const value = (name) => {
    const hit = argv.find((item) => item.startsWith(`${name}=`));
    return hit ? hit.slice(name.length + 1) : '';
  };
  const result = discoverMacClients({ profileId: value('--profile') || 'workbuddy-cn' });
  if (argv.includes('--json')) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    if (!result.candidates.length) {
      process.stdout.write(`未找到 ${result.profileId} 客户端（已扫描: ${result.roots.join(', ')}）\n`);
    } else {
      for (const candidate of result.candidates) {
        const mark = result.preferred === candidate ? '*' : ' ';
        const tags = [candidate.official ? '官方' : '', candidate.readOnlyVolume ? '只读卷' : ''].filter(Boolean).join(' ');
        process.stdout.write(`${mark} ${candidate.appPath}${tags ? `  [${tags}]` : ''}\n`);
      }
      if (result.ambiguous) process.stdout.write('检测到多个可用候选，已按优先级选出带 * 的目标\n');
      if (!result.preferred && result.readOnlyCandidates) {
        process.stdout.write('仅在只读卷（挂载中的安装镜像）上发现客户端，不作为启动目标\n');
      }
    }
  }
}

module.exports = {
  OFFICIAL_APP_NAMES,
  DEFAULT_MAX_DEPTH,
  appNameMatchesProfile,
  discoverMacClient,
  discoverMacClients,
  isMacClientApp,
  isReadOnlyVolume,
  listVolumes,
  macScanRoots,
  resolveMacAppBinary,
  scanRootForApps,
  selectPreferredMacClient,
  volumeRootFor,
};
