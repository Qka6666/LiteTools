import AppKit
import Foundation

struct FileItem: Identifiable, Hashable {
    let id: String // full path
    let name: String
    let path: String
    let displayPath: String
    let isDirectory: Bool

    func hash(into hasher: inout Hasher) {
        hasher.combine(id)
    }

    static func == (lhs: FileItem, rhs: FileItem) -> Bool {
        lhs.id == rhs.id
    }
}

/// 基于 macOS Spotlight (mdfind) 的极轻量文件搜索器，平时零常驻索引内存
final class FileSearcher: ObservableObject {
    static let shared = FileSearcher()

    @Published private(set) var results: [FileItem] = []
    @Published private(set) var isSearching: Bool = false

    private var debounceWorkItem: DispatchWorkItem?
    private var currentProcess: Process?
    private var currentGeneration: Int = 0
    private let searchQueue = DispatchQueue(label: "litetools.filesearch", qos: .userInitiated)
    private let iconCache = NSCache<NSString, NSImage>()

    private let homeDir = NSHomeDirectory()
    private let excludedMarkers = [
        "/Library/Caches/",
        "/Library/Application Support/",
        "/Library/Logs/",
        "/Library/Containers/",
        "/Library/Group Containers/",
        "/Library/Preferences/",
        "/Library/WebKit/",
        "/Library/Saved Application State/",
        "/Library/Autosave Information/",
        "/Library/Developer/",
        "/node_modules/",
        "/.git/",
        "/.build/",
        "/.Trash/"
    ]

    private init() {
        iconCache.countLimit = 80
    }

