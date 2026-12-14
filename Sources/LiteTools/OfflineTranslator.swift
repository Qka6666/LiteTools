import AppKit
import SwiftUI
import Translation

/// 基于 macOS 15+ 原生 Translation 框架的完全离线翻译器（通过 1x1 隐藏 SwiftUI 宿主挂载 .translationTask）
@available(macOS 15.0, *)
@MainActor
final class OfflineTranslator: ObservableObject {
    @Published fileprivate var configuration: TranslationSession.Configuration?

    private var pendingText: String?
    private var pendingContinuation: CheckedContinuation<Result<String, Error>, Never>?

    func makeHostView() -> NSView {
        let view = OfflineTranslationHostView(translator: self)
        let hosting = NSHostingView(rootView: view)
        hosting.frame = NSRect(x: 0, y: 0, width: 1, height: 1)
        hosting.wantsLayer = true
        hosting.layer?.opacity = 0.001
        return hosting
    }

    func translate(text: String, direction: String) async -> Result<String, Error> {
        // 若已有未完成的挂起请求，先安全结束
        if let prev = pendingContinuation {
            pendingContinuation = nil
            pendingText = nil
            prev.resume(returning: .failure(OfflineTranslateError.cancelled))
        }

        let source = (direction == "zh2en")
            ? Locale.Language(identifier: "zh-Hans")
            : Locale.Language(identifier: "en")
        let target = (direction == "zh2en")
            ? Locale.Language(identifier: "en")
            : Locale.Language(identifier: "zh-Hans")

        return await withCheckedContinuation { continuation in
            self.pendingText = text
            self.pendingContinuation = continuation

            if var current = self.configuration,
               current.source == source,
               current.target == target {
                current.invalidate()
                self.configuration = current
            } else {
                self.configuration = TranslationSession.Configuration(source: source, target: target)
            }
        }
    }

    fileprivate func handleSession(_ session: TranslationSession) async {
        guard let text = pendingText, let continuation = pendingContinuation else { return }
        pendingText = nil
        pendingContinuation = nil

        do {
            try await session.prepareTranslation()
            let response = try await session.translate(text)
            continuation.resume(returning: .success(response.targetText))
        } catch {
            continuation.resume(returning: .failure(error))
        }
    }

    func cancelPending() {
        if let prev = pendingContinuation {
            pendingContinuation = nil
            pendingText = nil
            prev.resume(returning: .failure(OfflineTranslateError.cancelled))
        }
    }
}

private enum OfflineTranslateError: LocalizedError {
    case cancelled

    var errorDescription: String? {
        switch self {
        case .cancelled:
            return "离线翻译已取消"
        }
    }
}

@available(macOS 15.0, *)
private struct OfflineTranslationHostView: View {
    @ObservedObject var translator: OfflineTranslator

    var body: some View {
        Color.clear
            .frame(width: 1, height: 1)
            .translationTask(translator.configuration) { session in
                await translator.handleSession(session)
            }
    }
}
