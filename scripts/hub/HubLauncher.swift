// WorkDaddy Hub —— 四合一菜单栏启动器（纯菜单栏，无悬浮窗口）
// 顶部菜单栏常驻图标：旁边动态显示运行中的产品数；
// 点击图标下拉菜单：每行展示一款客户端的状态灯 + 名称 + 「启动/停止」按钮，
// 鼠标悬停该行约 0.4s 弹出账号浮窗：账号数、各账号剩余积分、今日签到、
// 连续登录天数、积分最近到期日。
// 点击即完成 daemon + CDP 注入链路的唤醒/停止。菜单打开期间状态实时刷新。

import AppKit

// 产品定义：与 profiles.js / relaunch-with-cdp.sh 的四款一一对应
struct Product {
    let profile: String      // WBSWITCH_PROFILE
    let appName: String      // /Applications 下检测的宿主客户端
    let title: String        // 菜单里显示名
    let daemonPort: Int      // daemon 端口（与 profiles 默认一致）
}

let PRODUCTS: [Product] = [
    Product(profile: "workbuddy-cn",  appName: "WorkBuddy",     title: "WorkBuddy",        daemonPort: 47832),
    Product(profile: "workbuddy-ai",  appName: "WorkBuddy AI",  title: "WorkBuddy AI",     daemonPort: 47833),
    Product(profile: "codebuddy-cn",  appName: "CodeBuddy CN",  title: "CodeBuddy CN",     daemonPort: 47834),
    Product(profile: "codebuddy-intl", appName: "CodeBuddy",    title: "CodeBuddy 国际版",  daemonPort: 47835),
]

// ---------- 小工具 ----------
private func animate(_ changes: () -> Void, duration: TimeInterval = 0.15) {
    CATransaction.begin()
    CATransaction.setAnimationDuration(duration)
    changes()
    CATransaction.commit()
}

private let moneyFmt: NumberFormatter = {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.minimumFractionDigits = 2
    f.maximumFractionDigits = 2
    return f
}()

private func money(_ v: Double) -> String {
    "¥ " + (moneyFmt.string(from: NSNumber(value: v)) ?? String(format: "%.2f", v))
}

private func maskPhone(_ p: String) -> String {
    let digits = p.filter { $0.isNumber }
    if digits.count >= 11 { return "\(digits.prefix(3))****\(digits.suffix(4))" }
    return p.isEmpty ? "账号" : p
}

private let expiryFmt: DateFormatter = {
    let f = DateFormatter()
    f.dateFormat = "yyyy-MM-dd"
    return f
}()

// ---------- 账号信息（来自 daemon GET /api/accounts） ----------
struct AccountInfo {
    let phone: String
    let nickname: String
    let credits: Double?
    let unlimited: Bool
    let expiry: Date?        // 最早到期的有效积分段
    let checkedIn: Bool      // 今日已签到（daemon 只返回当天且成功的记录）
    let streakDays: Int?     // 连续登录天数
}

private func parseAccounts(_ data: Data) -> [AccountInfo]? {
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          obj["ok"] as? Bool == true,
          let arr = obj["accounts"] as? [[String: Any]] else { return nil }
    return arr.map { a in
        let segs = (a["creditSegments"] as? [[String: Any]]) ?? []
        var expiry: Date?
        for s in segs {
            guard let rem = (s["remaining"] as? NSNumber)?.doubleValue, rem > 0 else { continue }
            if let ts = (s["expiresAt"] as? NSNumber)?.doubleValue, ts > 0 {
                let d = Date(timeIntervalSince1970: ts / 1000)
                if expiry == nil || d < expiry! { expiry = d }
            }
        }
        let checkin = a["checkin"] as? [String: Any]
        let streak = a["activityStreak"]
        var streakDays: Int?
        if let d = streak as? [String: Any], let days = (d["days"] as? NSNumber)?.intValue {
            streakDays = days
        } else if let days = (streak as? NSNumber)?.intValue {
            streakDays = days
        }
        return AccountInfo(
            phone: a["phone"] as? String ?? "",
            nickname: a["nickname"] as? String ?? "",
            credits: (a["credits"] as? NSNumber)?.doubleValue,
            unlimited: a["creditUnlimited"] as? Bool == true,
            expiry: expiry,
            checkedIn: checkin != nil,
            streakDays: streakDays)
    }
}

// ---------- 状态圆点：灰=停止，绿光=运行，橙=未挂载，橙脉冲=处理中 ----------
class StatusDot: NSView {
    enum State { case off, on, warn, busy }
    var state: State = .off { didSet { apply() } }

    override func viewDidMoveToWindow() {
        wantsLayer = true
        apply()
    }
    override func layout() {
        super.layout()
        layer?.cornerRadius = bounds.width / 2
    }

    private func apply() {
        guard let l = layer else { return }
        l.cornerRadius = bounds.width / 2
        l.borderWidth = 0
        l.shadowOffset = .zero
        switch state {
        case .off:
            stopPulse()
            l.backgroundColor = NSColor.labelColor.withAlphaComponent(0.22).cgColor
            l.borderColor = NSColor.separatorColor.cgColor
            l.borderWidth = 1
            l.shadowOpacity = 0
        case .on:
            stopPulse()
            l.backgroundColor = NSColor.systemGreen.cgColor
            l.shadowColor = NSColor.systemGreen.cgColor
            l.shadowOpacity = 0.6
            l.shadowRadius = 3.5
        case .warn:
            stopPulse()
            l.backgroundColor = NSColor.systemOrange.cgColor
            l.shadowOpacity = 0
        case .busy:
            l.backgroundColor = NSColor.systemOrange.cgColor
            l.shadowColor = NSColor.systemOrange.cgColor
            l.shadowOpacity = 0.5
            l.shadowRadius = 3
            startPulse()
        }
    }

