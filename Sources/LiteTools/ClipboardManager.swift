import AppKit
import CryptoKit
import Foundation

enum ClipboardKind: String, Codable, Hashable {
    case text
    case image
}

struct ClipboardEntry: Identifiable, Codable, Hashable {
    let id: UUID
    let kind: ClipboardKind
    let text: String
    let imageFileName: String?
    let imageWidth: Int?
    let imageHeight: Int?
    let imageByteCount: Int?
    let imageHash: String?
    let copiedAt: Date
    let sourceApp: String?

    init(
        id: UUID = UUID(),
        kind: ClipboardKind = .text,
        text: String,
        imageFileName: String? = nil,
        imageWidth: Int? = nil,
        imageHeight: Int? = nil,
        imageByteCount: Int? = nil,
        imageHash: String? = nil,
        copiedAt: Date = Date(),
        sourceApp: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.text = text
        self.imageFileName = imageFileName
        self.imageWidth = imageWidth
        self.imageHeight = imageHeight
        self.imageByteCount = imageByteCount
        self.imageHash = imageHash
        self.copiedAt = copiedAt
        self.sourceApp = sourceApp
    }

    // 兼容旧版仅含 text/copiedAt/sourceApp 的 clipboard.json
    private enum CodingKeys: String, CodingKey {
        case id, kind, text, imageFileName, imageWidth, imageHeight, imageByteCount, imageHash, copiedAt, sourceApp
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(UUID.self, forKey: .id)
        kind = try container.decodeIfPresent(ClipboardKind.self, forKey: .kind) ?? .text
        text = try container.decodeIfPresent(String.self, forKey: .text) ?? ""
        imageFileName = try container.decodeIfPresent(String.self, forKey: .imageFileName)
        imageWidth = try container.decodeIfPresent(Int.self, forKey: .imageWidth)
        imageHeight = try container.decodeIfPresent(Int.self, forKey: .imageHeight)
        imageByteCount = try container.decodeIfPresent(Int.self, forKey: .imageByteCount)
        imageHash = try container.decodeIfPresent(String.self, forKey: .imageHash)
        copiedAt = try container.decode(Date.self, forKey: .copiedAt)
        sourceApp = try container.decodeIfPresent(String.self, forKey: .sourceApp)
    }

    var isImage: Bool {
        kind == .image
    }

