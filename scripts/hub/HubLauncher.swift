// WorkDaddy Hub —— 四合一菜单栏启动器（纯菜单栏，无悬浮窗口）
// 顶部菜单栏常驻图标：旁边动态显示运行中的产品数；
// 点击图标下拉菜单：每行展示一款客户端的状态灯 + 名称 + 「启动/停止」按钮，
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
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }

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

    /// 运行时用的实心三角（叠加在菜单栏图标旁表示有产品在跑）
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
        // 镂空后再叠一个描边圆点，区分「有产品运行」
        let dot = NSBezierPath(ovalIn: NSRect(x: 12.5, y: 0.5, width: 5, height: 5))
        NSGraphicsContext.current?.compositingOperation = prevOp ?? .sourceOver
        NSColor.black.setFill()
        dot.fill()
        img.unlockFocus()
        img.isTemplate = true
        return img
    }()
}

// ---------- 主控制器：纯菜单栏 ----------
class HubController: NSObject {
    var statusItem: NSStatusItem!
    var rows: [ProductRow] = []
    var menu: NSMenu!
    let scriptURL: URL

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

        // 标题行（不可点，仅展示）
        let header = NSMenuItem(title: "WorkDaddy Hub", action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)

        // 产品行：自定义视图，按钮点击不关闭菜单，状态实时刷新
        for p in PRODUCTS {
            let installed = FileManager.default.fileExists(atPath: "/Applications/\(p.appName).app")
            let row = ProductRow(product: p, installed: installed)
            row.onWake = { [weak self] product in self?.run(product, action: "wake") }
            row.onStop = { [weak self] product in self?.run(product, action: "stop") }
            rows.append(row)
            let item = NSMenuItem()
            item.view = row
            menu.addItem(item)
        }

        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出 WorkDaddy Hub", action: #selector(quitHub), keyEquivalent: "q")
        quit.target = self
        quit.isEnabled = true
        menu.addItem(quit)
        statusItem.menu = menu

        refreshStatuses()
        let timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refreshStatuses() }
        RunLoop.main.add(timer, forMode: .common) // common 模式包含菜单跟踪，菜单展开时状态也刷新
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

    /// 菜单栏动态显示：图标旁标注运行中的产品数
    private func updateMenuBar() {
        guard let btn = statusItem?.button else { return }
        let n = rows.filter { $0.state == .running }.count
        if n > 0 {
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