    private func startPulse() {
        guard layer?.animation(forKey: "pulse") == nil else { return }
        let anim = CABasicAnimation(keyPath: "opacity")
        anim.fromValue = 1.0
        anim.toValue = 0.35
        anim.duration = 0.7
        anim.autoreverses = true
        anim.repeatCount = .infinity
        anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        layer?.add(anim, forKey: "pulse")
    }
    private func stopPulse() {
        layer?.removeAnimation(forKey: "pulse")
    }
}

// ---------- 胶囊按钮：图标模式，悬停渐亮（颜色随系统深浅色自适应） ----------
class PillButton: NSButton {
    enum Style { case primary, secondary }
    let pillStyle: Style
    private var hovering = false { didSet { restyle() } }

    init(icon: String, style: Style, tip: String) {
        self.pillStyle = style
        super.init(frame: NSRect(x: 0, y: 0, width: 26, height: 22))
        isBordered = false
        wantsLayer = true
        setButtonType(.momentaryChange)
        var sym = NSImage(systemSymbolName: icon, accessibilityDescription: tip)
        sym = sym?.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 9.5, weight: .semibold))
        self.image = sym
        self.toolTip = tip
    }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        restyle()
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for ta in trackingAreas where ta.owner === self && ta.userInfo == nil {
            removeTrackingArea(ta)
        }
        if window != nil {
            addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil))
        }
    }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }

    func restyle() {
        guard let l = layer else { return }
        l.cornerRadius = 7
        l.borderWidth = 0
        var bg: NSColor
        var fg: NSColor
        switch pillStyle {
        case .primary:
            let alpha: CGFloat = isEnabled ? (hovering ? 0.95 : 0.80) : 0.18
            bg = NSColor.controlAccentColor.withAlphaComponent(alpha)
            fg = isEnabled ? NSColor.white.withAlphaComponent(hovering ? 1.0 : 0.92) : NSColor.secondaryLabelColor
        case .secondary:
            let alpha: CGFloat = isEnabled ? (hovering ? 0.18 : 0.10) : 0.05
            bg = NSColor.labelColor.withAlphaComponent(alpha)
            fg = isEnabled ? (hovering ? NSColor.labelColor : NSColor.secondaryLabelColor) : NSColor.tertiaryLabelColor
        }
        animate {
            l.backgroundColor = bg.cgColor
        }
        contentTintColor = fg
        animate(duration: 0.12) {
            let s: CGFloat = hovering && isEnabled ? 1.06 : 1.0
            l.transform = CATransform3DMakeScale(s, s, 1)
        }
    }
}

// ---------- 菜单内的产品行（自定义 NSMenuItem 视图） ----------
class ProductRow: NSView {
    enum State { case idle, running, partial, waking, stopping }
    let product: Product
    let dot = StatusDot(frame: NSRect(x: 0, y: 0, width: 9, height: 9))
    let nameBtn: NSButton
    let nameLabel: NSTextField
    let subLabel: NSTextField
    let wakeBtn: PillButton
    let stopBtn: PillButton
    var installed: Bool
    var state: State = .idle { didSet { apply() } }
    var onWake: ((Product) -> Void)?
    var onStop: ((Product) -> Void)?
    var onHover: ((ProductRow) -> Void)?
    var onHoverEnd: (() -> Void)?
    private var hovering = false { didSet { applyHover() } }

