'use strict';

/**
 * wb-capsule UI 层（MIT，源自 projects/wb-capsule/src/ui_script.mjs v1.6.6），
 * 已按 workdaddy 的注入链路重写：
 *
 *  1. 不再自建 CDP 连接与独立 daemon。daemon.js 的 buildInjectScript() 会把
 *     buildCapsuleUiModule().script 作为表达式 splice 到 inject.js 的 build() 闭包内
 *     （锚点 `return { destroy: lifecycle.destroy, alive: lifecycle.alive };`），
 *     因此可以直接复用 registerDisposer / listen / mountPersistentOverlay。
 *  2. 清理不再依赖 capsule 自己的 daemon，而是注册成 workdaddy 的 disposer，
 *     随 window.__wbsWidget.destroy() 一起回收，重复注入不会叠加。
 *  3. 原生模型选择器不再压成 1px：workdaddy 的 automation-model.js 依赖
 *     `button.cr-model-selector__trigger` 的几何尺寸与 innerText 做切换确认。
 *  4. 页面级 MutationObserver 加 rAF 节流。workdaddy 已把「每批 mutation 同步全量扫描」
 *     列为切会话卡死的主因，capsule 原实现是同步 ensureMounted()。
 *  5. 弹层打开期间通过 workdaddy:capsule-popover 事件让右下角 FAB 让位。
 *
 * 保留的 3 个页面全局钩子（外部契约）：
 *   __wbCapsuleUpdate / __wbCapsuleCleanup / __wbCapsuleVersion
 *
 * 已按「独立二开」裁剪掉的两块（原 capsule 能力，不再需要）：
 *   - 点阵动效（dither-ocean / dither-lines、Bayer 4x4 渲染、切换时的 sweep 扫光、顶部 banner）
 *   - 自更新入口（底栏「更新」按钮、模型按钮上的更新徽标、__wbCapsuleUpdateMeta / __wbCapsuleAction 上行）
 *   动效只保留 nebula（星云流光）/ static（极简静态）。
 *
 * 二开新增（原 capsule 没有）：账号胶囊 + 账号面板。
 *   数据全部走 workdaddy daemon 的现有接口，与原生面板同源：
 *   GET  /api/accounts  账号列表 + 当前账号（胶囊常驻显示，面板打开时刷新）
 *   POST /api/credits  手动刷新某个账号的积分
 *   POST /api/switch   切换账号（两步确认；reload:true 由 daemon 负责刷新页面）
 *   capsule 被 splice 在 inject.js 的 build() 闭包末尾，因此可以直接复用同作用域的 api()。
 *
 * 另有 1 个只读标识 __wbCapsuleInstance：每次全新安装（不是复用）生成一个随机值。
 * daemon 靠它判断「页面里的 UI 是不是换了新实例」——单看 __wbCapsuleVersion 不够，
 * 客户端重启后版本号不变，但页面已经是全新的，旧的状态推送会被签名去重吃掉。
 */

const UI_VERSION = 'wb-capsule-1.6.7';

