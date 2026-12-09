'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  appNameMatchesProfile,
  discoverMacClient,
  discoverMacClients,
  isMacClientApp,
  isReadOnlyVolume,
  macScanRoots,
  resolveMacAppBinary,
  scanRootForApps,
  selectPreferredMacClient,
  volumeRootFor,
} = require('../mac-client-discovery.js');

// 构造一个结构完整的假 .app：Contents/Info.plist + Contents/MacOS/<exe>
function makeApp(root, name, exeName = 'Electron') {
  const appPath = path.join(root, `${name}.app`);
  const macOs = path.join(appPath, 'Contents', 'MacOS');
  fs.mkdirSync(macOs, { recursive: true });
  fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), '<plist/>\n');
  const exe = path.join(macOs, exeName);
  fs.writeFileSync(exe, '#!/bin/sh\n');
  fs.chmodSync(exe, 0o755);
  return appPath;
}

function temporaryRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-mac-discovery-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return dir;
}

test('resolveMacAppBinary prefers Electron and rejects incomplete bundles', (t) => {
  const root = temporaryRoot(t);
  const app = makeApp(root, 'WorkBuddy');
  assert.equal(resolveMacAppBinary(app), path.join(app, 'Contents', 'MacOS', 'Electron'));
  assert.equal(isMacClientApp(app), true);

  // 缺 Info.plist 的目录不是客户端
  const noPlist = path.join(root, 'Broken.app', 'Contents', 'MacOS');
  fs.mkdirSync(noPlist, { recursive: true });
  fs.writeFileSync(path.join(noPlist, 'Electron'), 'x');
  fs.chmodSync(path.join(noPlist, 'Electron'), 0o755);
  assert.equal(resolveMacAppBinary(path.join(root, 'Broken.app')), null);

  // 没有可执行主程序
  const empty = path.join(root, 'Empty.app', 'Contents', 'MacOS');
  fs.mkdirSync(empty, { recursive: true });
  fs.writeFileSync(path.join(root, 'Empty.app', 'Contents', 'Info.plist'), '<plist/>');
  assert.equal(resolveMacAppBinary(path.join(root, 'Empty.app')), null);
  assert.equal(resolveMacAppBinary(''), null);
});

test('resolveMacAppBinary falls back to the app-named or sole executable', (t) => {
  const root = temporaryRoot(t);
  const renamed = makeApp(root, 'CorpBuddy', 'CorpBuddy');
  assert.equal(resolveMacAppBinary(renamed), path.join(renamed, 'Contents', 'MacOS', 'CorpBuddy'));

  const sole = makeApp(root, 'SoloBuddy', 'main');
  assert.equal(resolveMacAppBinary(sole), path.join(sole, 'Contents', 'MacOS', 'main'));
});

test('appNameMatchesProfile keeps the four clients from claiming each other', () => {
  // 国内版
  assert.equal(appNameMatchesProfile('WorkBuddy', 'workbuddy-cn'), true);
  assert.equal(appNameMatchesProfile('WorkBuddy CN', 'workbuddy-cn'), true);
  assert.equal(appNameMatchesProfile('WorkBuddy AI', 'workbuddy-cn'), false);
  assert.equal(appNameMatchesProfile('WorkBuddyAI', 'workbuddy-cn'), false);
  assert.equal(appNameMatchesProfile('CodeBuddy CN', 'workbuddy-cn'), false);

  // AI 版：裸 WorkBuddy / WorkBuddy CN 必须被拒绝，否则会注入到国内版页面
  assert.equal(appNameMatchesProfile('WorkBuddy AI', 'workbuddy-ai'), true);
  assert.equal(appNameMatchesProfile('WorkBuddyAI', 'workbuddy-ai'), true);
  assert.equal(appNameMatchesProfile('WorkBuddy', 'workbuddy-ai'), false);
  assert.equal(appNameMatchesProfile('WorkBuddy CN', 'workbuddy-ai'), false);
  assert.equal(appNameMatchesProfile('CodeBuddy', 'workbuddy-ai'), false);

  // IDE 产品线
  assert.equal(appNameMatchesProfile('CodeBuddy CN', 'codebuddy-cn'), true);
  assert.equal(appNameMatchesProfile('CodeBuddy', 'codebuddy-cn'), false);
  assert.equal(appNameMatchesProfile('CodeBuddy', 'codebuddy-intl'), true);
  assert.equal(appNameMatchesProfile('CodeBuddy CN', 'codebuddy-intl'), false);

  assert.equal(appNameMatchesProfile('WorkBuddy', 'unknown-profile'), false);
  assert.equal(appNameMatchesProfile('', 'workbuddy-cn'), false);
});