    var preview: String {
        if kind == .image {
            var parts = ["图片"]
            if let w = imageWidth, let h = imageHeight, w > 0, h > 0 {
                parts.append("\(w)×\(h)")
            }
            if let bytes = imageByteCount, bytes > 0 {
                parts.append(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
            }
            return parts.joined(separator: " · ")
        }
        return text
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// V2 剪贴板历史监听与本地持久化（支持文本与图片）
final class ClipboardManager: ObservableObject {
    static let shared = ClipboardManager()

    @Published private(set) var entries: [ClipboardEntry] = []

    private var timer: Timer?
    private var lastChangeCount: Int
    private let pasteboard = NSPasteboard.general
    private let storageURL: URL
    private let imagesDirectoryURL: URL
    private let thumbnailCache = NSCache<NSString, NSImage>()

    private static let maxImageBytes = 15 * 1024 * 1024 // 15 MB
    private static let imagePasteboardTypes: Set<NSPasteboard.PasteboardType> = [
        .png,
        .tiff,
        NSPasteboard.PasteboardType("public.jpeg"),
        NSPasteboard.PasteboardType("public.heic")
    ]
    private static let imageFileExtensions: Set<String> = [
        "png", "jpg", "jpeg", "gif", "webp", "heic", "bmp", "tiff", "tif"
    ]

    private init() {
        self.lastChangeCount = NSPasteboard.general.changeCount

        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = appSupport.appendingPathComponent("LiteTools", isDirectory: true)
        let imgDir = dir.appendingPathComponent("clipboard_images", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: imgDir, withIntermediateDirectories: true)

        self.storageURL = dir.appendingPathComponent("clipboard.json")
        self.imagesDirectoryURL = imgDir
        self.thumbnailCache.countLimit = 60

        loadFromDisk()
    }

    func startMonitoring() {
        stopMonitoring()
        lastChangeCount = pasteboard.changeCount
        timer = Timer.scheduledTimer(withTimeInterval: 0.6, repeats: true) { [weak self] _ in
            self?.checkPasteboard()
        }
    }

    func stopMonitoring() {
        timer?.invalidate()
        timer = nil
    }

    func copyToPasteboard(_ entry: ClipboardEntry) {
        if entry.kind == .image {
            guard let fileName = entry.imageFileName else { return }
            let fileURL = imagesDirectoryURL.appendingPathComponent(fileName)
            guard let pngData = try? Data(contentsOf: fileURL),
                  let image = NSImage(data: pngData) else {
                return
            }

            pasteboard.clearContents()
            pasteboard.setData(pngData, forType: .png)
            if let tiffData = image.tiffRepresentation {
                pasteboard.setData(tiffData, forType: .tiff)
            }
            lastChangeCount = pasteboard.changeCount

            if let hash = entry.imageHash {
                entries.removeAll { $0.kind == .image && $0.imageHash == hash }
            } else {
                entries.removeAll { $0.id == entry.id }
            }
            entries.insert(
                ClipboardEntry(
                    id: UUID(),
                    kind: .image,
                    text: entry.text,
                    imageFileName: fileName,
                    imageWidth: entry.imageWidth,
                    imageHeight: entry.imageHeight,
                    imageByteCount: entry.imageByteCount,
                    imageHash: entry.imageHash,
                    copiedAt: Date(),
                    sourceApp: entry.sourceApp
                ),
                at: 0
            )
            saveToDisk()
            return
        }

        pasteboard.clearContents()
        pasteboard.setString(entry.text, forType: .string)
        lastChangeCount = pasteboard.changeCount

        // 移动到顶部并更新时间戳
        entries.removeAll { $0.kind == .text && $0.text == entry.text }
        entries.insert(
            ClipboardEntry(id: UUID(), kind: .text, text: entry.text, copiedAt: Date(), sourceApp: entry.sourceApp),
            at: 0
        )
        saveToDisk()
    }

    func deleteEntry(_ entry: ClipboardEntry) {
        entries.removeAll { $0.id == entry.id }
        removeImageFileIfUnused(entry.imageFileName)
        saveToDisk()
    }

    func clearAll() {
        entries.removeAll()
        thumbnailCache.removeAllObjects()
        let imgDir = imagesDirectoryURL
        DispatchQueue.global(qos: .utility).async {
            if let files = try? FileManager.default.contentsOfDirectory(at: imgDir, includingPropertiesForKeys: nil) {
                for file in files {
                    try? FileManager.default.removeItem(at: file)
                }
            }
        }
        saveToDisk()
    }

    func search(_ query: String) -> [ClipboardEntry] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return entries }
        return entries.filter { entry in
            if entry.kind == .image {
                if "图片".contains(q) || "image".contains(q) || "png".contains(q) || "截图".contains(q) {
                    return true
                }
                if entry.preview.lowercased().contains(q) {
                    return true
                }
                if let app = entry.sourceApp?.lowercased(), app.contains(q) {
                    return true
                }
                return false
            }
            return entry.text.lowercased().contains(q)
                || (entry.sourceApp?.lowercased().contains(q) ?? false)
        }
    }

    func thumbnail(for entry: ClipboardEntry) -> NSImage? {
        guard entry.kind == .image, let fileName = entry.imageFileName else { return nil }
        let key = fileName as NSString
        if let cached = thumbnailCache.object(forKey: key) {
            return cached
        }
        let fileURL = imagesDirectoryURL.appendingPathComponent(fileName)
        guard let original = NSImage(contentsOf: fileURL) else { return nil }

        let thumb = downsampledThumbnail(from: original, maxSide: 96)
        thumbnailCache.setObject(thumb, forKey: key)
        return thumb
    }

    private func downsampledThumbnail(from image: NSImage, maxSide: CGFloat) -> NSImage {
        let size = image.size
        guard size.width > 0, size.height > 0 else { return image }
        let scale = min(maxSide / max(size.width, size.height), 1.0)
        if scale >= 1.0 { return image }

        let targetSize = NSSize(width: max(1, floor(size.width * scale)), height: max(1, floor(size.height * scale)))
        let result = NSImage(size: targetSize)
        result.lockFocus()
        NSGraphicsContext.current?.imageInterpolation = .high
        image.draw(in: NSRect(origin: .zero, size: targetSize), from: .zero, operation: .copy, fraction: 1.0)
        result.unlockFocus()
        return result
    }

    private func checkPasteboard() {
        guard SettingsStore.shared.clipboardEnabled else { return }
        let currentCount = pasteboard.changeCount
        guard currentCount != lastChangeCount else { return }
        lastChangeCount = currentCount

        let frontApp = NSWorkspace.shared.frontmostApplication?.localizedName

        // 优先检测图片内容（排除 Finder 复制非图片文件时附带的文件图标）
        if shouldExtractImageFromPasteboard(), let captured = extractImageFromPasteboard() {
            recordImageEntry(
                pngData: captured.pngData,
                width: captured.width,
                height: captured.height,
                sourceApp: frontApp
            )
            return
        }

        guard let raw = pasteboard.string(forType: .string) else { return }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        // 跳过超大文本（> 200KB）避免持久化卡顿
        guard raw.utf8.count <= 200_000 else { return }

        entries.removeAll { $0.kind == .text && $0.text == raw }
        entries.insert(
            ClipboardEntry(id: UUID(), kind: .text, text: raw, copiedAt: Date(), sourceApp: frontApp),
            at: 0
        )

        trimAndSave()
    }

    private func shouldExtractImageFromPasteboard() -> Bool {
        guard let types = pasteboard.types else { return false }
        let typeSet = Set(types)
        guard !typeSet.isDisjoint(with: Self.imagePasteboardTypes) else { return false }

        // 如果剪贴板同时包含文件 URL，仅当 URL 是图片文件时才当作图片处理
        if typeSet.contains(.fileURL) {
            if let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
               !urls.isEmpty {
                return urls.contains { Self.imageFileExtensions.contains($0.pathExtension.lowercased()) }
            }
        }
        return true
    }

    private func extractImageFromPasteboard() -> (pngData: Data, width: Int, height: Int)? {
        if let pngData = pasteboard.data(forType: .png), pngData.count <= Self.maxImageBytes {
            let dims = imageDimensions(from: pngData)
            return (pngData, dims.width, dims.height)
        }

        // 尝试从 fileURL 读取原图，或从 NSImage 转 PNG
        if let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
           let imgURL = urls.first(where: { Self.imageFileExtensions.contains($0.pathExtension.lowercased()) }),
           let image = NSImage(contentsOf: imgURL),
           let pngData = pngData(from: image),
           pngData.count <= Self.maxImageBytes {
            let dims = imageDimensions(from: pngData, fallback: image.size)
            return (pngData, dims.width, dims.height)
        }

        if let image = NSImage(pasteboard: pasteboard),
           let pngData = pngData(from: image),
           pngData.count <= Self.maxImageBytes {
            let dims = imageDimensions(from: pngData, fallback: image.size)
            return (pngData, dims.width, dims.height)
        }

        return nil
    }

    private func pngData(from image: NSImage) -> Data? {
        guard let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff) else {
            return nil
        }
        return rep.representation(using: .png, properties: [:])
    }