function buildCapsuleUiModule() {
  const script = `(() => {
    const VERSION = ${JSON.stringify(UI_VERSION)};
    if (window.__wbCapsuleVersion === VERSION && window.__wbCapsuleUpdate && window.__wbCapsuleCleanup) {
      return { version: VERSION, cleanup: window.__wbCapsuleCleanup, reused: true };
    }
    if (window.__wbCapsuleCleanup) {
      try { window.__wbCapsuleCleanup(); } catch {}
    }

    const THEME_STORAGE_KEY = 'wb-capsule:slider-theme';
    const EFFECT_STORAGE_KEY = 'wb-capsule:effect-style';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let savedEffect = localStorage.getItem(EFFECT_STORAGE_KEY);
    const preferredEffect = () => savedEffect || (reducedMotion.matches ? 'static' : 'nebula');
    const SKIN_STORAGE_KEY = 'wb-capsule:card-skin';
    const FILTER_MODE_KEY = 'wb-capsule:filter-compact';
    // 思考强度区域的两种版式：图标滑轨 + 值胶囊（默认）/ 单行紧凑滑块。
    // 两者共用同一套滑块几何（THUMB_R / THUMB_D），只换头部与值的呈现，避免两套常量导致落点偏移。
    const EFFORT_LAYOUT_KEY = 'wb-capsule:effort-layout';
    const EFFORT_LAYOUTS = [
      { id: 'icon', label: '图标滑轨' },
      { id: 'compact', label: '紧凑滑块' },
    ];
    const preferredEffortLayout = () => (localStorage.getItem(EFFORT_LAYOUT_KEY) === 'compact' ? 'compact' : 'icon');
    const CARD_SKINS = [
      { id: 'obsidian', label: '曜石暗夜', icon: '◆' },
      { id: 'frosted', label: '毛玻璃', icon: '❖' },
      { id: 'cyber', label: '赛博霓虹', icon: '⚡' },
      { id: 'terminal', label: '复古终端', icon: '⌘' },
    ];
    const EFFECT_STYLES = [
      { id: 'nebula', label: '星云流光', icon: '✦' },
      { id: 'static', label: '极简静态', icon: '◌' },
    ];
    const SLIDER_THEMES = [
      { id: 'auto', label: '跟随模型' },
      { id: 'rose', label: '粉紫星云', accent: '#f45b84', grad: 'linear-gradient(90deg, #5b1030 0%, #9d174d 45%, #e11d62 82%, #fb7185 100%)', glow: 'rgba(244, 91, 132, 0.38)' },
      { id: 'cyan', label: '极光青蓝', accent: '#38bdf8', grad: 'linear-gradient(90deg, #0c2d48 0%, #0369a1 48%, #0ea5e9 82%, #7dd3fc 100%)', glow: 'rgba(56, 189, 248, 0.36)' },
      { id: 'emerald', label: '赛博翠绿', accent: '#34d399', grad: 'linear-gradient(90deg, #052e22 0%, #047857 48%, #10b981 82%, #6ee7b7 100%)', glow: 'rgba(16, 185, 129, 0.36)' },
      { id: 'amber', label: '暖橙星芒', accent: '#f59e0b', grad: 'linear-gradient(90deg, #451a03 0%, #b45309 48%, #ea580c 82%, #fbbf24 100%)', glow: 'rgba(245, 158, 11, 0.36)' },
      { id: 'violet', label: '星云紫罗兰', accent: '#a855f7', grad: 'linear-gradient(90deg, #2e1065 0%, #6d28d9 48%, #9333ea 82%, #c084fc 100%)', glow: 'rgba(168, 85, 247, 0.38)' },
    ];

    const EFFORT_LABELS = {
      off: 'Off',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'XHigh',
      max: 'Max',
    };

    const state = {
      telemetry: null,
      ctxPinned: false,
      ctxHover: false,
      modelOpen: false,
      sliderTheme: localStorage.getItem(THEME_STORAGE_KEY) || 'auto',
      effectStyle: preferredEffect(),
      cardSkin: localStorage.getItem(SKIN_STORAGE_KEY) || 'obsidian',
      compactList: localStorage.getItem(FILTER_MODE_KEY) === '1',
      effortLayout: preferredEffortLayout(),
      // 账号面板（二开新增）
      acctOpen: false,
      acctData: null,
      acctLoadedAt: 0,
      acctLoadPromise: null,
      acctCreditState: {},
      acctRefreshing: false,
      acctConfirmUid: null,
      acctConfirmTimer: null,
      acctSwitching: null,
      acctError: '',
      // 轮换候选（只读，来自 daemon 的本地积分缓存）
      acctPlan: null,
      acctPlanError: false,
      acctPlanLoading: false,
      // 定时任务同步开关：null 表示尚未读到
      acctAutoSync: null,
      acctAutoSyncBusy: false,
      // 上一次向官方接口查询积分的时间；打开面板时超过间隔才自动查一次
      acctCreditRefreshedAt: 0,
      // 工具栏放不下时收起账号名，只留积分
      acctCompact: false,
      // 展开状态下量到的账号名宽度，收起后靠它判断何时能重新展开
      acctNameWidth: 0,
      // 上一次尝试拉取账号的时间：daemon 未就绪时首次拉取会失败，
      // 之后由 ensureMounted 随 DOM 变化按最小间隔自动重试，直到成功
      acctAttemptAt: 0,
      closeTimer: null,
      dragging: false,
      dragValueIndex: null,
      nativeOpen: false,
      hoveredModelDesc: '',
      lastScrollModelId: null,
      lastEffortByModel: {},
      pendingWin: null,
      winThumbPos: { modelId: null, left: null, width: null },
      winSyncTimer: null,
    };

    function modelPalette(id = '', name = '') {
      const s = (id + ' ' + name).toLowerCase();
      if (/deepseek|v4-pro/.test(s)) {
        return { dot: '#f43f74', text: '#f47296', grad: 'linear-gradient(90deg, #5b1030 0%, #9d174d 45%, #e11d62 82%, #fb7185 100%)', glow: 'rgba(244, 63, 116, 0.38)' };
      }
      if (/claude|opus|sonnet/.test(s)) {
        return { dot: '#e07a47', text: '#ee9264', grad: 'linear-gradient(90deg, #4c1d0d 0%, #9a3412 48%, #ea580c 82%, #fb923c 100%)', glow: 'rgba(234, 88, 12, 0.36)' };
      }
      if (/minimax|m4|m3/.test(s)) {
        return { dot: '#a855f7', text: '#c084fc', grad: 'linear-gradient(90deg, #2e1065 0%, #6d28d9 48%, #9333ea 82%, #c084fc 100%)', glow: 'rgba(168, 85, 247, 0.38)' };
      }
      if (/kimi/.test(s)) {
        return { dot: '#38bdf8', text: '#67d2ff', grad: 'linear-gradient(90deg, #0c2d48 0%, #0369a1 48%, #0ea5e9 82%, #7dd3fc 100%)', glow: 'rgba(56, 189, 248, 0.36)' };
      }
      if (/hy4|hunyuan/.test(s)) {
        return { dot: '#10b981', text: '#34d399', grad: 'linear-gradient(90deg, #064e3b 0%, #047857 48%, #10b981 82%, #6ee7b7 100%)', glow: 'rgba(16, 185, 129, 0.34)' };
      }
      if (/glm|qwen|step|mimo|space/.test(s)) {
        return { dot: '#f59e0b', text: '#fbbf24', grad: 'linear-gradient(90deg, #451a03 0%, #b45309 48%, #d97706 82%, #fbbf24 100%)', glow: 'rgba(245, 158, 11, 0.36)' };
      }
      if (/fast|balanced|deep|auto/.test(s)) {
        return { dot: '#60a5fa', text: '#93c5fd', grad: 'linear-gradient(90deg, #172554 0%, #1d4ed8 48%, #3b82f6 82%, #93c5fd 100%)', glow: 'rgba(59, 130, 246, 0.36)' };
      }
      return { dot: '#f43f74', text: '#f47296', grad: 'linear-gradient(90deg, #5b1030 0%, #9d174d 45%, #e11d62 82%, #fb7185 100%)', glow: 'rgba(244, 63, 116, 0.38)' };
    }

    function activeSliderPalette(model) {
      const custom = SLIDER_THEMES.find(t => t.id === state.sliderTheme && t.id !== 'auto');
      if (custom) return { dot: custom.accent, text: custom.accent, grad: custom.grad, glow: custom.glow };
      return modelPalette(model?.id, model?.name);
    }

    function fmtTokens(n) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0';
      if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 1 : 2).replace(/\\.?0+$/, '') + 'M';
      if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\\.0$/, '') + 'K';
      return String(Math.round(n));
    }

    function fmtWindow(n) {
      if (!n) return '';
      if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1) + 'M';
      return Math.round(n / 1e3) + 'K';
    }

    function escapeHtml(s) {
      return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function isLightTheme() {
      const el = document.querySelector('.cr-theme') || document.documentElement;
      const dt = el.getAttribute('data-theme') || el.getAttribute('data-cr-theme') || '';
      if (dt === 'light') return true;
      if (dt === 'dark') return false;
      const bg = getComputedStyle(document.body).backgroundColor || '';
      const m = bg.match(/\\d+/g);
      if (m && m.length >= 3) return (Number(m[0]) * 0.299 + Number(m[1]) * 0.587 + Number(m[2]) * 0.114) > 140;
      return false;
    }

    // Read both ModelSelectorImpl provider AND InputBoxStore (for full native state sync!)
    function getModelContext() {
      const trigger = document.querySelector('.cr-model-selector__trigger');
      if (!trigger) return { trigger: null, provider: null, store: null, draftModel: null };
      const fk = Object.keys(trigger).find(k => k.startsWith('__reactFiber$'));
      let cur = fk ? trigger[fk] : null;
      let provider = null;
      let store = null;
      for (let i = 0; i < 48 && cur; i++, cur = cur.return) {
        const p = cur.memoizedProps;
        if (!provider && p?.provider && Array.isArray(p.provider.options)) {
          provider = p.provider;
        }
        if (!store && p?.value?.api && typeof p.value.api.setModel === 'function') {
          store = p.value;
        }
        if (provider && store) break;
      }
      let draftModel = null;
      try {
        draftModel = store?.api?.getDraft?.()?.selections?.model || null;
      } catch {}
      return { trigger, provider, store, draftModel };
    }

    function collectOptions(provider) {
      if (!provider) return [];
      const list = [...(provider.options || [])];
      if (Array.isArray(provider.groupMenuItems)) {
        for (const gm of provider.groupMenuItems) {
          if (Array.isArray(gm.items)) list.push(...gm.items);
          else if (Array.isArray(gm.options)) list.push(...gm.options);
        }
      }
      return list;
    }

    function resolveActiveSelection(provider, draftModel) {
      const opts = collectOptions(provider);
      const selId = draftModel?.id || provider?.selectedModel?.id;
      const opt = opts.find(o => o.id === selId) || opts[0] || null;
      const sel = (draftModel && draftModel.id === opt?.id)
        ? draftModel
        : (provider?.selectedModel && provider.selectedModel.id === opt?.id ? provider.selectedModel : null);
      return { opts, opt, sel };
    }

    function defaultIsThinking(opt) {
      if (!opt) return false;
      if (typeof opt.isThinking === 'boolean') return opt.isThinking;
      if (opt.onlyReasoning) return true;
      return Boolean(opt.supportsReasoning);
    }

    function getEffortSteps(opt) {
      if (!opt) return [];
      const steps = [];
      if (opt.canDisableThinking) steps.push('off');
      const supported = Array.isArray(opt.supportedEfforts) && opt.supportedEfforts.length
        ? opt.supportedEfforts
        : (opt.supportsReasoning ? [opt.reasoningEffort || opt.defaultEffort || 'high'] : []);
      for (const e of supported) {
        if (e && !steps.includes(e)) steps.push(e);
      }
      return steps;
    }

    function getCurrentEffort(opt, sel) {
      if (!opt) return null;
      const isThinking = sel?.id === opt.id && typeof sel.isThinking === 'boolean'
        ? sel.isThinking
        : defaultIsThinking(opt);
      if (opt.canDisableThinking && isThinking === false) return 'off';
      if (!opt.supportsReasoning && !(Array.isArray(opt.supportedEfforts) && opt.supportedEfforts.length)) return null;
      return (sel?.id === opt.id ? sel.reasoningEffort : null) || opt.reasoningEffort || opt.defaultEffort || 'high';
    }

    function buildModelSelection(opt, isThinking, reasoningEffort) {
      const think = opt.canDisableThinking ? Boolean(isThinking) : Boolean(opt.supportsReasoning || opt.onlyReasoning || isThinking);
      const eff = think
        ? (reasoningEffort && reasoningEffort !== 'off' ? reasoningEffort : (opt.reasoningEffort || opt.defaultEffort || 'high'))
        : undefined;
      const out = {
        id: opt.id,
        name: opt.name,
        isThinking: think,
      };
      if (eff) out.reasoningEffort = eff;
      return out;
    }

    // Exact match to WorkBuddy native ModelSelectorImpl handlers (zero duplicate async callbacks!)
    function commitSelectModel(ctx, opt) {
      if (!ctx?.provider || !opt || opt.disabled) return;
      const think = defaultIsThinking(opt);
      const eff = state.lastEffortByModel[opt.id] || opt.reasoningEffort || opt.defaultEffort || (think ? 'high' : undefined);
      const selObj = buildModelSelection(opt, think, eff);
      ctx.store?.api?.setModel?.(selObj);
      ctx.provider.onChange?.(selObj);
    }

    function commitEffortStep(ctx, opt, step) {
      if (!ctx?.provider || !opt || !step) return;
      if (step === 'off') {
        commitThinkingToggle(ctx, opt, false);
      } else {
        state.lastEffortByModel[opt.id] = step;
        const selObj = buildModelSelection(opt, true, step);
        ctx.store?.api?.setModel?.(selObj);
        ctx.provider.onChange?.(selObj);
      }
    }

    function commitThinkingToggle(ctx, opt, enabled) {
      if (!ctx?.provider || !opt || !opt.canDisableThinking) return;
      const prevEff = ctx.draftModel?.id === opt.id
        ? (ctx.draftModel.reasoningEffort || state.lastEffortByModel[opt.id] || opt.reasoningEffort || opt.defaultEffort || 'high')
        : (state.lastEffortByModel[opt.id] || opt.reasoningEffort || opt.defaultEffort || 'high');
      if (!enabled && prevEff && prevEff !== 'off') {
        state.lastEffortByModel[opt.id] = prevEff;
      }
      const selObj = buildModelSelection(opt, Boolean(enabled), prevEff);
      ctx.store?.api?.setModel?.(selObj);
      ctx.provider.onChange?.(selObj);
    }

    function commitContextWindow(ctx, opt, winSize) {
      if (!ctx?.provider || !opt || !Number.isFinite(winSize)) return;
      state.pendingWin = { id: opt.id, win: winSize, until: Date.now() + 1200 };
      if (ctx.draftModel?.id !== opt.id) {
        const selObj = buildModelSelection(opt, defaultIsThinking(opt), opt.reasoningEffort || opt.defaultEffort);
        ctx.store?.api?.setModel?.(selObj);
        ctx.provider.onChange?.(selObj);
      }
      ctx.provider.onContextWindowChange?.(opt.id, winSize);
    }

    function refreshModelUiNow() {
      renderModelCapsuleButton();
      if (state.modelOpen) renderModelPopover(false);
      setTimeout(() => {
        renderModelCapsuleButton();
        if (state.modelOpen) renderModelPopover(false);
      }, 120);
    }

    // Global CSS for non-destructive hiding of native trigger
    const GLOBAL_STYLE_ID = 'wb-capsule-global-style';
    let globalStyle = document.getElementById(GLOBAL_STYLE_ID);
    if (!globalStyle) {
      globalStyle = document.createElement('style');
      globalStyle.id = GLOBAL_STYLE_ID;
      document.head.appendChild(globalStyle);
    }
    globalStyle.textContent = [
      // 原生 trigger 保留真实尺寸、仅透明且不接收指针事件。
      // workdaddy 的 automation-model.js 依赖 button.cr-model-selector__trigger 的
      // getBoundingClientRect().width/height > 0 与 innerText 做模型切换确认，
      // 压成 1px 会把这些判据推到边缘行为（客户端改版即断）。
      '.cr-model-selector.wb-capsule-enhanced > .cr-model-selector__trigger { position: absolute !important; inset: 0 !important; width: 100% !important; height: 100% !important; min-width: 24px !important; min-height: 24px !important; margin: 0 !important; opacity: 0 !important; pointer-events: none !important; overflow: hidden !important; z-index: 0 !important; }',
      '.cr-model-selector.wb-capsule-enhanced { display: inline-flex !important; align-items: center !important; position: relative !important; min-width: 24px !important; min-height: 24px !important; }',
      '.cr-model-selector.wb-capsule-enhanced > #wb-capsule-model-host { position: relative !important; z-index: 1 !important; }',
    ].join('\\n');

    // Floating portal host
    const PORTAL_ID = 'wb-capsule-portal-host';
    let portalHost = document.getElementById(PORTAL_ID);
    if (portalHost) portalHost.remove();
    portalHost = document.createElement('div');
    portalHost.id = PORTAL_ID;
    portalHost.style.cssText = 'position:fixed;inset:0;z-index:2147483640;pointer-events:none;';
    const portalShadow = portalHost.attachShadow({ mode: 'open' });
    document.body.appendChild(portalHost);

    const SHARED_CSS = \`
      :host {
        --wb-font: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Hiragino Sans GB", sans-serif;
        --wb-bg: #1c1d21;
        --wb-bg-hover: rgba(255, 255, 255, 0.07);
        --wb-bg-active: rgba(255, 255, 255, 0.105);
        --wb-border: rgba(255, 255, 255, 0.12);
        --wb-hairline: rgba(255, 255, 255, 0.09);
        --wb-ink-1: rgba(244, 244, 245, 0.92);
        --wb-ink-2: rgba(244, 244, 245, 0.62);
        --wb-ink-3: rgba(244, 244, 245, 0.44);
        --wb-track: rgba(255, 255, 255, 0.10);
        --wb-shadow: 0 14px 38px rgba(0, 0, 0, 0.56), 0 2px 10px rgba(0, 0, 0, 0.35);
        font-family: var(--wb-font);
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
        text-rendering: optimizeLegibility;
      }
      :host([data-theme="light"]) {
        --wb-bg: #ffffff;
        --wb-bg-hover: rgba(15, 23, 42, 0.055);
        --wb-bg-active: rgba(15, 23, 42, 0.09);
        --wb-border: rgba(15, 23, 42, 0.12);
        --wb-hairline: rgba(15, 23, 42, 0.08);
        --wb-ink-1: rgba(15, 23, 42, 0.92);
        --wb-ink-2: rgba(15, 23, 42, 0.62);
        --wb-ink-3: #475569;
        --wb-track: rgba(15, 23, 42, 0.09);
        --wb-shadow: 0 12px 32px rgba(15, 23, 42, 0.16), 0 2px 8px rgba(15, 23, 42, 0.08);
      }
      /* Card Skins */
      :host([data-skin="frosted"]) {
        --wb-bg: rgba(24, 26, 33, 0.72);
        --wb-border: rgba(255, 255, 255, 0.22);
        --wb-hairline: rgba(255, 255, 255, 0.12);
        --wb-shadow: 0 18px 46px rgba(0, 0, 0, 0.50), inset 0 1px 0 rgba(255, 255, 255, 0.18);
      }
      :host([data-theme="light"][data-skin="frosted"]) {
        --wb-bg: rgba(255, 255, 255, 0.76);
        --wb-border: rgba(15, 23, 42, 0.16);
        --wb-shadow: 0 16px 40px rgba(15, 23, 42, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.9);
      }
      :host([data-skin="cyber"]) {
        --wb-bg: linear-gradient(165deg, rgba(16, 19, 32, 0.96) 0%, rgba(11, 13, 22, 0.98) 100%);
        --wb-border: color-mix(in srgb, var(--wb-accent, #f43f74) 48%, rgba(255, 255, 255, 0.14));
        --wb-hairline: color-mix(in srgb, var(--wb-accent, #f43f74) 18%, rgba(255, 255, 255, 0.08));
        --wb-shadow: 0 14px 40px rgba(0, 0, 0, 0.65), 0 0 22px color-mix(in srgb, var(--wb-accent, #f43f74) 24%, transparent);
      }
      :host([data-theme="light"][data-skin="cyber"]) {
        --wb-bg: linear-gradient(165deg, rgba(250, 252, 255, 0.97) 0%, rgba(242, 246, 255, 0.98) 100%);
        --wb-border: color-mix(in srgb, var(--wb-accent, #f43f74) 44%, rgba(15, 23, 42, 0.12));
        --wb-shadow: 0 12px 32px rgba(15, 23, 42, 0.14), 0 0 18px color-mix(in srgb, var(--wb-accent, #f43f74) 16%, transparent);
      }
      :host([data-skin="terminal"]) {
        --wb-bg: #0b110e;
        --wb-bg-hover: rgba(52, 211, 153, 0.10);
        --wb-bg-active: rgba(52, 211, 153, 0.16);
        --wb-border: rgba(52, 211, 153, 0.34);
        --wb-hairline: rgba(52, 211, 153, 0.16);
        --wb-ink-1: rgba(218, 252, 236, 0.94);
        --wb-ink-2: rgba(152, 224, 192, 0.70);
        --wb-ink-3: rgba(110, 184, 152, 0.50);
        --wb-shadow: 0 14px 36px rgba(0, 0, 0, 0.72), 0 0 18px rgba(16, 185, 129, 0.16);
      }
      :host([data-theme="light"][data-skin="terminal"]) {
        --wb-bg: #f3faf6;
        --wb-border: rgba(5, 150, 105, 0.32);
        --wb-hairline: rgba(5, 150, 105, 0.14);
        --wb-ink-1: rgba(6, 54, 40, 0.94);
        --wb-ink-2: rgba(6, 78, 59, 0.68);
        --wb-ink-3: #355d50;
      }
      * { box-sizing: border-box; }
    \`;

    portalShadow.innerHTML = \`
      <style>
        \${SHARED_CSS}
        .pop {
          position: fixed;
          pointer-events: auto;
          background: var(--wb-bg);
          border: 1px solid var(--wb-border);
          border-radius: 12px;
          box-shadow: var(--wb-shadow);
          color: var(--wb-ink-2);
          font-size: 12.5px;
          line-height: 1.4;
          display: none;
          animation: wbPopIn 140ms cubic-bezier(0.22, 1, 0.36, 1);
          backdrop-filter: blur(22px) saturate(1.25);
          -webkit-backdrop-filter: blur(22px) saturate(1.25);
          overflow: hidden;
          transform-style: preserve-3d;
          transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
          will-change: transform;
        }
        :host([data-skin="terminal"]) .pop::before {
          content: "";
          position: absolute;
          inset: 0;
          background: repeating-linear-gradient(0deg, rgba(52, 211, 153, 0.035) 0px, rgba(52, 211, 153, 0.035) 1px, transparent 1px, transparent 3px);
          pointer-events: none;
          z-index: 0;
        }
        :host([data-skin="terminal"]) .pop > * { position: relative; z-index: 1; }
        :host([data-skin="cyber"]) .pop::before {
          content: "";
          position: absolute;
          top: 0; left: 12%; right: 12%; height: 1px;
          background: linear-gradient(90deg, transparent, var(--wb-accent, #f43f74), transparent);
          opacity: 0.85;
          pointer-events: none;
        }
        .pop.open { display: block; }
        .pop-body { display: flex; flex-direction: column; min-height: 0; width: 100%; }
        .model-pop.open { display: flex; flex-direction: column; }
        .model-pop .pop-body { flex: 1 1 auto; min-height: 0; }
        .ctx-pop { max-height: calc(100vh - 20px); overflow-y: auto; }
        .model-pop { max-height: calc(100vh - 20px); }
        .m-top-bar, .m-desc-line, .m-win-bar, .m-effort-sec, .m-fx-row, .m-foot-tools { flex: none; }
        @keyframes wbPopIn {
          from { opacity: 0; transform: translateY(5px) scale(0.985); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        /* Context Popover */
        .ctx-pop { width: 280px; padding: 12px 14px; font-variant-numeric: tabular-nums; }
        .ctx-metrics { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 12px; margin: 2px 0 9px; }
        .ctx-metric { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
        .ctx-metric + .ctx-metric { border-inline-start: 1px solid var(--wb-hairline); padding-inline-start: 12px; }
        .ctx-metric-label, .ctx-metric-detail { color: var(--wb-ink-2); font-size: 12px; }
        .ctx-metric-value { color: var(--wb-ink-1); font-weight: 650; font-size: 22px; line-height: 1.2; }
        .ctx-metric-value.cold { text-decoration: line-through; }
        .ctx-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .ctx-cache-status { display: inline-flex; align-items: center; font-size: 12px; }
        .ctx-sub-row { display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--wb-ink-2); font-variant-numeric: tabular-nums; }
        .ctx-sub-val { color: var(--wb-ink-1); font-weight: 500; }
        .ctx-used-line { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 3px; }
        .ctx-used-pct { font-size: 13px; font-weight: 600; color: var(--wb-ink-1); font-variant-numeric: tabular-nums; }
        .ctx-used-label { font-size: 12.5px; color: var(--wb-ink-2); margin-left: 4px; }
        .ctx-frac { font-size: 12.5px; color: var(--wb-ink-2); font-variant-numeric: tabular-nums; }
        .ctx-rem-line { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: var(--wb-ink-3); margin-bottom: 8px; font-variant-numeric: tabular-nums; }
        .ctx-track { width: 100%; height: 5px; border-radius: 999px; background: var(--wb-track); display: flex; gap: 1.5px; overflow: hidden; margin-bottom: 10px; }
        .ctx-seg { height: 100%; border-radius: 999px; transition: width 220ms ease; }
        .ctx-list { display: grid; grid-template-columns: 7px minmax(0, 1fr) auto auto; align-items: center; column-gap: 8px; row-gap: 7px; }
        .ctx-dot { width: 7px; height: 7px; border-radius: 50%; }
        .ctx-cat-label { font-size: 12.5px; color: var(--wb-ink-2); }
        .ctx-cat-pct { font-size: 12px; color: var(--wb-ink-3); text-align: right; font-variant-numeric: tabular-nums; margin-right: 4px; }
        .ctx-cat-val { font-size: 12.5px; font-weight: 500; color: var(--wb-ink-1); text-align: right; font-variant-numeric: tabular-nums; }
        .ctx-foot { margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--wb-hairline); display: flex; align-items: baseline; justify-content: space-between; font-size: 12px; color: var(--wb-ink-2); font-variant-numeric: tabular-nums; }
        .ctx-speed-val { font-size: 12.5px; font-weight: 500; color: var(--wb-ink-1); }
        .ctx-speed-avg { color: var(--wb-ink-2); font-weight: 400; font-size: 11.5px; margin-left: 4px; }
        .ctx-empty { font-size: 12px; color: var(--wb-ink-3); padding: 4px 0 2px; }

        /* 账号面板（二开新增）：账号 / 积分 / 切换 */
        .acct-pop { width: 304px; padding: 8px; border-radius: 14px; max-height: calc(100vh - 20px); }
        .acct-pop.open { display: flex; flex-direction: column; }
        .acct-pop .pop-body { flex: 1 1 auto; min-height: 0; }
        .a-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 2px 4px 8px; flex: none; }
        .a-head-left { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
        .a-title { font-size: 12.5px; font-weight: 650; color: var(--wb-ink-1); white-space: nowrap; }
        .a-sub { font-size: 11px; color: var(--wb-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
        .a-refresh {
          appearance: none; border: 1px solid var(--wb-hairline); background: var(--wb-bg-hover);
          color: var(--wb-ink-2); font-family: inherit; font-size: 11px; padding: 3px 9px;
          border-radius: 999px; cursor: pointer; white-space: nowrap; flex: none;
          transition: background 120ms ease, color 120ms ease;
        }
        .a-refresh:hover { background: var(--wb-bg-active); color: var(--wb-ink-1); }
        .a-refresh:disabled { opacity: 0.55; cursor: default; }
        .a-list { display: flex; flex-direction: column; gap: 4px; overflow-y: auto; min-height: 0; max-height: 372px; }
        .a-row {
          display: flex; align-items: center; gap: 9px; padding: 7px 8px;
          border-radius: 10px; border: 1px solid transparent;
        }
        .a-row:not(.is-current):hover { background: var(--wb-bg-hover); }
        .a-row.is-current { background: var(--wb-bg-hover); border-color: var(--wb-hairline); }
        .a-avatar {
          width: 26px; height: 26px; border-radius: 50%; flex: none;
          display: inline-flex; align-items: center; justify-content: center;
          font-size: 12px; font-weight: 650; color: var(--wb-ink-1);
          background: var(--wb-bg-active); border: 1px solid var(--wb-hairline);
        }
        .a-row.is-current .a-avatar { border-color: color-mix(in srgb, var(--wb-accent, #f43f74) 55%, var(--wb-border)); }
        .a-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
        .a-name { font-size: 12.5px; font-weight: 600; color: var(--wb-ink-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        /* 小字允许换行：登录失效、积分即将过期这些提醒不能被省略号截掉 */
        .a-meta { font-size: 11px; color: var(--wb-ink-3); line-height: 1.4; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
        .a-meta b { font-weight: 650; color: var(--wb-ink-2); }
        .a-warn { color: #e5a00d; }
        .a-bad { color: #f45b69; }
        .a-action { flex: none; }
        .a-cur {
          font-size: 10.5px; font-weight: 600; color: var(--wb-accent, #f43f74);
          padding: 2px 8px; border-radius: 999px; white-space: nowrap;
          border: 1px solid color-mix(in srgb, var(--wb-accent, #f43f74) 45%, var(--wb-border));
        }
        .a-switch {
          appearance: none; border: 1px solid var(--wb-border); background: transparent;
          color: var(--wb-ink-2); font-family: inherit; font-size: 11px; font-weight: 500;
          padding: 3px 10px; border-radius: 999px; cursor: pointer; white-space: nowrap;
          transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
        }
        .a-switch:hover { background: var(--wb-bg-active); color: var(--wb-ink-1); }
        .a-switch.confirm { background: #e5a00d; border-color: #e5a00d; color: #1c1d21; font-weight: 650; }
        .a-hint { font-size: 11.5px; color: var(--wb-ink-3); padding: 8px 4px; text-align: center; }
        .a-foot {
          margin-top: 6px; padding: 6px 4px 0; border-top: 1px solid var(--wb-hairline);
          font-size: 11px; color: var(--wb-ink-3); display: flex; align-items: center;
          justify-content: space-between; gap: 6px; flex: none;
        }
        .a-foot .a-bad { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        /* 其他账号的提醒（登录失效 / 积分即将过期），当前账号的提醒在它自己那一行和胶囊上 */
        .a-banner {
          display: flex; align-items: flex-start; gap: 6px; margin-bottom: 6px; padding: 6px 8px;
          border-radius: 9px; font-size: 11.5px; line-height: 1.45; color: var(--wb-ink-1);
          background: color-mix(in srgb, #e5a00d 12%, transparent);
          border: 1px solid color-mix(in srgb, #e5a00d 35%, transparent);
        }
        .a-banner.is-bad {
          background: color-mix(in srgb, #f45b69 12%, transparent);
          border-color: color-mix(in srgb, #f45b69 38%, transparent);
        }
        .a-banner svg { width: 13px; height: 13px; flex: none; margin-top: 1px; color: #e5a00d; }
        .a-banner.is-bad svg { color: #f45b69; }
        .a-banner b { font-weight: 650; }
        /* 轮换候选：只展示候选账号，不自动切换 */
        .a-plan {
          display: flex; align-items: center; gap: 8px; margin-bottom: 6px; padding: 6px 8px;
          border-radius: 10px; border: 1px dashed var(--wb-border);
          font-size: 11.5px; color: var(--wb-ink-2);
        }
        .a-plan svg { width: 13px; height: 13px; flex: none; opacity: 0.75; }
        .a-plan-main { flex: 1 1 auto; min-width: 0; line-height: 1.45; overflow-wrap: anywhere; }
        .a-plan-main b { color: var(--wb-ink-1); font-weight: 600; }
        .a-plan .a-switch { padding: 2px 9px; }
        /* 定时任务同步开关 */
        .a-setting {
          display: flex; align-items: center; justify-content: space-between; gap: 8px; flex: none;
          margin-top: 4px; padding: 6px 8px; border-radius: 10px;
        }
        .a-setting:hover { background: var(--wb-bg-hover); }
        .a-setting-label { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
        .a-setting-label b { font-size: 12px; font-weight: 600; color: var(--wb-ink-1); white-space: nowrap; }
        .a-setting-label small { font-size: 11px; color: var(--wb-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .a-toggle {
          appearance: none; position: relative; flex: none; width: 30px; height: 17px; border-radius: 999px;
          background: var(--wb-track); border: 1px solid var(--wb-border); cursor: pointer;
          transition: background 150ms ease;
        }
        .a-toggle::after {
          content: ""; position: absolute; top: 1px; left: 1px; width: 13px; height: 13px;
          border-radius: 50%; background: #fff; transition: transform 150ms ease;
        }
        .a-toggle[aria-checked="true"] { background: #3b82f6; border-color: transparent; }
        .a-toggle[aria-checked="true"]::after { transform: translateX(13px); }
        .a-toggle:disabled { opacity: 0.5; cursor: default; }
        .a-toggle:focus-visible, #a-auto-sync:focus-visible {
          outline: 1.5px solid color-mix(in srgb, var(--wb-accent, #38bdf8) 72%, #ffffff);
          outline-offset: 1px;
        }
        .a-refresh:focus-visible, .a-switch:focus-visible, .acct-pill:focus-visible {
          outline: 1.5px solid color-mix(in srgb, var(--wb-accent, #38bdf8) 72%, #ffffff);
          outline-offset: 1px;
        }

        /* Model & Effort Picker Card */
        .model-pop { width: 326px; padding: 8px; border-radius: 14px; }
        .m-top-bar {
          display: flex; align-items: center; justify-content: space-between;
          padding: 4px 8px 7px; margin-bottom: 4px;
          border-bottom: 1px solid var(--wb-hairline);
          font-size: 12px; color: var(--wb-ink-1);
        }
        .m-switch {
          position: relative; width: 30px; height: 17px; border-radius: 999px;
          background: var(--wb-track); border: 1px solid var(--wb-border);
          cursor: pointer; transition: background 150ms ease;
        }
        .m-switch.on { background: #3b82f6; border-color: transparent; }
        .m-switch::after {
          content: ""; position: absolute; top: 1px; left: 1px; width: 13px; height: 13px;
          border-radius: 50%; background: #fff; transition: transform 150ms ease;
        }
        .m-switch.on::after { transform: translateX(13px); }
        .m-list {
          flex: 1 1 auto; min-height: 76px; max-height: 262px; overflow-y: auto; display: flex; flex-direction: column;
          gap: 2px; padding-right: 2px; scrollbar-width: thin;
        }
        .m-list::-webkit-scrollbar { width: 4px; }
        .m-list::-webkit-scrollbar-thumb { background: var(--wb-border); border-radius: 99px; }
        .m-group-label {
          font-size: 10.5px; font-weight: 600; color: var(--wb-ink-3);
          padding: 6px 9px 2px; letter-spacing: 0.02em;
        }
        .m-item {
          appearance: none; border: 0; background: transparent; width: 100%;
          display: flex; align-items: center; gap: 7px; padding: 6.5px 9px;
          border-radius: 9px; cursor: pointer; text-align: left;
          color: var(--wb-ink-2); font-family: inherit; font-size: 12.5px;
          transition: background 120ms ease, color 120ms ease;
        }
        .m-item:hover { background: var(--wb-bg-hover); color: var(--wb-ink-1); }
        .m-item.selected { background: var(--wb-bg-active); color: var(--wb-ink-1); }
        .m-item.disabled { opacity: 0.42; cursor: not-allowed; }
        .m-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
        .m-name { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 148px; }
        .m-item.selected .m-name { font-weight: 600; color: var(--wb-ink-1); }
        .m-eff { font-size: 11.5px; font-weight: 600; flex: none; }
        .m-badge {
          font-size: 10px; line-height: 1; padding: 2.5px 5.5px; border-radius: 999px;
          background: var(--wb-bg-hover); color: var(--wb-ink-2);
          border: 1px solid var(--wb-hairline); flex: none; white-space: nowrap;
        }
        .m-badge.promo { color: #34d399; border-color: rgba(52, 211, 153, 0.28); background: rgba(52, 211, 153, 0.09); }
        .m-badge.free { color: #fb7185; border-color: rgba(251, 113, 133, 0.3); background: rgba(251, 113, 133, 0.1); }
        .m-badge.busy { color: #f59e0b; border-color: rgba(245, 158, 11, 0.3); background: rgba(245, 158, 11, 0.1); }
        .m-right-meta { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; flex: none; }
        .m-credit { font-size: 11px; color: var(--wb-ink-3); font-variant-numeric: tabular-nums; display: inline-flex; align-items: center; gap: 4px; }
        .m-credit-orig { text-decoration: line-through; opacity: 0.55; }
        .m-credit-promo { color: #34d399; font-weight: 500; }
        .m-edit-btn {
          appearance: none; border: 0; background: transparent; color: var(--wb-ink-3);
          padding: 2px; border-radius: 4px; cursor: pointer; display: inline-flex;
        }
        .m-edit-btn:hover { background: var(--wb-bg-hover); color: var(--wb-ink-1); }
        .m-check { width: 14px; height: 14px; flex: none; color: var(--wb-ink-1); }

        .m-desc-line {
          margin: 5px 4px 0; padding: 0 5px; font-size: 11px; color: var(--wb-ink-3);
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-height: 16px;
        }

        /* Context Window Capsule Bar */
        .m-win-bar {
          margin: 7px 2px 2px; padding: 4px; border-radius: 999px;
          border: 1px solid var(--wb-border); background: rgba(255, 255, 255, 0.025);
          display: flex; align-items: center; justify-content: space-between; gap: 4px;
          user-select: none; -webkit-user-select: none;
        }
        .m-win-label { font-size: 11px; color: var(--wb-ink-2); padding-left: 10px; white-space: nowrap; }
        .m-win-btns { position: relative; display: inline-flex; align-items: center; gap: 3px; }
        .m-win-thumb {
          position: absolute; top: 0; bottom: 0; left: 0; width: 0;
          border-radius: 999px;
          background: var(--wb-bg-active);
          border: 1px solid color-mix(in srgb, var(--wb-win-accent, var(--wb-accent, #f43f74)) 58%, var(--wb-border));
          box-shadow: 0 0 12px color-mix(in srgb, var(--wb-win-accent, var(--wb-accent, #f43f74)) 28%, transparent);
          pointer-events: none; z-index: 0; opacity: 0;
          transform: translate3d(0, 0, 0);
          transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1), width 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease;
          will-change: transform, width;
        }
        .m-win-btn {
          position: relative; z-index: 1;
          appearance: none; border: 0; background: transparent; color: var(--wb-ink-2);
          font-family: inherit; font-size: 11.5px; font-weight: 500;
          padding: 3px 9px; border-radius: 999px; cursor: pointer; font-variant-numeric: tabular-nums;
          transition: color 240ms ease;
        }
        .m-win-btn:hover { color: var(--wb-ink-1); }
        .m-win-btn.active { color: var(--wb-ink-1); font-weight: 600; }

        /* Glowing Effort Slider —— 单行紧凑版：标题 + 滑块 + 当前值同一行 */
        .m-effort-sec { margin-top: 6px; padding: 7px 4px 3px; border-top: 1px solid var(--wb-hairline); }
        .m-effort-row { display: flex; align-items: center; gap: 8px; }
        .m-effort-head { display: inline-flex; align-items: center; gap: 6px; flex: none; }
        .m-effort-left { display: inline-flex; align-items: center; gap: 7px; }
        .m-effort-title { font-size: 12px; font-weight: 600; color: var(--wb-ink-1); white-space: nowrap; }
        .m-think-pill {
          appearance: none; border: 1px solid var(--wb-border); background: transparent;
          color: var(--wb-ink-2); font-family: inherit; font-size: 10.5px; font-weight: 500;
          padding: 1.5px 7px; border-radius: 999px; cursor: pointer;
          transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
        }
        .m-think-pill:hover { background: var(--wb-bg-hover); color: var(--wb-ink-1); }
        .m-think-pill.on { background: var(--wb-bg-active); color: var(--wb-ink-1); }
        .m-effort-val { font-size: 12px; font-weight: 600; letter-spacing: 0.01em; flex: none; min-width: 34px; text-align: right; white-space: nowrap; }
        /* 图标滑轨版式：标题换成 20px 图标，当前值收进右侧胶囊，省掉「思考强度」四个字 */
        .m-effort-row.is-icon { gap: 7px; }
        .m-effort-glyph {
          width: 20px; height: 20px; border-radius: 7px; flex: none;
          display: inline-flex; align-items: center; justify-content: center;
          background: var(--wb-bg-hover); border: 1px solid var(--wb-hairline); color: var(--wb-ink-2);
        }
        .m-effort-glyph svg { width: 12px; height: 12px; }
        .m-effort-val.is-capsule {
          font-size: 10.5px; font-weight: 650; letter-spacing: 0; white-space: nowrap;
          padding: 2px 7px; border-radius: 999px; min-width: 44px; text-align: center;
          border: 1px solid var(--wb-hairline); background: var(--wb-bg-hover);
          font-variant-numeric: tabular-nums;
        }
        .m-slider {
          position: relative; flex: 1; min-width: 0; height: 18px; border-radius: 999px;
          background: rgba(255, 255, 255, 0.06); border: 1px solid var(--wb-border);
          cursor: pointer; user-select: none; overflow: hidden; touch-action: none;
        }
        :host([data-theme="light"]) .m-slider { background: rgba(15, 23, 42, 0.06); }
        .m-slider.is-off { box-shadow: none !important; }
        .m-slider-fill {
          position: absolute; top: 0; left: 0; bottom: 0; border-radius: 999px;
          transition: width 160ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease;
          overflow: hidden;
        }
        .m-slider.is-off .m-slider-fill { opacity: 0.25; }
        .m-slider.dragging .m-slider-fill, .m-slider.dragging .m-slider-thumb { transition: none; }
        .m-slider-streaks { position: absolute; inset: 0; pointer-events: none; }
        .m-slider-streaks i {
          position: absolute; height: 1.5px; border-radius: 99px;
          background: linear-gradient(90deg, transparent, rgba(255,255,255,0.68), transparent);
          animation: wbStreak 2.6s linear infinite; opacity: 0.72;
        }
        .m-slider-streaks i:nth-child(1) { top: 26%; left: -30%; width: 42%; animation-delay: 0s; }
        .m-slider-streaks i:nth-child(2) { top: 54%; left: -20%; width: 52%; animation-delay: -0.9s; height: 1.8px; }
        .m-slider-streaks i:nth-child(3) { top: 76%; left: -35%; width: 36%; animation-delay: -1.7s; }
        @keyframes wbStreak {
          0% { transform: translateX(0); opacity: 0; }
          18% { opacity: 0.75; }
          82% { opacity: 0.65; }
          100% { transform: translateX(320%); opacity: 0; }
        }
        .m-slider-ticks { position: absolute; inset: 0; pointer-events: none; }
        .m-tick {
          position: absolute; top: 50%; width: 3px; height: 3px; border-radius: 50%;
          transform: translate(-50%, -50%); background: rgba(255, 255, 255, 0.38);
        }
        :host([data-theme="light"]) .m-tick { background: rgba(15, 23, 42, 0.28); }
        .m-slider-thumb {
          position: absolute; top: 50%; width: 14px; height: 14px; border-radius: 50%;
          background: #ffffff; transform: translate(-50%, -50%);
          box-shadow: 0 1px 6px rgba(0, 0, 0, 0.42), 0 0 0 1px rgba(255, 255, 255, 0.35);
          transition: left 160ms cubic-bezier(0.22, 1, 0.36, 1), transform 120ms ease;
          pointer-events: none;
        }
        .m-slider:hover .m-slider-thumb { transform: translate(-50%, -50%) scale(1.06); }
        .m-fx-row {
          margin-top: 7px; padding: 6px 2px 0; border-top: 1px solid var(--wb-hairline);
          display: flex; align-items: center; justify-content: space-between; gap: 4px;
        }
        .m-fx-chip {
          appearance: none; border: 1px solid var(--wb-hairline); background: var(--wb-bg-hover);
          color: var(--wb-ink-2); font-family: inherit; font-size: 10.5px; font-weight: 500;
          padding: 2.5px 7px; border-radius: 999px; cursor: pointer;
          display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
          transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
        }
        .m-fx-chip:hover { background: var(--wb-bg-active); color: var(--wb-ink-1); border-color: var(--wb-border); }
        .m-fx-chip.is-live { color: var(--wb-ink-1); border-color: color-mix(in srgb, var(--wb-accent, #f43f74) 48%, var(--wb-border)); }
        .m-fx-swatch { width: 7px; height: 7px; border-radius: 50%; flex: none; }

        .m-foot-tools {
          margin-top: 6px; padding: 5px 4px 0; border-top: 1px solid var(--wb-hairline);
          display: flex; align-items: center; justify-content: space-between; gap: 6px;
          font-size: 11px; color: var(--wb-ink-3);
        }
        .m-foot-group { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
        .m-foot-link {
          appearance: none; border: 0; background: transparent; color: var(--wb-ink-2);
          font-family: inherit; font-size: 11px; cursor: pointer;
          padding: 3px 5px; border-radius: 6px; white-space: nowrap; flex: none;
          transition: background 120ms ease, color 120ms ease;
        }
        .m-foot-link:hover { background: var(--wb-bg-hover); color: var(--wb-ink-1); }
        .m-foot-link:disabled { opacity: 0.55; cursor: default; }
        .m-slider:focus-visible, .m-fx-chip:focus-visible, .m-win-btn:focus-visible, .m-foot-link:focus-visible, .m-think-pill:focus-visible, .m-item:focus-visible {
          outline: 1.5px solid color-mix(in srgb, var(--wb-accent, #38bdf8) 72%, #ffffff);
          outline-offset: 1px;
        }
        :host([data-motion="static"]) .pop { animation: none !important; transition: none !important; transform: none !important; }
        :host([data-motion="static"]) .m-slider-streaks i { animation: none !important; opacity: 0.42 !important; }
        :host([data-motion="static"]) .ctx-seg,
        :host([data-motion="static"]) .m-win-thumb,
        :host([data-motion="static"]) .m-slider-fill,
        :host([data-motion="static"]) .m-slider-thumb,
        :host([data-motion="static"]) .m-item,
        :host([data-motion="static"]) .m-fx-chip,
        :host([data-motion="static"]) .m-win-btn,
        :host([data-motion="static"]) .m-think-pill,
        :host([data-motion="static"]) .m-foot-link,
        :host([data-motion="static"]) .m-switch,
        :host([data-motion="static"]) .m-switch::after {
          transition: none !important;
        }
      </style>
      <div class="pop ctx-pop" id="wb-ctx-pop"><div class="pop-body" id="wb-ctx-body"></div></div>
      <div class="pop model-pop" id="wb-model-pop"><div class="pop-body" id="wb-model-body"></div></div>
      <div class="pop acct-pop" id="wb-acct-pop"><div class="pop-body" id="wb-acct-body"></div></div>
    \`;

    const ctxPop = portalShadow.getElementById('wb-ctx-pop');
    const ctxBody = portalShadow.getElementById('wb-ctx-body');
    const modelPop = portalShadow.getElementById('wb-model-pop');
    const modelBody = portalShadow.getElementById('wb-model-body');
    const acctPop = portalShadow.getElementById('wb-acct-pop');
    const acctBody = portalShadow.getElementById('wb-acct-body');

    // 动效只剩 nebula（星云流光，纯 CSS 动画）/ static（极简静态）。
    // 原来的点阵（Bayer 4x4）渲染与切换 sweep 已按「独立二开」要求整体移除。
    const isStaticMode = () => state.effectStyle === 'static';

    ctxPop.addEventListener('pointerenter', () => {
      clearTimeout(state.closeTimer);
      state.ctxHover = true;
    });
    ctxPop.addEventListener('pointerleave', () => {
      state.ctxHover = false;
      ctxPop.style.transform = '';
      scheduleCtxClose();
    });

    function scheduleCtxClose() {
      clearTimeout(state.closeTimer);
      if (state.ctxPinned) return;
      state.closeTimer = setTimeout(() => {
        if (!state.ctxHover && !state.ctxPinned) {
          ctxPop.classList.remove('open');
        }
      }, 150);
    }

    function positionPopover(popEl, anchorEl, alignRight = false) {
      if (!anchorEl || !anchorEl.isConnected) return;
      const wasOpen = popEl.classList.contains('open');
      const r = anchorEl.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 10;
      const gap = 8;
      const spaceAbove = Math.max(0, r.top - margin - gap);
      const spaceBelow = Math.max(0, vh - r.bottom - margin - gap);
      const placeAbove = spaceAbove >= 220 || spaceAbove >= spaceBelow;
      const maxAvail = Math.min(vh - margin * 2, Math.max(160, placeAbove ? spaceAbove : spaceBelow));
      popEl.style.maxHeight = Math.round(maxAvail) + 'px';
      popEl.classList.add('open');
      const pw = popEl.offsetWidth || 280;
      const ph = popEl.offsetHeight || 200;
      let left = alignRight ? (r.right - pw) : r.left;
      if (left + pw > vw - margin) left = vw - pw - margin;
      if (left < margin) left = margin;
      let top = placeAbove ? (r.top - ph - gap) : (r.bottom + gap);
      if (top < margin) top = margin;
      if (top + ph > vh - margin) top = Math.max(margin, vh - ph - margin);
      popEl.style.left = Math.round(left) + 'px';
      popEl.style.top = Math.round(top) + 'px';
    }

    let ctxHost = null;
    let ctxShadow = null;
    let modelBtnHost = null;
    let modelBtnShadow = null;

    function syncThemeAttr() {
      const mode = isLightTheme() ? 'light' : 'dark';
      const skin = CARD_SKINS.some(s => s.id === state.cardSkin) ? state.cardSkin : 'obsidian';
      const motion = isStaticMode() ? 'static' : 'active';
      const ctx = getModelContext();
      const { opt } = resolveActiveSelection(ctx.provider, ctx.draftModel);
      const accent = activeSliderPalette(opt).dot;
      for (const host of [portalHost, ctxHost, modelBtnHost]) {
        if (!host) continue;
        host.setAttribute('data-theme', mode);
        host.setAttribute('data-skin', skin);
        host.setAttribute('data-motion', motion);
        host.style.setProperty('--wb-accent', accent);
      }
    }

    function createCtxCapsuleHost() {
      const host = document.createElement('div');
      host.id = 'wb-capsule-ctx-host';
      host.style.cssText = 'display:inline-flex;align-items:center;margin-right:4px;flex:none;';
      const sr = host.attachShadow({ mode: 'open' });
      sr.innerHTML = \`
        <style>
          \${SHARED_CSS}
          .pill {
            appearance: none; border: 1px solid transparent; background: transparent;
            color: var(--wb-ink-2); font-family: var(--wb-font); font-size: 12px; font-weight: 500;
            line-height: 1; height: 28px; padding: 0 8px; border-radius: 8px;
            display: inline-flex; align-items: center; gap: 5px; cursor: pointer;
            white-space: nowrap; font-variant-numeric: tabular-nums;
            transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
          }
          .pill:hover, .pill.pinned { background: var(--wb-bg-hover); border-color: var(--wb-hairline); color: var(--wb-ink-1); }
          .pill svg { width: 13px; height: 13px; flex: none; opacity: 0.85; }
          .pill.warn .pct, .pill.warn svg { color: #e5a00d; }
          .pill.crit .pct, .pill.crit svg { color: #f45b69; }
          .pill.cache-cold svg { color: #f45b69; }
          .pill.cache-warn svg { color: #e5a00d; }
          .spd { display: inline-flex; align-items: center; gap: 4px; color: var(--wb-ink-2); font-weight: 400; }
          .spd-dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: 0.85; }
          .spd.fast .spd-dot { background: #34d399; }
          .spd.mid .spd-dot { background: #f59e0b; }
          .spd.slow .spd-dot { background: #f45b69; }
          /* 账号胶囊：排在上下文胶囊左侧，显示当前账号 + 积分 */
          .acct-pill { margin-right: 2px; }
          /* 昵称多为 11 位的脱敏手机号（178****1818），上限要放得下整串，否则会被截成省略号 */
          .acct-pill .acct-name { max-width: 104px; overflow: hidden; text-overflow: ellipsis; }
          .acct-pill .acct-credit { color: var(--wb-ink-3); font-weight: 650; font-size: 11.5px; }
          .acct-pill.open { background: var(--wb-bg-active); border-color: var(--wb-border); color: var(--wb-ink-1); }
          /* 提醒圆点：当前账号登录快过期，或有积分在 24 小时内过期时显示 */
          .acct-pill .acct-flag { display: none; width: 6px; height: 6px; border-radius: 50%; flex: none; background: #e5a00d; margin-left: -2px; }
          .acct-pill .acct-flag.on { display: inline-block; }
          .acct-pill .acct-flag.bad { background: #f45b69; }
          /* 工具栏放不下时收起账号名，只留图标和积分 */
          .acct-pill.is-compact .acct-name { display: none; }
          .acct-pill.is-compact .acct-flag { margin-left: 0; }
        </style>
        <button type="button" class="pill acct-pill" id="acct-pill" title="账号与积分 · 点击管理账号">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.42 3.58-8 8-8s8 3.58 8 8"/></svg>
          <span class="acct-flag" id="acct-flag" aria-hidden="true"></span>
          <span class="acct-name" id="acct-name">账号</span>
          <span class="acct-credit" id="acct-credit" style="display:none"></span>
        </button>
        <button type="button" class="pill" id="ctx-pill" title="悬停查看上下文与缓存详情 · 点击固定">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"/></svg>
          <span class="pct" id="pill-pct">0%</span>
          <span class="spd" id="pill-spd" style="display:none"><span class="spd-dot"></span><span id="pill-spd-val"></span></span>
        </button>
      \`;
      const btn = sr.getElementById('ctx-pill');
      btn.addEventListener('pointerenter', () => {
        clearTimeout(state.closeTimer);
        state.ctxHover = true;
        renderCtxPopover();
        positionPopover(ctxPop, btn, true);
      });
      btn.addEventListener('pointerleave', () => {
        state.ctxHover = false;
        scheduleCtxClose();
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.ctxPinned = !state.ctxPinned;
        if (state.acctOpen) closeAcctPopover();
        btn.classList.toggle('pinned', state.ctxPinned);
        if (state.ctxPinned) {
          closeModelPopover();
          renderCtxPopover();
          positionPopover(ctxPop, btn, true);
        } else {
          ctxPop.classList.remove('open');
        }
      });
      const acctBtn = sr.getElementById('acct-pill');
      acctBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.acctOpen) closeAcctPopover();
        else openAcctPopover();
      });
      return { host, sr };
    }

    // ---------- 账号面板（二开新增） ----------
    const ACCT_LOAD_TTL_MS = 5000;
    /** 「确认切换」按钮 5 秒内没有第二次点击就自动退回「切换」。 */
    const ACCT_CONFIRM_TTL_MS = 5000;
    /** 打开面板时自动查一次积分，两次自动查询至少间隔这么久，避免频繁开关面板时反复请求官方接口。 */
    const ACCT_AUTO_REFRESH_MS = 5 * 60 * 1000;
    const ACCT_DAY_MS = 24 * 60 * 60 * 1000;
    /** 登录有效期不足这么多天开始提醒（与原生账号页的 7 天口径一致）。 */
    const ACCT_LOGIN_WARN_DAYS = 7;

    function fmtCredits(n) {
      if (typeof n !== 'number' || !Number.isFinite(n)) return null;
      return String(Math.round(n * 100) / 100);
    }

    function acctDisplay(a) {
      return (a && (a.note || a.nickname || a.phone || a.uid)) || '未命名账号';
    }

    function acctInitial(a) {
      const s = String(acctDisplay(a)).trim();
      return s ? Array.from(s)[0].toUpperCase() : '?';
    }

    /**
     * 面板里的手机号一律脱敏（前 3 位 + **** + 后 4 位），与昵称的脱敏形式一致。
     * 昵称本身已经是这串脱敏号码时不再重复显示。
     */
    function acctMaskedPhone(a) {
      const raw = String((a && a.phone) || '').trim();
      if (!raw) return '';
      const masked = /^\\d{8,}$/.test(raw) ? raw.slice(0, 3) + '****' + raw.slice(-4) : raw;
      return masked === String(acctDisplay(a)) ? '' : masked;
    }

    function acctCreditText(a) {
      if (!a) return '';
      if (a.creditUnlimited) return '无限';
      const c = fmtCredits(a.credits);
      return c === null ? '未查询' : c;
    }

    /** 24 小时内到期的积分段合计（与原生状态栏的「24小时过期」同一口径）。 */
    function acctExpiring24h(a) {
      const segs = Array.isArray(a?.creditSegments) ? a.creditSegments : [];
      const now = Date.now();
      let sum = 0;
      for (const s of segs) {
        if (!s || !(s.remaining > 0) || typeof s.expiresAt !== 'number') continue;
        const left = s.expiresAt - now;
        if (left > 0 && left <= 86400000) sum += Number(s.remaining) || 0;
      }
      return sum;
    }

    /**
     * 登录状态。判定与原生面板一致：认证备份无效、签到返回 401、token 已过期都算「需重新登录」；
     * token 距到期不足 7 天给出提醒（不足 1 天按小时计）。
     */
    function acctLoginState(a) {
      if (!a) return { level: '', label: '' };
      const checkin = a.checkin || {};
      const code = String(checkin.code == null ? '' : checkin.code);
      const message = String(checkin.message || '');
      let invalid = a.authValid === false || code === '401' || /401|Unauthorized|未授权|登录身份过期/.test(message);
      let expiry = null;
      if (a.tokenExpiresAt !== undefined && a.tokenExpiresAt !== null && a.tokenExpiresAt !== '') {
        const n = Number(a.tokenExpiresAt);
        expiry = Number.isFinite(n) ? n : Date.parse(String(a.tokenExpiresAt));
        if (!Number.isFinite(expiry)) expiry = null;
      }
      const now = Date.now();
      if (expiry !== null && expiry <= now) invalid = true;
      if (invalid) return { level: 'bad', label: '需重新登录' };
      if (expiry !== null) {
        const left = expiry - now;
        if (left < ACCT_DAY_MS) return { level: 'warn', label: \`登录 \${Math.max(1, Math.ceil(left / 3600000))} 小时后过期\` };
        if (left < ACCT_LOGIN_WARN_DAYS * ACCT_DAY_MS) return { level: 'warn', label: \`登录 \${Math.ceil(left / ACCT_DAY_MS)} 天后过期\` };
      }
      return { level: '', label: '' };
    }

    /**
     * 提醒汇总。当前账号的登录 / 积分过期提醒显示在胶囊圆点和它自己那一行；
     * 其他账号的提醒在面板顶部汇总成一句，避免每行都堆满红黄文字。
     */
    function acctAlerts() {
      const list = (state.acctData && state.acctData.accounts) || [];
      const cur = acctCurrent();
      const own = [];
      let level = '';
      const login = acctLoginState(cur);
      if (login.level) {
        level = login.level;
        own.push(login.label);
      }
      const curExpiring = cur ? acctExpiring24h(cur) : 0;
      if (curExpiring > 0) {
        if (!level) level = 'warn';
        own.push(\`24 小时内过期 \${fmtCredits(curExpiring) || '0'} 积分\`);
      }
      let loginBad = 0;
      let expiringAccounts = 0;
      let expiringSum = 0;
      for (const a of list) {
        if (cur && a.uid === cur.uid) continue;
        if (acctLoginState(a).level === 'bad') loginBad++;
        const e = acctExpiring24h(a);
        if (e > 0) {
          expiringAccounts++;
          expiringSum += e;
        }
      }
      const others = [];
      if (loginBad > 0) others.push(\`\${loginBad} 个账号需重新登录\`);
      if (expiringAccounts > 0) others.push(\`\${expiringAccounts} 个账号有 \${fmtCredits(expiringSum) || '0'} 积分将在 24 小时内过期\`);
      return { level, own, others };
    }

    function acctCurrent() {
      const data = state.acctData;
      if (!data) return null;
      return data.accounts.find(a => a.uid === data.currentUid) || null;
    }

    function loadAccounts(force) {
      if (typeof api !== 'function') return Promise.reject(new Error('当前环境不支持账号接口'));
      if (!force && state.acctData && Date.now() - state.acctLoadedAt < ACCT_LOAD_TTL_MS) {
        return Promise.resolve(state.acctData);
      }
      if (state.acctLoadPromise) return state.acctLoadPromise;
      state.acctLoadPromise = api('/api/accounts')
        .then((data) => {
          state.acctData = {
            accounts: Array.isArray(data?.accounts) ? data.accounts : [],
            currentUid: String((data && data.current && data.current.uid) || ''),
          };
          state.acctLoadedAt = Date.now();
          return state.acctData;
        })
        .finally(() => { state.acctLoadPromise = null; });
      return state.acctLoadPromise;
    }

    // 胶囊只在首次挂载时拉一次账号；daemon 恰好没就绪（重启竞态）时那次会失败，
    // 账号胶囊就永远只剩「账号」占位。这里按最小间隔自动重试：acctData 为空才补拉，
    // ensureMounted 随页面 DOM 变化高频触发，靠 acctAttemptAt 节流。
    const ACCT_RETRY_MIN_MS = 30 * 1000;
    function tryLoadAccounts() {
      if (state.acctData) return;
      const now = Date.now();
      if (state.acctAttemptAt && now - state.acctAttemptAt < ACCT_RETRY_MIN_MS) return;
      state.acctAttemptAt = now;
      loadAccounts(false).then(() => renderAcctCapsule()).catch(() => {});
    }

    function renderAcctCapsule() {
      const pill = ctxShadow?.getElementById('acct-pill');
      if (!pill) return;
      const cur = acctCurrent();
      ctxShadow.getElementById('acct-name').textContent = cur ? acctDisplay(cur) : '账号';
      const creditEl = ctxShadow.getElementById('acct-credit');
      creditEl.textContent = cur ? acctCreditText(cur) : '';
      creditEl.style.display = cur ? '' : 'none';
      pill.classList.toggle('open', state.acctOpen);
      const alerts = acctAlerts();
      const flag = ctxShadow.getElementById('acct-flag');
      flag.className = 'acct-flag' + (alerts.level ? (alerts.level === 'bad' ? ' on bad' : ' on') : '');
      const tips = [cur ? \`当前账号 \${acctDisplay(cur)} · 积分 \${acctCreditText(cur)}\` : '账号与积分'];
      tips.push(...alerts.own, ...alerts.others);
      if (state.acctCompact && cur) tips.push('空间不足，已收起账号名');
      pill.title = tips.join(' · ') + ' · 点击管理账号';
      updateAcctCompact();
      pill.classList.toggle('is-compact', state.acctCompact);
    }

    /**
     * 工具栏右侧放不下时收起账号名。
     * 以输入框的实际宽度为准（而不是窗口宽度）：输入框宽度会随侧栏、右侧面板变化。
     * 展开 → 收起：右侧一排超出输入框右内边距就收起；
     * 收起 → 展开：要有多余一整个账号名的空间才展开，避免在临界宽度来回跳。
     */
    function updateAcctCompact() {
      const toolbarRight = ctxHost?.parentElement;
      if (!toolbarRight || !ctxShadow) return;
      const pill = ctxShadow.getElementById('acct-pill');
      const name = ctxShadow.getElementById('acct-name');
      if (!pill || !name) return;
      const box = toolbarRight.closest('.cr-input-box') || toolbarRight.parentElement;
      const limit = box.getBoundingClientRect().right - 12;
      // 可用宽度只能从底栏自身几何推：底栏左缘 + 内边距，减去右侧组之外所有兄弟的「内容宽度」。
      // 不能用兄弟 rect 的右缘当左边界——有的宿主版本把左侧组整体右对齐（内容紧贴右侧组、
      // 左边留大片空白），按右缘量会永远得出「刚好放满」，账号名就被永久收起。
      // 内容宽度（内部可见元素的 min(left)~max(right) 跨度）与摆放位置无关，对两种布局都成立。
      const bar = toolbarRight.parentElement;
      const barRect = bar.getBoundingClientRect();
      const barCs = getComputedStyle(bar);
      let usedLeft = (parseFloat(barCs.paddingLeft) || 0) + (parseFloat(barCs.borderLeftWidth) || 0);
      for (const el of bar.children) {
        if (el === toolbarRight) break;
        const cs = getComputedStyle(el);
        const outer = (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && outer === 0) continue;
        let w = rect.width;
        if (parseFloat(cs.flexGrow) > 0) {
          // 被 flex 拉伸的占位组：占宽按内部可见内容的内容宽度算，而不是被拉伸后的 rect
          let lo = Infinity;
          let hi = 0;
          for (const inner of el.children) {
            const ir = inner.getBoundingClientRect();
            if (ir.width <= 0) continue;
            lo = Math.min(lo, ir.left);
            hi = Math.max(hi, ir.right);
          }
          if (hi > lo) w = hi - lo;
        }
        usedLeft += w + outer;
      }
      let left = Infinity;
      let right = 0;
      for (const el of toolbarRight.children) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0) continue;
        left = Math.min(left, rect.left);
        right = Math.max(right, rect.right);
      }
      if (right === 0) return;
      const content = right - left;
      const available = limit - barRect.left - usedLeft;
      const overflow = content - available;
      if (state.acctCompact) {
        // 账号名此刻是 display:none，量的是收起前的宽度（11 位脱敏手机号约 77px，上限 104px）
        const need = (state.acctNameWidth || 0) + 5 + 8;
        if (overflow + need <= 0 || need <= 13) state.acctCompact = false;
      } else {
        const w = name.getBoundingClientRect().width;
        if (w > 0) state.acctNameWidth = w;
        if (overflow > 0) state.acctCompact = true;
      }
    }

    function renderAcctPopover() {
      const data = state.acctData;
      const list = (data && data.accounts) || [];
      let bodyHtml;
      if (!data) {
        bodyHtml = '<div class="a-hint">正在读取账号…</div>';
      } else if (!list.length) {
        bodyHtml = '<div class="a-hint">暂无已备份账号</div>';
      } else {
        bodyHtml = '<div class="a-list">' + list.map((a) => {
          const isCur = a.uid === data.currentUid;
          const credits = fmtCredits(a.credits);
          const bits = [];
          const phone = acctMaskedPhone(a);
          if (phone) bits.push(phone);
          bits.push(a.creditUnlimited
            ? '积分 <b>无限</b>'
            : (credits === null ? '积分未查询' : \`积分 <b>\${escapeHtml(credits)}</b>\`));
          const exp24 = acctExpiring24h(a);
          if (exp24 > 0) bits.push(\`<span class="a-warn">24 小时内过期 \${escapeHtml(fmtCredits(exp24) || '0')}</span>\`);
          const login = acctLoginState(a);
          if (login.level) bits.push(\`<span class="\${login.level === 'bad' ? 'a-bad' : 'a-warn'}">\${escapeHtml(login.label)}</span>\`);
          const cs = state.acctCreditState[a.uid];
          if (cs === 'loading') bits.push('刷新中…');
          else if (cs === 'failed') bits.push('<span class="a-bad">刷新失败</span>');
          const uidAttr = escapeHtml(a.uid);
          let action;
          if (state.acctSwitching) {
            action = '';
          } else if (isCur) {
            action = '<span class="a-cur">当前</span>';
          } else if (state.acctConfirmUid === a.uid) {
            action = \`<button type="button" class="a-switch confirm" data-acct-switch="\${uidAttr}">确认切换</button>\`;
          } else {
            action = \`<button type="button" class="a-switch" data-acct-switch="\${uidAttr}">切换</button>\`;
          }
          return \`<div class="a-row\${isCur ? ' is-current' : ''}">
            <span class="a-avatar" aria-hidden="true">\${escapeHtml(acctInitial(a))}</span>
            <div class="a-main">
              <span class="a-name">\${escapeHtml(acctDisplay(a))}</span>
              <span class="a-meta">\${bits.join(' · ')}</span>
            </div>
            <span class="a-action">\${action}</span>
          </div>\`;
        }).join('') + '</div>';
      }

      const switchingTarget = state.acctSwitching
        ? list.find(a => a.uid === state.acctSwitching) : null;
      let footText;
      if (state.acctSwitching) {
        footText = \`正在切换到 \${escapeHtml(acctDisplay(switchingTarget))}，页面即将刷新…\`;
      } else if (state.acctError) {
        footText = '';
      } else {
        footText = '切换账号需要确认两次，完成后页面会自动刷新';
      }

      // 其他账号的提醒
      const alerts = data && list.length ? acctAlerts() : null;
      const bannerHtml = alerts && alerts.others.length
        ? \`<div class="a-banner\${alerts.others.some(t => t.includes('重新登录')) ? ' is-bad' : ''}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
            <span>其他账号：\${escapeHtml(alerts.others.join('；'))}</span>
          </div>\`
        : '';

      // 轮换候选：daemon 只根据本地积分缓存计算，不切换账号
      let planHtml = '';
      if (data && list.length) {
        const plan = state.acctPlan;
        const cand = plan && plan.candidate ? list.find(a => a.uid === plan.candidate.uid) || plan.candidate : null;
        let text;
        let action = '';
        if (state.acctPlanError) {
          text = '轮换候选暂时无法计算';
        } else if (!plan) {
          text = '正在计算轮换候选…';
        } else if (cand) {
          const candCredits = plan.candidate.unlimited ? '无限' : fmtCredits(plan.candidate.credits);
          text = \`积分不足时可轮换到 <b>\${escapeHtml(acctDisplay(cand))}</b> · <b>\${escapeHtml(candCredits === null ? '积分未知' : candCredits)}</b>\`;
          if (!state.acctSwitching) {
            action = state.acctConfirmUid === cand.uid
              ? \`<button type="button" class="a-switch confirm" data-acct-switch="\${escapeHtml(cand.uid)}">确认切换</button>\`
              : \`<button type="button" class="a-switch" data-acct-switch="\${escapeHtml(cand.uid)}">切换</button>\`;
          }
        } else if (plan.reason === 'no-eligible-account') {
          text = '暂无可轮换的账号：其余账号的积分都不足 100，或登录已失效';
        } else {
          text = '暂无可轮换的账号';
        }
        planHtml = \`
          <div class="a-plan" title="当前账号积分不足 100 时，优先切换到积分最多的其他账号。这里只给出候选，不会自动切换">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 0 1 15.5-6.3L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.3L3 16"/><path d="M3 21v-5h5"/></svg>
            <span class="a-plan-main">\${text}</span>
            <span class="a-action">\${action}</span>
          </div>\`;
      }

      const syncKnown = state.acctAutoSync !== null;
      const syncOn = state.acctAutoSync === true;
      const settingHtml = \`
        <div class="a-setting" title="开启后，切换账号时所有已保存账号的定时任务保持一致，包括重命名和删除">
          <span class="a-setting-label"><b>同步定时任务</b><small>\${syncKnown ? (syncOn ? '已开启：各账号的定时任务保持一致' : '已关闭：定时任务只在当前账号生效') : '正在读取设置…'}</small></span>
          <button type="button" class="a-toggle" id="a-auto-sync" role="switch" aria-checked="\${syncOn ? 'true' : 'false'}" aria-label="同步定时任务" \${!syncKnown || state.acctAutoSyncBusy ? 'disabled' : ''}></button>
        </div>\`;

      acctBody.innerHTML = \`
        <div class="a-head">
          <div class="a-head-left">
            <span class="a-title">账号</span>
            <span class="a-sub">\${data ? \`共 \${list.length} 个\` : ''}</span>
          </div>
          <button type="button" class="a-refresh" id="a-refresh" \${state.acctRefreshing || !list.length ? 'disabled' : ''} title="向官方接口重新查询每个账号的积分">
            \${state.acctRefreshing ? '刷新中…' : '刷新积分'}
          </button>
        </div>
        \${bannerHtml}
        \${planHtml}
        \${bodyHtml}
        \${settingHtml}
        <div class="a-foot"><span class="\${state.acctError ? 'a-bad' : ''}">\${escapeHtml(state.acctError || footText)}</span></div>
      \`;
    }

    function loadRotationPlan() {
      state.acctPlan = null;
      state.acctPlanError = false;
      if (typeof api !== 'function') return;
      api('/api/accounts/rotation-plan')
        .then((plan) => { state.acctPlan = plan && plan.ok === false ? null : plan; })
        .catch(() => { state.acctPlanError = true; })
        .then(() => { if (state.acctOpen) renderAcctPopover(); });
    }

    function loadAcctAutoSync() {
      if (typeof api !== 'function') return;
      api('/api/automations/auto-sync')
        .then((res) => { state.acctAutoSync = !!(res && res.enabled); })
        .catch(() => {})
        .then(() => { if (state.acctOpen) renderAcctPopover(); });
    }

    function toggleAcctAutoSync() {
      if (state.acctAutoSyncBusy || state.acctAutoSync === null) return;
      const next = !state.acctAutoSync;
      state.acctAutoSyncBusy = true;
      renderAcctPopover();
      api('/api/automations/auto-sync', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      })
        .then((res) => {
          state.acctAutoSync = !!(res && res.enabled);
          state.acctError = '';
        })
        .catch((err) => {
          state.acctError = '同步定时任务设置失败：' + ((err && err.message) || String(err));
        })
        .finally(() => {
          state.acctAutoSyncBusy = false;
          if (state.acctOpen) renderAcctPopover();
        });
    }

    /** 打开面板时自动向官方接口查一次积分，但距上次查询不足 ACCT_AUTO_REFRESH_MS 时跳过。 */
    function maybeAutoRefreshAcctCredits() {
      if (Date.now() - state.acctCreditRefreshedAt < ACCT_AUTO_REFRESH_MS) return;
      refreshAcctCredits();
    }

    function openAcctPopover() {
      closeModelPopover();
      state.ctxPinned = false;
      ctxPop.classList.remove('open');
      ctxShadow?.getElementById('ctx-pill')?.classList.remove('pinned');
      state.acctOpen = true;
      state.acctConfirmUid = null;
      state.acctError = '';
      renderAcctPopover();
      renderAcctCapsule();
      positionPopover(acctPop, ctxShadow?.getElementById('acct-pill'), true);
      loadAcctAutoSync();
      loadRotationPlan();
      loadAccounts(true)
        .then(() => {
          if (!state.acctOpen) return;
          renderAcctPopover();
          renderAcctCapsule();
          maybeAutoRefreshAcctCredits();
        })
        .catch((err) => {
          if (!state.acctOpen) return;
          state.acctError = '读取账号失败：' + ((err && err.message) || String(err));
          renderAcctPopover();
        });
      // daemon 侧积分余额是异步后台刷新：面板打开瞬间的首次请求可能拿到的还是
      // 旧缓存，几秒后才写回。打开期间 4s 后补拉一次，并每 30s 轮询重渲染，
      // 让消耗/到账自动落到面板上，不再依赖手动「刷新积分」。
      clearInterval(state.acctPollTimer);
      clearTimeout(state.acctRepullTimer);
      const repollAccounts = () => {
        if (!state.acctOpen) return;
        loadAccounts(true)
          .then(() => {
            if (!state.acctOpen) return;
            renderAcctPopover();
            renderAcctCapsule();
          })
          .catch(() => { /* 下一次轮询会再试 */ });
      };
      state.acctRepullTimer = setTimeout(repollAccounts, 4000);
      state.acctPollTimer = setInterval(repollAccounts, 30000);
    }

    function closeAcctPopover() {
      state.acctOpen = false;
      state.acctConfirmUid = null;
      clearTimeout(state.acctConfirmTimer);
      clearInterval(state.acctPollTimer);
      clearTimeout(state.acctRepullTimer);
      acctPop.classList.remove('open');
      acctPop.style.transform = '';
      ctxShadow?.getElementById('acct-pill')?.classList.remove('open');
    }

    function refreshAcctCredits() {
      const list = (state.acctData && state.acctData.accounts) || [];
      if (state.acctRefreshing || !list.length || typeof api !== 'function') return;
      state.acctRefreshing = true;
      state.acctCreditRefreshedAt = Date.now();
      state.acctCreditState = {};
      for (const a of list) state.acctCreditState[a.uid] = 'loading';
      renderAcctPopover();
      // 与原生面板一致：同时最多 2 个请求，按顺序逐个刷新。
      let next = 0;
      const worker = () => {
        if (next >= list.length) return Promise.resolve();
        const account = list[next++];
        return api('/api/credits', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid: account.uid }),
        })
          .then((result) => {
            if (typeof result.credits === 'number' && Number.isFinite(result.credits)) account.credits = result.credits;
            account.creditUnlimited = !!result.unlimited;
            if (Array.isArray(result.segments)) account.creditSegments = result.segments;
            state.acctCreditState[account.uid] = 'ok';
          })
          .catch(() => { state.acctCreditState[account.uid] = 'failed'; })
          .then(() => {
            renderAcctCapsule();
            if (state.acctOpen) renderAcctPopover();
            return worker();
          });
      };
      Promise.all([worker(), worker()]).finally(() => {
        state.acctRefreshing = false;
        state.acctCreditState = {};
        renderAcctCapsule();
        if (state.acctOpen) {
          renderAcctPopover();
          // 积分变了，轮换候选可能随之变化
          loadRotationPlan();
        }
      });
    }

    function performAcctSwitch(uid) {
      const target = (state.acctData && state.acctData.accounts || []).find(a => a.uid === uid);
      if (!target || state.acctSwitching || typeof api !== 'function') return;
      state.acctSwitching = uid;
      state.acctConfirmUid = null;
      clearTimeout(state.acctConfirmTimer);
      state.acctError = '';
      renderAcctPopover();
      api('/api/switch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid, reload: true }),
      }).catch((err) => {
        state.acctSwitching = null;
        state.acctError = '切换失败：' + ((err && err.message) || String(err));
        renderAcctPopover();
      });
    }

    // 面板内容每次整块重绘，事件绑在稳定的外层容器上做委托。
    acctPop.addEventListener('click', (e) => {
      const refreshBtn = e.target.closest?.('#a-refresh');
      if (refreshBtn) {
        e.stopPropagation();
        refreshAcctCredits();
        return;
      }
      const syncToggle = e.target.closest?.('#a-auto-sync');
      if (syncToggle) {
        e.stopPropagation();
        toggleAcctAutoSync();
        return;
      }
      const btn = e.target.closest?.('[data-acct-switch]');
      if (!btn) return;
      e.stopPropagation();
      const uid = btn.getAttribute('data-acct-switch');
      if (state.acctConfirmUid === uid) {
        performAcctSwitch(uid);
        return;
      }
      state.acctConfirmUid = uid;
      clearTimeout(state.acctConfirmTimer);
      state.acctConfirmTimer = setTimeout(() => {
        if (state.acctConfirmUid !== uid) return;
        state.acctConfirmUid = null;
        if (state.acctOpen) renderAcctPopover();
      }, ACCT_CONFIRM_TTL_MS);
      renderAcctPopover();
      acctPop.querySelector('.a-switch.confirm')?.focus?.({ preventScroll: true });
    });

    function createModelCapsuleHost() {
      const host = document.createElement('div');
      host.id = 'wb-capsule-model-host';
      host.style.cssText = 'display:inline-flex;align-items:center;flex:none;';
      const sr = host.attachShadow({ mode: 'open' });
      sr.innerHTML = \`
        <style>
          \${SHARED_CSS}
          .m-btn {
            appearance: none; border: 1px solid var(--wb-hairline); background: var(--wb-bg-hover);
            color: var(--wb-ink-1); font-family: var(--wb-font); font-size: 12.5px; font-weight: 500;
            line-height: 1; height: 28px; padding: 0 9px; border-radius: 999px;
            display: inline-flex; align-items: center; gap: 6px; cursor: pointer;
            white-space: nowrap; max-width: 250px;
            transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
          }
          .m-btn:hover, .m-btn.open { background: var(--wb-bg-active); border-color: var(--wb-border); }
          .m-btn.disabled { opacity: 0.5; cursor: not-allowed; }
          .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
          .name { overflow: hidden; text-overflow: ellipsis; max-width: 138px; }
          .eff { font-size: 12px; font-weight: 600; flex: none; }
          .chev { width: 12px; height: 12px; opacity: 0.6; flex: none; transition: transform 150ms ease; }
          .m-btn.open .chev { transform: rotate(180deg); }
          :host([data-motion="static"]) .chev { transition: none !important; }
        </style>
        <button type="button" class="m-btn" id="wb-model-btn" title="切换模型与思考强度（Shift+点击打开原生菜单）">
          <span class="dot" id="mb-dot"></span>
          <span class="name" id="mb-name">模型</span>
          <span class="eff" id="mb-eff"></span>
          <svg class="chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5L6 7.5L9 4.5"/></svg>
        </button>
      \`;
      const btn = sr.getElementById('wb-model-btn');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const ctx = getModelContext();
        if (ctx.provider?.disabledTooltip) return;
        if (e.shiftKey) {
          openNativeModelMenu();
          return;
        }
        state.modelOpen = !state.modelOpen;
        btn.classList.toggle('open', state.modelOpen);
        if (state.modelOpen) {
          closeAcctPopover();
          state.ctxPinned = false;
          ctxPop.classList.remove('open');
          ctxShadow?.getElementById('ctx-pill')?.classList.remove('pinned');
          state.hoveredModelDesc = '';
          renderModelPopover(true);
          positionPopover(modelPop, btn, true);
        } else {
          modelPop.classList.remove('open');
        }
      });
      return { host, sr };
    }

    function closeModelPopover() {
      state.modelOpen = false;
      modelPop.classList.remove('open');
      modelPop.style.transform = '';
      modelBtnShadow?.getElementById('wb-model-btn')?.classList.remove('open');
    }

    function openNativeModelMenu() {
      closeModelPopover();
      const { trigger } = getModelContext();
      if (!trigger) return;
      const parent = trigger.closest('.cr-model-selector');
      if (parent) parent.classList.remove('wb-capsule-enhanced');
      if (modelBtnHost) modelBtnHost.style.display = 'none';
      state.nativeOpen = true;
      trigger.click();

      // Watch for native popover close, then restore enhanced capsule cleanly
      const checkClosed = () => {
        const nativePop = document.querySelector('.cr-model-selector__popover');
        const expanded = trigger.getAttribute('aria-expanded') === 'true';
        if (!nativePop && !expanded) {
          state.nativeOpen = false;
          if (modelBtnHost) modelBtnHost.style.display = 'inline-flex';
          ensureMounted();
        } else {
          setTimeout(checkClosed, 180);
        }
      };
      setTimeout(checkClosed, 320);
    }

    function renderCtxCapsule() {
      if (!ctxShadow) return;
      const t = state.telemetry;
      const pill = ctxShadow.getElementById('ctx-pill');
      const pctEl = ctxShadow.getElementById('pill-pct');
      const spdWrap = ctxShadow.getElementById('pill-spd');
      const spdVal = ctxShadow.getElementById('pill-spd-val');
      if (!t || !t.hasData) {
        pctEl.textContent = '0%';
        spdWrap.style.display = 'none';
        pill.className = 'pill' + (state.ctxPinned ? ' pinned' : '');
        return;
      }
      const pctInt = Math.round(t.usedPct);
      pctEl.textContent = pctInt + '%';
      const elapsedMin = t.lastActivityAt ? (Date.now() - t.lastActivityAt) / 60000 : 0;
      const classes = ['pill'];
      if (state.ctxPinned) classes.push('pinned');
      if (t.usedPct >= 90) classes.push('crit');
      else if (t.usedPct >= 75) classes.push('warn');
      else if (t.lastCachePct !== null && elapsedMin >= 4) classes.push('cache-cold');
      else if (t.lastCachePct !== null && elapsedMin >= 3) classes.push('cache-warn');
      pill.className = classes.join(' ');

      if (t.lastTps != null) {
        spdWrap.style.display = 'inline-flex';
        spdVal.textContent = t.lastTps.toFixed(1) + ' tok/s';
        spdWrap.className = 'spd ' + (t.lastTps >= 25 ? 'fast' : (t.lastTps >= 10 ? 'mid' : 'slow'));
      } else {
        spdWrap.style.display = 'none';
      }
    }

    function renderCtxPopover() {
      const t = state.telemetry;
      if (!t || !t.hasData) {
        const ctx = getModelContext();
        const { opt, sel } = resolveActiveSelection(ctx.provider, ctx.draftModel);
        const maxStr = fmtWindow(sel?.maxInputTokens || opt?.selectedContextWindow || t?.maxTokens || 300000);
        ctxBody.innerHTML = \`
          <div class="ctx-used-line">
            <div><span class="ctx-used-pct">0%</span><span class="ctx-used-label">已用</span></div>
            <div class="ctx-frac">0 / \${maxStr}</div>
          </div>
          <div class="ctx-empty">当前为新对话或暂无 Token 采样，发出首条消息后实时显示上下文构成与缓存命中。</div>
        \`;
        return;
      }

      const elapsedMin = t.lastActivityAt ? (Date.now() - t.lastActivityAt) / 60000 : 0;
      const isCold = t.lastCachePct !== null && elapsedMin >= 4;
      const isWarn = t.lastCachePct !== null && elapsedMin >= 3 && !isCold;
      const statusHtml = t.lastCachePct === null
        ? ''
        : isCold
          ? '<span class="ctx-cache-status" style="color:#f45b69" title="距离上次请求已超 4 分钟，缓存可能已冷">✕</span>'
          : isWarn
            ? '<span class="ctx-cache-status" style="color:#e5a00d" title="缓存接近过期窗口">●</span>'
            : '<span class="ctx-cache-status" style="color:#34d399" title="缓存处于热态">✓</span>';

      const missText = t.cacheMissCount > 0 ? \` (\${t.cacheMissCount} 未命中)\` : '';
      const cachePctText = t.lastCachePct !== null ? \`\${Math.round(t.lastCachePct)}%\` : '—';
      const totalCacheHtml = t.totalCachePct !== null
        ? \`<div class="ctx-sub-row"><span>累计缓存</span><span class="ctx-sub-val">\${t.totalCachePct.toFixed(1)}% · \${fmtTokens(t.totalCacheRead)}</span></div>\`
        : '';

      const pctText = (t.usedPct >= 10 ? Math.round(t.usedPct) : t.usedPct.toFixed(1)) + '%';
      const creditText = t.creditsTotal != null ? \`\${t.creditsTotal} 积分\` : (t.requestCount ? \`\${t.requestCount} 次请求\` : '');

      let barHtml = '';
      let listHtml = '';
      if (Array.isArray(t.categories) && t.categories.length) {
        barHtml = '<div class="ctx-track">' + t.categories.map(c => {
          const w = Math.max(1.2, Math.min(100, c.pctOfWindow));
          return \`<div class="ctx-seg" style="width:\${w}%;background:\${c.color}"></div>\`;
        }).join('') + '</div>';
        listHtml = '<div class="ctx-list">' + t.categories.map(c => {
          const p = c.pctOfWindow >= 1 ? Math.round(c.pctOfWindow) + '%' : '<1%';
          return \`<span class="ctx-dot" style="background:\${c.color}"></span><span class="ctx-cat-label">\${c.label}</span><span class="ctx-cat-pct">\${p}</span><span class="ctx-cat-val">\${fmtTokens(c.tokens)}</span>\`;
        }).join('') + '</div>';
      } else {
        const w = Math.max(1.5, Math.min(100, t.usedPct));
        barHtml = \`<div class="ctx-track"><div class="ctx-seg" style="width:\${w}%;background:#388bfd"></div></div>\`;
      }

      const leftFoot = t.lastDurationSec != null ? \`耗时 \${t.lastDurationSec}s\` : \`请求 \${t.requestCount} 次\`;
      const rightFoot = t.lastTps != null
        ? \`<span class="ctx-speed-val">\${t.lastTps.toFixed(1)} tok/s</span>\` + (t.avgTps != null ? \`<span class="ctx-speed-avg">· 均 \${Math.round(t.avgTps)}</span>\` : '')
        : \`<span class="ctx-speed-val">\${fmtTokens(t.totalOutput)} 输出</span>\`;

      ctxBody.innerHTML = \`
        <div class="ctx-metrics">
          <div class="ctx-metric">
            <span class="ctx-metric-label">上下文已用</span>
            <strong class="ctx-metric-value">\${pctText}</strong>
            <span class="ctx-metric-detail">\${fmtTokens(t.usedTokens)} / \${fmtWindow(t.maxTokens)}</span>
            <span class="ctx-metric-detail">剩余 \${fmtTokens(t.remainingTokens)}</span>
          </div>
          <div class="ctx-metric">
            <span class="ctx-metric-label">缓存命中 \${statusHtml}</span>
            <strong class="ctx-metric-value\${isCold ? ' cold' : ''}">\${cachePctText}</strong>
            <span class="ctx-metric-detail">\${t.lastCacheRead > 0 ? fmtTokens(t.lastCacheRead) : ''}\${missText}</span>
          </div>
        </div>
        \${totalCacheHtml}
        <div class="ctx-rem-line"><span>\${creditText}</span></div>
        \${barHtml}
        \${listHtml}
        <div class="ctx-foot">
          <span>\${leftFoot}</span>
          <div>\${rightFoot}</div>
        </div>
      \`;
    }

    function renderModelCapsuleButton() {
      if (!modelBtnShadow) return;
      const ctx = getModelContext();
      if (!ctx.provider) return;
      const { opt, sel } = resolveActiveSelection(ctx.provider, ctx.draftModel);
      const pal = modelPalette(opt?.id, opt?.name);
      const eff = getCurrentEffort(opt, sel);

      const btn = modelBtnShadow.getElementById('wb-model-btn');
      const dotEl = modelBtnShadow.getElementById('mb-dot');
      const nameEl = modelBtnShadow.getElementById('mb-name');
      const effEl = modelBtnShadow.getElementById('mb-eff');
      const disabledTip = ctx.provider.disabledTooltip;
      btn.classList.toggle('disabled', Boolean(disabledTip));
      btn.title = disabledTip || '切换模型与思考强度（Shift+点击打开原生菜单）';

      dotEl.style.background = opt?.busyLevel === 'unavailable' ? '#f45b69' : pal.dot;
      nameEl.textContent = opt?.name || sel?.name || '选择模型';
      if (eff && EFFORT_LABELS[eff]) {
        effEl.textContent = EFFORT_LABELS[eff];
        effEl.style.color = eff === 'off' ? 'var(--wb-ink-3)' : pal.text;
        effEl.style.display = 'inline';
      } else {
        effEl.style.display = 'none';
      }
    }

    function renderBadgeHtml(o) {
      if (o.busyLevel === 'unavailable') return '<span class="m-badge busy">暂不可用</span>';
      if (Array.isArray(o.badges) && o.badges[0]?.label) {
        const lbl = o.badges[0].label;
        const cls = /免费/.test(lbl) ? 'free' : (/折扣/.test(lbl) ? 'promo' : '');
        return \`<span class="m-badge \${cls}">\${escapeHtml(lbl)}</span>\`;
      }
      if (Array.isArray(o.tierBadges) && o.tierBadges[0]) {
        const lbl = typeof o.tierBadges[0] === 'string' ? o.tierBadges[0] : o.tierBadges[0].label;
        if (lbl) return \`<span class="m-badge">\${escapeHtml(lbl)}</span>\`;
      }
      return '';
    }

    function renderModelPopover(scrollToSelected = false) {
      const prevFocused = portalShadow.activeElement;
      let restoreFocus = null;
      if (prevFocused && modelPop.contains(prevFocused)) {
        if (prevFocused.id) restoreFocus = { type: 'id', val: prevFocused.id };
        else if (prevFocused.hasAttribute('data-win')) restoreFocus = { type: 'win', val: prevFocused.getAttribute('data-win') };
        else if (prevFocused.hasAttribute('data-model-id')) restoreFocus = { type: 'model', val: prevFocused.getAttribute('data-model-id') };
      }

      const ctx = getModelContext();
      const { provider } = ctx;
      if (!provider || !Array.isArray(provider.options)) {
        modelBody.innerHTML = '<div style="padding:10px;font-size:12px;color:var(--wb-ink-2)">未检测到模型选择器</div>';
        return;
      }

      const { opts: allOpts, opt: activeOpt, sel } = resolveActiveSelection(provider, ctx.draftModel);
      const featuredIds = new Set([
        activeOpt?.id,
        'deepseek-v4-pro', 'deepseek-v4.1-flash',
        'kimi-k3.1-pro', 'minimax-m4', 'hy4std', 'hy4flash-free', 'glm-5.4', 'step-5',
        'deep-model', 'balanced-model', 'fast-model'
      ]);
      const visibleOpts = state.compactList
        ? allOpts.filter(o => featuredIds.has(o.id) || o.groupId === 'custom')
        : allOpts;
      const finalOpts = visibleOpts.length >= 3 ? visibleOpts : allOpts;

      // Preserve group labels (e.g. 企业模型 / 自定义模型)
      const groupMap = new Map((provider.groups || []).map(g => [g.id, g.label]));
      let lastGroup = null;
      const listHtml = finalOpts.map(o => {
        let groupHeader = '';
        if (o.groupId && groupMap.has(o.groupId) && o.groupId !== lastGroup) {
          lastGroup = o.groupId;
          groupHeader = \`<div class="m-group-label">\${escapeHtml(groupMap.get(o.groupId))}</div>\`;
        }
        const isSel = o.id === activeOpt?.id;
        const pal = modelPalette(o.id, o.name);
        const eff = getCurrentEffort(o, isSel ? sel : null);
        const effStr = eff && EFFORT_LABELS[eff] ? EFFORT_LABELS[eff] : '';
        const effColor = eff === 'off' ? 'var(--wb-ink-3)' : pal.text;
        const badgeHtml = renderBadgeHtml(o);
        const renderCreditHtml = (opt) => {
          const pc = opt.promotionCredits;
          if (pc && typeof pc === 'object') {
            const disc = typeof pc.discounted === 'string' ? pc.discounted.trim() : '';
            const orig = typeof pc.original === 'string' ? pc.original.trim() : '';
            if (disc && orig && disc !== orig && pc.displayMode !== 'replace') {
              return \`<span class="m-credit"><span class="m-credit-orig">\${escapeHtml(orig)}</span><span class="m-credit-promo">\${escapeHtml(disc)}</span></span>\`;
            }
            const picked = disc || orig || (typeof pc.label === 'string' ? pc.label : (typeof pc.text === 'string' ? pc.text : ''));
            if (picked) {
              const isFreeVal = /^(x?0+(\.0+)?x?)$/i.test(picked);
              return \`<span class="m-credit\${isFreeVal ? ' m-credit-promo' : ''}">\${escapeHtml(picked)}</span>\`;
            }
          } else if (typeof pc === 'string' && pc.trim()) {
            return \`<span class="m-credit">\${escapeHtml(pc.trim())}</span>\`;
          }
          const cr = opt.credits;
          if (typeof cr === 'string' && cr.trim()) {
            return \`<span class="m-credit">\${escapeHtml(cr.trim())}</span>\`;
          }
          if (typeof cr === 'number' && Number.isFinite(cr)) {
            return \`<span class="m-credit">x\${cr}</span>\`;
          }
          return '';
        };
        const creditHtml = renderCreditHtml(o);
        const editHtml = (o.configurable || o.configIssue) && typeof provider.onAction === 'function'
          ? \`<span class="m-edit-btn" data-edit-id="\${escapeHtml(o.id)}" title="配置此模型">⚙</span>\`
          : '';
        const checkHtml = isSel
          ? '<svg class="m-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5L6.5 11.5L12.5 4.5"/></svg>'
          : '';
        return groupHeader + \`
          <button type="button" class="m-item\${isSel ? ' selected' : ''}\${o.disabled ? ' disabled' : ''}" data-model-id="\${escapeHtml(o.id)}" title="\${escapeHtml(o.disabledReason || o.description || o.name)}">
            <span class="m-dot" style="background:\${o.busyLevel === 'unavailable' ? '#f45b69' : pal.dot}"></span>
            <span class="m-name">\${escapeHtml(o.name)}</span>
            \${effStr ? \`<span class="m-eff" style="color:\${effColor}">\${effStr}</span>\` : ''}
            \${badgeHtml}
            <span class="m-right-meta">\${creditHtml}\${editHtml}\${checkHtml}</span>
          </button>
        \`;
      }).join('');

      // Optional Max mode toggle if supported by current WorkBuddy account
      const maxHtml = typeof provider.onMaxModeChange === 'function'
        ? \`<div class="m-top-bar"><span>Max 模式</span><div class="m-switch\${provider.isMaxMode ? ' on' : ''}" id="m-max-switch" role="switch" aria-checked="\${!!provider.isMaxMode}"></div></div>\`
        : '';

      // Live description line
      const descText = state.hoveredModelDesc || activeOpt?.description || '';
      const descHtml = descText ? \`<div class="m-desc-line" id="m-desc-line">\${escapeHtml(descText)}</div>\` : '<div class="m-desc-line" id="m-desc-line" style="display:none"></div>';

      // Context window switcher capsule bar
      let winHtml = '';
      if (activeOpt && Array.isArray(activeOpt.supportedContextWindows) && activeOpt.supportedContextWindows.length > 1) {
        const optimisticWin = state.pendingWin && state.pendingWin.id === activeOpt.id && Date.now() < state.pendingWin.until
          ? state.pendingWin.win
          : null;
        const curWin = optimisticWin || activeOpt.selectedContextWindow || sel?.maxInputTokens || activeOpt.defaultContextWindow;
        const winPal = activeSliderPalette(activeOpt);
        winHtml = \`
          <div class="m-win-bar" style="border-color: color-mix(in srgb, \${winPal.dot} 32%, var(--wb-border)); --wb-win-accent: \${winPal.dot};">
            <span class="m-win-label">上下文窗口</span>
            <div class="m-win-btns" id="m-win-btns">
              <span class="m-win-thumb" id="m-win-thumb"></span>
              \${activeOpt.supportedContextWindows.map(w => \`
                <button type="button" class="m-win-btn\${w === curWin ? ' active' : ''}" data-win="\${w}">\${fmtWindow(w)}</button>
              \`).join('')}
            </div>
          </div>
        \`;
      }

      // Effort slider + thinking quick toggle
      const steps = getEffortSteps(activeOpt);
      const curEff = getCurrentEffort(activeOpt, sel);
      const curIdx = Math.max(0, steps.indexOf(curEff));
      const isOff = curEff === 'off';
      const sPal = activeSliderPalette(activeOpt);
      // thumb 直径 14px：几何换算里的 inset / 轨道宽度必须与 .m-slider-thumb 的 CSS 尺寸一致，
      // 否则点击落点会偏移（拖拽换算 idxFromClientX 用的是同一组常量）。
      const THUMB_R = 7;
      const THUMB_D = 14;
      const calcSliderGeom = (idx, offNow) => {
        const ratio = steps.length <= 1 ? 1 : (idx / (steps.length - 1));
        const thumbLeft = \`calc(\${THUMB_R}px + (100% - \${THUMB_D}px) * \${ratio})\`;
        const fillWidth = (steps.length <= 1 || (!offNow && idx >= steps.length - 1))
          ? '100%'
          : (offNow ? \`\${THUMB_D}px\` : \`calc(\${THUMB_D}px + (100% - \${THUMB_D}px) * \${ratio})\`);
        return { thumbLeft, fillWidth };
      };
      let effortHtml = '';
      if (steps.length > 0) {
        const { thumbLeft, fillWidth } = calcSliderGeom(curIdx, isOff);
        const ticksHtml = steps.length > 1
          ? steps.map((_, idx) => {
              const rTick = idx / (steps.length - 1);
              return idx === curIdx ? '' : \`<span class="m-tick" style="left:calc(\${THUMB_R}px + (100% - \${THUMB_D}px) * \${rTick})"></span>\`;
            }).join('')
          : '';
        const thinkPillHtml = activeOpt?.canDisableThinking
          ? \`<button type="button" class="m-think-pill\${!isOff ? ' on' : ''}" id="m-think-toggle">\${!isOff ? '思考 开' : '思考 关'}</button>\`
          : '';
        const fillInnerHtml = '<div class="m-slider-streaks"><i></i><i></i><i></i></div>';
        const fillBgStyle = \`background:\${sPal.grad};\`;
        // 图标滑轨版式：头部只有图标（hover 提示「思考强度」），值收进胶囊，思考开关挪到行尾。
        const isIconLayout = state.effortLayout !== 'compact';
        const effortHeadHtml = isIconLayout
          ? \`<span class="m-effort-glyph" title="思考强度" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M3.9 12.1L5 11M11 5l1.1-1.1"/><circle cx="8" cy="8" r="2.3"/></svg></span>\`
          : \`<div class="m-effort-head"><span class="m-effort-title">思考强度</span>\${thinkPillHtml}</div>\`;
        const effortTailHtml = isIconLayout ? thinkPillHtml : '';
        effortHtml = \`
          <div class="m-effort-sec">
            <div class="m-effort-row\${isIconLayout ? ' is-icon' : ''}">
              \${effortHeadHtml}
              <div class="m-slider\${isOff ? ' is-off' : ''}" id="m-slider" role="slider" tabindex="0" aria-label="思考强度" aria-valuemin="0" aria-valuemax="\${steps.length - 1}" aria-valuenow="\${curIdx}" aria-valuetext="\${escapeHtml(EFFORT_LABELS[steps[curIdx]] || curEff || '')}" title="点击或拖动切换思考强度 · 右键切换配色" style="box-shadow: 0 0 6px \${sPal.glow};">
                <div class="m-slider-fill" id="m-slider-fill" style="width:\${fillWidth};\${fillBgStyle}">
                  \${fillInnerHtml}
                </div>
                <div class="m-slider-ticks">\${ticksHtml}</div>
                <div class="m-slider-thumb" id="m-slider-thumb" style="left:\${thumbLeft};"></div>
              </div>
              <span class="m-effort-val\${isIconLayout ? ' is-capsule' : ''}" id="m-eff-val" style="color:\${isOff ? 'var(--wb-ink-3)' : sPal.text}">\${EFFORT_LABELS[steps[curIdx]] || curEff || ''}</span>
              \${effortTailHtml}
            </div>
          </div>
        \`;
      }

      const curSkinObj = CARD_SKINS.find(s => s.id === state.cardSkin) || CARD_SKINS[0];
      const curFxObj = EFFECT_STYLES.find(f => f.id === state.effectStyle) || EFFECT_STYLES[0];
      const curThemeObj = SLIDER_THEMES.find(t => t.id === state.sliderTheme) || SLIDER_THEMES[0];
      const filterLabel = state.compactList ? \`全部 (\${allOpts.length})\` : '只看常用';
      const effortLayoutLabel = (EFFORT_LAYOUTS.find(l => l.id === state.effortLayout) || EFFORT_LAYOUTS[0]).label;
      const customBtnHtml = provider.footerAction?.label
        ? \`<button type="button" class="m-foot-link" id="m-footer-action">\${escapeHtml(provider.footerAction.label)}</button>\`
        : '';

      syncThemeAttr();

      modelBody.innerHTML = \`
        \${maxHtml}
        <div class="m-list" id="m-list">\${listHtml}</div>
        \${descHtml}
        \${winHtml}
        \${effortHtml}
        <div class="m-fx-row">
          <button type="button" class="m-fx-chip" id="m-cycle-skin" title="切换卡片皮肤（曜石暗夜 / 毛玻璃 / 赛博霓虹 / 复古终端）">
            <span>\${curSkinObj.icon}</span><span>\${curSkinObj.label}</span>
          </button>
          <button type="button" class="m-fx-chip" id="m-cycle-effect" title="切换动效风格（星云流光 / 极简静态）">
            <span>\${curFxObj.icon}</span><span>\${curFxObj.label}</span>
          </button>
          <button type="button" class="m-fx-chip" id="m-cycle-theme" title="切换配色主题">
            <span class="m-fx-swatch" style="background:\${sPal.dot}"></span><span>\${curThemeObj.label}</span>
          </button>
        </div>
        <div class="m-foot-tools">
          <div class="m-foot-group">
            <button type="button" class="m-foot-link" id="m-toggle-filter">\${filterLabel}</button>
            <button type="button" class="m-foot-link" id="m-toggle-effort-layout" title="切换思考强度区域样式（图标滑轨 / 紧凑滑块）">\${effortLayoutLabel}</button>
            \${customBtnHtml}
          </div>
          <button type="button" class="m-foot-link" id="m-open-native">原生菜单</button>
        </div>
      \`;

      // Auto-scroll selected item into center when first opened
      if (scrollToSelected) {
        requestAnimationFrame(() => {
          const listEl = modelPop.querySelector('#m-list');
          const selEl = listEl?.querySelector('.m-item.selected');
          if (listEl && selEl) {
            listEl.scrollTop = Math.max(0, selEl.offsetTop - listEl.clientHeight / 2 + selEl.clientHeight / 2);
          }
        });
      }

      // Bind Max switch
      modelPop.querySelector('#m-max-switch')?.addEventListener('click', (e) => {
        e.stopPropagation();
        provider.onMaxModeChange?.(!provider.isMaxMode);
        setTimeout(() => { if (state.modelOpen) renderModelPopover(false); }, 60);
      });

      // Bind model items
      const descEl = modelPop.querySelector('#m-desc-line');
      for (const item of modelPop.querySelectorAll('.m-item')) {
        const id = item.getAttribute('data-model-id');
        const target = allOpts.find(o => o.id === id);
        item.addEventListener('pointerenter', () => {
          if (descEl && target?.description) {
            descEl.textContent = target.description;
            descEl.style.display = 'block';
          }
        });
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          const editTarget = e.target.closest?.('[data-edit-id]');
          if (editTarget) {
            closeModelPopover();
            provider.onAction?.(editTarget.getAttribute('data-edit-id'), 'edit');
            return;
          }
          if (!target || target.disabled) return;
          commitSelectModel(getModelContext(), target);
          refreshModelUiNow();
        });
      }

      // Position / smoothly slide context window capsule thumb
      const positionWinThumb = (animate = false) => {
        const btnsWrap = modelPop.querySelector('#m-win-btns');
        const thumbEl = modelPop.querySelector('#m-win-thumb');
        const activeBtn = btnsWrap?.querySelector('.m-win-btn.active');
        if (!btnsWrap || !thumbEl || !activeBtn) return;
        const targetLeft = activeBtn.offsetLeft;
        const targetWidth = activeBtn.offsetWidth;
        if (!targetWidth) return;
        const prev = state.winThumbPos;
        const sameModel = prev && prev.modelId === activeOpt?.id && prev.left != null && prev.width != null;
        const allowAnim = animate && !isStaticMode();
        if (allowAnim && sameModel && (Math.abs(prev.left - targetLeft) > 0.5 || Math.abs(prev.width - targetWidth) > 0.5)) {
          thumbEl.style.transition = 'none';
          thumbEl.style.opacity = '1';
          thumbEl.style.width = prev.width + 'px';
          thumbEl.style.transform = \`translate3d(\${prev.left}px, 0, 0)\`;
          void thumbEl.offsetWidth;
          thumbEl.style.transition = '';
          requestAnimationFrame(() => {
            thumbEl.style.width = targetWidth + 'px';
            thumbEl.style.transform = \`translate3d(\${targetLeft}px, 0, 0)\`;
          });
        } else {
          if (!allowAnim) thumbEl.style.transition = 'none';
          thumbEl.style.opacity = '1';
          thumbEl.style.width = targetWidth + 'px';
          thumbEl.style.transform = \`translate3d(\${targetLeft}px, 0, 0)\`;
          if (!allowAnim) {
            void thumbEl.offsetWidth;
            thumbEl.style.transition = '';
          }
        }
        state.winThumbPos = { modelId: activeOpt?.id || null, left: targetLeft, width: targetWidth };
      };
      requestAnimationFrame(() => positionWinThumb(true));

      // Bind context window quick buttons
      for (const wb of modelPop.querySelectorAll('.m-win-btn')) {
        wb.addEventListener('click', (e) => {
          e.stopPropagation();
          const win = Number(wb.getAttribute('data-win'));
          if (activeOpt && Number.isFinite(win)) {
            const btnsWrap = modelPop.querySelector('#m-win-btns');
            const thumbEl = modelPop.querySelector('#m-win-thumb');
            btnsWrap?.querySelectorAll('.m-win-btn').forEach(b => b.classList.toggle('active', b === wb));
            if (thumbEl && wb.offsetWidth) {
              thumbEl.style.opacity = '1';
              thumbEl.style.width = wb.offsetWidth + 'px';
              thumbEl.style.transform = \`translate3d(\${wb.offsetLeft}px, 0, 0)\`;
              state.winThumbPos = { modelId: activeOpt.id, left: wb.offsetLeft, width: wb.offsetWidth };
            }
            commitContextWindow(getModelContext(), activeOpt, win);
            clearTimeout(state.winSyncTimer);
            state.winSyncTimer = setTimeout(() => {
              renderModelCapsuleButton();
              if (state.modelOpen) renderModelPopover(false);
            }, 460);
          }
        });
      }

      // Bind quick thinking toggle pill
      modelPop.querySelector('#m-think-toggle')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!activeOpt) return;
        commitThinkingToggle(getModelContext(), activeOpt, isOff);
        refreshModelUiNow();
      });

      // Bind effort slider drag & right-click theme cycle
      const slider = modelPop.querySelector('#m-slider');
      if (slider && steps.length > 0) {
        const fill = modelPop.querySelector('#m-slider-fill');
        const thumb = modelPop.querySelector('#m-slider-thumb');
        const valEl = modelPop.querySelector('#m-eff-val');

        const idxFromClientX = (clientX) => {
          if (steps.length <= 1) return 0;
          const rect = slider.getBoundingClientRect();
          const usable = Math.max(1, rect.width - THUMB_D);
          const ratio = Math.max(0, Math.min(1, (clientX - rect.left - THUMB_R) / usable));
          return Math.round(ratio * (steps.length - 1));
        };

        const previewIdx = (idx) => {
          const step = steps[idx];
          const offNow = step === 'off';
          const { thumbLeft, fillWidth } = calcSliderGeom(idx, offNow);
          thumb.style.left = thumbLeft;
          fill.style.width = fillWidth;
          slider.classList.toggle('is-off', offNow);
          valEl.textContent = EFFORT_LABELS[step] || step;
          slider.setAttribute('aria-valuenow', String(idx));
          slider.setAttribute('aria-valuetext', valEl.textContent);
          valEl.style.color = offNow ? 'var(--wb-ink-3)' : sPal.text;
        };

        slider.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          slider.setPointerCapture(e.pointerId);
          state.dragging = true;
          slider.classList.add('dragging');
          const idx = idxFromClientX(e.clientX);
          state.dragValueIndex = idx;
          previewIdx(idx);
        });

        slider.addEventListener('pointermove', (e) => {
          if (!state.dragging) return;
          const idx = idxFromClientX(e.clientX);
          if (idx !== state.dragValueIndex) {
            state.dragValueIndex = idx;
            previewIdx(idx);
          }
        });

        const finishDrag = (e) => {
          if (!state.dragging) return;
          state.dragging = false;
          slider.classList.remove('dragging');
          const idx = state.dragValueIndex != null ? state.dragValueIndex : idxFromClientX(e.clientX);
          state.dragValueIndex = null;
          commitEffortStep(getModelContext(), activeOpt, steps[idx]);
          refreshModelUiNow();
        };
        slider.addEventListener('pointerup', finishDrag);
        slider.addEventListener('pointercancel', () => {
          state.dragging = false;
          state.dragValueIndex = null;
          slider.classList.remove('dragging');
          previewIdx(curIdx);
        });

        slider.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const curT = SLIDER_THEMES.findIndex(t => t.id === state.sliderTheme);
          const next = SLIDER_THEMES[(curT + 1) % SLIDER_THEMES.length];
          state.sliderTheme = next.id;
          localStorage.setItem(THEME_STORAGE_KEY, next.id);
          renderModelPopover(false);
        });
      }

      modelPop.querySelector('#m-cycle-skin')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const curS = CARD_SKINS.findIndex(s => s.id === state.cardSkin);
        const nextS = CARD_SKINS[(curS + 1) % CARD_SKINS.length];
        state.cardSkin = nextS.id;
        localStorage.setItem(SKIN_STORAGE_KEY, nextS.id);
        syncThemeAttr();
        renderModelPopover(false);
        if (ctxPop.classList.contains('open')) {
          renderCtxPopover();
        }
      });

      modelPop.querySelector('#m-cycle-effect')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const curE = EFFECT_STYLES.findIndex(f => f.id === state.effectStyle);
        const nextE = EFFECT_STYLES[(curE + 1) % EFFECT_STYLES.length];
        state.effectStyle = nextE.id;
        savedEffect = nextE.id;
        localStorage.setItem(EFFECT_STORAGE_KEY, savedEffect);
        syncThemeAttr();
        renderModelPopover(false);
        if (ctxPop.classList.contains('open')) {
          renderCtxPopover();
        }
      });

      modelPop.querySelector('#m-cycle-theme')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const curT = SLIDER_THEMES.findIndex(t => t.id === state.sliderTheme);
        const nextT = SLIDER_THEMES[(curT + 1) % SLIDER_THEMES.length];
        state.sliderTheme = nextT.id;
        localStorage.setItem(THEME_STORAGE_KEY, nextT.id);
        renderModelPopover(false);
        if (ctxPop.classList.contains('open')) {
          renderCtxPopover();
        }
      });

      modelPop.querySelector('#m-toggle-filter')?.addEventListener('click', (e) => {
        e.stopPropagation();
        state.compactList = !state.compactList;
        localStorage.setItem(FILTER_MODE_KEY, state.compactList ? '1' : '0');
        renderModelPopover(true);
      });

      modelPop.querySelector('#m-toggle-effort-layout')?.addEventListener('click', (e) => {
        e.stopPropagation();
        state.effortLayout = state.effortLayout === 'compact' ? 'icon' : 'compact';
        localStorage.setItem(EFFORT_LAYOUT_KEY, state.effortLayout);
        renderModelPopover(false);
      });

      modelPop.querySelector('#m-footer-action')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeModelPopover();
        provider.footerAction?.onClick?.();
      });

      modelPop.querySelector('#m-open-native')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openNativeModelMenu();
      });

      if (restoreFocus && modelPop.classList.contains('open')) {
        let nextFocusEl = null;
        if (restoreFocus.type === 'id') {
          nextFocusEl = modelPop.querySelector('#' + restoreFocus.val);
        } else if (restoreFocus.type === 'win') {
          nextFocusEl = modelPop.querySelector(\`.m-win-btn[data-win="\${restoreFocus.val}"]\`);
        } else if (restoreFocus.type === 'model') {
          for (const el of modelPop.querySelectorAll('.m-item')) {
            if (el.getAttribute('data-model-id') === restoreFocus.val) { nextFocusEl = el; break; }
          }
        }
        nextFocusEl?.focus?.({ preventScroll: true });
      }

    }

    function ensureMounted() {
      syncThemeAttr();
      const toolbarRight = document.querySelector('.cr-input-toolbar__right');
      const modelSelector = toolbarRight?.querySelector('.cr-model-selector') || document.querySelector('.cr-model-selector');

      if (toolbarRight && modelSelector) {
        if (!ctxHost || !ctxHost.isConnected) {
          const built = createCtxCapsuleHost();
          ctxHost = built.host;
          ctxShadow = built.sr;
          toolbarRight.insertBefore(ctxHost, modelSelector);
          // 胶囊重建后账号面板的锚点已失效；首次挂载时顺带拉一次账号给胶囊显示。
          // 失败不致命：tryLoadAccounts 会按最小间隔自动重试。
          closeAcctPopover();
          tryLoadAccounts();
        }
        // 原生模型菜单打开时必须整体让位。触发者可能是用户 shift+点击，也可能是
        // workdaddy 的 automation-model.js 主动 trigger.click()——后者 capsule 并不知情，
        // 若只看自己的 state.nativeOpen，下一次 DOM 变化就会把 capsule 按钮重新显示出来，
        // 与原生 popover 同屏叠加。
        const nativePopoverOpen = !!document.querySelector('.cr-model-selector__popover');
        if (nativePopoverOpen) {
          modelSelector.classList.remove('wb-capsule-enhanced');
          if (modelBtnHost) modelBtnHost.style.display = 'none';
        } else if (!state.nativeOpen) {
          modelSelector.classList.add('wb-capsule-enhanced');
          if (!modelBtnHost || !modelBtnHost.isConnected) {
            const built = createModelCapsuleHost();
            modelBtnHost = built.host;
            modelBtnShadow = built.sr;
            modelSelector.appendChild(modelBtnHost);
          } else {
            modelBtnHost.style.display = 'inline-flex';
          }
        }
        renderCtxCapsule();
        renderModelCapsuleButton();
        renderAcctCapsule();
        tryLoadAccounts();
      }
    }

    const onDocClick = (e) => {
      const path = e.composedPath ? e.composedPath() : [];
      if (state.modelOpen && !path.includes(modelPop) && !path.includes(modelBtnHost)) {
        closeModelPopover();
      }
      if (state.acctOpen && !path.includes(acctPop) && !path.includes(ctxHost)) closeAcctPopover();
      if (state.ctxPinned && !path.includes(ctxPop) && !path.includes(ctxHost)) {
        state.ctxPinned = false;
        ctxPop.classList.remove('open');
        ctxShadow?.getElementById('ctx-pill')?.classList.remove('pinned');
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (state.modelOpen) closeModelPopover();
        if (state.acctOpen) closeAcctPopover();
        if (state.ctxPinned) {
          state.ctxPinned = false;
          ctxPop.classList.remove('open');
          ctxShadow?.getElementById('ctx-pill')?.classList.remove('pinned');
        }
        return;
      }
      if (!state.modelOpen) return;
      const target = e.composedPath()[0];
      const sliderFocused = target?.id === 'm-slider';
      if (target?.matches?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' ||
          (sliderFocused && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key))) {
        const ctx = getModelContext();
        const { opt, sel } = resolveActiveSelection(ctx.provider, ctx.draftModel);
        const steps = getEffortSteps(opt);
        if (steps.length > 1) {
          e.preventDefault();
          const curIdx = Math.max(0, steps.indexOf(getCurrentEffort(opt, sel)));
          const delta = ['ArrowRight', 'ArrowUp'].includes(e.key) ? 1 : -1;
          const nextIdx = e.key === 'Home' ? 0 : e.key === 'End' ? steps.length - 1 :
            Math.max(0, Math.min(steps.length - 1, curIdx + delta));
          if (nextIdx !== curIdx) {
            commitEffortStep(ctx, opt, steps[nextIdx]);
            refreshModelUiNow();
          }
        }
      }
    };

    const onReducedMotionChange = () => {
      if (savedEffect || state.effectStyle === preferredEffect()) return;
      state.effectStyle = preferredEffect();
      syncThemeAttr();
      if (state.modelOpen) renderModelPopover(false);
      if (ctxPop.classList.contains('open')) renderCtxPopover();
    };
    reducedMotion.addEventListener('change', onReducedMotionChange);

    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    // 窗口尺寸变化后重新判断工具栏放不放得下账号名
    const onWinResize = () => { renderAcctCapsule(); };
    window.addEventListener('resize', onWinResize);

    // 弹层开合 → 通知 workdaddy 让右下角 FAB 让位。
    // capsule 弹层 portal 的 z-index(2147483640) 低于 workdaddy FAB(2147483647)，
    // 模型选择器就在输入框右下角，弹层向上展开必然与 FAB 重叠，不让位会被盖住并吃掉点击。
    let fabCovered = false;
    function notifyFabCover(open) {
      const next = !!open;
      if (next === fabCovered) return;
      fabCovered = next;
      try {
        window.dispatchEvent(new CustomEvent('workdaddy:capsule-popover', { detail: { open: next } }));
      } catch {}
    }
    // 盯三个弹层元素的 class（上下文 / 模型 / 账号），一次覆盖所有开合路径。
    const popStateObserver = new MutationObserver(() => {
      notifyFabCover(
        ctxPop.classList.contains('open')
        || modelPop.classList.contains('open')
        || acctPop.classList.contains('open'),
      );
    });
    popStateObserver.observe(ctxPop, { attributes: true, attributeFilter: ['class'] });
    popStateObserver.observe(modelPop, { attributes: true, attributeFilter: ['class'] });
    popStateObserver.observe(acctPop, { attributes: true, attributeFilter: ['class'] });

    // 页面级 DOM 变化必须节流：ensureMounted() 会同步做 getComputedStyle(document.body) 与
    // React fiber 遍历，切会话/长消息列表重渲染的 mutation 量足以卡死主线程
    // （workdaddy 自己的 body observer 已为此做 rAF 节流，capsule 原实现是同步执行）。
    let mountPending = false;
    const observer = new MutationObserver(() => {
      if (mountPending) return;
      mountPending = true;
      const raf = window.requestAnimationFrame || function (cb) { window.setTimeout(cb, 16); };
      raf(() => {
        mountPending = false;
        ensureMounted();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const themeObserver = new MutationObserver(() => {
      syncThemeAttr();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-cr-theme', 'style'] });
    const crThemeRoot = document.querySelector('.cr-theme');
    if (crThemeRoot && crThemeRoot !== document.documentElement) {
      themeObserver.observe(crThemeRoot, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-cr-theme', 'style'] });
    }

    window.__wbCapsuleUpdate = (telemetry) => {
      state.telemetry = telemetry;
      ensureMounted();
      renderCtxCapsule();
      if (ctxPop.classList.contains('open')) renderCtxPopover();
      renderModelCapsuleButton();
      renderAcctCapsule();
    };

    const cleanup = () => {
      reducedMotion.removeEventListener('change', onReducedMotionChange);
      observer.disconnect();
      themeObserver.disconnect();
      popStateObserver.disconnect();
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onWinResize);
      clearTimeout(state.acctConfirmTimer);
      notifyFabCover(false);
      portalHost?.remove();
      ctxHost?.remove();
      modelBtnHost?.remove();
      document.querySelectorAll('.cr-model-selector.wb-capsule-enhanced').forEach(el => el.classList.remove('wb-capsule-enhanced'));
      globalStyle?.remove();
      delete window.__wbCapsuleUpdate;
      delete window.__wbCapsuleVersion;
      delete window.__wbCapsuleInstance;
      delete window.__wbCapsuleCleanup;
    };

    window.__wbCapsuleCleanup = cleanup;
    window.__wbCapsuleVersion = VERSION;
    // 实例 id：仅在全新安装时生成。daemon 用它识别「UI 换了新实例」，
    // 客户端重启 / 重新注入后据此作废推送签名缓存，否则新 UI 永远收不到状态。
    try {
      window.__wbCapsuleInstance = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    } catch {}
    ensureMounted();
    return { version: VERSION, cleanup, reused: false };
  })()`;
  return { version: UI_VERSION, script };
}

module.exports = { UI_VERSION, buildCapsuleUiModule };
