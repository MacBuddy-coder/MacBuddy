// WorkDaddy Hub —— 四合一桌面悬浮启动器
// 常驻悬浮小组件：自动发现已装的 WorkBuddy / WorkBuddy AI / CodeBuddy 系列，
// 每行提供「启动/重启」「停止」按钮；点击即完成 daemon + CDP 注入链路的唤醒/停止。
// 非激活面板：点击不抢焦点；可折叠成小圆球；窗口位置自动记忆；悬停/状态均带动效。

import AppKit

// 产品定义：与 profiles.js / relaunch-with-cdp.sh 的四款一一对应
struct Product {
    let profile: String      // WBSWITCH_PROFILE
    let appName: String      // /Applications 下检测的宿主客户端
    let title: String        // 悬浮条显示名
    let daemonPort: Int      // daemon 端口（与 profiles 默认一致）
}

let PRODUCTS: [Product] = [
    Product(profile: "workbuddy-cn",  appName: "WorkBuddy",     title: "WorkBuddy",        daemonPort: 47832),
    Product(profile: "workbuddy-ai",  appName: "WorkBuddy AI",  title: "WorkBuddy AI",     daemonPort: 47833),
    Product(profile: "codebuddy-cn",  appName: "CodeBuddy CN",  title: "CodeBuddy CN",     daemonPort: 47834),
    Product(profile: "codebuddy-intl", appName: "CodeBuddy",    title: "CodeBuddy 国际版",  daemonPort: 47835),
]

// ---------- 可成为 key window 的无边框面板 ----------
class HubPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

// ---------- 小工具 ----------
private func attr(_ text: String, _ color: NSColor, size: CGFloat, weight: NSFont.Weight) -> NSAttributedString {
    let p = NSMutableParagraphStyle()
    p.alignment = .center
    return NSAttributedString(string: text, attributes: [
        .font: NSFont.systemFont(ofSize: size, weight: weight),
        .foregroundColor: color,
        .paragraphStyle: p,
    ])
}

private func animate(_ changes: () -> Void, duration: TimeInterval = 0.18) {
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
            l.backgroundColor = NSColor.white.withAlphaComponent(0.16).cgColor
            l.borderColor = NSColor.white.withAlphaComponent(0.14).cgColor
            l.borderWidth = 1
            l.shadowOpacity = 0
        case .on:
            stopPulse()
            l.backgroundColor = NSColor.systemGreen.cgColor
            l.shadowColor = NSColor.systemGreen.cgColor
            l.shadowOpacity = 0.65
            l.shadowRadius = 3.5
        case .warn:
            stopPulse()
            l.backgroundColor = NSColor.systemOrange.cgColor
            l.shadowOpacity = 0
        case .busy:
            l.backgroundColor = NSColor.systemOrange.cgColor
            l.shadowColor = NSColor.systemOrange.cgColor
            l.shadowOpacity = 0.55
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

// ---------- 胶囊按钮：图标模式（省宽度），主/次两种风格，悬停渐亮 ----------
class PillButton: NSButton {
    enum Style { case primary, secondary }
    let pillStyle: Style
    private var hovering = false { didSet { restyle() } }
    private let usesIcon: Bool

    init(icon: String, style: Style, tip: String) {
        self.pillStyle = style
        self.usesIcon = true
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
        layer?.cornerRadius = 7
        restyle()
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for ta in trackingAreas where ta.owner === self && ta.userInfo == nil {
            removeTrackingArea(ta)
        }
        if window != nil {
            addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil))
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
            let alpha: CGFloat = isEnabled ? (hovering ? 0.95 : 0.78) : 0.20
            bg = NSColor.controlAccentColor.withAlphaComponent(alpha)
            fg = isEnabled ? NSColor.white.withAlphaComponent(hovering ? 1.0 : 0.92) : NSColor.white.withAlphaComponent(0.30)
        case .secondary:
            let alpha: CGFloat = isEnabled ? (hovering ? 0.20 : 0.12) : 0.06
            bg = NSColor.white.withAlphaComponent(alpha)
            fg = isEnabled ? NSColor.white.withAlphaComponent(hovering ? 0.95 : 0.78) : NSColor.white.withAlphaComponent(0.25)
        }
        animate {
            l.backgroundColor = bg.cgColor
        }
        if usesIcon {
            contentTintColor = fg
        } else {
            attributedTitle = attr(self.title, fg, size: 11, weight: .medium)
        }
        // 悬停轻微放大感
        animate(duration: 0.12) {
            let s: CGFloat = hovering && isEnabled ? 1.06 : 1.0
            l.transform = CATransform3DMakeScale(s, s, 1)
        }
    }
}

