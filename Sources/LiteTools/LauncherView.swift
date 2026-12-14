import AppKit
import SwiftUI

enum LauncherScope: String, CaseIterable {
    case all = "全部"
    case apps = "应用"
    case files = "文件"
    case clipboard = "剪贴板"
}

enum SearchResultItem: Identifiable, Hashable {
    case calculator(CalculatorResult)
    case plugin(BuiltinPluginItem)
    case app(AppItem)
    case setting(SystemSettingItem)
    case file(FileItem)
    case clip(ClipboardEntry)

    var id: String {
        switch self {
        case .calculator(let calc): return calc.id
        case .plugin(let item): return "plugin:\(item.id)"
        case .app(let item): return "app:\(item.id)"
        case .setting(let item): return "setting:\(item.id)"
        case .file(let item): return "file:\(item.id)"
        case .clip(let entry): return "clip:\(entry.id.uuidString)"
        }
    }
}

/// 原生毛玻璃背景封装
struct VisualEffectBackground: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = .hudWindow
        view.blendingMode = .behindWindow
        view.state = .active
        return view
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}

struct LauncherView: View {
    @ObservedObject var appScanner: AppScanner
    @ObservedObject var fileSearcher: FileSearcher
    @ObservedObject var clipboard: ClipboardManager
    @ObservedObject var settings: SettingsStore

    @Binding var query: String
    @Binding var scope: LauncherScope
    @Binding var selectedIndex: Int

    let onExecute: (SearchResultItem) -> Void
    let onDismiss: () -> Void
    let onOpenSettings: () -> Void

    @FocusState private var isSearchFocused: Bool

