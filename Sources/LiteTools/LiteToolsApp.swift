import AppKit
import SwiftUI

@main
struct LiteToolsMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory) // 隐藏 Dock 图标，纯菜单栏常驻
        app.run()
    }
}

final class LauncherState: ObservableObject {
    @Published var query: String = ""
    @Published var scope: LauncherScope = .all
    @Published var selectedIndex: Int = 0
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem?
    private var panel: FloatingPanel?
    private var settingsWindow: NSWindow?

    private let settings = SettingsStore.shared
    private let scanner = AppScanner.shared
    private let fileSearcher = FileSearcher.shared
    private let clipboard = ClipboardManager.shared
    private let launcherState = LauncherState()

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupStatusItem()
        setupPanel()
        registerGlobalHotKey()

        scanner.refresh()
        clipboard.startMonitoring()
    }

    func applicationWillTerminate(_ notification: Notification) {
        HotKeyManager.shared.unregister()
        clipboard.stopMonitoring()
    }

    /// 无 Storyboard 的纯菜单栏应用需手动注册主菜单，否则 WKWebView/输入框无法响应 Cmd+V/C/X/A/Z 等快捷键
    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "退出 LiteTools", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redoItem = NSMenuItem(title: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)

        NSApp.mainMenu = mainMenu
    }

    private func setupStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = item.button {
            let img = NSImage(systemSymbolName: "bolt.fill", accessibilityDescription: "LiteTools")
            img?.isTemplate = true
            button.image = img
        }

        let menu = NSMenu()
        menu.addItem(withTitle: "显示 / 隐藏搜索框", action: #selector(toggleFromMenu), keyEquivalent: "")
        menu.addItem(withTitle: "JSON 处理工具", action: #selector(openJsonToolFromMenu), keyEquivalent: "")
        menu.addItem(withTitle: "OCR 文字识别", action: #selector(openOcrToolFromMenu), keyEquivalent: "")
        menu.addItem(withTitle: "中英互译", action: #selector(openTranslateToolFromMenu), keyEquivalent: "")
        menu.addItem(withTitle: "剪贴板历史", action: #selector(openClipboardFromMenu), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "刷新应用索引", action: #selector(refreshAppsFromMenu), keyEquivalent: "")
        menu.addItem(withTitle: "偏好设置…", action: #selector(openSettingsFromMenu), keyEquivalent: ",")
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出 LiteTools", action: #selector(quitApp), keyEquivalent: "q")

        menu.items.forEach { $0.target = self }
        item.menu = menu
        statusItem = item
    }

    private func setupPanel() {
        let panelWidth: CGFloat = 640
        let panelHeight: CGFloat = 440
        let rect = NSRect(x: 0, y: 0, width: panelWidth, height: panelHeight)
        let floating = FloatingPanel(contentRect: rect)

        floating.onDismiss = { [weak self] in
            self?.hidePanel()
        }

        let rootView = LauncherRootContainer(
            state: launcherState,
            scanner: scanner,
            fileSearcher: fileSearcher,
            clipboard: clipboard,
            settings: settings,
            onExecute: { [weak self] item in self?.handleExecute(item) },
            onDismiss: { [weak self] in self?.hidePanel() },
            onOpenSettings: { [weak self] in
                self?.hidePanel()
                self?.showSettingsWindow()
            }
        )

        floating.contentView = NSHostingView(rootView: rootView)
        panel = floating
    }

    private func registerGlobalHotKey() {
        HotKeyManager.shared.register(
            keyCode: settings.hotKeyCode,
            carbonModifiers: settings.hotKeyModifiers
        ) { [weak self] in
            self?.togglePanel()
        }
    }

    private func togglePanel() {
        guard let panel else { return }
        if panel.isVisible {
            hidePanel()
        } else {
            showPanel(scope: .all)
        }
    }

    private func showPanel(scope: LauncherScope) {
        guard let panel else { return }
        launcherState.scope = scope
        launcherState.query = ""
        launcherState.selectedIndex = 0
        fileSearcher.reset()

        if let screen = NSScreen.main ?? NSScreen.screens.first {
            let visible = screen.visibleFrame
            let x = visible.midX - panel.frame.width / 2
            let y = visible.maxY - panel.frame.height - visible.height * 0.16
            panel.setFrameOrigin(NSPoint(x: x, y: y))
        } else {
            panel.center()
        }

        NSApp.activate(ignoringOtherApps: true)
        panel.makeKeyAndOrderFront(nil)
    }

    private func hidePanel() {
        panel?.orderOut(nil)
    }

    private func handleExecute(_ item: SearchResultItem) {
        switch item {
        case .calculator(let calc):
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(calc.valueText, forType: .string)
            hidePanel()
        case .plugin(let plugin):
            hidePanel()
            PluginWindowController.shared.open(plugin)
        case .app(let app):
            hidePanel()
            scanner.launch(app)
        case .setting(let setting):
            hidePanel()
            SystemSettingsSearcher.open(setting)
        case .file(let file):
            let revealOnly = NSApp.currentEvent?.modifierFlags.contains(.command) ?? false
            hidePanel()
            if revealOnly {
                fileSearcher.revealInFinder(file)
            } else {
                fileSearcher.open(file)
            }
        case .clip(let entry):
            clipboard.copyToPasteboard(entry)
            hidePanel()
        }
    }

    private func showSettingsWindow() {
        if settingsWindow == nil {
            let view = SettingsView(
                settings: settings,
                clipboard: clipboard,
                appScanner: scanner,
                onHotKeyChanged: { [weak self] in
                    self?.registerGlobalHotKey()
                }
            )
            let win = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 430, height: 320),
                styleMask: [.titled, .closable],
                backing: .buffered,
                defer: false
            )
            win.title = "LiteTools 偏好设置"
            win.isReleasedWhenClosed = false
            win.contentView = NSHostingView(rootView: view)
            win.center()
            settingsWindow = win
        }
        NSApp.activate(ignoringOtherApps: true)
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    @objc private func toggleFromMenu() { togglePanel() }
    @objc private func openJsonToolFromMenu() { PluginWindowController.shared.open(.jsonEdit) }
    @objc private func openOcrToolFromMenu() { PluginWindowController.shared.open(.ocr) }
    @objc private func openTranslateToolFromMenu() { PluginWindowController.shared.open(.translate) }
    @objc private func openClipboardFromMenu() { showPanel(scope: .clipboard) }
    @objc private func refreshAppsFromMenu() { scanner.refresh() }
    @objc private func openSettingsFromMenu() { showSettingsWindow() }
    @objc private func quitApp() { NSApp.terminate(nil) }
}

private struct LauncherRootContainer: View {
    @ObservedObject var state: LauncherState
    @ObservedObject var scanner: AppScanner
    @ObservedObject var fileSearcher: FileSearcher
    @ObservedObject var clipboard: ClipboardManager
    @ObservedObject var settings: SettingsStore

    let onExecute: (SearchResultItem) -> Void
    let onDismiss: () -> Void
    let onOpenSettings: () -> Void

    var body: some View {
        LauncherView(
            appScanner: scanner,
            fileSearcher: fileSearcher,
            clipboard: clipboard,
            settings: settings,
            query: $state.query,
            scope: $state.scope,
            selectedIndex: $state.selectedIndex,
            onExecute: onExecute,
            onDismiss: onDismiss,
            onOpenSettings: onOpenSettings
        )
    }
}
