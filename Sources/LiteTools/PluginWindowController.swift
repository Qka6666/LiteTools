import AppKit
import Foundation
import Vision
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

    static let ocr = BuiltinPluginItem(
        id: "ocr",
        name: "OCR 文字识别",
        subtitle: "截图 / 粘贴 / 拖入图片离线高精度提取文字",
        keywords: ["ocr", "shitu", "st", "wenzi", "wz", "tiqu", "tq", "识图", "文字识别", "提取文字", "截图识别"],
        entryRelativePath: "plugins/ocr/index.html",
        iconRelativePath: "plugins/ocr/logo.png"
    )

    static let translate = BuiltinPluginItem(
        id: "translate",
        name: "中英互译",
        subtitle: "自动检测中英文互译 · 剪贴板文本直达",
        keywords: ["translate", "trans", "fanyi", "fy", "翻译", "中英互译", "英译中", "中译英"],
        entryRelativePath: "plugins/translate/index.html",
        iconRelativePath: "plugins/translate/logo.png"
    )

    static let all: [BuiltinPluginItem] = [.jsonEdit, .ocr, .translate]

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
    private var offlineTranslatorStorage: Any?

    @available(macOS 15.0, *)
    private var offlineTranslator: OfflineTranslator {
        if let existing = offlineTranslatorStorage as? OfflineTranslator {
            return existing
        }
        let created = OfflineTranslator()
        offlineTranslatorStorage = created
        return created
    }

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
            if let webView = existing.contentView as? WKWebView {
                existing.makeFirstResponder(webView)
                if plugin.id == "ocr" {
                    webView.evaluateJavaScript("window.__liteToolsTryClipboardOcr && window.__liteToolsTryClipboardOcr();", completionHandler: nil)
                }
            }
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

        if plugin.id == "translate", #available(macOS 15.0, *) {
            let hostView = offlineTranslator.makeHostView()
            webView.addSubview(hostView)
        }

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
        MainActor.assumeIsolated {
            guard let body = message.body as? [String: Any],
                  let action = body["action"] as? String else { return }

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
            case "nativeOcr":
                let dataUrl = body["dataUrl"] as? String ?? ""
                let mode = body["mode"] as? String ?? "plain"
                let reqId = body["requestId"] as? String ?? ""
                self.handleNativeOcr(dataUrl: dataUrl, mode: mode, requestId: reqId, webView: message.webView)
            case "screenCapture":
                let reqId = body["requestId"] as? String ?? ""
                self.handleScreenCapture(requestId: reqId, webView: message.webView)
            case "readClipboardImage":
                let reqId = body["requestId"] as? String ?? ""
                self.handleReadClipboardImage(requestId: reqId, webView: message.webView)
            case "nativeTranslate":
                let text = body["text"] as? String ?? ""
                let direction = body["direction"] as? String ?? "en2zh"
                let engine = body["engine"] as? String ?? "auto"
                let reqId = body["requestId"] as? String ?? ""
                self.handleNativeTranslate(text: text, direction: direction, engine: engine, requestId: reqId, webView: message.webView)
            case "readClipboardText":
                let reqId = body["requestId"] as? String ?? ""
                self.handleReadClipboardText(requestId: reqId, webView: message.webView)
            default:
                break
            }
        }
    }

    func windowWillClose(_ notification: Notification) {
        guard let win = notification.object as? NSWindow else { return }
        for (id, stored) in openWindows where stored == win {
            if id == "translate", #available(macOS 15.0, *) {
                offlineTranslator.cancelPending()
            }
            if let webView = win.contentView as? WKWebView {
                webView.configuration.userContentController.removeScriptMessageHandler(forName: "liteToolsBridge")
            }
            win.contentView = nil
            openWindows.removeValue(forKey: id)
            break
        }
    }

    private func resolveJS(_ webView: WKWebView?, requestId: String, jsonLiteral: String) {
        let js = "window.__liteToolsResolve && window.__liteToolsResolve(\(Self.jsString(requestId)), \(jsonLiteral));"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    private func handleSaveFile(content: String, requestId: String, webView: WKWebView?) {
        let panel = NSSavePanel()
        panel.title = "保存为 TXT 文件"
        panel.nameFieldStringValue = "output.txt"
        panel.allowedContentTypes = [.plainText]

        panel.begin { [weak self] response in
            guard let self else { return }
            guard response == .OK, let url = panel.url else {
                self.resolveJS(webView, requestId: requestId, jsonLiteral: "false")
                return
            }
            do {
                try content.write(to: url, atomically: true, encoding: .utf8)
                self.resolveJS(webView, requestId: requestId, jsonLiteral: "true")
            } catch {
                self.resolveJS(webView, requestId: requestId, jsonLiteral: "false")
            }
        }
    }

    private func handleNativeOcr(dataUrl: String, mode: String, requestId: String, webView: WKWebView?) {
        guard let commaIdx = dataUrl.firstIndex(of: ",") else {
            resolveJS(webView, requestId: requestId, jsonLiteral: "{\"error\":\"无效的图片数据\"}")
            return
        }
        let b64 = String(dataUrl[dataUrl.index(after: commaIdx)...])
        guard let imgData = Data(base64Encoded: b64),
              let nsImage = NSImage(data: imgData),
              let cgImage = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            resolveJS(webView, requestId: requestId, jsonLiteral: "{\"error\":\"图片解码失败\"}")
            return
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
            request.usesLanguageCorrection = true

            let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
            do {
                try handler.perform([request])
                let observations = request.results ?? []
                let text = Self.formatObservations(observations, preserveLayout: mode == "layout")
                let payload: [String: Any] = ["text": text]
                let jsonData = try JSONSerialization.data(withJSONObject: payload)
                let jsonLiteral = String(data: jsonData, encoding: .utf8) ?? "{\"text\":\"\"}"
                DispatchQueue.main.async {
                    self?.resolveJS(webView, requestId: requestId, jsonLiteral: jsonLiteral)
                }
            } catch {
                let payload: [String: Any] = ["error": error.localizedDescription]
                let jsonData = try? JSONSerialization.data(withJSONObject: payload)
                let jsonLiteral = jsonData.flatMap { String(data: $0, encoding: .utf8) } ?? "{\"error\":\"OCR 失败\"}"
                DispatchQueue.main.async {
                    self?.resolveJS(webView, requestId: requestId, jsonLiteral: jsonLiteral)
                }
            }
        }
    }

    private nonisolated static func formatObservations(_ observations: [VNRecognizedTextObservation], preserveLayout: Bool) -> String {
        guard !observations.isEmpty else { return "" }
        if !preserveLayout {
            return observations
                .compactMap { $0.topCandidates(1).first?.string }
                .joined(separator: "\n")
        }

        // 保留排版：按 Y（Vision 坐标系原点在左下，midY 越大越靠上）聚类成行，再按 X 从左到右拼接
        struct Box {
            let text: String
            let minX: CGFloat
            let midY: CGFloat
            let height: CGFloat
        }

        let boxes: [Box] = observations.compactMap { obs in
            guard let str = obs.topCandidates(1).first?.string, !str.isEmpty else { return nil }
            let bb = obs.boundingBox
            return Box(text: str, minX: bb.minX, midY: bb.midY, height: bb.height)
        }.sorted { $0.midY > $1.midY }

        var rows: [[Box]] = []
        for box in boxes {
            if let lastRow = rows.last, let ref = lastRow.first {
                let threshold = max(ref.height, box.height) * 0.55
                if abs(ref.midY - box.midY) <= threshold {
                    rows[rows.count - 1].append(box)
                    continue
                }
            }
            rows.append([box])
        }

        var lines: [String] = []
        var prevMidY: CGFloat?
        for row in rows {
            let sorted = row.sorted { $0.minX < $1.minX }
            let line = sorted.map(\.text).joined(separator: "  ")
            if let py = prevMidY, let curY = sorted.first?.midY, let h = sorted.first?.height {
                if (py - curY) > max(h * 2.1, 0.045) {
                    lines.append("")
                }
            }
            lines.append(line)
            prevMidY = sorted.first?.midY
        }
        return lines.joined(separator: "\n")
    }

    private func handleScreenCapture(requestId: String, webView: WKWebView?) {
        let hostWindow = webView?.window
        hostWindow?.orderOut(nil)

        let tmpURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("litetools-ocr-\(UUID().uuidString).png")

        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.15) { [weak self] in
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            proc.arguments = ["-i", "-x", tmpURL.path]

            try? proc.run()
            proc.waitUntilExit()

            let data = try? Data(contentsOf: tmpURL)
            try? FileManager.default.removeItem(at: tmpURL)

            DispatchQueue.main.async {
                NSApp.activate(ignoringOtherApps: true)
                hostWindow?.makeKeyAndOrderFront(nil)
                if let webView {
                    hostWindow?.makeFirstResponder(webView)
                }
                if let data, !data.isEmpty {
                    let b64 = data.base64EncodedString()
                    let dataUrl = "data:image/png;base64,\(b64)"
                    self?.resolveJS(webView, requestId: requestId, jsonLiteral: Self.jsString(dataUrl))
                } else {
                    self?.resolveJS(webView, requestId: requestId, jsonLiteral: "null")
                }
            }
        }
    }

    private func handleReadClipboardImage(requestId: String, webView: WKWebView?) {
        let pb = NSPasteboard.general
        var pngData = pb.data(forType: .png)
        if pngData == nil, let img = NSImage(pasteboard: pb),
           let tiff = img.tiffRepresentation,
           let rep = NSBitmapImageRep(data: tiff) {
            pngData = rep.representation(using: .png, properties: [:])
        }

        if let pngData, !pngData.isEmpty {
            let dataUrl = "data:image/png;base64,\(pngData.base64EncodedString())"
            resolveJS(webView, requestId: requestId, jsonLiteral: Self.jsString(dataUrl))
        } else {
            resolveJS(webView, requestId: requestId, jsonLiteral: "null")
        }
    }

    private func handleReadClipboardText(requestId: String, webView: WKWebView?) {
        if let text = NSPasteboard.general.string(forType: .string),
           !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            resolveJS(webView, requestId: requestId, jsonLiteral: Self.jsString(text))
        } else {
            resolveJS(webView, requestId: requestId, jsonLiteral: "null")
        }
    }

    private func handleNativeTranslate(text: String, direction: String, engine: String, requestId: String, webView: WKWebView?) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            resolveJS(webView, requestId: requestId, jsonLiteral: "{\"text\":\"\"}")
            return
        }

        let sl = (direction == "zh2en") ? "zh-CN" : "en"
        let tl = (direction == "zh2en") ? "en" : "zh-CN"

        if engine == "offline" {
            Task { @MainActor [weak self] in
                await self?.resolveOfflineTranslation(text: trimmed, direction: direction, requestId: requestId, webView: webView)
            }
            return
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            if engine == "google" || engine == "auto" {
                if let result = Self.translateViaGoogle(text: trimmed, sourceLang: sl, targetLang: tl) {
                    let payload: [String: Any] = ["text": result, "engine": "Google 翻译"]
                    let literal = (try? JSONSerialization.data(withJSONObject: payload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"text\":\"\"}"
                    DispatchQueue.main.async {
                        self?.resolveJS(webView, requestId: requestId, jsonLiteral: literal)
                    }
                    return
                }
                if engine == "google" {
                    let errPayload: [String: Any] = ["error": "Google 翻译请求超时或不可达"]
                    let literal = (try? JSONSerialization.data(withJSONObject: errPayload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"error\":\"翻译失败\"}"
                    DispatchQueue.main.async {
                        self?.resolveJS(webView, requestId: requestId, jsonLiteral: literal)
                    }
                    return
                }
            }

            if engine == "mymemory" || engine == "auto" {
                if let fallback = Self.translateViaMyMemory(text: trimmed, sourceLang: sl, targetLang: tl) {
                    let payload: [String: Any] = ["text": fallback, "engine": "MyMemory"]
                    let literal = (try? JSONSerialization.data(withJSONObject: payload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"text\":\"\"}"
                    DispatchQueue.main.async {
                        self?.resolveJS(webView, requestId: requestId, jsonLiteral: literal)
                    }
                    return
                }
                if engine == "mymemory" {
                    let errPayload: [String: Any] = ["error": "MyMemory 请求超时或超出配额"]
                    let literal = (try? JSONSerialization.data(withJSONObject: errPayload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"error\":\"翻译失败\"}"
                    DispatchQueue.main.async {
                        self?.resolveJS(webView, requestId: requestId, jsonLiteral: literal)
                    }
                    return
                }
            }

            // auto 模式下在线全部失败时，自动降级到 macOS 15 系统离线翻译
            Task { @MainActor [weak self] in
                await self?.resolveOfflineTranslation(text: trimmed, direction: direction, requestId: requestId, webView: webView)
            }
        }
    }

    @MainActor
    private func resolveOfflineTranslation(text: String, direction: String, requestId: String, webView: WKWebView?) async {
        guard #available(macOS 15.0, *) else {
            let errPayload: [String: Any] = ["error": "系统离线翻译需要 macOS 15.0 及以上版本"]
            let literal = (try? JSONSerialization.data(withJSONObject: errPayload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"error\":\"不支持\"}"
            resolveJS(webView, requestId: requestId, jsonLiteral: literal)
            return
        }

        let res = await offlineTranslator.translate(text: text, direction: direction)
        switch res {
        case .success(let translated):
            let payload: [String: Any] = ["text": translated, "engine": "Apple 系统离线"]
            let literal = (try? JSONSerialization.data(withJSONObject: payload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"text\":\"\"}"
            resolveJS(webView, requestId: requestId, jsonLiteral: literal)
        case .failure(let err):
            let errPayload: [String: Any] = ["error": "离线翻译失败：\(err.localizedDescription)"]
            let literal = (try? JSONSerialization.data(withJSONObject: errPayload)).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"error\":\"离线翻译失败\"}"
            resolveJS(webView, requestId: requestId, jsonLiteral: literal)
        }
    }

    private nonisolated static func translateViaGoogle(text: String, sourceLang: String, targetLang: String) -> String? {
        var comps = URLComponents(string: "https://translate.googleapis.com/translate_a/single")
        comps?.queryItems = [
            URLQueryItem(name: "client", value: "gtx"),
            URLQueryItem(name: "sl", value: sourceLang),
            URLQueryItem(name: "tl", value: targetLang),
            URLQueryItem(name: "dt", value: "t"),
            URLQueryItem(name: "q", value: text)
        ]
        guard let url = comps?.url else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 8)
        req.setValue("Mozilla/5.0", forHTTPHeaderField: "User-Agent")

        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                outData = data
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 9)

        guard let data = outData,
              let root = try? JSONSerialization.jsonObject(with: data) as? [Any],
              let segments = root.first as? [Any] else {
            return nil
        }

        let parts = segments.compactMap { item -> String? in
            guard let pair = item as? [Any], let translated = pair.first as? String else { return nil }
            return translated
        }
        let joined = parts.joined()
        return joined.isEmpty ? nil : joined
    }

    private nonisolated static func translateViaMyMemory(text: String, sourceLang: String, targetLang: String) -> String? {
        var comps = URLComponents(string: "https://api.mymemory.translated.net/get")
        comps?.queryItems = [
            URLQueryItem(name: "q", value: String(text.prefix(1500))),
            URLQueryItem(name: "langpair", value: "\(sourceLang)|\(targetLang)")
        ]
        guard let url = comps?.url else { return nil }
        let req = URLRequest(url: url, timeoutInterval: 8)

        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                outData = data
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 9)

        guard let data = outData,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let respData = json["responseData"] as? [String: Any],
              let translated = respData["translatedText"] as? String,
              !translated.isEmpty else {
            return nil
        }
        return translated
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

      function callNative(action, extra = {}) {
        return new Promise((resolve, reject) => {
          const requestId = String(++seq);
          pending.set(requestId, { resolve, reject });
          window.webkit.messageHandlers.liteToolsBridge.postMessage({
            action,
            requestId,
            ...extra
          });
        });
      }

      window.saveContentToFile = (content) => callNative('saveFile', { content: String(content ?? '') });
      window.liteToolsOcr = (dataUrl, mode) => callNative('nativeOcr', { dataUrl: String(dataUrl ?? ''), mode: String(mode ?? 'plain') });
      window.liteToolsCaptureScreen = () => callNative('screenCapture');
      window.liteToolsReadClipboardImage = () => callNative('readClipboardImage');
      window.liteToolsTranslate = (text, direction, engine) => callNative('nativeTranslate', { text: String(text ?? ''), direction: String(direction ?? 'en2zh'), engine: String(engine ?? 'auto') });
      window.liteToolsReadClipboardText = () => callNative('readClipboardText');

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
          isDarkColors: () => window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches,
          dbStorage: {
            getItem: (key) => {
              try {
                const raw = localStorage.getItem('lt:' + key);
                return raw ? JSON.parse(raw) : null;
              } catch { return null; }
            },
            setItem: (key, val) => {
              try {
                localStorage.setItem('lt:' + key, JSON.stringify(val));
              } catch {}
            },
            removeItem: (key) => {
              try { localStorage.removeItem('lt:' + key); } catch {}
            }
          }
        };
      }
    })();
    """
}
