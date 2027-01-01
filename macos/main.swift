import AppKit
import WebKit

@MainActor
final class Monocyte: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKDownloadDelegate {
    private let engine = Engine()
    private var startup: Task<Void, Never>?
    private var base: URL?
    private var window: NSWindow!
    private var web: WKWebView!
    private var closing = false
    private var signals: [DispatchSourceSignal] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.appearance = NSAppearance(named: .darkAqua)
        menus()
        let area = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 900)
        let size = NSSize(width: min(1512, area.width * 0.94), height: min(960, area.height * 0.91))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Monocyte"
        window.backgroundColor = NSColor(white: 0.05, alpha: 1)
        window.minSize = NSSize(width: 580, height: 480)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("Monocyte dashboard")
        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.translatesAutoresizingMaskIntoConstraints = false
        let content = window.contentView!
        content.addSubview(spinner)
        NSLayoutConstraint.activate([spinner.centerXAnchor.constraint(equalTo: content.centerXAnchor),
                                     spinner.centerYAnchor.constraint(equalTo: content.centerYAnchor)])
        spinner.startAnimation(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { NSApp.terminate(nil) }
            source.resume()
            signals.append(source)
        }
        engine.onExit = { [weak self] job in self?.fail("\(job) stopped. Reopen Monocyte to start it again.") }
        startup = Task {
            do {
                let url = try await engine.launch()
                base = url
                let configuration = WKWebViewConfiguration()
                configuration.preferences.isElementFullscreenEnabled = true
                web = WKWebView(frame: content.bounds, configuration: configuration)
                web.navigationDelegate = self
                web.underPageBackgroundColor = window.backgroundColor
                web.allowsBackForwardNavigationGestures = true
                window.contentView = web
                window.makeFirstResponder(web)
                web.load(URLRequest(url: url))
            } catch {
                if !Task.isCancelled { fail(error.localizedDescription) }
            }
        }
    }

    private func fail(_ detail: String) {
        guard !closing else { return }
        closing = true
        let alert = NSAlert()
        alert.messageText = "Monocyte couldn’t keep the dashboard open"
        alert.informativeText = detail
        alert.runModal()
        NSApp.terminate(nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        closing = true
        startup?.cancel()
        engine.stop()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        window?.makeKeyAndOrderFront(nil)
        return true
    }

    private func menus() {
        let bar = NSMenu()
        func group(_ name: String) -> NSMenu {
            let menu = NSMenu(title: name)
            bar.addItem(withTitle: name, action: nil, keyEquivalent: "").submenu = menu
            return menu
        }
        let app = group("Monocyte")
        app.addItem(withTitle: "About Monocyte", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Monocyte", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Monocyte", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = group("File")
        file.addItem(withTitle: "Open in Browser", action: #selector(browser), keyEquivalent: "o").target = self
        file.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = group("Edit")
        for (title, action, key) in [("Undo","undo:","z"), ("Redo","redo:","Z"), ("Cut","cut:","x"),
                                     ("Copy","copy:","c"), ("Paste","paste:","v"), ("Select All","selectAll:","a")] {
            edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        let view = group("View")
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
        for (title, key, delta) in [("Zoom In","=",1), ("Zoom Out","-",-1), ("Actual Size","0",0)] {
            let item = view.addItem(withTitle: title, action: #selector(zoom(_:)), keyEquivalent: key)
            item.target = self
            item.tag = delta
        }
        view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.command, .control]
        let windows = group("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }

    @objc private func browser() {
        if let base { NSWorkspace.shared.open(base) }
    }
    @objc private func reload() { web?.reload() }
    @objc private func zoom(_ sender: NSMenuItem) {
        guard let web else { return }
        web.pageZoom = sender.tag == 0 ? 1 : min(2, max(0.6, web.pageZoom + CGFloat(sender.tag) / 10))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let base else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload && url.absoluteString.hasPrefix("blob:" + base.absoluteString) {
            return decisionHandler(.download)
        }
        if url.scheme == base.scheme && url.host == base.host && url.port == base.port {
            return decisionHandler(.allow)
        }
        if action.navigationType == .linkActivated && url.scheme == "https" {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code != NSURLErrorCancelled {
            NSAlert(error: error).beginSheetModal(for: window)
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView.url == nil, (error as NSError).code != NSURLErrorCancelled else { return }
        fail(error.localizedDescription)
    }
}

let app = NSApplication.shared
let delegate = Monocyte()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
