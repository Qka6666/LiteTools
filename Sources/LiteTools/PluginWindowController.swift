import AppKit
import Foundation
import WebKit

/// 内置插件描述模型
struct BuiltinPluginItem: Identifiable, Hashable {
    let id: String
    let name: String
    let subtitle: String
    let keywords: [String]
    let entryRelativePath: String
    let iconRelativePath: String

    static let jsonEdit = BuiltinPluginItem(
        id: "jsonedit",
        name: "JSON 处理工具",
        subtitle: "格式化 / 压缩 / Diff / 转义 / 路径提取",
        keywords: ["json", "j", "js", "jso", "jsonedit", "geshihua", "格式化"],
        entryRelativePath: "plugins/jsonedit/index.html",
        iconRelativePath: "plugins/jsonedit/json.png"
    )

    static let all: [BuiltinPluginItem] = [.jsonEdit]

    func matches(_ query: String) -> Int {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return 50 }
        if keywords.contains(q) { return 110 }
        if name.lowercased().hasPrefix(q) || id.hasPrefix(q) { return 95 }
        if keywords.contains(where: { $0.hasPrefix(q) }) { return 85 }
        if name.lowercased().contains(q) || subtitle.lowercased().contains(q) { return 65 }
        return 0
    }
}

/// 基于 WKWebView 的轻量插件窗口管理器（关闭窗口即释放 WebView，平时零常驻内存）
@MainActor
final class PluginWindowController: NSObject, WKScriptMessageHandler, NSWindowDelegate {
    static let shared = PluginWindowController()

    private var openWindows: [String: NSWindow] = [:]
    private weak var activeWebView: WKWebView?

    private override init() {
        super.init()
    }

    func icon(for plugin: BuiltinPluginItem) -> NSImage {
        if let url = Bundle.main.resourceURL?.appendingPathComponent(plugin.iconRelativePath),
           let img = NSImage(contentsOf: url) {
            img.size = NSSize(width: 32, height: 32)
            return img
        }
        return NSImage(systemSymbolName: "puzzlepiece.extension", accessibilityDescription: plugin.name) ?? NSImage()
    }

    func open(_ plugin: BuiltinPluginItem) {
        if let existing = openWindows[plugin.id] {
            NSApp.activate(ignoringOtherApps: true)
            existing.makeKeyAndOrderFront(nil)
            return
        }

        guard let resourceRoot = Bundle.main.resourceURL else { return }
        let entryURL = resourceRoot.appendingPathComponent(plugin.entryRelativePath)
        let readRoot = entryURL.deletingLastPathComponent()

        let userContent = WKUserContentController()
        userContent.add(self, name: "liteToolsBridge")
        userContent.addUserScript(WKUserScript(
            source: Self.bridgeScript,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))

        let config = WKWebViewConfiguration()
        config.userContentController = userContent
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1080, height: 720), configuration: config)
        webView.setValue(false, forKey: "drawsBackground")
        webView.loadFileURL(entryURL, allowingReadAccessTo: readRoot)
        activeWebView = webView

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1080, height: 720),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = plugin.name
        window.contentView = webView
        window.minSize = NSSize(width: 720, height: 500)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()

        openWindows[plugin.id] = window
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(webView)
    }

    nonisolated func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        Task { @MainActor in
            switch action {
            case "saveFile":
                let content = body["content"] as? String ?? ""
                let reqId = body["requestId"] as? String ?? ""
                self.handleSaveFile(content: content, requestId: reqId, webView: message.webView)
            case "copyText":
                if let text = body["text"] as? String {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(text, forType: .string)
                }
            default:
                break
            }
        }
    }

    func windowWillClose(_ notification: Notification) {
        guard let win = notification.object as? NSWindow else { return }
        for (id, stored) in openWindows where stored == win {
            if let webView = win.contentView as? WKWebView {
                webView.configuration.userContentController.removeScriptMessageHandler(forName: "liteToolsBridge")
            }
            win.contentView = nil
            openWindows.removeValue(forKey: id)
            break
        }
    }

    private func handleSaveFile(content: String, requestId: String, webView: WKWebView?) {
        let panel = NSSavePanel()
        panel.title = "保存为 TXT 文件"
        panel.nameFieldStringValue = "output.txt"
        panel.allowedContentTypes = [.plainText]

        let resolve: (Bool) -> Void = { ok in
            let js = "window.__liteToolsResolve && window.__liteToolsResolve(\(Self.jsString(requestId)), \(ok ? "true" : "false"));"
            webView?.evaluateJavaScript(js, completionHandler: nil)
        }

        panel.begin { response in
            guard response == .OK, let url = panel.url else {
                resolve(false)
                return
            }
            do {
                try content.write(to: url, atomically: true, encoding: .utf8)
                resolve(true)
            } catch {
                resolve(false)
            }
        }
    }

    private static func jsString(_ str: String) -> String {
        if let data = try? JSONEncoder().encode(str),
           let json = String(data: data, encoding: .utf8) {
            return json
        }
        return "\"\""
    }

    private static let bridgeScript = """
    (() => {
      const pending = new Map();
      let seq = 0;

      window.__liteToolsResolve = (id, value) => {
        const fn = pending.get(id);
        if (fn) {
          pending.delete(id);
          fn.resolve(value);
        }
      };

      window.saveContentToFile = (content) => new Promise((resolve, reject) => {
        const requestId = String(++seq);
        pending.set(requestId, { resolve, reject });
        window.webkit.messageHandlers.liteToolsBridge.postMessage({
          action: 'saveFile',
          content: String(content ?? ''),
          requestId
        });
      });

      if (!window.utools) {
        window.utools = {
          getUser: () => ({ nickname: 'Local User', avatar: '', type: 'local' }),
          copyText: (text) => {
            window.webkit.messageHandlers.liteToolsBridge.postMessage({
              action: 'copyText',
              text: String(text ?? '')
            });
            return true;
          },
          isDarkColors: () => window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        };
      }
    })();
    """
}