    init(product: Product, installed: Bool) {
        self.product = product
        self.installed = installed
        nameBtn = NSButton(title: product.title, target: nil, action: nil)
        nameLabel = NSTextField(labelWithString: product.title)
        subLabel = NSTextField(labelWithString: installed ? "未运行" : "未安装")
        wakeBtn = PillButton(icon: "play.fill", style: .primary, tip: "启动 / 接入注入")
        stopBtn = PillButton(icon: "stop.fill", style: .secondary, tip: "停止并退出客户端")
        super.init(frame: NSRect(x: 0, y: 0, width: 264, height: 40))
        wantsLayer = true
        layer?.cornerRadius = 6

        for v: NSView in [dot, nameLabel, subLabel, wakeBtn, stopBtn] { addSubview(v); v.translatesAutoresizingMaskIntoConstraints = false }
        nameBtn.isBordered = false
        nameBtn.translatesAutoresizingMaskIntoConstraints = false
        nameBtn.target = self
        nameBtn.action = #selector(wakeClicked)
        addSubview(nameBtn)
        nameBtn.alphaValue = 0 // 透明点击层：点名字区域=启动
        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: 40),
            widthAnchor.constraint(equalToConstant: 264),
            dot.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            dot.centerYAnchor.constraint(equalTo: centerYAnchor),
            dot.widthAnchor.constraint(equalToConstant: 9),
            dot.heightAnchor.constraint(equalToConstant: 9),
            nameLabel.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 9),
            nameLabel.topAnchor.constraint(equalTo: topAnchor, constant: 5),
            subLabel.leadingAnchor.constraint(equalTo: nameLabel.leadingAnchor),
            subLabel.topAnchor.constraint(equalTo: nameLabel.bottomAnchor, constant: 1),
            subLabel.trailingAnchor.constraint(lessThanOrEqualTo: wakeBtn.leadingAnchor, constant: -8),
            nameLabel.trailingAnchor.constraint(lessThanOrEqualTo: wakeBtn.leadingAnchor, constant: -8),
            wakeBtn.trailingAnchor.constraint(equalTo: stopBtn.leadingAnchor, constant: -6),
            wakeBtn.centerYAnchor.constraint(equalTo: centerYAnchor),
            wakeBtn.widthAnchor.constraint(equalToConstant: 26),
            wakeBtn.heightAnchor.constraint(equalToConstant: 22),
            stopBtn.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            stopBtn.centerYAnchor.constraint(equalTo: centerYAnchor),
            stopBtn.widthAnchor.constraint(equalToConstant: 26),
            stopBtn.heightAnchor.constraint(equalToConstant: 22),
            nameBtn.leadingAnchor.constraint(equalTo: leadingAnchor),
            nameBtn.topAnchor.constraint(equalTo: topAnchor),
            nameBtn.trailingAnchor.constraint(equalTo: wakeBtn.leadingAnchor, constant: -4),
            nameBtn.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        wakeBtn.target = self
        wakeBtn.action = #selector(wakeClicked)
        stopBtn.target = self
        stopBtn.action = #selector(stopClicked)
        if !installed {
            wakeBtn.isEnabled = false
            stopBtn.isEnabled = false
        }
        apply()
    }
    required init?(coder: NSCoder) { fatalError() }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for ta in trackingAreas where ta.owner === self && ta.userInfo == nil {
            removeTrackingArea(ta)
        }
        if window != nil {
            addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil))
        }
    }
    override func mouseEntered(with event: NSEvent) {
        hovering = true
        onHover?(self)
    }
    override func mouseExited(with event: NSEvent) {
        hovering = false
        onHoverEnd?()
    }

    private func applyHover() {
        animate {
            layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(hovering ? 0.06 : 0.0).cgColor
        }
    }

    private func apply() {
        switch state {
        case .idle:    dot.state = .off
        case .running: dot.state = .on
        case .partial: dot.state = .warn
        case .waking, .stopping: dot.state = .busy
        }
        if !installed {
            nameLabel.textColor = NSColor.tertiaryLabelColor
            subLabel.textColor = NSColor.tertiaryLabelColor
            subLabel.stringValue = "未安装"
            wakeBtn.isEnabled = false
            stopBtn.isEnabled = false
            dot.state = .off
            wakeBtn.restyle(); stopBtn.restyle()
            return
        }
        wakeBtn.isEnabled = (state != .waking && state != .stopping)
        stopBtn.isEnabled = (state == .running || state == .partial)
        switch state {
        case .idle:
            nameLabel.textColor = NSColor.labelColor
            subLabel.textColor = NSColor.secondaryLabelColor
            subLabel.stringValue = "未运行"
        case .running:
            nameLabel.textColor = NSColor.labelColor
            subLabel.textColor = NSColor.systemGreen
            subLabel.stringValue = "运行中"
        case .partial:
            nameLabel.textColor = NSColor.labelColor
            subLabel.textColor = NSColor.systemOrange
            subLabel.stringValue = "客户端运行 · 未挂载"
        case .waking:
            subLabel.textColor = NSColor.systemOrange
            subLabel.stringValue = "启动中…"
        case .stopping:
            subLabel.textColor = NSColor.systemOrange
            subLabel.stringValue = "停止中…"
        }
        wakeBtn.restyle()
        stopBtn.restyle()
    }

    @objc private func wakeClicked() {
        guard installed, state != .waking, state != .stopping else { return }
        onWake?(product)
    }
    @objc private func stopClicked() {
        guard installed, state == .running || state == .partial else { return }
        onStop?(product)
    }
}

// ---------- 账号浮窗（悬停产品行后弹出，不抢焦点） ----------
class TooltipPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

// ---------- 菜单栏模板图标（单色镂空，随系统深浅色自适应） ----------
class AppIcon {
    static let image: NSImage = {
        let img = NSImage(size: NSSize(width: 64, height: 64))
        img.lockFocus()
        let path = NSBezierPath(roundedRect: NSRect(x: 2, y: 2, width: 60, height: 60), xRadius: 15, yRadius: 15)
        NSGradient(colors: [
            NSColor(red: 0.22, green: 0.52, blue: 1.00, alpha: 1),
            NSColor(red: 0.42, green: 0.34, blue: 0.95, alpha: 1),
        ])!.draw(in: path, angle: -60)
        let tri = NSBezierPath()
        tri.move(to: NSPoint(x: 25, y: 19))
        tri.line(to: NSPoint(x: 46, y: 32))
        tri.line(to: NSPoint(x: 25, y: 45))
        tri.close()
        NSColor.white.withAlphaComponent(0.96).setFill()
        tri.fill()
        img.unlockFocus()
        img.size = NSSize(width: 64, height: 64)
        return img
    }()

    static let menuBarTemplate: NSImage = {
        let img = NSImage(size: NSSize(width: 18, height: 18))
        img.lockFocus()
        let box = NSBezierPath(roundedRect: NSRect(x: 1.5, y: 1.5, width: 15, height: 15), xRadius: 4.5, yRadius: 4.5)
        NSColor.black.setFill()
        box.fill()
        let tri = NSBezierPath()
        tri.move(to: NSPoint(x: 7, y: 5.5))
        tri.line(to: NSPoint(x: 13, y: 9))
        tri.line(to: NSPoint(x: 7, y: 12.5))
        tri.close()
        let prevOp = NSGraphicsContext.current?.compositingOperation
        NSGraphicsContext.current?.compositingOperation = .destinationOut // 镂空三角
        tri.fill()
        NSGraphicsContext.current?.compositingOperation = prevOp ?? .sourceOver
        img.unlockFocus()
        img.isTemplate = true
        return img
    }()

    /// 运行时用的图标：镂空三角旁叠一个实心圆点，表示有产品在跑
    static let runningTemplate: NSImage = {
        let img = NSImage(size: NSSize(width: 18, height: 18))
        img.lockFocus()
        let box = NSBezierPath(roundedRect: NSRect(x: 1.5, y: 1.5, width: 15, height: 15), xRadius: 4.5, yRadius: 4.5)
        NSColor.black.setFill()
        box.fill()
        let tri = NSBezierPath()
        tri.move(to: NSPoint(x: 7, y: 5.5))
        tri.line(to: NSPoint(x: 13, y: 9))
        tri.line(to: NSPoint(x: 7, y: 12.5))
        tri.close()
        let prevOp = NSGraphicsContext.current?.compositingOperation
        NSGraphicsContext.current?.compositingOperation = .destinationOut
        tri.fill()
        NSGraphicsContext.current?.compositingOperation = prevOp ?? .sourceOver
        let dot = NSBezierPath(ovalIn: NSRect(x: 12.5, y: 0.5, width: 5, height: 5))
        NSColor.black.setFill()
        dot.fill()
        img.unlockFocus()
        img.isTemplate = true
        return img
    }()
}

