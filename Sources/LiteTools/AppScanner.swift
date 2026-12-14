import AppKit
import Foundation

struct AppItem: Identifiable, Hashable {
    let id: String // bundle path
    let name: String
    let localizedName: String
    let path: String
    let pinyinFull: String
    let pinyinInitials: String

    func hash(into hasher: inout Hasher) {
        hasher.combine(id)
    }

    static func == (lhs: AppItem, rhs: AppItem) -> Bool {
        lhs.id == rhs.id
    }
}

/// 扫描本机 .app 应用并支持中文拼音及首字母匹配
final class AppScanner: ObservableObject {
    static let shared = AppScanner()

    @Published private(set) var apps: [AppItem] = []
    private var iconCache: [String: NSImage] = [:]
    private let iconQueue = DispatchQueue(label: "litetools.iconCache")

    private init() {}

    func refresh() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let scanned = self.scanDirectories()
            DispatchQueue.main.async {
                self.apps = scanned
            }
        }
    }

    func icon(for path: String) -> NSImage {
        iconQueue.sync {
            if let cached = iconCache[path] { return cached }
            let img = NSWorkspace.shared.icon(forFile: path)
            img.size = NSSize(width: 32, height: 32)
            iconCache[path] = img
            return img
        }
    }

    func launch(_ item: AppItem) {
        let url = URL(fileURLWithPath: item.path)
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: config, completionHandler: nil)
    }

    func search(_ query: String) -> [AppItem] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty {
            return Array(apps.prefix(12))
        }
        return apps
            .compactMap { item -> (AppItem, Int)? in
                let score = matchScore(item: item, query: q)
                return score > 0 ? (item, score) : nil
            }
            .sorted {
                if $0.1 != $1.1 { return $0.1 > $1.1 }
                return $0.0.localizedName.localizedCompare($1.0.localizedName) == .orderedAscending
            }
            .map(\.0)
    }

    private func matchScore(item: AppItem, query: String) -> Int {
        let loc = item.localizedName.lowercased()
        let raw = item.name.lowercased()
        if loc == query || raw == query { return 100 }
        if loc.hasPrefix(query) || raw.hasPrefix(query) { return 85 }
        if item.pinyinInitials.hasPrefix(query) { return 75 }
        if item.pinyinFull.hasPrefix(query) { return 70 }
        if loc.contains(query) || raw.contains(query) { return 55 }
        if item.pinyinInitials.contains(query) { return 45 }
        if item.pinyinFull.contains(query) { return 40 }
        return 0
    }

    private func scanDirectories() -> [AppItem] {
        let fm = FileManager.default
        let homeApps = NSHomeDirectory() + "/Applications"
        let roots = [
            "/Applications",
            "/System/Applications",
            "/System/Applications/Utilities",
            homeApps
        ]

        var seenPaths = Set<String>()
        var result: [AppItem] = []

        for root in roots {
            guard fm.fileExists(atPath: root) else { continue }
            collectApps(in: root, depth: 0, maxDepth: 2, fm: fm, seen: &seenPaths, out: &result)
        }

        return result.sorted {
            $0.localizedName.localizedCompare($1.localizedName) == .orderedAscending
        }
    }

    private func collectApps(
        in dir: String,
        depth: Int,
        maxDepth: Int,
        fm: FileManager,
        seen: inout Set<String>,
        out: inout [AppItem]
    ) {
        guard depth <= maxDepth,
              let entries = try? fm.contentsOfDirectory(atPath: dir) else { return }

        for entry in entries {
            if entry.hasPrefix(".") { continue }
            let fullPath = (dir as NSString).appendingPathComponent(entry)

            if entry.hasSuffix(".app") {
                guard !seen.contains(fullPath) else { continue }
                seen.insert(fullPath)
                out.append(makeAppItem(path: fullPath, fileName: entry, fm: fm))
            } else if depth < maxDepth {
                var isDir: ObjCBool = false
                if fm.fileExists(atPath: fullPath, isDirectory: &isDir), isDir.boolValue {
                    collectApps(in: fullPath, depth: depth + 1, maxDepth: maxDepth, fm: fm, seen: &seen, out: &out)
                }
            }
        }
    }

    private func makeAppItem(path: String, fileName: String, fm: FileManager) -> AppItem {
        let rawName = String(fileName.dropLast(4))
        let display = fm.displayName(atPath: path)
        let localized = display.hasSuffix(".app") ? String(display.dropLast(4)) : display
        let (full, initials) = Self.toPinyin(localized + " " + rawName)

        return AppItem(
            id: path,
            name: rawName,
            localizedName: localized,
            path: path,
            pinyinFull: full,
            pinyinInitials: initials
        )
    }

    /// 使用系统内置 CFStringTransform 转拼音（无音调全拼 + 首字母）
    private static func toPinyin(_ input: String) -> (full: String, initials: String) {
        let mutable = NSMutableString(string: input) as CFMutableString
        CFStringTransform(mutable, nil, kCFStringTransformToLatin, false)
        CFStringTransform(mutable, nil, kCFStringTransformStripDiacritics, false)
        let latin = (mutable as String).lowercased()

        let words = latin
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }
        let full = words.joined()
        let initials = String(words.compactMap(\.first))
        return (full, initials)
    }
}