    private var results: [SearchResultItem] {
        var items: [SearchResultItem] = []
        if scope == .all, let calc = CalculatorEngine.evaluate(query) {
            items.append(.calculator(calc))
        }
        if scope == .all {
            let matchedPlugins = BuiltinPluginItem.all
                .map { ($0, $0.matches(query)) }
                .filter { $0.1 > 0 }
                .sorted { $0.1 > $1.1 }
                .map { SearchResultItem.plugin($0.0) }
            items.append(contentsOf: matchedPlugins)
        }
        if scope == .all || scope == .apps {
            let appLimit = scope == .all ? 6 : 20
            items.append(contentsOf: appScanner.search(query).prefix(appLimit).map { .app($0) })
        }
        if scope == .all && !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            items.append(contentsOf: SystemSettingsSearcher.search(query).prefix(4).map { .setting($0) })
        }
        if scope == .all || scope == .files {
            if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let fileLimit = scope == .all ? 6 : 30
                items.append(contentsOf: fileSearcher.results.prefix(fileLimit).map { .file($0) })
            }
        }
        if scope == .all || scope == .clipboard {
            let clipLimit = scope == .all ? (query.isEmpty ? 5 : 6) : 30
            items.append(contentsOf: clipboard.search(query).prefix(clipLimit).map { .clip($0) })
        }
        return items
    }

    var body: some View {
        VStack(spacing: 0) {
            // 顶部搜索栏
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(.secondary)

                TextField("搜索应用、文件、系统设置、算式或剪贴板…", text: $query)
                    .textFieldStyle(.plain)
                    .font(.system(size: 18))
                    .focused($isSearchFocused)
                    .onSubmit {
                        executeSelected()
                    }

                if !query.isEmpty {
                    Button {
                        query = ""
                        selectedIndex = 0
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }

                // 模式切换胶囊
                HStack(spacing: 4) {
                    ForEach(LauncherScope.allCases, id: \.self) { tab in
                        Button {
                            scope = tab
                            selectedIndex = 0
                        } label: {
                            Text(tab.rawValue)
                                .font(.system(size: 11, weight: .medium))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(scope == tab ? Color.accentColor.opacity(0.22) : Color.clear)
                                .foregroundStyle(scope == tab ? Color.accentColor : .secondary)
                                .clipShape(RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)

            Divider().opacity(0.45)

            // 结果列表
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 2) {
                        if results.isEmpty {
                            Text(emptyStateMessage)
                                .font(.system(size: 13))
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, minHeight: 160)
                        } else {
                            ForEach(Array(results.enumerated()), id: \.element.id) { idx, item in
                                resultRow(item: item, isSelected: idx == selectedIndex)
                                    .id(item.id)
                                    .contentShape(Rectangle())
                                    .onTapGesture {
                                        selectedIndex = idx
                                        onExecute(item)
                                    }
                            }
                        }
                    }
                    .padding(8)
                }
                .onChange(of: selectedIndex) { _, newIdx in
                    guard newIdx >= 0, newIdx < results.count else { return }
                    withAnimation(.easeOut(duration: 0.08)) {
                        proxy.scrollTo(results[newIdx].id, anchor: .center)
                    }
                }
            }
            .frame(maxHeight: 340)

            Divider().opacity(0.45)

            // 底部提示栏
            HStack(spacing: 12) {
                Text("↑↓ 选择")
                Text("⏎ 打开 / 复制")
                Text("⌘⏎ 定位文件")
                Text("Tab 切换分类")
                Text("Esc 隐藏")
                Spacer()
                Button {
                    onOpenSettings()
                } label: {
                    Label("设置", systemImage: "gearshape")
                        .font(.system(size: 11))
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
            }
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
        }
        .background(VisualEffectBackground())
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(Color.primary.opacity(0.14), lineWidth: 1)
        )
        .onAppear {
            isSearchFocused = true
        }
        .onChange(of: query) { _, newValue in
            selectedIndex = 0
            if scope == .all || scope == .files {
                fileSearcher.search(newValue)
            }
        }
        .onChange(of: scope) { _, newScope in
            if newScope == .all || newScope == .files {
                fileSearcher.search(query)
            }
        }
        .onKeyPress(.upArrow) {
            if !results.isEmpty {
                selectedIndex = (selectedIndex - 1 + results.count) % results.count
            }
            return .handled
        }
        .onKeyPress(.downArrow) {
            if !results.isEmpty {
                selectedIndex = (selectedIndex + 1) % results.count
            }
            return .handled
        }
        .onKeyPress(.tab) {
            let all = LauncherScope.allCases
            if let idx = all.firstIndex(of: scope) {
                scope = all[(idx + 1) % all.count]
                selectedIndex = 0
            }
            return .handled
        }
        .onKeyPress(.escape) {
            onDismiss()
            return .handled
        }
    }

    @ViewBuilder
    private func resultRow(item: SearchResultItem, isSelected: Bool) -> some View {
        HStack(spacing: 10) {
            switch item {
            case .calculator(let calc):
                ZStack {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(Color.green.opacity(0.18))
                        .frame(width: 26, height: 26)
                    Image(systemName: "plus.forwardslash.minus")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Color.green)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text("= \(calc.valueText)")
                        .font(.system(size: 15, weight: .semibold, design: .monospaced))
                        .lineLimit(1)
                    Text("\(calc.expression) · 回车复制结果")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                Text("计算器")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Color.green)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.green.opacity(0.14))
                    .clipShape(RoundedRectangle(cornerRadius: 4))

            case .plugin(let plugin):
                Image(nsImage: PluginWindowController.shared.icon(for: plugin))
                    .resizable()
                    .frame(width: 26, height: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(plugin.name)
                        .font(.system(size: 13.5, weight: .medium))
                        .lineLimit(1)
                    Text(plugin.subtitle)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                Text("工具")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Color.accentColor)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.accentColor.opacity(0.14))
                    .clipShape(RoundedRectangle(cornerRadius: 4))

            case .app(let app):
                Image(nsImage: appScanner.icon(for: app.path))
                    .resizable()
                    .frame(width: 26, height: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(app.localizedName)
                        .font(.system(size: 13.5, weight: .medium))
                        .lineLimit(1)
                    Text(app.path)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer()
                Text("应用")
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 4))

            case .setting(let setting):
                ZStack {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(Color.secondary.opacity(0.16))
                        .frame(width: 26, height: 26)
                    Image(systemName: setting.iconName)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.primary)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(setting.title)
                        .font(.system(size: 13.5, weight: .medium))
                        .lineLimit(1)
                    Text(setting.subtitle)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                Text("系统设置")
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 4))

            case .file(let file):
                Image(nsImage: fileSearcher.icon(for: file.path))
                    .resizable()
                    .frame(width: 26, height: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(file.name)
                        .font(.system(size: 13.5, weight: .medium))
                        .lineLimit(1)
                    Text(file.displayPath)
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer()
                Text(file.isDirectory ? "文件夹" : "文件")
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 4))

            case .clip(let entry):
                if entry.isImage {
                    if let thumb = clipboard.thumbnail(for: entry) {
                        Image(nsImage: thumb)
                            .resizable()
                            .aspectRatio(contentMode: .fill)
                            .frame(width: 34, height: 26)
                            .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .stroke(Color.primary.opacity(0.15), lineWidth: 0.5)
                            )
                    } else {
                        Image(systemName: "photo")
                            .font(.system(size: 15))
                            .foregroundStyle(Color.accentColor)
                            .frame(width: 34, height: 26)
                    }
                } else {
                    Image(systemName: "doc.on.clipboard")
                        .font(.system(size: 15))
                        .foregroundStyle(Color.accentColor)
                        .frame(width: 26, height: 26)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text(entry.preview)
                        .font(.system(size: 13))
                        .lineLimit(1)
                    Text(clipSubtitle(entry))
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                Text(entry.isImage ? "图片" : "剪贴板")
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 4))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(isSelected ? Color.accentColor.opacity(0.20) : Color.clear)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private var emptyStateMessage: String {
        if scope == .files {
            if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return "输入文件名关键词搜索本机文件（基于 Spotlight）"
            }
            if fileSearcher.isSearching {
                return "正在搜索文件…"
            }
            return "未找到匹配的文件"
        }
        return "没有匹配的应用、文件或剪贴板记录"
    }

    private func clipSubtitle(_ entry: ClipboardEntry) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.unitsStyle = .short
        let rel = formatter.localizedString(for: entry.copiedAt, relativeTo: Date())
        if let app = entry.sourceApp, !app.isEmpty {
            return "\(app) · \(rel)"
        }
        return rel
    }

    private func executeSelected() {
        guard !results.isEmpty else { return }
        let idx = min(max(0, selectedIndex), results.count - 1)
        onExecute(results[idx])
    }
}