struct StringError: Error { init(_ m: String) { message = m }; let message: String }

// ---------- 设置存储（UserDefaults 持久化） ----------
class HubSettings {
    static let shared = HubSettings()
    private let d = UserDefaults.standard

    var showRunCount: Bool { // 菜单栏图标旁显示运行数
        get { d.object(forKey: "hub.showRunCount") as? Bool ?? true }
        set { d.set(newValue, forKey: "hub.showRunCount") }
    }
    var hoverTooltip: Bool { // 悬停行弹出账号浮窗
        get { d.object(forKey: "hub.hoverTooltip") as? Bool ?? true }
        set { d.set(newValue, forKey: "hub.hoverTooltip") }
    }
    var autoUpdateCheck: Bool { // 启动时自动检查更新（每日一次）
        get { d.object(forKey: "hub.autoUpdateCheck") as? Bool ?? true }
        set { d.set(newValue, forKey: "hub.autoUpdateCheck") }
    }
    var lastUpdateCheck: Date? {
        get { d.object(forKey: "hub.lastUpdateCheck") as? Date }
        set { d.set(newValue ?? Date.distantPast, forKey: "hub.lastUpdateCheck") }
    }

    // ---- 开机自启（launchd agent，plist 存在即视为开启） ----
    static let launchdLabel = "com.workbuddy.workdaddy-hub"
    var launchdPlistPath: String {
        NSHomeDirectory() + "/Library/LaunchAgents/\(Self.launchdLabel).plist"
    }
    var launchAtLogin: Bool {
        FileManager.default.fileExists(atPath: launchdPlistPath)
    }

    @discardableResult
    func setLaunchAtLogin(_ on: Bool) -> String? { // 返回错误信息（nil=成功）
        let gui = "gui/\(getuid())"
        let path = launchdPlistPath
        func launchctl(_ args: [String]) { // 失败静默：plist 为准
            let t = Process()
            t.executableURL = URL(fileURLWithPath: "/bin/launchctl")
            t.arguments = args
            try? t.run()
            t.waitUntilExit()
        }
        if on {
            guard let exec = Bundle.main.executableURL?.path else { return "无法定位 Hub 可执行文件" }
            let plist: [String: Any] = [
                "Label": Self.launchdLabel,
                "ProgramArguments": [exec],
                "RunAtLoad": true,
                "KeepAlive": false,
            ]
            do {
                let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
                try FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
                try data.write(to: URL(fileURLWithPath: path))
            } catch {
                return "写入 launchd 配置失败：\(error.localizedDescription)"
            }
            launchctl(["bootstrap", gui, path])
        } else {
            launchctl(["bootout", gui, path])
            try? FileManager.default.removeItem(atPath: path)
        }
        return nil
    }
}

// ---------- 更新检查：GitHub API 优先，/releases/latest 302 解析兜底（免限流） ----------
class UpdateChecker {
    static let repoAPI = "https://api.github.com/repos/MacBuddy-coder/MacBuddy/releases/latest"
    static let repoWeb = "https://github.com/MacBuddy-coder/MacBuddy/releases/latest"
    static let releasesPage = "https://github.com/MacBuddy-coder/MacBuddy/releases"

    static func currentVersion() -> String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0"
    }

    /// 规范化比较：v5.2.0.10 → [5,2,0,10]，self 低于 latest 则有更新
    static func isNewer(_ latest: String, than current: String) -> Bool {
        func nums(_ v: String) -> [Int] {
            v.trimmingCharacters(in: CharacterSet(charactersIn: "vV "))
                .split(separator: ".").map { Int($0) ?? 0 }
        }
        let a = nums(latest), b = nums(current)
        for i in 0..<max(a.count, b.count) {
            let x = i < a.count ? a[i] : 0
            let y = i < b.count ? b[i] : 0
            if x != y { return x > y }
        }
        return false
    }

    /// 返回最新 tag；无更新返回 nil；失败返回 .failure(错误信息)
    static func check(completion: @escaping (Result<String?, StringError>) -> Void) {
        var req = URLRequest(url: URL(string: repoAPI)!)
        req.timeoutInterval = 15
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        URLSession.shared.dataTask(with: req) { data, resp, err in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200,
               let data = data,
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let tag = obj["tag_name"] as? String {
                completion(.success(tag))
                return
            }
            // 兜底：网页 302 → /releases/tag/<tag>（匿名 API 限流时仍可用）
            var web = URLRequest(url: URL(string: repoWeb)!)
            web.timeoutInterval = 15
            URLSession.shared.dataTask(with: web) { _, resp2, _ in
                if let url = resp2?.url, url.lastPathComponent.hasPrefix("v") {
                    completion(.success(url.lastPathComponent))
                } else {
                    completion(.failure(StringError(err?.localizedDescription ?? "网络不可达（HTTP \((resp as? HTTPURLResponse)?.statusCode ?? 0)）")))
                }
            }.resume()
        }.resume()
    }
}

// ---------- 设置窗口 ----------
class SettingsPanelController: NSObject, NSWindowDelegate {
    static let shared = SettingsPanelController()
    private var window: NSWindow?
    private var cbCount: NSButton!
    private var cbTooltip: NSButton!
    private var cbAutoCheck: NSButton!
    private var cbLogin: NSButton!
    private var updateLabel: NSTextField!
    private var checkBtn: NSButton!
    private var checking = false

    func show() {
        if window == nil { build() }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        refresh()
    }

