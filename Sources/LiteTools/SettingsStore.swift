import Foundation
import ServiceManagement

/// 全局配置项，持久化到 UserDefaults
final class SettingsStore: ObservableObject {
    static let shared = SettingsStore()

    private let defaults = UserDefaults.standard

    private enum Keys {
        static let hotKeyCode = "hotkey.keyCode"
        static let hotKeyModifiers = "hotkey.modifiers"
        static let maxClipboardItems = "clipboard.maxItems"
        static let clipboardEnabled = "clipboard.enabled"
    }

    /// 默认热键：Command + Space (keyCode 49, cmdKey 256)
    @Published var hotKeyCode: UInt32 {
        didSet { defaults.set(Int(hotKeyCode), forKey: Keys.hotKeyCode) }
    }

    @Published var hotKeyModifiers: UInt32 {
        didSet { defaults.set(Int(hotKeyModifiers), forKey: Keys.hotKeyModifiers) }
    }

    @Published var maxClipboardItems: Int {
        didSet { defaults.set(maxClipboardItems, forKey: Keys.maxClipboardItems) }
    }

    @Published var clipboardEnabled: Bool {
        didSet { defaults.set(clipboardEnabled, forKey: Keys.clipboardEnabled) }
    }

    @Published var launchAtLogin: Bool = false

    private init() {
        let savedCode = defaults.object(forKey: Keys.hotKeyCode) as? Int
        let savedMods = defaults.object(forKey: Keys.hotKeyModifiers) as? Int
        self.hotKeyCode = savedCode.map(UInt32.init) ?? 49 // kVK_Space
        self.hotKeyModifiers = savedMods.map(UInt32.init) ?? 256 // cmdKey

        let savedMax = defaults.integer(forKey: Keys.maxClipboardItems)
        self.maxClipboardItems = savedMax > 0 ? savedMax : 100

        if defaults.object(forKey: Keys.clipboardEnabled) == nil {
            self.clipboardEnabled = true
        } else {
            self.clipboardEnabled = defaults.bool(forKey: Keys.clipboardEnabled)
        }

        self.launchAtLogin = SMAppService.mainApp.status == .enabled
    }

    func setLaunchAtLogin(_ enabled: Bool) -> String? {
        do {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
            launchAtLogin = SMAppService.mainApp.status == .enabled
            return nil
        } catch {
            launchAtLogin = SMAppService.mainApp.status == .enabled
            return error.localizedDescription
        }
    }
}
