const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPTS_DIR = path.join(__dirname, '..');
const daemonSource = fs.readFileSync(path.join(SCRIPTS_DIR, 'daemon.js'), 'utf8').replace(/\r\n/g, '\n');

/** 把 daemon 里的 capsule 遥测块整段抽出来，在受控沙箱里跑真实实现。 */
function loadPush(overrides = {}) {
  const match = daemonSource.match(
    /const capsuleTelemetry = require\('\.\/capsule-telemetry\.js'\);[\s\S]*?\nasync function readCdpTargets\(\)/,
  );
  assert.ok(match, 'capsule 遥测块必须存在');
  const source = match[0].replace(/\nasync function readCdpTargets\(\)$/, '');

  const calls = [];
  const telemetryCalls = [];
  const fakeTelemetry = {
    DEFAULT_MAX_TOKENS: 300000,
    readSessionTelemetry(sessionId, options) {
      telemetryCalls.push({ sessionId, options });
      return {
        sessionId: sessionId || null,
        hasData: Boolean(sessionId),
        usedTokens: sessionId ? 1234 : 0,
        usedPct: sessionId ? 12.3 : 0,
        now: overrides.now || 1_700_000_000_000,
      };
    },
  };
  const probeState = overrides.probeState || { installed: 'wb-capsule-1.6.6', instance: 'c-inst-1', sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', maxTokens: 200000 };
  // 页面里 capsule 的实例 id；测试里可改它来模拟「客户端重启后 UI 换了新实例」。
  const instanceState = { instance: overrides.instance === undefined ? 'c-inst-1' : overrides.instance };

  const sandbox = {
    require: (name) => {
      if (name === './capsule-telemetry.js') return fakeTelemetry;
      throw new Error('沙箱内不应 require 其它模块: ' + name);
    },
    PROFILE: overrides.profile || {
      id: 'workbuddy-cn', kind: 'workbuddy',
      dataRoot: '/tmp/wb', sessionDb: '/tmp/wb/workbuddy.db',
    },
    cdp: { connected: overrides.connected !== false },
    cdpSend: async (method, params) => {
      calls.push({ method, params });
      const expr = String(params && params.expression);
      if (expr.includes('sessionId') && expr.includes('maxTokens')) return { result: { value: probeState } };
      if (expr.includes('__wbCapsuleInstance')) return { result: { value: instanceState.instance } };
      return { result: { value: true } };
    },
    log: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(
    source + '\nthis.pushCapsuleTelemetry = pushCapsuleTelemetry; this.probe = CAPSULE_PROBE_EXPR;',
    sandbox,
  );
  return {
    push: sandbox.pushCapsuleTelemetry, probe: sandbox.probe, calls, telemetryCalls, probeState,
    instanceState,
  };
}

test('探测表达式是合法 JS', () => {
  const { probe } = loadPush();
  assert.doesNotThrow(() => new Function('return ' + probe));
  assert.match(probe, /window\.__wbsAdapter/);
  assert.match(probe, /getSelectedConversationId/);
  assert.match(probe, /findConversationControllers/);
  assert.match(probe, /selectedContextWindow/);
});

test('codebuddy 不推遥测', async () => {
  const { push, calls } = loadPush({ profile: { id: 'codebuddy-cn', kind: 'codebuddy', dataRoot: '/tmp/cb', sessionDb: '/tmp/cb.db' } });
  assert.equal(await push(true), false);
  assert.equal(calls.length, 0);
});

test('CDP 未连接时不推', async () => {
  const { push, calls } = loadPush({ connected: false });
  assert.equal(await push(true), false);
  assert.equal(calls.length, 0);
});

test('UI 未挂载时不推，且重置已安装标记', async () => {
  const { push, calls } = loadPush({ probeState: { installed: null, sessionId: null, maxTokens: null } });
  assert.equal(await push(false), false);
  assert.equal(calls.length, 1, '只应发生一次探测');
  assert.ok(!calls.some((c) => String(c.params.expression).includes('__wbCapsuleUpdate')));
});

test('挂载后推送一次，并把 profile 数据根注入遥测', async () => {
  const { push, calls, telemetryCalls } = loadPush();
  assert.equal(await push(false), true);
  assert.equal(telemetryCalls.length, 1);
  // 沙箱内创建的对象原型来自 vm realm，strict deepEqual 会因原型不同而失败，先摊平到本 realm
  assert.deepEqual({ ...telemetryCalls[0].options }, {
    dataRoot: '/tmp/wb',
    sessionDb: '/tmp/wb/workbuddy.db',
    kind: 'workbuddy',
    fallbackMaxTokens: 200000,
  });
  const update = calls.find((c) => String(c.params.expression).includes('__wbCapsuleUpdate'));
  assert.ok(update, '必须调用页面更新钩子');
  assert.match(update.params.expression, /^window\.__wbCapsuleUpdate && window\.__wbCapsuleUpdate\(\{/);
  assert.match(update.params.expression, /"usedTokens":1234/);
});

test('签名去重：同一状态不重复推', async () => {
  const { push, calls } = loadPush();
  assert.equal(await push(false), true);
  const afterFirst = calls.filter((c) => String(c.params.expression).includes('__wbCapsuleUpdate')).length;
  assert.equal(await push(false), false);
  const afterSecond = calls.filter((c) => String(c.params.expression).includes('__wbCapsuleUpdate')).length;
  assert.equal(afterSecond, afterFirst, '相同状态不应重复推送');
});

test('now 按 10s 分桶：同一桶内不重复推', async () => {
  const { push } = loadPush({ now: 1_700_000_000_000 });
  assert.equal(await push(true), true);
  assert.equal(await push(false), false);
});

test('重新注入（版本变化）后必须强制重推', async () => {
  const { push, probeState } = loadPush();
  assert.equal(await push(false), true);
  assert.equal(await push(false), false);
  probeState.installed = 'wb-capsule-9.9.9';
  assert.equal(await push(false), true, 'UI 换新后签名缓存必须作废');
});

// 回归：客户端重启后版本号不变，但页面里的 UI 已是全新实例。
// 之前只按 installed 判据作废缓存，重启后遥测/meta 都会被签名去重吃掉。
test('客户端重启（版本相同、实例变化）后遥测必须强制重推', async () => {
  const { push, probeState, instanceState } = loadPush();
  assert.equal(await push(false), true);
  assert.equal(await push(false), false, '签名未变不应重推');
  instanceState.instance = 'c-inst-2';
  probeState.instance = 'c-inst-2';
  assert.equal(await push(false), true, '实例变化必须作废签名缓存');
});

test('capsule 脚本必须暴露实例 id，并在 cleanup 时清除', () => {
  const capsuleSource = fs.readFileSync(path.join(SCRIPTS_DIR, 'capsule-ui.js'), 'utf8');
  assert.match(capsuleSource, /window\.__wbCapsuleInstance = 'c' \+ Date\.now\(\)/);
  assert.match(capsuleSource, /delete window\.__wbCapsuleInstance;/);
  const { probe } = loadPush();
  assert.match(probe, /instance: window\.__wbCapsuleInstance \|\| null/);
});

test('force=true 时忽略签名缓存', async () => {
  const { push } = loadPush();
  assert.equal(await push(true), true);
  assert.equal(await push(true), true);
});

test('页面给出的上下文窗口非法时回落到默认上限', async () => {
  const { push, telemetryCalls } = loadPush({
    probeState: { installed: 'wb-capsule-1.6.6', sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', maxTokens: 0 },
  });
  await push(true);
  assert.equal(telemetryCalls[0].options.fallbackMaxTokens, 300000);
});

test('遥测抛错或 CDP 抛错都不外泄', async () => {
  const match = daemonSource.match(
    /const capsuleTelemetry = require\('\.\/capsule-telemetry\.js'\);[\s\S]*?\nasync function readCdpTargets\(\)/,
  );
  const source = match[0].replace(/\nasync function readCdpTargets\(\)$/, '');
  const sandbox = {
    require: () => ({
      DEFAULT_MAX_TOKENS: 300000,
      readSessionTelemetry() { throw new Error('boom'); },
    }),
    PROFILE: { id: 'workbuddy-cn', kind: 'workbuddy', dataRoot: '/tmp/wb', sessionDb: '/tmp/wb/workbuddy.db' },
    cdp: { connected: true },
    cdpSend: async () => ({ result: { value: { installed: 'wb-capsule-1.6.6', sessionId: null, maxTokens: null } } }),
    log: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(source + '\nthis.pushCapsuleTelemetry = pushCapsuleTelemetry;', sandbox);
  await assert.doesNotReject(() => sandbox.pushCapsuleTelemetry(true));
  assert.equal(await sandbox.pushCapsuleTelemetry(true), false);
});

test('定时器只在非 codebuddy 启动，且只做遥测下行', () => {
  assert.match(daemonSource, /if \(PROFILE\.kind !== 'codebuddy'\) \{\s*\n\s*setTimeout\(\(\) => \{/);
  assert.match(daemonSource, /pushCapsuleTelemetry\(true\)\.catch/);
  assert.match(daemonSource, /setInterval\(\(\) => \{\s*\n\s*pushCapsuleTelemetry\(false\)\.catch\(\(\) => \{\}\);\s*\n\s*\}, CAPSULE_PUSH_INTERVAL_MS\)/);
  assert.match(daemonSource, /const CAPSULE_PUSH_INTERVAL_MS = 3000;/);
  assert.match(daemonSource, /const CAPSULE_SIG_BUCKET_MS = 10000;/);
});

test('遥测块位于 injectWidgetManual 之后，不落进 buildInjectScript 测试沙箱', () => {
  const blockStart = daemonSource.indexOf("const capsuleTelemetry = require('./capsule-telemetry.js');");
  const manual = daemonSource.indexOf('function injectWidgetManual()');
  const injectFiles = daemonSource.indexOf('const INJECT_SOURCE_FILES = [');
  assert.ok(blockStart > manual, '遥测块必须在 injectWidgetManual 之后');
  assert.ok(injectFiles < manual, 'INJECT_SOURCE_FILES 块应先于 injectWidgetManual');
});

// ---- 上行链路已整体移除（面板不再提供自更新入口） ----

test('daemon 不再保留 capsule 上行与 meta 回推', () => {
  const banned = [
    'pollCapsuleAction', 'pushCapsuleUpdateMeta', 'capsuleUpdateMeta',
    'capsuleMetaSig', 'capsuleMetaInstance',
    'CAPSULE_ACTION_PROBE_EXPR', 'CAPSULE_INSTANCE_PROBE_EXPR',
    '__wbCapsuleAction', '__wbCapsuleUpdateMeta',
  ];
  // 只检查代码，不检查注释：注释里保留了这段链路的历史说明。
  const code = daemonSource
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  for (const token of banned) {
    assert.ok(!code.includes(token), `daemon 代码里不应再出现 ${token}`);
  }
});

test('上行移除后不再从 daemon 侧触发 workdaddy 更新', () => {
  const block = daemonSource.match(
    /const capsuleTelemetry = require\('\.\/capsule-telemetry\.js'\);[\s\S]*?\nasync function readCdpTargets\(\)/,
  );
  assert.ok(block, 'capsule 遥测块必须存在');
  // 只看代码行：块内注释保留了这段链路的历史说明，会提到这些函数名。
  const code = block[0]
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  assert.ok(!/checkUpdate|downloadUpdate|applyUpdate/.test(code), 'capsule 块不应再碰 workdaddy 更新链路');
});

test('capsule 脚本不再暴露更新相关钩子', () => {
  const { buildCapsuleUiModule } = require('../capsule-ui.js');
  const script = buildCapsuleUiModule().script;
  assert.ok(!script.includes('__wbCapsuleUpdateMeta'));
  assert.ok(!script.includes('__wbCapsuleAction'));
  assert.ok(!script.includes('正在检查最新版本'), '更新文案应随按钮一起移除');
  assert.ok(script.includes('window.__wbCapsuleUpdate'), '遥测钩子必须保留');
});
