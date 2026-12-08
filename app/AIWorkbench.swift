import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var refreshItem: NSMenuItem?

    private let fm = FileManager.default
    private var root: URL!          // ~/Library/Application Support/AI工作台
    private var indexURL: URL!
    private var collector: URL!
    private var logURL: URL!

    // MARK: - 生命周期

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.appearance = NSAppearance(named: .darkAqua)

        do {
            try prepareRoot()
        } catch {
            showFatal("初始化数据目录失败", detail: error.localizedDescription)
            return
        }

        buildMenu()
        buildWindow()
        showSplash()
        refreshAndLoad(isLaunch: true)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    // MARK: - 目录与资源

    private func prepareRoot() throws {
        let base = try fm.url(for: .applicationSupportDirectory,
                              in: .userDomainMask,
                              appropriateFor: nil,
                              create: true)
        root = base.appendingPathComponent("AI工作台", isDirectory: true)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        try fm.createDirectory(at: root.appendingPathComponent("data"), withIntermediateDirectories: true)
        try fm.createDirectory(at: root.appendingPathComponent("scripts"), withIntermediateDirectories: true)

        indexURL = root.appendingPathComponent("index.html")
        collector = root.appendingPathComponent("scripts/collect.py")
        logURL = root.appendingPathComponent("data/collect.log")

        guard let resource = Bundle.main.resourceURL else {
            throw NSError(domain: "AIWorkbench", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "找不到应用资源目录"])
        }
        let web = resource.appendingPathComponent("web", isDirectory: true)

        // 代码资源每次启动覆盖；数据、配置、个人笔记不动
        copyReplace(web.appendingPathComponent("index.html"), indexURL)
        copyReplaceDir(web.appendingPathComponent("css"), root.appendingPathComponent("css"))
        copyReplaceDir(web.appendingPathComponent("js"), root.appendingPathComponent("js"))

        let seedData = web.appendingPathComponent("data/workbench-data.js")
        let dataFile = root.appendingPathComponent("data/workbench-data.js")
        if !fm.fileExists(atPath: dataFile.path), fm.fileExists(atPath: seedData.path) {
            try? fm.copyItem(at: seedData, to: dataFile)
        }

        let scriptSrc = resource.appendingPathComponent("scripts/collect.py")
        if fm.fileExists(atPath: scriptSrc.path) {
            try? fm.removeItem(at: collector)
            try? fm.copyItem(at: scriptSrc, to: collector)
        }

        let exampleSrc = resource.appendingPathComponent("config.example.json")
        let exampleDst = root.appendingPathComponent("config.example.json")
        if fm.fileExists(atPath: exampleSrc.path) {
            try? fm.removeItem(at: exampleDst)
            try? fm.copyItem(at: exampleSrc, to: exampleDst)
        }

        // 首次运行放一份配置说明，不创建 config.json（含 token，由用户自己建）
        let readmeSrc = resource.appendingPathComponent("README.md")
        let readmeDst = root.appendingPathComponent("README.md")
        if fm.fileExists(atPath: readmeSrc.path), !fm.fileExists(atPath: readmeDst.path) {
            try? fm.copyItem(at: readmeSrc, to: readmeDst)
        }
    }

    private func copyReplace(_ src: URL, _ dst: URL) {
        guard fm.fileExists(atPath: src.path) else { return }
        try? fm.removeItem(at: dst)
        try? fm.copyItem(at: src, to: dst)
    }

    private func copyReplaceDir(_ src: URL, _ dst: URL) {
        guard fm.fileExists(atPath: src.path) else { return }
        try? fm.removeItem(at: dst)
        try? fm.copyItem(at: src, to: dst)
    }

    // MARK: - 窗口

    private func buildWindow() {
        let rect = NSRect(x: 0, y: 0, width: 1440, height: 920)
        window = NSWindow(contentRect: rect,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered,
                          defer: false)
        window.title = "AI 工作台"
        window.minSize = NSSize(width: 1100, height: 720)
        window.backgroundColor = NSColor(calibratedRed: 0.02, green: 0.03, blue: 0.04, alpha: 1)
        window.titlebarAppearsTransparent = false
        window.center()
        window.setFrameAutosaveName("AIWorkbenchMain")

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsMagnification = true
        webView.underPageBackgroundColor = NSColor(calibratedRed: 0.02, green: 0.03, blue: 0.04, alpha: 1)
        webView.translatesAutoresizingMaskIntoConstraints = false

        window.contentView = NSView()
        window.contentView?.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: window.contentView!.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: window.contentView!.trailingAnchor),
            webView.topAnchor.constraint(equalTo: window.contentView!.topAnchor),
            webView.bottomAnchor.constraint(equalTo: window.contentView!.bottomAnchor)
        ])
        window.makeKeyAndOrderFront(nil)
    }

    private func showSplash() {
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><style>
        html,body{height:100%;margin:0;background:#05070a;color:#e9eef7;
        font:14px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;
        display:flex;align-items:center;justify-content:center}
        .box{text-align:center}
        .ring{width:42px;height:42px;margin:0 auto 18px;border-radius:50%;
        border:2px solid rgba(200,255,61,.2);border-top-color:#c8ff3d;
        animation:spin 900ms linear infinite}
        @keyframes spin{to{transform:rotate(360deg)}}
        .sub{color:#8b96a9;font-size:12px;margin-top:8px}
        </style></head><body><div class="box"><div class="ring"></div>
        <div>正在采集数据…</div><div class="sub">OneAPI / 本机 Agent / 项目 / 知识</div>
        </div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    private func loadIndex() {
        guard fm.fileExists(atPath: indexURL.path) else {
            showErrorPage("找不到 index.html", detail: indexURL.path)
            return
        }
        webView.loadFileURL(indexURL, allowingReadAccessTo: root)
    }

    // MARK: - 采集

    private func refreshAndLoad(isLaunch: Bool) {
        refreshItem?.isEnabled = false
        runCollector { [weak self] ok, message in
            guard let self = self else { return }
            self.refreshItem?.isEnabled = true
            self.loadIndex()
            if !ok && !isLaunch {
                self.alert("数据采集失败", detail: message)
            }
        }
    }

    private func runCollector(completion: @escaping (Bool, String) -> Void) {
        guard fm.fileExists(atPath: collector.path) else {
            completion(false, "采集脚本不存在：\(collector.path)")
            return
        }

        // 日志覆盖写入，便于排查
        fm.createFile(atPath: logURL.path, contents: nil)
        let handle = try? FileHandle(forWritingTo: logURL)

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["python3", collector.path]
        process.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        let extraPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        env["PATH"] = extraPath + ":" + (env["PATH"] ?? "")
        env["PYTHONUNBUFFERED"] = "1"
        process.environment = env
        process.standardOutput = handle
        process.standardError = handle

        do {
            try process.run()
        } catch {
            try? handle?.close()
            completion(false, "无法启动 python3：\(error.localizedDescription)")
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            process.waitUntilExit()
            try? handle?.close()
            let ok = process.terminationStatus == 0
            var message = ""
            if !ok {
                message = (try? String(contentsOf: self.logURL, encoding: .utf8)) ?? ""
                message = String(message.suffix(1200))
            }
            DispatchQueue.main.async {
                completion(ok, message)
            }
        }
    }

    @objc private func refreshData() {
        refreshAndLoad(isLaunch: false)
    }

    @objc private func reloadPage() {
        webView.reload()
    }

    @objc private func openDataDir() {
        NSWorkspace.shared.open(root)
    }

    @objc private func openProjectRoot() {
        let path = (NSString(string: "~/Projects")).expandingTildeInPath
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    @objc private func openCollectLog() {
        NSWorkspace.shared.open(logURL)
    }

    @objc private func zoomIn() { webView.pageZoom = min(2.0, webView.pageZoom + 0.1) }
    @objc private func zoomOut() { webView.pageZoom = max(0.6, webView.pageZoom - 0.1) }
    @objc private func zoomReset() { webView.pageZoom = 1.0 }

    // MARK: - 菜单

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 AI 工作台",
                        action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
                        keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 AI 工作台",
                        action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "隐藏其他",
                                         action: #selector(NSApplication.hideOtherApplications(_:)),
                                         keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "全部显示",
                        action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 AI 工作台",
                        action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)

        let dataItem = NSMenuItem()
        let dataMenu = NSMenu(title: "数据")
        let refresh = dataMenu.addItem(withTitle: "刷新数据",
                                       action: #selector(refreshData), keyEquivalent: "r")
        refresh.target = self
        refreshItem = refresh
        let reload = dataMenu.addItem(withTitle: "重新加载页面",
                                      action: #selector(reloadPage), keyEquivalent: "R")
        reload.target = self
        dataMenu.addItem(.separator())
        let openData = dataMenu.addItem(withTitle: "打开数据目录",
                                        action: #selector(openDataDir), keyEquivalent: "o")
        openData.target = self
        let openProject = dataMenu.addItem(withTitle: "打开项目根目录",
                                           action: #selector(openProjectRoot), keyEquivalent: "")
        openProject.target = self
        let openLog = dataMenu.addItem(withTitle: "查看采集日志",
                                       action: #selector(openCollectLog), keyEquivalent: "")
        openLog.target = self
        dataItem.submenu = dataMenu
        main.addItem(dataItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: Selector(("cut:")), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: Selector(("copy:")), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: Selector(("paste:")), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: Selector(("selectAll:")), keyEquivalent: "a")
        editItem.submenu = editMenu
        main.addItem(editItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        let zin = viewMenu.addItem(withTitle: "放大", action: #selector(zoomIn), keyEquivalent: "+")
        zin.target = self
        let zout = viewMenu.addItem(withTitle: "缩小", action: #selector(zoomOut), keyEquivalent: "-")
        zout.target = self
        let zreset = viewMenu.addItem(withTitle: "实际大小", action: #selector(zoomReset), keyEquivalent: "0")
        zreset.target = self
        viewItem.submenu = viewMenu
        main.addItem(viewItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化",
                           action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "缩放",
                           action: #selector(NSWindow.zoom(_:)), keyEquivalent: "")
        windowItem.submenu = windowMenu
        main.addItem(windowItem)

        NSApp.mainMenu = main
        NSApp.windowsMenu = windowMenu
    }

    // MARK: - 导航拦截

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }

        if url.isFileURL {
            if url.path.hasPrefix(root.path) {
                decisionHandler(.allow)
            } else {
                NSWorkspace.shared.open(url)
                decisionHandler(.cancel)
            }
            return
        }

        if let scheme = url.scheme?.lowercased(),
           ["http", "https", "mailto"].contains(scheme) {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }

        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    // MARK: - 错误提示

    private func showErrorPage(_ title: String, detail: String) {
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><style>
        html,body{height:100%;margin:0;background:#05070a;color:#e9eef7;
        font:14px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;
        display:flex;align-items:center;justify-content:center}
        .box{max-width:520px;padding:28px;border:1px solid rgba(255,255,255,.1);
        border-radius:14px;background:#0b1017}
        h1{font-size:18px;margin:0 0 10px;color:#ffc857}
        p{color:#8b96a9;line-height:1.6;margin:8px 0;word-break:break-all}
        </style></head><body><div class="box"><h1>\(title)</h1>
        <p>\(detail)</p><p>可通过菜单「数据 → 刷新数据」重试。</p>
        </div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    private func alert(_ title: String, detail: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = detail
        a.alertStyle = .warning
        a.addButton(withTitle: "知道了")
        a.runModal()
    }

    private func showFatal(_ title: String, detail: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = detail
        a.alertStyle = .critical
        a.addButton(withTitle: "退出")
        a.runModal()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