test('scanRootForApps only descends one level below the root', (t) => {
  const root = temporaryRoot(t);
  makeApp(root, 'Top');
  makeApp(path.join(root, 'Apps'), 'Nested');
  const tooDeep = path.join(root, 'Apps', 'Deep');
  fs.mkdirSync(tooDeep, { recursive: true });
  makeApp(tooDeep, 'Buried');

  const hits = scanRootForApps(root, { maxDepth: 1 }).map((hit) => path.basename(hit.appPath));
  assert.deepEqual(hits.sort(), ['Nested.app', 'Top.app']);
});

test('discoverMacClients finds clients outside /Applications and filters other profiles', (t) => {
  const root = temporaryRoot(t);
  const apps = path.join(root, 'Applications');
  fs.mkdirSync(apps, { recursive: true });
  makeApp(apps, 'WorkBuddy');
  makeApp(apps, 'WorkBuddy AI');
  makeApp(apps, 'CodeBuddy CN');
  // 一级子目录里的绿色版
  makeApp(path.join(apps, 'Portable'), 'WorkBuddy Enterprise');

  const cn = discoverMacClients({ profileId: 'workbuddy-cn', roots: [apps] });
  const names = cn.candidates.map((candidate) => candidate.name).sort();
  assert.deepEqual(names, ['WorkBuddy', 'WorkBuddy Enterprise']);
  assert.equal(cn.ambiguous, true);
  // 官方包名优先于扫描深度
  assert.equal(cn.preferred.name, 'WorkBuddy');
  assert.equal(cn.preferred.official, true);
  assert.equal(cn.preferred.binary, path.join(cn.preferred.appPath, 'Contents', 'MacOS', 'Electron'));

  const ai = discoverMacClients({ profileId: 'workbuddy-ai', roots: [apps] });
  assert.deepEqual(ai.candidates.map((candidate) => candidate.name), ['WorkBuddy AI']);
  assert.equal(ai.ambiguous, false);

  const ide = discoverMacClients({ profileId: 'codebuddy-cn', roots: [apps] });
  assert.deepEqual(ide.candidates.map((candidate) => candidate.name), ['CodeBuddy CN']);

  const intl = discoverMacClients({ profileId: 'codebuddy-intl', roots: [apps] });
  assert.equal(intl.candidates.length, 0);
  assert.equal(intl.preferred, null);
  assert.equal(discoverMacClient({ profileId: 'codebuddy-intl', roots: [apps] }), null);
});

test('discoverMacClients prefers the earlier root and dedupes symlinked copies', (t) => {
  const root = temporaryRoot(t);
  const primary = path.join(root, 'primary');
  const secondary = path.join(root, 'secondary');
  fs.mkdirSync(primary, { recursive: true });
  fs.mkdirSync(secondary, { recursive: true });
  const real = makeApp(primary, 'WorkBuddy');
  // 外接卷里通过符号链接指向同一份安装
  fs.symlinkSync(real, path.join(secondary, 'WorkBuddy.app'));

  const result = discoverMacClients({ profileId: 'workbuddy-cn', roots: [primary, secondary] });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.ambiguous, false);
  assert.equal(result.preferred.appPath, real);

  // 根目录顺序优先于深度
  const deep = path.join(secondary, 'Nested');
  fs.mkdirSync(deep, { recursive: true });
  makeApp(deep, 'WorkBuddy Corp');
  const ordered = discoverMacClients({ profileId: 'workbuddy-cn', roots: [primary, secondary] });
  assert.equal(ordered.preferred.appPath, real);
});

