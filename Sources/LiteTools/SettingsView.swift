import AppKit
import Carbon
import SwiftUI

struct SettingsView: View {
    @ObservedObject var settings: SettingsStore
    @ObservedObject var clipboard: ClipboardManager
    @ObservedObject var appScanner: AppScanner

    let onHotKeyChanged: () -> Void

    @State private var isRecordingHotKey = false
    @State private var keyMonitor: Any?
    @State private var statusMessage: String?

    var body: some View {
        Form {
            Section("通用") {
                HStack {
                    Text("全局呼出快捷键")
                    Spacer()
                    Button {
                        toggleRecording()
                    } label: {
                        Text(isRecordingHotKey ? "请按下组合键…" : HotKeyManager.displayString(
                            keyCode: settings.hotKeyCode,
                            carbonModifiers: settings.hotKeyModifiers
                        ))
                        .frame(minWidth: 110)
                    }
                    Button("默认") {
                        stopRecording()
                        settings.hotKeyCode = 49
                        settings.hotKeyModifiers = UInt32(optionKey)
                        onHotKeyChanged()
                    }
                }

                Toggle("开机自动启动", isOn: Binding(
                    get: { settings.launchAtLogin },
                    set: { next in
                        if let err = settings.setLaunchAtLogin(next) {
                            statusMessage = "自启设置失败：\(err)"
                        } else {
                            statusMessage = nil
                        }
                    }
                ))

                HStack {
                    Text("本机应用索引（已收录 \(appScanner.apps.count) 个）")
                    Spacer()
                    Button("立即刷新") {
                        appScanner.refresh()
                        statusMessage = "已触发后台刷新"
                    }
                }
            }

            Section("剪贴板历史") {
                Toggle("启用剪贴板文本监听", isOn: $settings.clipboardEnabled)

                Picker("最大保留条数", selection: $settings.maxClipboardItems) {
                    Text("50 条").tag(50)
                    Text("100 条").tag(100)
                    Text("200 条").tag(200)
                }

                HStack {
                    Text("当前已记录 \(clipboard.entries.count) 条")
                    Spacer()
                    Button("清空历史", role: .destructive) {
                        clipboard.clearAll()
                        statusMessage = "剪贴板历史已清空"
                    }
                }
            }

            if let msg = statusMessage {
                Text(msg)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .frame(width: 430, height: 320)
        .onDisappear {
            stopRecording()
        }
    }

    private func toggleRecording() {
        if isRecordingHotKey {
            stopRecording()
        } else {
            startRecording()
        }
    }

    private func startRecording() {
        isRecordingHotKey = true
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.keyCode == 53 { // Esc 取消录制
                stopRecording()
                return nil
            }
            let mods = HotKeyManager.carbonModifiers(from: event.modifierFlags)
            guard mods != 0 else {
                statusMessage = "请至少搭配一个修饰键（⌘ / ⌥ / ⌃ / ⇧）"
                return nil
            }
            settings.hotKeyCode = UInt32(event.keyCode)
            settings.hotKeyModifiers = mods
            stopRecording()
            onHotKeyChanged()
            statusMessage = "快捷键已更新"
            return nil
        }
    }

    private func stopRecording() {
        isRecordingHotKey = false
        if let monitor = keyMonitor {
            NSEvent.removeMonitor(monitor)
            keyMonitor = nil
        }
    }
}
