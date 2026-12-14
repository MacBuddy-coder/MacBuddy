# MacBuddy

**MacBuddy** 是一套面向 Mac 的 AI 编码客户端增强工具集，为 WorkBuddy 与 CodeBuddy 桌面端提供多账号、自动化与体验增强能力。项目维护重点在 **macOS 12+（Apple Silicon）**，旗下构建并维护五个产品：**WorkDaddy**、**WorkDaddy AI**、**CodeDaddy CN**、**CodeDaddy** 四个客户端壳，以及常驻 macOS 菜单栏的四合一启动器 **WorkDaddy Hub**。

多账号独立备份、账号池互通、点切即用；自动签到与积分管理；免打扰模式让 AI 无人值守跑长任务；跨账号会话迁移、异常中断自动续接；账号与配置全部留在本机，走本机回环 CDP 注入。

- 项目仓库：https://github.com/MacBuddy-coder/MacBuddy
- 当前版本：`6.0.0.0`（`DAEMON_BUILD_ID = release-6.0.0.0-macos-release`）
- 平台：**macOS 12+（当前维护重点）**；Windows / Linux 脚本保留

## 产品矩阵

同一份 `scripts/` 构建，宿主机差异集中登记在 `scripts/profiles.js` 的 `CAPABILITY_MATRIX`，四项固定：

| 产品 | profile | 宿主客户端 | daemon 端口 |
| --- | --- | --- | --- |
| WorkDaddy | `workbuddy-cn` | WorkBuddy | 47832 |
| WorkDaddy AI | `workbuddy-ai` | WorkBuddy AI | 47833 |
| CodeDaddy CN | `codebuddy-cn` | CodeBuddy CN | 47834 |
| CodeDaddy | `codebuddy-intl` | CodeBuddy | 47835 |

**WorkDaddy Hub**（`scripts/hub/`）：常驻 macOS 菜单栏的四合一启动器。菜单栏图标旁实时显示运行中的产品数；下拉菜单每行一款客户端，状态灯（灰未运行 / 绿运行中 / 橙客户端在跑但未挂载 / 橙脉冲处理中）+ 一键启动 / 停止；悬停弹出账号浮窗，显示账号总数、各账号剩余积分、今日签到、连续登录天数与积分最近到期日；内置设置面板：菜单栏计数、账号浮窗开关、开机自启（launchd）、每日自动检查更新，手动检查更新走 GitHub API 优先 + Releases 网页解析兜底。

## 功能亮点

### 账号与积分

- 多账号独立备份与一键恢复，账号池跨产品互通（只读扫描、字节复制、不覆盖已有账号，一键全量导入上限 50 个）
- 自动签到、积分余额与到期段缓存，低于 100 积分时任务完成自动切到积分最高账号
- 成长中心连续登录奖励面板内直接领取；所有账号共用一套会话与工作区，切换只转移归属

### 会话与任务

- 跨账号会话复制 / 迁移与自动同步、会话 Fork、跨账号全局搜索、置顶同步、导入导出与加密传输
- 免打扰模式无人值守长任务；异常中断自动续接
- 客户端全盘发现（支持非系统盘与新电脑），进程探测与退出收尾完整，daemon 不再空转拉起

### 体验

- 毛玻璃主题、视频壁纸、快捷提示词与暂存；低负载模式一键关闭毛玻璃 / 动画 / 视频解码并降低后台轮询
- 面板性能优化：侧边栏 15 秒缓存 + 指纹跳过重建，页面隐藏暂停轮询
- CodeDaddy 切号后 IDE 窗口与扩展宿主完整重载；滚动条 / 主题 / 页面操作与 WorkDaddy 对齐

## 安装