// ---------- 产品行 ----------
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
        super.init(frame: NSRect(x: 0, y: 0, width: 252, height: 44))
        wantsLayer = true

        for v: NSView in [dot, nameLabel, subLabel, wakeBtn, stopBtn] { addSubview(v); v.translatesAutoresizingMaskIntoConstraints = false }
        nameBtn.isBordered = false
        nameBtn.translatesAutoresizingMaskIntoConstraints = false
        nameBtn.target = self
        nameBtn.action = #selector(wakeClicked)
        addSubview(nameBtn)
        nameBtn.alphaValue = 0 // 透明点击层：点名字区域=启动
        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: 44),
            // 行宽固定：所有行的按钮位置完全对齐
            widthAnchor.constraint(equalToConstant: 252),
            dot.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            dot.centerYAnchor.constraint(equalTo: centerYAnchor),
            dot.widthAnchor.constraint(equalToConstant: 9),
            dot.heightAnchor.constraint(equalToConstant: 9),
            nameLabel.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 9),
            nameLabel.topAnchor.constraint(equalTo: topAnchor, constant: 6),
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
            addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil))
        }
    }
    override func mouseEntered(with event: NSEvent) { hovering = true }
    override func mouseExited(with event: NSEvent) { hovering = false }

    private func applyHover() {
        animate {
            layer?.backgroundColor = NSColor.white.withAlphaComponent(hovering ? 0.06 : 0.0).cgColor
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
            nameLabel.textColor = NSColor.white.withAlphaComponent(0.30)
            subLabel.textColor = NSColor.white.withAlphaComponent(0.25)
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
            nameLabel.textColor = NSColor.white.withAlphaComponent(0.88)
            subLabel.textColor = NSColor.white.withAlphaComponent(0.38)
            subLabel.stringValue = "未运行"
        case .running:
            nameLabel.textColor = NSColor.white
            subLabel.textColor = NSColor.systemGreen.withAlphaComponent(0.85)
            subLabel.stringValue = "运行中"
        case .partial:
            nameLabel.textColor = NSColor.white.withAlphaComponent(0.92)
            subLabel.textColor = NSColor.systemOrange.withAlphaComponent(0.9)
            subLabel.stringValue = "客户端运行 · 未挂载"
        case .waking:
            subLabel.textColor = NSColor.systemOrange.withAlphaComponent(0.9)
            subLabel.stringValue = "启动中…"
        case .stopping:
            subLabel.textColor = NSColor.systemOrange.withAlphaComponent(0.9)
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

// ---------- App 图标：渐变圆角方块 + 白色启动三角 ----------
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

    /// 菜单栏用模板图标（单色镂空，随系统深浅色自适应）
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
}

// ---------- 主控制器 ----------
class HubController: NSObject, NSWindowDelegate {
    var panel: HubPanel!
    var statusItem: NSStatusItem!
    var rows: [ProductRow] = []
    var effectView: NSVisualEffectView!
    var stack: NSStackView!
    var badgeLabel: NSTextField!
    var chevronBtn: NSButton!
    var collapsed = false
    let scriptURL: URL
    let expandedSize = NSSize(width: 276, height: CGFloat(10 + 34 + 6 + PRODUCTS.count * 44 + 10))
    let collapsedSize = NSSize(width: 190, height: 44)

    init(scriptURL: URL) {
        self.scriptURL = scriptURL
        super.init()
    }

    func build() {
        let panelRect = restoreFrame()
        panel = HubPanel(contentRect: panelRect,
                         styleMask: [.borderless, .nonactivatingPanel, .utilityWindow],
                         backing: .buffered, defer: false)
        panel.level = .floating
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.delegate = self

        effectView = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: panelRect.width, height: panelRect.height))
        effectView.material = .headerView
        effectView.blendingMode = .behindWindow
        effectView.state = .active
        effectView.appearance = NSAppearance(named: .vibrantDark)
        effectView.wantsLayer = true
        effectView.layer?.cornerRadius = 16
        effectView.layer?.masksToBounds = true
        effectView.layer?.borderColor = NSColor.white.withAlphaComponent(0.10).cgColor
        effectView.layer?.borderWidth = 1

        stack = NSStackView(views: [])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 2
        stack.translatesAutoresizingMaskIntoConstraints = false
        effectView.addSubview(stack)

        buildStatusBarItem()

        // ---- 标题行 ----
        let header = NSView()
        header.translatesAutoresizingMaskIntoConstraints = false
        header.heightAnchor.constraint(equalToConstant: 30).isActive = true
        let icon = AppIcon.image
        NSApp.applicationIconImage = icon // 系统层面（关于窗口/通知等）也显示同一图标
        let logo = NSImageView(image: icon)
        logo.translatesAutoresizingMaskIntoConstraints = false
        logo.contentTintColor = nil
        let title = NSTextField(labelWithString: "WorkDaddy Hub")
        title.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        title.textColor = NSColor.white.withAlphaComponent(0.92)
        title.translatesAutoresizingMaskIntoConstraints = false
        badgeLabel = NSTextField(labelWithString: "空闲")
        badgeLabel.font = NSFont.systemFont(ofSize: 10, weight: .medium)
        badgeLabel.textColor = NSColor.white.withAlphaComponent(0.55)
        badgeLabel.wantsLayer = true
        badgeLabel.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.09).cgColor
        badgeLabel.layer?.cornerRadius = 8
        badgeLabel.alignment = .center
        badgeLabel.translatesAutoresizingMaskIntoConstraints = false
        badgeLabel.heightAnchor.constraint(equalToConstant: 16).isActive = true
        badgeLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 40).isActive = true
        chevronBtn = NSButton(title: "⌄", target: self, action: #selector(toggleCollapse))
        chevronBtn.isBordered = false
        chevronBtn.font = NSFont.systemFont(ofSize: 13, weight: .medium)
        chevronBtn.contentTintColor = NSColor.white.withAlphaComponent(0.55)
        chevronBtn.translatesAutoresizingMaskIntoConstraints = false
        header.addSubview(logo)
        header.addSubview(title)
        header.addSubview(badgeLabel)
        header.addSubview(chevronBtn)
        NSLayoutConstraint.activate([
            logo.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 2),
            logo.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            logo.widthAnchor.constraint(equalToConstant: 18),
            logo.heightAnchor.constraint(equalToConstant: 18),
            title.leadingAnchor.constraint(equalTo: logo.trailingAnchor, constant: 7),
            title.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            badgeLabel.leadingAnchor.constraint(greaterThanOrEqualTo: title.trailingAnchor, constant: 8),
            badgeLabel.trailingAnchor.constraint(equalTo: chevronBtn.leadingAnchor, constant: -8),
            badgeLabel.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            badgeLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 40),
            chevronBtn.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -4),
            chevronBtn.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            chevronBtn.widthAnchor.constraint(equalToConstant: 22),
        ])
        // 点击 logo/标题也能折叠/展开
        let click = NSClickGestureRecognizer(target: self, action: #selector(toggleCollapse))
        for v in [logo, title] as [NSView] { v.addGestureRecognizer(click) }
        stack.addArrangedSubview(header)

        // ---- 产品行 ----
        var first = true
        for p in PRODUCTS {
            let installed = FileManager.default.fileExists(atPath: "/Applications/\(p.appName).app")
            let row = ProductRow(product: p, installed: installed)
            row.onWake = { [weak self] product in self?.run(product, action: "wake") }
            row.onStop = { [weak self] product in self?.run(product, action: "stop") }
            rows.append(row)
            stack.addArrangedSubview(row)
            if first { stack.setCustomSpacing(8, after: header); first = false }
        }

        panel.contentView = effectView
        constrain(panelRect.size)
        panel.orderFrontRegardless()
        refreshStatuses()
        let timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refreshStatuses() }
        RunLoop.main.add(timer, forMode: .common)
    }

    private func constrain(_ size: NSSize) {
        let bottom = stack.bottomAnchor.constraint(equalTo: effectView.bottomAnchor, constant: -10)
        bottom.priority = NSLayoutConstraint.Priority(900) // 允许折叠时窗口缩小而不断约束
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: effectView.topAnchor, constant: 10),
            stack.leadingAnchor.constraint(equalTo: effectView.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: effectView.trailingAnchor, constant: -12),
            bottom,
        ])
        effectView.frame = NSRect(x: 0, y: 0, width: size.width, height: size.height)
        panel.setContentSize(size)
    }

    // ---------- 菜单栏常驻图标 ----------
    private func buildStatusBarItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        guard let btn = statusItem.button else { return }
        btn.image = AppIcon.menuBarTemplate
        btn.toolTip = "WorkDaddy Hub"
        let menu = NSMenu()
        let toggleTitle = "显示 / 隐藏悬浮条"
        let item1 = NSMenuItem(title: toggleTitle, action: #selector(togglePanelVisibility), keyEquivalent: "h")
        item1.target = self
        menu.addItem(item1)
        let item2 = NSMenuItem(title: "折叠 / 展开悬浮条", action: #selector(toggleCollapse), keyEquivalent: "c")
        item2.target = self
        menu.addItem(item2)
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出 WorkDaddy Hub", action: #selector(quitHub), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        statusItem.menu = menu
    }

    @objc private func togglePanelVisibility() {
        if panel.isVisible {
            panel.orderOut(nil)
        } else {
            panel.orderFrontRegardless()
        }
    }

    @objc private func quitHub() {
        NSApp.terminate(nil)
    }

    @objc private func toggleCollapse() {
        collapsed.toggle()
        chevronBtn.title = collapsed ? "⌃" : "⌄"
        let target = collapsed ? collapsedSize : expandedSize
        var newFrame = panel.frame
        newFrame.origin.y += (newFrame.height - target.height)
        newFrame.size = target
        if collapsed {
            // 收起：隐藏行释放占位 → 内容渐隐 + 高度缓动收拢
            for row in rows { row.isHidden = true }
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.32
                ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                panel.animator().setFrame(newFrame, display: true)
            }, completionHandler: { [weak self] in
                guard let self = self else { return }
                self.panel.setFrame(self.panel.frame, display: false) // 固化最终 frame
            })
        } else {
            // 展开：窗口先缓动放大，行保持可见
            for row in rows { row.isHidden = false; row.alphaValue = 0 }
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.32
                ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                panel.animator().setFrame(newFrame, display: true)
            }, completionHandler: { [weak self] in
                guard let self = self else { return }
                for row in self.rows { row.animator().alphaValue = 1 }
            })
            // 行淡入与窗口展开并行
            NSAnimationContext.runAnimationGroup({ ctx in
                ctx.duration = 0.25
                ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                for row in rows { row.animator().alphaValue = 1 }
            })
        }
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
        var runningCount = 0
        for row in rows {
            let clientRunning = Self.isClientRunning(row.product)
            if clientRunning { runningCount += 1 }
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
        updateBadge(runningCount)
    }

    private func updateBadge(_ n: Int) {
        badgeLabel.stringValue = n > 0 ? "\(n) 运行" : "空闲"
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

    // ---------- 位置记忆 ----------
    private func restoreFrame() -> NSRect {
        let defaults = UserDefaults.standard
        let size = expandedSize
        if let origin = defaults.string(forKey: "hub.frame.origin") {
            let parts = origin.split(separator: ",").compactMap { Double($0) }
            if parts.count == 2 {
                return NSRect(x: parts[0], y: parts[1], width: size.width, height: size.height)
            }
        }
        if let screen = NSScreen.main {
            let vf = screen.visibleFrame
            return NSRect(x: vf.maxX - size.width - 24, y: vf.maxY - size.height - 40, width: size.width, height: size.height)
        }
        return NSRect(x: 100, y: 500, width: size.width, height: size.height)
    }

    func windowDidMove(_ notification: Notification) {
        if let p = panel?.frame.origin {
            UserDefaults.standard.set("\(Int(p.x)),\(Int(p.y))", forKey: "hub.frame.origin")
        }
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