test('selectPreferredMacClient ranks official, then root order, then depth', () => {
  const candidates = [
    { appPath: '/Volumes/D/Apps/WorkBuddy.app', rootIndex: 2, depth: 1, official: false },
    { appPath: '/Applications/WorkBuddy Corp.app', rootIndex: 0, depth: 0, official: false },
    { appPath: '/Volumes/D/WorkBuddy.app', rootIndex: 2, depth: 0, official: true },
  ];
  assert.equal(selectPreferredMacClient(candidates).appPath, '/Volumes/D/WorkBuddy.app');
  assert.equal(selectPreferredMacClient([]), null);
  assert.equal(selectPreferredMacClient(null), null);
});

test('read-only installer volumes never become the launch target', (t) => {
  const root = temporaryRoot(t);
  const volumes = path.join(root, 'Volumes');
  const image = path.join(volumes, 'WorkBuddy 5.12.3');
  fs.mkdirSync(image, { recursive: true });
  makeApp(image, 'WorkBuddy');
  // 模拟挂载中的 dmg：卷根不可写
  fs.chmodSync(image, 0o555);
  t.after(() => { try { fs.chmodSync(image, 0o755); } catch (_) {} });

  assert.equal(volumeRootFor(path.join(image, 'WorkBuddy.app'), volumes), image);
  assert.equal(volumeRootFor('/Applications/WorkBuddy.app', volumes), '');
  assert.equal(isReadOnlyVolume(path.join(image, 'WorkBuddy.app'), { volumesDir: volumes }), true);
  assert.equal(isReadOnlyVolume('/Applications/WorkBuddy.app', { volumesDir: volumes }), false);

  // 只有只读镜像时：候选可见（便于诊断），但 preferred 必须为空
  const only = discoverMacClients({ profileId: 'workbuddy-cn', roots: [image], volumesDir: volumes });
  assert.equal(only.candidates.length, 1);
  assert.equal(only.candidates[0].readOnlyVolume, true);
  assert.equal(only.preferred, null);
  assert.equal(only.readOnlyCandidates, 1);
  assert.equal(only.ambiguous, false);
  assert.equal(discoverMacClient({ profileId: 'workbuddy-cn', roots: [image], volumesDir: volumes }), null);

  // 同时存在可写安装与只读镜像：必须选可写的那个，即使只读镜像是官方包名
  const writable = path.join(root, 'Applications');
  fs.mkdirSync(writable, { recursive: true });
  makeApp(writable, 'WorkBuddy Corp');
  const both = discoverMacClients({
    profileId: 'workbuddy-cn',
    roots: [image, writable],
    volumesDir: volumes,
  });
  assert.equal(both.candidates.length, 2);
  assert.equal(both.preferred.appPath, path.join(writable, 'WorkBuddy Corp.app'));
  assert.equal(both.readOnlyCandidates, 1);
});

test('macScanRoots honours the explicit override and defaults to standard locations', () => {
  const explicit = macScanRoots({ env: { WBSWITCH_MAC_APP_ROOTS: `/tmp/a${path.delimiter}/tmp/b` } });
  assert.deepEqual(explicit, ['/tmp/a', '/tmp/b']);

  const defaults = macScanRoots({ env: {}, home: '/Users/tester', volumesDir: '/nonexistent-volumes' });
  assert.equal(defaults[0], '/Applications');
  assert.equal(defaults[1], path.join('/Users/tester', 'Applications'));
});