    func search(_ query: String) {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        debounceWorkItem?.cancel()

        guard !trimmed.isEmpty else {
            cancelRunningProcess()
            currentGeneration += 1
            isSearching = false
            results = []
            return
        }

        currentGeneration += 1
        let gen = currentGeneration

        let work = DispatchWorkItem { [weak self] in
            self?.runMdfind(query: trimmed, generation: gen)
        }
        debounceWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: work)
    }

    func reset() {
        debounceWorkItem?.cancel()
        cancelRunningProcess()
        currentGeneration += 1
        isSearching = false
        results = []
    }

    func icon(for path: String) -> NSImage {
        let key = path as NSString
        if let cached = iconCache.object(forKey: key) {
            return cached
        }
        let img = NSWorkspace.shared.icon(forFile: path)
        img.size = NSSize(width: 28, height: 28)
        iconCache.setObject(img, forKey: key)
        return img
    }

    func open(_ item: FileItem) {
        let url = URL(fileURLWithPath: item.path)
        NSWorkspace.shared.open(url)
    }

    func revealInFinder(_ item: FileItem) {
        let url = URL(fileURLWithPath: item.path)
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    private func cancelRunningProcess() {
        searchQueue.async { [weak self] in
            if let proc = self?.currentProcess, proc.isRunning {
                proc.terminate()
            }
            self?.currentProcess = nil
        }
    }

    private func primaryRoots() -> [String] {
        let fm = FileManager.default
        let candidates = [
            homeDir + "/Desktop",
            homeDir + "/Documents",
            homeDir + "/Downloads",
            homeDir + "/Library/Mobile Documents"
        ]
        return candidates.filter { fm.fileExists(atPath: $0) }
    }

    private func buildPredicate(tokens: [String]) -> String {
        let tokenClauses = tokens.map { token in
            "(kMDItemFSName == \"*\(token)*\"c || kMDItemDisplayName == \"*\(token)*\"c)"
        }
        return tokenClauses.joined(separator: " && ") + " && kMDItemContentType != \"com.apple.application-bundle\""
    }

    private func runMdfind(query: String, generation: Int) {
        let sanitized = query
            .replacingOccurrences(of: "\\", with: "")
            .replacingOccurrences(of: "\"", with: "")
            .replacingOccurrences(of: "*", with: "")
            .replacingOccurrences(of: "?", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        let tokens = sanitized
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
            .filter { !$0.isEmpty }

        guard !tokens.isEmpty else {
            DispatchQueue.main.async { [weak self] in
                guard let self, self.currentGeneration == generation else { return }
                self.results = []
                self.isSearching = false
            }
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self, self.currentGeneration == generation else { return }
            self.isSearching = true
        }

        let predicate = buildPredicate(tokens: tokens)
        let lowerTokens = tokens.map { $0.lowercased() }

        searchQueue.async { [weak self] in
            guard let self else { return }
            if let running = self.currentProcess, running.isRunning {
                running.terminate()
            }

            // 1. 直接浅层扫描 Downloads / Desktop（不依赖 Spotlight 索引，刚下载的文件也能秒搜到）
            var paths = self.scanShallowDirectories(tokens: lowerTokens)

            // 2. Spotlight 查桌面/文稿/下载/iCloud Drive（结果少、命中准、全量排序不截断）
            let roots = self.primaryRoots()
            if !roots.isEmpty && self.currentGeneration == generation {
                var args: [String] = []
                for r in roots {
                    args.append("-onlyin")
                    args.append(r)
                }
                args.append(predicate)
                let spotlightPrimary = self.executeMdfind(arguments: args, generation: generation)
                if !spotlightPrimary.isEmpty {
                    var seen = Set(paths)
                    for p in spotlightPrimary where !seen.contains(p) {
                        seen.insert(p)
                        paths.append(p)
                    }
                }
            }

            // 3. 若常用目录命中不足 15 条且未被新查询打断，再补充查整个用户目录
            if paths.count < 15 && self.currentGeneration == generation {
                let extra = self.executeMdfind(arguments: ["-onlyin", self.homeDir, predicate], generation: generation)
                if !extra.isEmpty {
                    var seen = Set(paths)
                    for p in extra where !seen.contains(p) {
                        seen.insert(p)
                        paths.append(p)
                        if paths.count >= 400 { break }
                    }
                }
            }

            guard self.currentGeneration == generation else { return }
            let items = self.rank(paths: paths, tokens: lowerTokens)
            DispatchQueue.main.async {
                guard self.currentGeneration == generation else { return }
                self.isSearching = false
                self.results = items
            }
        }
    }

    private func scanShallowDirectories(tokens: [String]) -> [String] {
        let fm = FileManager.default
        let roots = [
            homeDir + "/Downloads",
            homeDir + "/Desktop"
        ]
        let keys: [URLResourceKey] = [.isDirectoryKey, .isPackageKey, .isHiddenKey]
        var matched: [String] = []
        var visitedCount = 0
        let maxVisited = 3000

        func visit(dirURL: URL, depth: Int) {
            guard visitedCount < maxVisited else { return }
            guard let children = try? fm.contentsOfDirectory(
                at: dirURL,
                includingPropertiesForKeys: keys,
                options: [.skipsHiddenFiles]
            ) else { return }

            for url in children {
                visitedCount += 1
                if visitedCount > maxVisited { break }

                let name = url.lastPathComponent
                let lowerName = name.lowercased()
                if lowerName.hasSuffix(".app") || lowerName == "node_modules" || lowerName == ".git" {
                    continue
                }

                if tokens.allSatisfy({ lowerName.contains($0) }) {
                    matched.append(url.path)
                }

                if depth < 2 {
                    let values = try? url.resourceValues(forKeys: Set(keys))
                    if values?.isDirectory == true && values?.isPackage != true {
                        visit(dirURL: url, depth: depth + 1)
                    }
                }
            }
        }

        for root in roots where fm.fileExists(atPath: root) {
            visit(dirURL: URL(fileURLWithPath: root), depth: 1)
        }
        return matched
    }

    private func executeMdfind(arguments: [String], generation: Int) -> [String] {
        guard currentGeneration == generation else { return [] }

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/mdfind")
        process.arguments = arguments

        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        currentProcess = process

        do {
            try process.run()
        } catch {
            return []
        }

        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()

        if currentProcess === process {
            currentProcess = nil
        }

        guard let output = String(data: data, encoding: .utf8) else { return [] }
        return output
            .split(separator: "\n", omittingEmptySubsequences: true)
            .map(String.init)
    }

    private func rank(paths: [String], tokens: [String]) -> [FileItem] {
        let fm = FileManager.default
        let primaryQuery = tokens.joined(separator: " ")

        var candidates: [(item: FileItem, score: Int)] = []
        candidates.reserveCapacity(min(paths.count, 120))

        for path in paths {
            if excludedMarkers.contains(where: { path.contains($0) }) {
                continue
            }

            var isDirObj: ObjCBool = false
            guard fm.fileExists(atPath: path, isDirectory: &isDirObj) else { continue }

            let name = URL(fileURLWithPath: path).lastPathComponent
            if name.hasPrefix(".") && !primaryQuery.hasPrefix(".") {
                continue
            }

            let displayPath: String
            if path.hasPrefix(homeDir) {
                displayPath = "~" + path.dropFirst(homeDir.count)
            } else {
                displayPath = path
            }

            let score = rankScore(name: name.lowercased(), path: path, query: primaryQuery, tokens: tokens, isDir: isDirObj.boolValue)
            candidates.append((
                FileItem(id: path, name: name, path: path, displayPath: displayPath, isDirectory: isDirObj.boolValue),
                score
            ))
        }

        return candidates
            .sorted {
                if $0.score != $1.score { return $0.score > $1.score }
                return $0.item.name.localizedCompare($1.item.name) == .orderedAscending
            }
            .prefix(30)
            .map(\.item)
    }

    private func rankScore(name: String, path: String, query: String, tokens: [String], isDir: Bool) -> Int {
        var score = 0
        let stem = (name as NSString).deletingPathExtension

        if name == query || stem == query {
            score += 120
        } else if name.hasPrefix(query) {
            score += 85
        } else if name.contains(query) {
            score += 55
        } else if tokens.allSatisfy({ name.contains($0) }) {
            score += 45
        }

        if path.contains("/Desktop/") || path.contains("/Documents/") || path.contains("/Downloads/") || path.contains("/Library/Mobile Documents/") {
            score += 20
        }

        if !isDir {
            score += 5
        }

        let depth = path.split(separator: "/").count
        score -= min(depth, 15)
        return score
    }
}