    private func imageDimensions(from pngData: Data, fallback: NSSize = .zero) -> (width: Int, height: Int) {
        if let rep = NSBitmapImageRep(data: pngData), rep.pixelsWide > 0, rep.pixelsHigh > 0 {
            return (rep.pixelsWide, rep.pixelsHigh)
        }
        return (Int(fallback.width), Int(fallback.height))
    }

    private func recordImageEntry(pngData: Data, width: Int, height: Int, sourceApp: String?) {
        let digest = SHA256.hash(data: pngData)
        let hash = digest.map { String(format: "%02x", $0) }.joined()

        let existing = entries.first { $0.kind == .image && $0.imageHash == hash }
        let fileName = existing?.imageFileName ?? "\(UUID().uuidString).png"
        let fileURL = imagesDirectoryURL.appendingPathComponent(fileName)

        if existing == nil || !FileManager.default.fileExists(atPath: fileURL.path) {
            if let original = NSImage(data: pngData) {
                let thumb = downsampledThumbnail(from: original, maxSide: 96)
                thumbnailCache.setObject(thumb, forKey: fileName as NSString)
            }
            let dir = imagesDirectoryURL
            DispatchQueue.global(qos: .utility).async {
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                try? pngData.write(to: fileURL, options: .atomic)
            }
        }

        entries.removeAll { $0.kind == .image && $0.imageHash == hash }
        let entry = ClipboardEntry(
            id: UUID(),
            kind: .image,
            text: "图片 \(width)×\(height)",
            imageFileName: fileName,
            imageWidth: width,
            imageHeight: height,
            imageByteCount: pngData.count,
            imageHash: hash,
            copiedAt: Date(),
            sourceApp: sourceApp
        )
        entries.insert(entry, at: 0)
        trimAndSave()
    }

    private func trimAndSave() {
        let limit = max(10, SettingsStore.shared.maxClipboardItems)
        var removedFileNames: [String] = []
        if entries.count > limit {
            let dropped = entries.suffix(from: limit)
            removedFileNames = dropped.compactMap { $0.imageFileName }
            entries = Array(entries.prefix(limit))
        }
        for fileName in removedFileNames {
            removeImageFileIfUnused(fileName)
        }
        saveToDisk()
    }

    private func removeImageFileIfUnused(_ fileName: String?) {
        guard let fileName else { return }
        let stillUsed = entries.contains { $0.imageFileName == fileName }
        guard !stillUsed else { return }
        thumbnailCache.removeObject(forKey: fileName as NSString)
        let fileURL = imagesDirectoryURL.appendingPathComponent(fileName)
        DispatchQueue.global(qos: .utility).async {
            try? FileManager.default.removeItem(at: fileURL)
        }
    }

    private func loadFromDisk() {
        guard let data = try? Data(contentsOf: storageURL),
              let decoded = try? JSONDecoder().decode([ClipboardEntry].self, from: data) else {
            return
        }
        entries = decoded
    }

    private func saveToDisk() {
        let snapshot = entries
        let url = storageURL
        DispatchQueue.global(qos: .utility).async {
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: url, options: .atomic)
            }
        }
    }
}