从 [Releases](https://github.com/MacBuddy-coder/MacBuddy/releases) 下载对应产品的 DMG（五个包 + `SHA256SUMS.txt`）：

```bash
shasum -a 256 -c <(curl -sL https://github.com/MacBuddy-coder/MacBuddy/releases/download/v6.0.0.0/SHA256SUMS.txt | grep workdaddyhub)
```

- 系统要求：macOS 12+，Apple Silicon（DMG 为 arm64 构建）
- 装好后打开 WorkDaddy Hub，从菜单栏选择要唤醒的客户端即可；每个壳首次使用会引导完成 daemon 与 CDP 注入链路
- 包为 ad-hoc 签名：首次打开若被 Gatekeeper 拦截，右键 →「打开」一次即可

## 开发与构建

要求 Node.js >= 22（daemon 使用 `--experimental-sqlite`）。

```bash
# 语法与配置守卫
node --check scripts/daemon.js
node scripts/check-release-config.js
node scripts/check-build-matrix.js
node scripts/check-test-inventory.js

# macOS：四个产品壳 DMG（ver 取自 daemon.js 的 DAEMON_VERSION）
bash scripts/build-mac-dmg.sh

# macOS：WorkDaddy Hub 菜单栏启动器（--dmg 可选）
bash scripts/build-hub-app.sh [--dmg]

# Windows：原生启动器与全量安装包（需要 Git Bash、Inno Setup 6、Python、Go 1.24+）
powershell -File scripts/build-windows-native.ps1
powershell -File scripts/build-win-release.ps1 -Version 6.0.0.0
```

`release/` 是产物目录，不要直接改里面的脚本当作修复；修复必须落在 `scripts/` 再重新构建。全量构建与不指定 profile 的打包会先调用 `scripts/clean-release.js` 清空旧产物（保留 `.cache/` 工具链）。

`scripts/node_modules/ws` 是运行时唯一内置依赖（MIT），为保持仓库可直接运行而保留；新增依赖时请同时提交 `package.json` 与锁文件。

## 测试与门禁

测试文件（`scripts/test/*.test.js`）纳入版本控制。每次推送与 PR 都会执行源码语法、版本一致性、构建矩阵、测试清单、PowerShell 解析、全部单元测试和 Go 启动器测试；任一失败都不会构建新包：

```bash
node scripts/check-release-config.js
node scripts/check-build-matrix.js
node scripts/check-test-inventory.js
node --test --test-timeout=120000 scripts/test/*.test.js
```

当前基线：**275 项测试 / 28 个测试文件全绿**。只有 `scripts/test/` 顶层的 `*.test.js` 会被流水线收集，`check-test-inventory.js` 会直接拦下子目录里的孤岛测试。

推送前可在本地启用同一套门禁，测试不通过会直接中止 `git push`：

```bash
git config core.hooksPath .githooks
```

钩子只需要 Node；检测到 PowerShell 时会额外校验 `.ps1` 语法，涉及打包 staging 的测试需要 Python，缺失时会明确跳过，并在 CI 上完整执行。

界面文案规范：只写是什么、值多少、下一步做什么——不写机制解释和说明性副标题，不用括号补充、引号包裹分类名、省略号、解释性冒号和句末句号，状态靠颜色与字重区分。`scripts/test/build-and-bridge.test.js` 会对新增界面文案做拦截，改完文案必须重新打包才会生效。

## 发布流程

- 推送任意分支或发起 PR：只做校验，不发布。
- 推送到 `master` 时，若 `scripts/daemon.js` 的 `DAEMON_VERSION` 对应的 `v<版本>` 标签尚不存在，自动构建 Windows 侧 4 个产品 × Setup/Portable 共 8 个主包与 `SHA256SUMS.txt` 并发布 Release。
- macOS 侧 DMG 与 Hub 由 `scripts/build-mac-dmg.sh` / `scripts/build-hub-app.sh --dmg` 本地构建后追加到同一 Release（当前 `v6.0.0.0` 共 6 个资产）。
- 版本号必须与 README、`DAEMON_BUILD_ID` 同步，否则 `check-release-config.js` 校验失败。

## 许可

本项目采用 **GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later）**。许可声明见 `LICENSE`，GNU AGPL v3 全文见 `LICENSE.AGPL-3.0.txt`，修改说明见 `NOTICE`。

AGPL 允许使用、修改、分发和商业使用，但有义务：

- 修改版必须以 AGPL-3.0-or-later 发布；
- 分发二进制或安装包时，必须向接收者提供完整的对应源码；
- 通过网络提供服务时，应按 AGPL 第 13 条向用户提供源码获取方式；
- 保留版权、许可与修改说明，不得移除原有声明。

仅在自己电脑上使用通常不触发分发义务；一旦公开分发安装包或提供在线服务，请先完成上述合规动作。

第三方组件：`ws`（MIT）、React / ReactDOM（MIT，见 `toast-runtime.js`）、DOMPurify（Apache-2.0 / MPL-2.0）、marked（MIT）等，相关许可声明保留在源文件中。

## 声明

本项目与 WorkBuddy / CodeBuddy 官方无隶属关系；WorkBuddy 及相关商标、资源归其权利人所有。请自行评估使用风险并遵守相关服务条款。
