// WorkDaddy Hub —— 四合一桌面悬浮启动器
// 常驻悬浮小组件：自动发现已装的 WorkBuddy / WorkBuddy AI / CodeBuddy 系列，
// 点击即可唤醒对应产品（daemon + CDP 注入链路），支持多个客户端同时运行。
// 非激活面板：点击不抢焦点；可折叠成小圆球；窗口位置自动记忆。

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

// ---------- 状态圆点 ----------
class StatusDot: NSView {
    var running = false { didSet { update() } }
    override func viewDidMoveToWindow() { layer?.cornerRadius = 4 }
    private func update() {
        layer?.backgroundColor = (running ? NSColor.systemGreen : NSColor.systemGray.withAlphaComponent(0.55)).cgColor
    }
    override func draw(_ dirtyRect: NSRect) {
        layer?.cornerRadius = bounds.width / 2
        update()
    }
}

// ---------- 产品行 ----------
class ProductRow: NSView {
    let dot = StatusDot(frame: NSRect(x: 0, y: 0, width: 8, height: 8))
    let button: NSButton
    let product: Product
    var busy = false
    var onWake: ((Product) -> Void)?

    init(product: Product, installed: Bool) {
        self.product = product
        button = NSButton(title: installed ? product.title : "\(product.title)（未安装）", target: nil, action: nil)
        super.init(frame: NSRect(x: 0, y: 0, width: 220, height: 28))
        wantsLayer = true
        button.isBordered = false
        button.translatesAutoresizingMaskIntoConstraints = false
        button.target = self
        button.action = #selector(clicked)
        dot.translatesAutoresizingMaskIntoConstraints = false
        addSubview(dot)
        addSubview(button)
        NSLayoutConstraint.activate([
            dot.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            dot.centerYAnchor.constraint(equalTo: centerYAnchor),
            dot.widthAnchor.constraint(equalToConstant: 8),
            dot.heightAnchor.constraint(equalToConstant: 8),
            button.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 8),
            button.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            button.centerYAnchor.constraint(equalTo: centerYAnchor),
            heightAnchor.constraint(equalToConstant: 28),
        ])
        if !installed {
            button.isEnabled = false
        }
    }
    required init?(coder: NSCoder) { fatalError() }

    @objc private func clicked() {
        guard !busy else { return }
        onWake?(product)
    }

    func setBusy(_ busy: Bool) {
        self.busy = busy
        button.title = busy ? "\(product.title) 唤醒中…" : product.title
    }
}

// ---------- 主控制器 ----------
class HubController: NSObject, NSWindowDelegate {
    var panel: HubPanel!
    var rows: [ProductRow] = []
    var effectView: NSVisualEffectView!
    var stack: NSStackView!
    var collapsed = false
    let scriptURL: URL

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
        effectView.layer?.cornerRadius = 14
        effectView.layer?.masksToBounds = true

        stack = NSStackView(views: [])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 2
        stack.translatesAutoresizingMaskIntoConstraints = false
        effectView.addSubview(stack)

        // 标题行 + 折叠按钮
        let header = NSStackView(views: [])
        header.orientation = .horizontal
        header.translatesAutoresizingMaskIntoConstraints = false
        let title = NSTextField(labelWithString: "WorkDaddy Hub")
        title.font = NSFont.boldSystemFont(ofSize: 12)
        title.textColor = .white.withAlphaComponent(0.85)
        let toggle = NSButton(title: "—", target: self, action: #selector(toggleCollapse))
        toggle.isBordered = false
        toggle.font = NSFont.systemFont(ofSize: 12)
        header.addArrangedSubview(title)
        header.addArrangedSubview(toggle)
        stack.addArrangedSubview(header)

        var first = true
        for p in PRODUCTS {
            let installed = FileManager.default.fileExists(atPath: "/Applications/\(p.appName).app")
            let row = ProductRow(product: p, installed: installed)
            row.onWake = { [weak self] product in self?.wake(product) }
            rows.append(row)
            stack.addArrangedSubview(row)
            if first { stack.setCustomSpacing(8, after: header) ; first = false }
        }

        panel.contentView = effectView
        constrain(panelRect.size)
        panel.orderFrontRegardless()
        refreshStatuses()
        let timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refreshStatuses() }
        RunLoop.main.add(timer, forMode: .common)
    }

    private func constrain(_ size: NSSize) {
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: effectView.topAnchor, constant: 10),
            stack.leadingAnchor.constraint(equalTo: effectView.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: effectView.trailingAnchor, constant: -12),
            stack.bottomAnchor.constraint(equalTo: effectView.bottomAnchor, constant: -10),
        ])
        effectView.frame = NSRect(x: 0, y: 0, width: size.width, height: size.height)
        panel.setContentSize(size)
    }

    @objc private func toggleCollapse() {
        collapsed.toggle()
        for row in rows { row.isHidden = collapsed }
        let newSize = collapsed ? NSSize(width: 150, height: 42) : NSSize(width: 240, height: CGFloat(58 + rows.count * 30))
        var frame = panel.frame
        let dy = frame.height - newSize.height
        frame.origin.y += dy
        frame.size = newSize
        panel.setFrame(frame, display: true, animate: true)
        if collapsed { refreshStatuses() }
    }

    // ---------- 状态探测：能连上 daemon 端口即视为运行中 ----------
    func refreshStatuses() {
        for row in rows {
            let port = row.product.daemonPort
            var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/status")!)
            req.timeoutInterval = 2
            URLSession.shared.dataTask(with: req) { [weak row] _, response, _ in
                let up = (response as? HTTPURLResponse) != nil
                DispatchQueue.main.async { row?.dot.running = up }
            }.resume()
        }
    }

    // ---------- 唤醒：调 hub.sh <profile> ----------
    func wake(_ product: Product) {
        guard let row = rows.first(where: { $0.product.profile == product.profile }) else { return }
        row.setBusy(true)
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = [scriptURL.path, product.profile]
        task.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": NSHomeDirectory()]
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = pipe
        task.terminationHandler = { [weak self, weak row] _ in
            DispatchQueue.main.async {
                row?.setBusy(false)
                self?.refreshStatuses()
            }
        }
        do {
            try task.run()
        } catch {
            row.setBusy(false)
        }
    }

    // ---------- 位置记忆 ----------
    private func restoreFrame() -> NSRect {
        let defaults = UserDefaults.standard
        let size = NSSize(width: 240, height: CGFloat(58 + PRODUCTS.count * 30))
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
let args = CommandLine.arguments
let scriptPath = Bundle.main.path(forResource: "hub", ofType: "sh", inDirectory: nil)
    ?? (Bundle.main.resourceURL?.appendingPathComponent("scripts/hub.sh").path)
    ?? ""

let app = NSApplication.shared
app.setActivationPolicy(.accessory) // 无 Dock 图标
let controller = HubController(scriptURL: URL(fileURLWithPath: scriptPath))
controller.build()
app.run()