    private func build() {
        let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 380, height: 300),
                           styleMask: [.titled, .closable],
                           backing: .buffered, defer: false)
        win.title = "WorkDaddy Hub 设置"
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.center()
        window = win

        let content = NSView(frame: NSRect(x: 0, y: 0, width: 380, height: 300))
        content.translatesAutoresizingMaskIntoConstraints = false
        win.contentView = content

        let stack = NSStackView(views: [])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 20),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: content.trailingAnchor, constant: -24),
        ])

        func checkbox(_ title: String, _ sel: Selector) -> NSButton {
            let b = NSButton(title: title, target: self, action: sel)
            b.setButtonType(.switch)
            b.font = NSFont.systemFont(ofSize: 13)
            b.translatesAutoresizingMaskIntoConstraints = false
            b.setContentHuggingPriority(.defaultLow, for: .horizontal)
            return b
        }

        cbCount = checkbox("菜单栏图标旁显示运行中的产品数", #selector(toggleCount))
        cbTooltip = checkbox("悬停客户端行时显示账号浮窗", #selector(toggleTooltip))
        cbAutoCheck = checkbox("每天自动检查一次更新", #selector(toggleAutoCheck))
        cbLogin = checkbox("开机自动启动 WorkDaddy Hub", #selector(toggleLogin))
        stack.addArrangedSubview(cbCount)
        stack.addArrangedSubview(cbTooltip)
        stack.addArrangedSubview(cbAutoCheck)
        stack.addArrangedSubview(cbLogin)
        for b in [cbCount!, cbTooltip!, cbAutoCheck!, cbLogin!] {
            b.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }

        // 更新区
        let sep = NSBox()
        sep.boxType = .separator
        stack.setCustomSpacing(14, after: cbLogin)
        stack.addArrangedSubview(sep)
        sep.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true

        let verLabel = NSTextField(labelWithString: "当前版本 \(UpdateChecker.currentVersion())")
        verLabel.font = NSFont.systemFont(ofSize: 12)
        verLabel.textColor = .secondaryLabelColor
        stack.addArrangedSubview(verLabel)

        let row = NSStackView(views: [])
        row.orientation = .horizontal
        row.spacing = 8
        checkBtn = NSButton(title: "检查更新", target: self, action: #selector(checkUpdates))
        checkBtn.controlSize = .small
        let openBtn = NSButton(title: "打开发布页", target: self, action: #selector(openReleases))
        openBtn.controlSize = .small
        row.addArrangedSubview(checkBtn)
        row.addArrangedSubview(openBtn)
        stack.addArrangedSubview(row)

        updateLabel = NSTextField(labelWithString: "")
        updateLabel.font = NSFont.systemFont(ofSize: 11)
        updateLabel.textColor = .secondaryLabelColor
        updateLabel.lineBreakMode = .byTruncatingTail
        stack.addArrangedSubview(updateLabel)
        updateLabel.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor).isActive = true

        // 高度自适应：窗口拉高一点容纳所有内容
        win.setContentSize(NSSize(width: 380, height: 330))
        refresh()
    }

    func refresh() {
        let s = HubSettings.shared
        cbCount.state = s.showRunCount ? .on : .off
        cbTooltip.state = s.hoverTooltip ? .on : .off
        cbAutoCheck.state = s.autoUpdateCheck ? .on : .off
        cbLogin.state = s.launchAtLogin ? .on : .off
    }

    func setUpdateMessage(_ text: String, color: NSColor) {
        updateLabel?.stringValue = text
        updateLabel?.textColor = color
    }

    func beginCheck() {
        guard !checking else { return }
        checking = true
        checkBtn.isEnabled = false
        setUpdateMessage("正在检查更新…", color: .secondaryLabelColor)
        UpdateChecker.check { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.checking = false
                self.checkBtn.isEnabled = true
                HubSettings.shared.lastUpdateCheck = Date()
                let current = UpdateChecker.currentVersion()
                switch result {
                case .success(let tag):
                    controller.newVersionTag = (tag != nil && UpdateChecker.isNewer(tag!, than: current)) ? tag : nil
                    controller.syncUpdateMenuItem()
                    if let tag = controller.newVersionTag {
                        self.setUpdateMessage("发现新版本 \(tag)，可打开发布页下载", color: .systemOrange)
                    } else {
                        self.setUpdateMessage("已是最新版本 v\(current)", color: .systemGreen)
                    }
                case .failure(let msg):
                    self.setUpdateMessage("检查失败：\(msg)", color: .systemRed)
                }
            }
        }
    }

    // ---- 动作 ----
    @objc private func toggleCount() {
        HubSettings.shared.showRunCount = cbCount.state == .on
        controller.updateMenuBarNow()
    }
    @objc private func toggleTooltip() {
        HubSettings.shared.hoverTooltip = cbTooltip.state == .on
        if !HubSettings.shared.hoverTooltip { controller.closeTooltipForSettings() }
    }
    @objc private func toggleAutoCheck() {
        HubSettings.shared.autoUpdateCheck = cbAutoCheck.state == .on
    }
    @objc private func toggleLogin() {
        let on = cbLogin.state == .on
        if let err = HubSettings.shared.setLaunchAtLogin(on) {
            setUpdateMessage(err, color: .systemRed)
            cbLogin.state = on ? .off : .on
        }
    }
    @objc private func checkUpdates() { beginCheck() }
    @objc private func openReleases() {
        if let url = URL(string: UpdateChecker.releasesPage) {
            NSWorkspace.shared.open(url)
        }
    }

    func windowWillClose(_ notification: Notification) {
        window = nil
    }
}

// ---------- 主控制器：纯菜单栏 ----------
class HubController: NSObject {
    static let tooltipWidth: CGFloat = 296
    var statusItem: NSStatusItem!
    var rows: [ProductRow] = []
    var menu: NSMenu!
    let scriptURL: URL

    // 账号浮窗状态
    var tooltipPanel: TooltipPanel?
    weak var hoveredRow: ProductRow?
    var hoveredProfile: String?
    var hoverWorkItem: DispatchWorkItem?
    private var accountCache: [String: (accounts: [AccountInfo], at: Date)] = [:]
    private var accountLoading: Set<String> = []

    // 设置/更新
    var newVersionTag: String?
    var updateMenuItem: NSMenuItem?

    init(scriptURL: URL) {
        self.scriptURL = scriptURL
        super.init()
    }

    func build() {
        NSApp.applicationIconImage = AppIcon.image

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        guard let btn = statusItem.button else { return }
        btn.image = AppIcon.menuBarTemplate
        btn.imagePosition = .imageLeft
        btn.toolTip = "WorkDaddy Hub"
        btn.setAccessibilityTitle("WorkDaddy Hub")

        menu = NSMenu()
        menu.autoenablesItems = false

        let header = NSMenuItem(title: "WorkDaddy Hub", action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)

        for p in PRODUCTS {
            let installed = FileManager.default.fileExists(atPath: "/Applications/\(p.appName).app")
            let row = ProductRow(product: p, installed: installed)
            row.onWake = { [weak self] product in self?.run(product, action: "wake") }
            row.onStop = { [weak self] product in self?.run(product, action: "stop") }
            row.onHover = { [weak self] r in self?.scheduleTooltip(r) }
            row.onHoverEnd = { [weak self] in self?.cancelTooltip() }
            rows.append(row)
            let item = NSMenuItem()
            item.view = row
            menu.addItem(item)
        }

        menu.addItem(.separator())
        let settings = NSMenuItem(title: "设置…", action: #selector(openSettings), keyEquivalent: ",")
        settings.target = self
        settings.isEnabled = true
        menu.addItem(settings)
        let quit = NSMenuItem(title: "退出 WorkDaddy Hub", action: #selector(quitHub), keyEquivalent: "q")
        quit.target = self
        quit.isEnabled = true
        menu.addItem(quit)
        statusItem.menu = menu

        // 启动后自动检查更新（每日至多一次），静默进行
        if HubSettings.shared.autoUpdateCheck {
            let last = HubSettings.shared.lastUpdateCheck ?? .distantPast
            if Date().timeIntervalSince(last) > 24 * 3600 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
                    self?.checkForUpdates(silent: true)
                }
            }
        }

        // 菜单收起时确保浮窗关闭
        NotificationCenter.default.addObserver(self, selector: #selector(menuClosed),
                                               name: NSMenu.didEndTrackingNotification, object: menu)

        refreshStatuses()
        let timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refreshStatuses() }
        RunLoop.main.add(timer, forMode: .common) // common 模式包含菜单跟踪，菜单展开时状态也刷新
    }

    @objc private func menuClosed() {
        cancelTooltip()
        hideTooltip()
    }

    // ---------- 设置 / 检查更新 ----------
    @objc private func openSettings() {
        SettingsPanelController.shared.show()
    }

    /// 菜单里的「发现新版本」入口：有新版本时显示并可点击直达发布页
    func syncUpdateMenuItem() {
        if let item = updateMenuItem {
            menu?.removeItem(item)
            updateMenuItem = nil
        }
        guard let tag = newVersionTag, let menu = menu else { return }
        let item = NSMenuItem(title: "发现新版本 \(tag) · 打开下载页", action: #selector(openReleases), keyEquivalent: "")
        item.target = self
        item.isEnabled = true
        let idx = menu.indexOfItem(withTarget: self, andAction: #selector(openSettings))
        menu.insertItem(item, at: idx >= 0 ? idx : menu.numberOfItems - 2)
        updateMenuItem = item
        statusItem?.button?.toolTip = "WorkDaddy Hub · 新版本 \(tag) 可用"
    }

    func checkForUpdates(silent: Bool) {
        UpdateChecker.check { [weak self] result in
            DispatchQueue.main.async {
                HubSettings.shared.lastUpdateCheck = Date()
                guard let self = self else { return }
                let current = UpdateChecker.currentVersion()
                switch result {
                case .success(let tag):
                    self.newVersionTag = (tag != nil && UpdateChecker.isNewer(tag!, than: current)) ? tag : nil
                    self.syncUpdateMenuItem()
                    if !silent {
                        if self.newVersionTag != nil {
                            SettingsPanelController.shared.setUpdateMessage("发现新版本 \(tag!)，可打开发布页下载", color: .systemOrange)
                        } else {
                            SettingsPanelController.shared.setUpdateMessage("已是最新版本 v\(current)", color: .systemGreen)
                        }
                    }
                case .failure(let msg):
                    if !silent {
                        SettingsPanelController.shared.setUpdateMessage("检查失败：\(msg)", color: .systemRed)
                    }
                }
            }
        }
    }

    @objc private func openReleases() {
        if let url = URL(string: UpdateChecker.releasesPage) {
            NSApp.activate(ignoringOtherApps: true)
            NSWorkspace.shared.open(url)
        }
    }

    /// 设置面板关闭账号浮窗时调用
    func closeTooltipForSettings() {
        cancelTooltip()
        hideTooltip()
    }

    func updateMenuBarNow() {
        updateMenuBar()
    }

    // ---------- 状态探测：客户端进程 + daemon 端口双确认 ----------
    // 绿灯要求客户端进程确实在跑；只挂了 daemon（客户端已关）不算运行，
    // 显示橙色「未挂载」。launchd KeepAlive 会把 daemon 拉着不走，仅探端口会误报在线。
    static func isClientRunning(_ product: Product) -> Bool {
        NSWorkspace.shared.runningApplications.contains { app in
            app.executableURL?.path.hasPrefix("/Applications/\(product.appName).app/") == true
        }
    }

    func refreshStatuses() {
        for row in rows {
            if row.state == .waking || row.state == .stopping { continue }
            let port = row.product.daemonPort
            var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/status")!)
            req.timeoutInterval = 2
            URLSession.shared.dataTask(with: req) { [weak row] _, response, _ in
                let daemonUp = (response as? HTTPURLResponse)?.statusCode != nil
                DispatchQueue.main.async {
                    guard let row = row, row.state != .waking, row.state != .stopping else { return }
                    let client = Self.isClientRunning(row.product)
                    if client && daemonUp {
                        row.state = .running
                    } else if client && !daemonUp {
                        row.state = .partial
                    } else {
                        row.state = .idle
                    }
                }
            }.resume()
        }
        // 延迟一点再统计，等本轮探测回调落定后由 updateMenuBar 汇总
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.updateMenuBar() }
    }

    /// 菜单栏动态显示：图标旁标注运行中的产品数（可在设置中关闭）
    private func updateMenuBar() {
        guard let btn = statusItem?.button else { return }
        let n = rows.filter { $0.state == .running }.count
        if n > 0 && HubSettings.shared.showRunCount {
            let p = NSMutableParagraphStyle()
            let title = NSAttributedString(string: " \(n)", attributes: [
                .font: NSFont.systemFont(ofSize: 12, weight: .semibold),
                .foregroundColor: NSColor.labelColor,
                .paragraphStyle: p,
            ])
            btn.attributedTitle = title
            btn.image = AppIcon.runningTemplate
            btn.toolTip = "WorkDaddy Hub · \(n) 个客户端运行中"
        } else {
            btn.attributedTitle = NSAttributedString()
            btn.image = AppIcon.menuBarTemplate
            btn.toolTip = "WorkDaddy Hub"
        }
    }

    // ---------- 悬停浮窗：账号数 / 积分 / 签到 / 连签 / 到期 ----------
    private func scheduleTooltip(_ row: ProductRow) {
        cancelTooltip()
        guard HubSettings.shared.hoverTooltip, row.installed else { return }
        let work = DispatchWorkItem { [weak self, weak row] in
            guard let self = self, let row = row else { return }
            self.showTooltip(row)
        }
        hoverWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: work)
    }

    private func cancelTooltip() {
        hoverWorkItem?.cancel()
        hoverWorkItem = nil
        hoveredRow = nil
        hoveredProfile = nil
    }

    private func hideTooltip() {
        tooltipPanel?.orderOut(nil)
    }

    private func showTooltip(_ row: ProductRow) {
        let profile = row.product.profile
        hoveredRow = row
        hoveredProfile = profile
        let cached = accountCache[profile]
        presentTooltip(row: row, accounts: cached?.accounts, loading: cached == nil, error: nil)

        // 缓存超过 60s 或无缓存时拉取最新
        let stale = cached == nil || Date().timeIntervalSince(cached!.at) > 60
        if stale && !accountLoading.contains(profile) {
            accountLoading.insert(profile)
            fetchAccounts(product: row.product) { [weak self] result in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    self.accountLoading.remove(profile)
                    if let accounts = result {
                        self.accountCache[profile] = (accounts, Date())
                    }
                    // 仍悬停同一行才刷新浮窗
                    guard self.hoveredProfile == profile, let row = self.hoveredRow else { return }
                    if let accounts = result {
                        self.presentTooltip(row: row, accounts: accounts, loading: false, error: nil)
                    } else if self.accountCache[profile] == nil {
                        self.presentTooltip(row: row, accounts: nil, loading: false,
                                            error: "客户端未运行或未挂载，无法读取账号")
                    }
                }
            }
        }
    }

// 各产品 daemon 数据目录（profiles.js profileDataDir 规则）：
// workbuddy-cn 在共享目录，其余在 WorkDaddy/profiles/<profile>/
private func apiTokenFile(for profile: String) -> String {
    let base = NSHomeDirectory() + "/Library/Application Support/WorkDaddy"
    return profile == "workbuddy-cn" ? base + "/.api-token" : base + "/profiles/\(profile)/.api-token"
}

private func fetchAccounts(product: Product, completion: @escaping ([AccountInfo]?) -> Void) {
    var req = URLRequest(url: URL(string: "http://127.0.0.1:\(product.daemonPort)/api/accounts")!)
    req.timeoutInterval = 6
    // /api/accounts 不在公开白名单，需要本地 token（.api-token）
    if let tok = try? String(contentsOfFile: apiTokenFile(for: product.profile), encoding: .utf8) {
        req.setValue(tok.trimmingCharacters(in: .whitespacesAndNewlines), forHTTPHeaderField: "x-workdaddy-token")
    }
    URLSession.shared.dataTask(with: req) { data, response, _ in
        let ok = (response as? HTTPURLResponse)?.statusCode == 200
        completion(ok && data != nil ? parseAccounts(data!) : nil)
    }.resume()
}

    // 构建浮窗内容并定位展示
    private func presentTooltip(row: ProductRow, accounts: [AccountInfo]?, loading: Bool, error: String?) {
        let content = tooltipContent(product: row.product, accounts: accounts, loading: loading, error: error)
        let size = content.frame.size
        guard size.width > 0, size.height > 0 else { return }

        let panel: TooltipPanel
        if let p = tooltipPanel {
            panel = p
        } else {
            panel = TooltipPanel(contentRect: NSRect(x: 0, y: 0, width: size.width, height: size.height),
                                 styleMask: [.borderless, .nonactivatingPanel],
                                 backing: .buffered, defer: false)
            panel.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 1) // 压在菜单之上
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = true
            panel.isMovableByWindowBackground = false
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            tooltipPanel = panel
        }
        panel.contentView = content

        // 锚定在菜单左侧、与所悬停行垂直居中
        if let win = row.window {
            let rowRect = win.convertToScreen(row.convert(row.bounds, to: nil))
            var origin = NSPoint(x: win.frame.minX - size.width - 10,
                                 y: rowRect.midY - size.height / 2)
            if let screen = row.window?.screen ?? NSScreen.main {
                let vf = screen.visibleFrame
                origin.y = min(max(origin.y, vf.minY + 8), vf.maxY - size.height - 8)
                origin.x = max(origin.x, vf.minX + 8)
            }
            panel.setFrame(NSRect(origin: origin, size: size), display: true)
        } else {
            panel.setContentSize(size)
        }
        panel.orderFrontRegardless()
    }

    // 浮窗卡片：标题（账号数）+ 每账号（手机号/签到徽标/连签 + 积分/到期）
    private func tooltipContent(product: Product, accounts: [AccountInfo]?, loading: Bool, error: String?) -> NSView {
        let pad: CGFloat = 12
        let width = Self.tooltipWidth
        let card = NSView(frame: NSRect(x: 0, y: 0, width: width, height: 40))
        card.wantsLayer = true
        card.layer?.cornerRadius = 10
        card.layer?.backgroundColor = NSColor.controlBackgroundColor.withAlphaComponent(0.98).cgColor
        card.layer?.borderColor = NSColor.separatorColor.cgColor
        card.layer?.borderWidth = 1

        let stack = NSStackView(views: [])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 4
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: pad - 2),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: pad),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -pad),
        ])

        func label(_ text: String, size: CGFloat, weight: NSFont.Weight, color: NSColor) -> NSTextField {
            let l = NSTextField(labelWithString: text)
            l.font = NSFont.systemFont(ofSize: size, weight: weight)
            l.textColor = color
            l.lineBreakMode = .byTruncatingTail
            l.maximumNumberOfLines = 1
            return l
        }

        if let accounts = accounts {
            let signed = accounts.filter { $0.checkedIn }.count
            stack.addArrangedSubview(label("\(product.title) · \(accounts.count) 个账号",
                                           size: 12, weight: .semibold, color: .labelColor))
            stack.addArrangedSubview(label(signed > 0 ? "今日已签 \(signed)/\(accounts.count)" : "今日均未签到",
                                           size: 10, weight: .medium,
                                           color: signed > 0 ? .systemGreen : .secondaryLabelColor))
            if accounts.isEmpty {
                stack.addArrangedSubview(label("该客户端还没有登录账号", size: 11, weight: .regular, color: .secondaryLabelColor))
            }
            for a in accounts {
                // 第一行：手机号 + 签到徽标 + 连签天数
                let line1 = NSStackView(views: [])
                line1.orientation = .horizontal
                line1.spacing = 6
                line1.addArrangedSubview(label(maskPhone(a.phone), size: 11.5, weight: .medium, color: .labelColor))
                let badgeText = a.checkedIn ? "今日已签" : "未签到"
                let badge = label(badgeText, size: 9.5, weight: .semibold,
                                  color: a.checkedIn ? .systemGreen : .systemOrange)
                badge.wantsLayer = true
                badge.layer?.cornerRadius = 6
                badge.layer?.borderWidth = 1
                badge.layer?.borderColor = (a.checkedIn ? NSColor.systemGreen : NSColor.systemOrange).withAlphaComponent(0.5).cgColor
                line1.addArrangedSubview(badge)
                if let days = a.streakDays {
                    line1.addArrangedSubview(label("连签 \(days) 天", size: 10, weight: .regular, color: .secondaryLabelColor))
                }
                stack.addArrangedSubview(line1)
                // 第二行：剩余积分 · 最近到期日
                var parts: [String] = []
                if a.unlimited {
                    parts.append("积分不限量")
                } else if let c = a.credits {
                    parts.append("剩余 \(money(c))")
                }
                if let e = a.expiry {
                    parts.append("\(expiryFmt.string(from: e)) 到期")
                }
                let line2 = parts.isEmpty ? "积分信息待客户端刷新" : parts.joined(separator: " · ")
                stack.addArrangedSubview(label(line2, size: 10, weight: .regular, color: .secondaryLabelColor))
            }
        } else if loading {
            stack.addArrangedSubview(label("\(product.title) · 账号读取中…", size: 12, weight: .semibold, color: .labelColor))
            stack.addArrangedSubview(label("正在连接客户端 daemon", size: 10.5, weight: .regular, color: .secondaryLabelColor))
        } else {
            stack.addArrangedSubview(label("\(product.title) · 无法读取账号", size: 12, weight: .semibold, color: .labelColor))
            stack.addArrangedSubview(label(error ?? "客户端未运行", size: 10.5, weight: .regular, color: .secondaryLabelColor))
        }

        // 依内容实测卡片高度
        card.layoutSubtreeIfNeeded()
        let fit = stack.fittingSize
        let height = fit.height + (pad - 2) + pad
        stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -pad).isActive = true
        card.frame.size = NSSize(width: width, height: max(height, fit.height + pad * 2 - 4))
        card.layoutSubtreeIfNeeded()
        return card
    }

    // ---------- 唤醒/停止：调 hub.sh <action> <profile> ----------
    func run(_ product: Product, action: String) {
        guard let row = rows.first(where: { $0.product.profile == product.profile }) else { return }
        row.state = action == "wake" ? .waking : .stopping
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = [scriptURL.path, action, product.profile]
        task.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": NSHomeDirectory()]
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = pipe
        task.terminationHandler = { [weak self, weak row] _ in
            DispatchQueue.main.async {
                guard let row = row else { return }
                row.state = .idle
                // 唤醒/停止后账号数据可能变化，作废缓存
                self?.accountCache[row.product.profile] = nil
                self?.refreshStatuses()
            }
        }
        do {
            try task.run()
        } catch {
            row.state = .idle
        }
    }

    @objc private func quitHub() {
        NSApp.terminate(nil)
    }
}

// ---------- 入口 ----------
let scriptPath = Bundle.main.path(forResource: "hub", ofType: "sh", inDirectory: nil)
    ?? (Bundle.main.resourceURL?.appendingPathComponent("hub.sh").path)
    ?? ""

let app = NSApplication.shared
app.setActivationPolicy(.accessory) // 无 Dock 图标
let controller = HubController(scriptURL: URL(fileURLWithPath: scriptPath))
controller.build()
app.run()
