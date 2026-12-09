const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { UI_VERSION, buildCapsuleUiModule } = require('../capsule-ui.js');

const SCRIPTS_DIR = path.join(__dirname, '..');
const daemonSource = fs.readFileSync(path.join(SCRIPTS_DIR, 'daemon.js'), 'utf8');
const injectSource = fs.readFileSync(path.join(SCRIPTS_DIR, 'inject.js'), 'utf8');
const profilesSource = fs.readFileSync(path.join(SCRIPTS_DIR, 'profiles.js'), 'utf8');
const capsuleSource = fs.readFileSync(path.join(SCRIPTS_DIR, 'capsule-ui.js'), 'utf8');

const ANCHOR = 'return { destroy: lifecycle.destroy, alive: lifecycle.alive };';
const built = buildCapsuleUiModule();
const script = built.script;

test('模块导出与版本', () => {
  assert.equal(typeof buildCapsuleUiModule, 'function');
  assert.match(UI_VERSION, /^wb-capsule-\d+\.\d+\.\d+$/);
  assert.equal(built.version, UI_VERSION);
});

test('注入脚本本身是合法 JS', () => {
  assert.doesNotThrow(() => new Function(script));
});

test('保留 3 个页面全局钩子（外部契约）', () => {
  for (const hook of [
    '__wbCapsuleUpdate',
    '__wbCapsuleCleanup',
    '__wbCapsuleVersion',
  ]) {
    assert.ok(script.includes(`window.${hook}`), `缺少全局钩子 ${hook}`);
  }
});

// 面板已按「独立二开」裁剪：点阵动效与自更新入口整体移除。
// 回归点：这些标识符一旦复活，说明有人把旧 capsule 的实现粘回来了。
test('点阵动效与自更新入口零残留', () => {
  const banned = [
    // 自更新
    '__wbCapsuleUpdateMeta', '__wbCapsuleAction', 'updateMeta',
    'm-update-btn', 'm-upd-dot', 'upd-badge', 'mb-upd', 'has-update', 'is-err',
    // 点阵动效
    'dither-ocean', 'dither-lines', 'BAYER4', 'drawDitherCanvas', 'syncCanvasGrid',
    'paintDitherOnce', 'refreshDitherBackdrop', 'triggerDitherSweep', 'cancelDitherSweep',
    'wb-sweep-canvas', 'm-dither-canvas', 'dither-banner', 'dither-tag', 'ditherPalette',
    'ditherEnergy', 'ditherPhase', 'ditherSurge', 'ditherTiltX', 'sweepMap',
  ];
  for (const token of banned) {
    assert.ok(!script.includes(token), `注入脚本里不应再出现 ${token}`);
  }
});

test('动效只剩星云流光与极简静态', () => {
  assert.match(script, /const EFFECT_STYLES = \[\s*\n\s*\{ id: 'nebula'/);
  assert.ok(!/id: 'dither/.test(script), 'EFFECT_STYLES 里不应再有 dither 变体');
  assert.match(script, /preferredEffect = \(\) => savedEffect \|\| \(reducedMotion\.matches \? 'static' : 'nebula'\)/);
  assert.match(script, /切换动效风格（星云流光 \/ 极简静态）/);
});

test('底栏不再有更新按钮', () => {
  const foot = script.slice(script.indexOf('class="m-foot-tools"'));
  assert.ok(!foot.includes('m-update-btn'), '底栏仍渲染更新按钮');
  assert.match(foot, /id="m-toggle-filter"/);
  assert.match(foot, /id="m-open-native"/);
});

test('返回对象带 cleanup，供 workdaddy 注册 disposer', () => {
  assert.match(script, /return \{ version: VERSION, cleanup, reused: false \};/);
  assert.match(script, /window\.__wbCapsuleCleanup = cleanup;/);
});

test('重复注入时复用已有实例而不是叠加', () => {
  assert.match(script, /window\.__wbCapsuleVersion === VERSION && window\.__wbCapsuleUpdate && window\.__wbCapsuleCleanup/);
  assert.match(script, /reused: true/);
});

test('原生模型 trigger 不再压成 1px（automation-model.js 依赖真实几何与 innerText）', () => {
  assert.ok(!script.includes('width: 1px !important'), 'trigger 仍被压成 1px');
  assert.ok(!script.includes('height: 1px !important'), 'trigger 高度仍被压成 1px');
  assert.match(script, /\.cr-model-selector\.wb-capsule-enhanced > \.cr-model-selector__trigger \{[^}]*inset: 0/);
  assert.match(script, /min-width: 24px !important/);
  assert.match(script, /pointer-events: none !important/);
});

test('原生模型菜单打开时整体让位', () => {
  assert.match(script, /const nativePopoverOpen = !!document\.querySelector\('\.cr-model-selector__popover'\);/);
  assert.match(script, /if \(nativePopoverOpen\) \{[\s\S]{0,200}classList\.remove\('wb-capsule-enhanced'\)/);
});

test('页面级 MutationObserver 已加 rAF 节流', () => {
  assert.ok(
    !/new MutationObserver\(\(\) => \{ ensureMounted\(\); \}\)/.test(script),
    'observer 仍是每批 mutation 同步执行',
  );
  assert.match(script, /let mountPending = false;/);
  assert.match(script, /requestAnimationFrame/);
});

test('弹层开合通过 workdaddy:capsule-popover 事件通知 FAB 让位', () => {
  assert.match(script, /workdaddy:capsule-popover/);
  assert.match(script, /const popStateObserver = new MutationObserver/);
  assert.match(script, /notifyFabCover\(false\);/);
  assert.match(injectSource, /listen\(window, 'workdaddy:capsule-popover', capsuleCoverBridge\);/);
  assert.match(injectSource, /\.wbs-fab\.is-capsule-covered\{opacity:0!important;pointer-events:none!important\}/);
});

test('portal 层级保持低于 workdaddy 模态与 FAB', () => {
  assert.match(script, /z-index:2147483640/);
  assert.ok(!/z-index:\s*214748364[5-9]/.test(script), 'capsule 不应抢占 workdaddy 的模态/浮层层级');
  assert.ok(!/z-index:\s*2147483647/.test(script), 'capsule 不应与 FAB 同级或更高');
});

test('daemon 用函数式替换拼接（$′ 会静默损坏整份注入脚本）', () => {
  assert.match(daemonSource, /injectScript\.replace\(anchor, \(\) => code \+ '\\n' \+ anchor\)/);
  // 任何新增的字符串式锚点替换都会重新引入这个坑
  assert.ok(
    !/injectScript\.replace\(anchor, [a-zA-Z]/.test(daemonSource),
    '存在字符串式锚点替换，源码里的 $\' 会被当成替换模式展开',
  );
  assert.ok(script.includes("'__reactFiber$'"), '前提校验：capsule 脚本确实含 $\' 模式');
});

test('daemon 把 capsule splice 进 build() 闭包并注册 disposer', () => {
  assert.match(daemonSource, /var __wbsCapsuleUi = ' \+ capsuleModule\.script/);
  assert.match(daemonSource, /registerDisposer\(function \(\) \{ try \{ if \(__wbsCapsuleUi/);
});

test('codebuddy 不启用 capsule UI', () => {
  assert.match(daemonSource, /if \(PROFILE\.kind !== 'codebuddy'\) \{/);
  const guard = daemonSource.indexOf("if (PROFILE.kind !== 'codebuddy') {");
  const call = daemonSource.indexOf('buildCapsuleUiModule()', guard);
  assert.ok(call > guard && call - guard < 1200, 'capsule 模块加载必须位于 codebuddy 守卫之内');
});

test('capsule-ui.js 已登记到注入源签名与构建清单', () => {
  assert.match(daemonSource, /'automation-picker\.js',\s*\n\s*'capsule-ui\.js',/);
  assert.match(profilesSource, /'capsule-telemetry\.js',\s*\n\s*'capsule-ui\.js',/);
});

test('拼接后的整份注入脚本仍可解析', () => {
  assert.ok(injectSource.includes(ANCHOR), 'inject.js 锚点缺失');
  const spliced = injectSource.replace(ANCHOR, () => (
    'var __wbsCapsuleUi = ' + script + ';\n' +
    'registerDisposer(function () { try { if (__wbsCapsuleUi && typeof __wbsCapsuleUi.cleanup === "function") __wbsCapsuleUi.cleanup(); } catch (_) {} });\n' + ANCHOR
  ));
  assert.doesNotThrow(() => new Function(spliced));
  assert.ok(spliced.includes('__wbCapsuleUpdate'), '拼接结果丢失 capsule 内容');
});

test('capsule-ui.js 不残留 ESM 语法', () => {
  assert.ok(!/^export /m.test(capsuleSource), '残留 export 语句，daemon 无法 require');
  assert.match(capsuleSource, /module\.exports = \{ UI_VERSION, buildCapsuleUiModule \};/);
});

test('真实 buildInjectScript 产出的整份脚本可解析且含 capsule', () => {
  const vm = require('node:vm');
  const block = daemonSource.match(/\/\/ __wbsInjectionTargetBlockStart([\s\S]*?)\/\/ __wbsInjectionTargetBlockEnd/);
  assert.ok(block, 'daemon injection-target 纯函数块必须存在');
  const build = daemonSource.match(/const INJECT_SOURCE_FILES = \[[\s\S]*?\nfunction injectWidgetManual\(\)/);
  assert.ok(build, 'buildInjectScript 块必须存在');
  const source = build[0].replace(/\nfunction injectWidgetManual\(\)$/, '');
  const sandbox = {
    fs, path, URL: globalThis.URL, __dirname: SCRIPTS_DIR, process: { platform: 'darwin' },
    PROFILE: {
      id: 'workbuddy-cn', kind: 'workbuddy', appName: 'WorkDaddy', capabilities: {},
      appPath: '/Applications/WorkBuddy.app/Contents/MacOS/WorkBuddy',
    },
    ACTUAL_PORT: 47832, HOST: '127.0.0.1', API_TOKEN: 'test-secret', DAEMON_VERSION: 'test',
    diagnosticsEnabled: () => false, rendererBridgeSource: () => '',
  };
  vm.createContext(sandbox);
  vm.runInContext(block[1] + '\n' + source + '\nthis.built = buildInjectScript();', sandbox);
  assert.ok(sandbox.built.includes('__wbCapsuleUpdate'), '注入脚本缺少 capsule 钩子');
  assert.ok(sandbox.built.includes('workdaddy:capsule-popover'), '注入脚本缺少 FAB 让位事件');
  assert.ok(sandbox.built.includes('__wbsCapsuleUi'), '注入脚本缺少 capsule 模块变量');
  assert.ok(!sandbox.built.includes('__WBS_API__'), '占位符未替换');
  assert.doesNotThrow(() => new Function(sandbox.built), '拼接后的注入脚本无法解析');
});

test('codebuddy profile 的注入脚本不含 capsule', () => {
  const vm = require('node:vm');
  const block = daemonSource.match(/\/\/ __wbsInjectionTargetBlockStart([\s\S]*?)\/\/ __wbsInjectionTargetBlockEnd/);
  const build = daemonSource.match(/const INJECT_SOURCE_FILES = \[[\s\S]*?\nfunction injectWidgetManual\(\)/);
  const source = build[0].replace(/\nfunction injectWidgetManual\(\)$/, '');
  const sandbox = {
    fs, path, URL: globalThis.URL, __dirname: SCRIPTS_DIR, process: { platform: 'darwin' },
    PROFILE: {
      id: 'codebuddy-cn', kind: 'codebuddy', appName: 'CodeDaddy', capabilities: {},
      appPath: '/Applications/CodeBuddy CN.app/Contents/MacOS/CodeBuddy',
    },
    ACTUAL_PORT: 47832, HOST: '127.0.0.1', API_TOKEN: 'test-secret', DAEMON_VERSION: 'test',
    diagnosticsEnabled: () => false, rendererBridgeSource: () => '',
  };
  vm.createContext(sandbox);
  vm.runInContext(block[1] + '\n' + source + '\nthis.built = buildInjectScript();', sandbox);
  assert.ok(!sandbox.built.includes('__wbCapsuleUpdate'), 'codebuddy 不应注入 capsule UI');
});

// 思考强度滑块：JS 几何常量必须与 CSS 里 .m-slider-thumb 的尺寸一致。
// 之前 thumb 是 24px，JS 里硬编码 15px/30px；改成 14px 后漏改任何一边都会让点击落点偏移，
// 而且不报错——只会「点左边却切到右边」。
test('思考强度滑块的 JS 几何常量与 CSS thumb 尺寸一致', () => {
  const thumbCss = capsuleSource.match(/\.m-slider-thumb\s*\{[^}]*?width:\s*(\d+)px;\s*height:\s*(\d+)px/);
  assert.ok(thumbCss, '找不到 .m-slider-thumb 的尺寸声明');
  const diameter = Number(thumbCss[1]);
  assert.equal(thumbCss[2], thumbCss[1], 'thumb 必须是正圆，宽高需一致');

  const radius = capsuleSource.match(/const THUMB_R = (\d+);/);
  const diam = capsuleSource.match(/const THUMB_D = (\d+);/);
  assert.ok(radius && diam, 'JS 侧必须用 THUMB_R / THUMB_D 常量，不能再散落硬编码');
  assert.equal(Number(diam[1]), diameter, 'THUMB_D 必须等于 CSS 里 thumb 的直径');
  assert.equal(Number(radius[1]) * 2, diameter, 'THUMB_R 必须是直径的一半');

  // 四处几何换算都只能引用常量，不能再有字面量 px
  assert.ok(!/calc\(15px \+ \(100% - 30px\)/.test(capsuleSource), '残留旧的 15px/30px 硬编码');
  assert.ok(!/rect\.width - 30/.test(capsuleSource), '拖拽换算残留旧的 30px');
  assert.ok(!/rect\.left - 15/.test(capsuleSource), '拖拽换算残留旧的 15px');
});

test('思考强度区域是单行紧凑布局', () => {
  assert.match(capsuleSource, /\.m-effort-row\s*\{[^}]*display:\s*flex/, '缺少单行容器');
  assert.match(capsuleSource, /\.m-slider\s*\{[^}]*flex:\s*1/, '滑块必须自适应填满剩余宽度');
  const sliderH = capsuleSource.match(/\.m-slider\s*\{[^}]*?height:\s*(\d+)px/);
  assert.ok(sliderH, '找不到滑块高度');
  assert.ok(Number(sliderH[1]) <= 20, `滑块高度 ${sliderH[1]}px 超出紧凑上限 20px`);
  // 值标签必须在滑块之后（同一行右侧），不再是上一行
  const effortHtml = capsuleSource.slice(capsuleSource.indexOf('class="m-effort-sec"'));
  const sliderAt = effortHtml.indexOf('id="m-slider"');
  const valAt = effortHtml.indexOf('id="m-eff-val"');
  assert.ok(sliderAt > 0 && valAt > sliderAt, '当前值应排在滑块之后（单行右侧）');
});

// 图标滑轨 + 值胶囊是默认版式；紧凑滑块保留为可切换项。
// 关键约束：两种版式共用同一套 thumb 几何（THUMB_R / THUMB_D），
// 一旦为图标版另起一套尺寸变量，点击落点就会和拖拽换算对不上。
test('思考强度区域默认是图标滑轨 + 值胶囊，并可在底栏切回紧凑滑块', () => {
  assert.match(capsuleSource, /const EFFORT_LAYOUT_KEY = 'wb-capsule:effort-layout';/);
  assert.match(capsuleSource, /preferredEffortLayout = \(\) => \(localStorage\.getItem\(EFFORT_LAYOUT_KEY\) === 'compact' \? 'compact' : 'icon'\)/);
  assert.match(capsuleSource, /effortLayout: preferredEffortLayout\(\),/);

  // 头部图标 + 右侧值胶囊
  assert.match(capsuleSource, /\.m-effort-glyph\s*\{[^}]*width:\s*20px/);
  assert.match(capsuleSource, /\.m-effort-val\.is-capsule\s*\{[^}]*border-radius:\s*999px/);
  assert.ok(capsuleSource.includes('class="m-effort-glyph" title="思考强度"'));
  assert.ok(capsuleSource.includes('class="m-effort-val\\${isIconLayout ? \' is-capsule\' : \'\'}"'));
  assert.ok(capsuleSource.includes('<div class="m-effort-row\\${isIconLayout ? \' is-icon\' : \'\'}">'));

  // 底栏切换入口 + 持久化
  assert.match(capsuleSource, /id="m-toggle-effort-layout"/);
  assert.match(capsuleSource, /state\.effortLayout = state\.effortLayout === 'compact' \? 'icon' : 'compact';/);
  assert.match(capsuleSource, /localStorage\.setItem\(EFFORT_LAYOUT_KEY, state\.effortLayout\);/);

  // 值标签 id 不变，拖拽 / 预览换算继续命中同一个节点
  assert.match(capsuleSource, /id="m-eff-val"/);
  assert.match(capsuleSource, /querySelector\('#m-eff-val'\)/);

  // 不允许出现第二套 thumb 尺寸
  assert.ok(!/--thumb-d/.test(capsuleSource), '不应为图标版式引入第二套 thumb 尺寸变量');

  // 底栏链接禁止换行：多一个切换入口后，曾把「只看常用 / 原生菜单」挤成两行
  assert.match(capsuleSource, /\.m-foot-link\s*\{[^}]*white-space:\s*nowrap/);
});

// 账号面板是二开新增能力（原 capsule 没有）。数据只走 daemon 现有接口，与原生面板同源；
// 面板里只允许「读列表 / 查积分 / 切换」三类操作，删除、导入导出这类破坏性操作不得进入。
test('账号面板只走 daemon 现有接口，切换需要两步确认', () => {
  assert.ok(script.includes('id="acct-pill"'), '缺少账号胶囊');
  assert.ok(script.includes('id="wb-acct-pop"'), '缺少账号弹层');
  assert.match(script, /api\('\/api\/accounts'\)/);
  assert.match(script, /api\('\/api\/credits',/);
  assert.match(
    script,
    /api\('\/api\/switch', \{\s*method: 'POST', headers: \{ 'Content-Type': 'application\/json' \},\s*body: JSON\.stringify\(\{ uid, reload: true \}\),/,
  );
  for (const banned of ['/api/delete', '/api/accounts/export', '/api/accounts/import']) {
    assert.ok(!script.includes(banned), `账号面板不应调用 ${banned}`);
  }
  // 每次调用前都确认宿主提供了 api()，不能假定 splice 位置一定有这个函数
  assert.equal((script.match(/typeof api !== 'function'/g) || []).length, 5);

  // 两步确认：第一次点击只变按钮，第二次才真正切换；超时自动退回
  assert.ok(script.includes('data-acct-switch='));
  assert.ok(script.includes('class="a-switch confirm"'));
  assert.match(script, /if \(state\.acctConfirmUid === uid\) \{\s*performAcctSwitch\(uid\);\s*return;/);
  assert.match(script, /const ACCT_CONFIRM_TTL_MS = \d+;/);
  assert.match(script, /clearTimeout\(state\.acctConfirmTimer\);/);

  // 与另外两个弹层互斥；FAB 让位、Esc、外部点击都要覆盖账号弹层
  assert.match(script, /if \(state\.modelOpen\) \{\s*closeAcctPopover\(\);/);
  assert.match(script, /if \(state\.acctOpen\) closeAcctPopover\(\);\s*if \(state\.ctxPinned\) \{/);
  assert.match(script, /if \(state\.acctOpen && !path\.includes\(acctPop\) && !path\.includes\(ctxHost\)\) closeAcctPopover\(\);/);
  assert.match(script, /popStateObserver\.observe\(acctPop, \{ attributes: true, attributeFilter: \['class'\] \}\);/);
  assert.match(script, /acctPop\.classList\.contains\('open'\)/);

  // 面板内容每次整块重绘，事件必须绑在稳定的外层容器上做委托
  assert.match(script, /acctPop\.addEventListener\('click',/);

  // 切换失败必须还原状态并显示原因，否则切换按钮会永久消失
  assert.match(script, /state\.acctSwitching = null;\s*state\.acctError = '切换失败：'/);
});

// 从注入脚本里按函数名截出单个函数（花括号配对），用来直接执行纯逻辑函数。
function grabFn(name) {
  const start = script.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `脚本里找不到函数 ${name}`);
  const open = script.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < script.length; i++) {
    if (script[i] === '{') depth++;
    else if (script[i] === '}' && --depth === 0) return script.slice(start, i + 1);
  }
  throw new Error(`函数 ${name} 的花括号不配对`);
}

function loadAcctHelpers(state) {
  const constants = [
    script.match(/const ACCT_DAY_MS = [^;]+;/)[0],
    script.match(/const ACCT_LOGIN_WARN_DAYS = [^;]+;/)[0],
  ].join('\n');
  const fns = ['fmtCredits', 'acctExpiring24h', 'acctLoginState', 'acctCurrent', 'acctAlerts'].map(grabFn).join('\n');
  return new Function('state', 'Date', `${constants}\n${fns}\nreturn { acctLoginState, acctAlerts };`)(state, Date);
}

const HOUR = 3600000;

test('登录状态：失效、已过期、7 天内到期分别给出对应提醒', () => {
  const state = { acctData: { accounts: [], currentUid: '' } };
  const { acctLoginState } = loadAcctHelpers(state);
  const now = Date.now();

  assert.deepEqual(acctLoginState(null), { level: '', label: '' });
  assert.deepEqual(acctLoginState({ authValid: false, tokenExpiresAt: now + 20 * 24 * HOUR }), { level: 'bad', label: '需重新登录' });
  assert.equal(acctLoginState({ checkin: { code: 401 } }).level, 'bad');
  assert.equal(acctLoginState({ checkin: { code: 500, message: '登录身份过期' } }).level, 'bad');
  assert.equal(acctLoginState({ authValid: true, tokenExpiresAt: now - 1 }).label, '需重新登录');
  assert.equal(acctLoginState({ authValid: true, tokenExpiresAt: String(new Date(now - HOUR).toISOString()) }).level, 'bad');

  const days = acctLoginState({ authValid: true, tokenExpiresAt: now + 3 * 24 * HOUR });
  assert.equal(days.level, 'warn');
  assert.equal(days.label, '登录 3 天后过期');

  const hours = acctLoginState({ authValid: true, tokenExpiresAt: now + 10 * HOUR });
  assert.equal(hours.level, 'warn');
  assert.equal(hours.label, '登录 10 小时后过期');

  // tokenExpiresAt 为空或无法解析时不误报
  assert.equal(acctLoginState({ authValid: true, tokenExpiresAt: null }).level, '');
  assert.equal(acctLoginState({ authValid: true, tokenExpiresAt: 'not-a-date' }).level, '');
  assert.equal(acctLoginState({ authValid: true, tokenExpiresAt: now + 8 * 24 * HOUR }).level, '');
});

test('积分过期提醒：只统计 24 小时内到期的积分段', () => {
  const state = { acctData: { accounts: [], currentUid: '' } };
  const { acctAlerts } = loadAcctHelpers(state);
  const now = Date.now();
  const seg = (remaining, left) => ({ remaining, expiresAt: now + left });

  state.acctData = {
    currentUid: 'a',
    accounts: [
      { uid: 'a', tokenExpiresAt: now + 20 * 24 * HOUR, creditSegments: [seg(12.5, 3 * HOUR), seg(100, 5 * 24 * HOUR), seg(7, -HOUR), { remaining: 4 }] },
      { uid: 'b', tokenExpiresAt: now + 20 * 24 * HOUR, creditSegments: [seg(30, 23 * HOUR)] },
      { uid: 'c', authValid: false },
      { uid: 'd', tokenExpiresAt: now + 20 * 24 * HOUR, creditSegments: [seg(999, 3 * 24 * HOUR)] },
    ],
  };
  assert.deepEqual(JSON.parse(JSON.stringify(acctAlerts())), {
    level: 'warn',
    own: ['24 小时内过期 12.5 积分'],
    others: ['1 个账号需重新登录', '1 个账号有 30 积分将在 24 小时内过期'],
  });

  // 当前账号登录失效时提醒级别为 bad；没有其他提醒时不出现「其他账号」汇总
  state.acctData.accounts[0].authValid = false;
  state.acctData.accounts[1].creditSegments = [];
  state.acctData.accounts[2].authValid = true;
  state.acctData.accounts[2].tokenExpiresAt = now + 20 * 24 * HOUR;
  assert.deepEqual(JSON.parse(JSON.stringify(acctAlerts())), { level: 'bad', own: ['需重新登录', '24 小时内过期 12.5 积分'], others: [] });
});

test('账号面板：提醒、轮换候选、自动刷新积分与窄屏收起账号名', () => {
  // 胶囊上的提醒圆点，以及其他账号的提醒汇总
  assert.ok(script.includes('id="acct-flag"'), '缺少胶囊提醒圆点');
  assert.match(script, /flag\.className = 'acct-flag' \+ \(alerts\.level \?/);
  assert.ok(script.includes('class="a-banner'), '缺少其他账号提醒汇总');

  // 轮换候选只读展示，切换仍走两步确认
  assert.match(script, /api\('\/api\/accounts\/rotation-plan'\)/);
  assert.match(script, /function loadRotationPlan\(\)/);
  assert.ok(script.includes('正在计算轮换候选…'));
  assert.ok(script.includes('暂无可轮换的账号'));
  assert.match(script, /class="a-switch confirm" data-acct-switch="\$\{escapeHtml\(cand\.uid\)\}"/);

  // 定时任务同步开关：读写同一个接口
  assert.match(script, /api\('\/api\/automations\/auto-sync'\)/);
  assert.match(
    script,
    /api\('\/api\/automations\/auto-sync', \{\s*method: 'POST', headers: \{ 'Content-Type': 'application\/json' \},\s*body: JSON\.stringify\(\{ enabled: next \}\),/,
  );
  assert.ok(script.includes('id="a-auto-sync"'));
  assert.match(script, /const syncToggle = e\.target\.closest\?\.\('#a-auto-sync'\);/);
  // 设置失败要还原并显示原因
  assert.match(script, /state\.acctError = '同步定时任务设置失败：'/);

  // 打开面板时自动查一次积分，但两次自动查询有最小间隔
  assert.match(script, /const ACCT_AUTO_REFRESH_MS = \d+ \* 60 \* 1000;/);
  assert.match(script, /renderAcctCapsule\(\);\s*maybeAutoRefreshAcctCredits\(\);/);
  assert.match(script, /if \(Date\.now\(\) - state\.acctCreditRefreshedAt < ACCT_AUTO_REFRESH_MS\) return;/);

  // 窄屏：按输入框实际宽度判断，而不是窗口宽度
  assert.match(script, /toolbarRight\.closest\('\.cr-input-box'\)/);
  assert.match(script, /\.acct-pill\.is-compact \.acct-name \{ display: none; \}/);
  assert.match(script, /pill\.classList\.toggle\('is-compact', state\.acctCompact\);/);
  assert.match(script, /window\.addEventListener\('resize', onWinResize\);/);
  assert.match(script, /window\.removeEventListener\('resize', onWinResize\);/);

  // 仍然不得出现删除、导入导出
  for (const banned of ['/api/delete', '/api/accounts/export', '/api/accounts/import']) {
    assert.ok(!script.includes(banned), `账号面板不应调用 ${banned}`);
  }
});

test('账号面板里的手机号一律脱敏，提醒文字允许换行不被截断', () => {
  const constants = '';
  const fns = ['acctDisplay', 'acctMaskedPhone'].map(grabFn).join('\n');
  const { acctMaskedPhone } = new Function(`${constants}\n${fns}\nreturn { acctMaskedPhone };`)();

  assert.equal(acctMaskedPhone({ phone: '17898091818', nickname: '甲' }), '178****1818');
  assert.equal(acctMaskedPhone({ phone: '17898091818', nickname: '178****1818' }), '', '昵称已是脱敏号码时不重复显示');
  assert.equal(acctMaskedPhone({ phone: '8617898091818' }), '861****1818');
  assert.equal(acctMaskedPhone({ phone: '62', nickname: '乙' }), '62');
  assert.equal(acctMaskedPhone({ phone: '62' }), '', '没有昵称时显示名就是手机号本身，不重复显示');
  assert.equal(acctMaskedPhone({}), '');
  // 注入脚本里不得再用原始手机号拼面板文字
  assert.ok(!/escapeHtml\(a\.phone\)/.test(script));

  assert.match(capsuleSource, /\.a-meta \{[^}]*overflow-wrap:\s*anywhere/);
  assert.ok(!/\.a-meta \{[^}]*white-space:\s*nowrap/.test(capsuleSource), '账号行小字不应禁止换行');
  assert.match(capsuleSource, /\.a-plan-main \{[^}]*overflow-wrap:\s*anywhere/);
});
