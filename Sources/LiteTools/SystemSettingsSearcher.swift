import AppKit
import Foundation

struct SystemSettingItem: Identifiable, Hashable {
    let id: String // URL string
    let title: String
    let subtitle: String
    let iconName: String
    let urlString: String
    let keywords: [String]
}

/// macOS 系统设置面板快速检索与直达（零权限、零常驻内存）
enum SystemSettingsSearcher {
    static let all: [SystemSettingItem] = [
        SystemSettingItem(
            id: "wifi",
            title: "Wi-Fi",
            subtitle: "系统设置 · 无线网络与连接",
            iconName: "wifi",
            urlString: "x-apple.systempreferences:com.apple.wifi-settings-extension",
            keywords: ["wifi", "wi-fi", "wuxian", "wx", "wangluo", "无线", "网络"]
        ),
        SystemSettingItem(
            id: "bluetooth",
            title: "蓝牙",
            subtitle: "系统设置 · Bluetooth 设备管理",
            iconName: "antenna.radiowaves.left.and.right",
            urlString: "x-apple.systempreferences:com.apple.BluetoothSettings",
            keywords: ["bluetooth", "lanya", "ly", "蓝牙", "耳机", "外设"]
        ),
        SystemSettingItem(
            id: "network",
            title: "网络",
            subtitle: "系统设置 · 以太网 / VPN / 代理",
            iconName: "network",
            urlString: "x-apple.systempreferences:com.apple.Network-Settings.extension",
            keywords: ["network", "wangluo", "wl", "vpn", "proxy", "daili", "网络", "代理"]
        ),
        SystemSettingItem(
            id: "privacy",
            title: "隐私与安全性",
            subtitle: "系统设置 · 权限、文件访问与安全",
            iconName: "hand.raised.fill",
            urlString: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension",
            keywords: ["privacy", "security", "yinsi", "ys", "anquan", "aq", "quanxian", "qx", "隐私", "安全", "权限"]
        ),
        SystemSettingItem(
            id: "full-disk-access",
            title: "完全磁盘访问权限",
            subtitle: "系统设置 · 隐私与安全性",
            iconName: "internaldrive",
            urlString: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles",
            keywords: ["full disk", "disk", "wanquancipan", "cipan", "cp", "完全磁盘", "磁盘权限"]
        ),
        SystemSettingItem(
            id: "files-folders",
            title: "文件与文件夹权限",
            subtitle: "系统设置 · 隐私与安全性",
            iconName: "folder.badge.person.crop",
            urlString: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders",
            keywords: ["files", "folders", "wenjian", "wj", "文件夹权限", "下载权限", "桌面权限"]
        ),
        SystemSettingItem(
            id: "accessibility-privacy",
            title: "辅助功能权限",
            subtitle: "系统设置 · 隐私与安全性",
            iconName: "figure.stand",
            urlString: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility",
            keywords: ["accessibility", "fuzhu", "fz", "辅助功能权限"]
        ),
        SystemSettingItem(
            id: "accessibility",
            title: "辅助功能",
            subtitle: "系统设置 · 显示、缩放、旁白与控制",
            iconName: "accessibility",
            urlString: "x-apple.systempreferences:com.apple.Accessibility-Settings.extension",
            keywords: ["accessibility", "fuzhu", "fz", "辅助功能"]
        ),
        SystemSettingItem(
            id: "keyboard",
            title: "键盘",
            subtitle: "系统设置 · 快捷键、输入法与按键重复",
            iconName: "keyboard",
            urlString: "x-apple.systempreferences:com.apple.Keyboard-Settings.extension",
            keywords: ["keyboard", "jianpan", "jp", "kuaijiejian", "kjj", "shurufa", "srf", "键盘", "快捷键", "输入法"]
        ),
        SystemSettingItem(
            id: "trackpad",
            title: "触控板",
            subtitle: "系统设置 · 轻点、滚动与手势",
            iconName: "rectangle.and.hand.point.up.left",
            urlString: "x-apple.systempreferences:com.apple.Trackpad-Settings.extension",
            keywords: ["trackpad", "chukongban", "ckb", "shoushi", "触控板", "手势"]
        ),
        SystemSettingItem(
            id: "mouse",
            title: "鼠标",
            subtitle: "系统设置 · 跟踪速度与滚动方向",
            iconName: "computermouse",
            urlString: "x-apple.systempreferences:com.apple.Mouse-Settings.extension",
            keywords: ["mouse", "shubiao", "sb", "鼠标"]
        ),
        SystemSettingItem(
            id: "displays",
            title: "显示器",
            subtitle: "系统设置 · 分辨率、刷新率与夜览",
            iconName: "display",
            urlString: "x-apple.systempreferences:com.apple.Displays-Settings.extension",
            keywords: ["display", "monitor", "xianshiqi", "xsq", "fenbianlv", "fbl", "yelan", "显示器", "屏幕", "分辨率", "夜览"]
        ),
        SystemSettingItem(
            id: "sound",
            title: "声音",
            subtitle: "系统设置 · 输出设备、麦克风与提示音",
            iconName: "speaker.wave.2.fill",
            urlString: "x-apple.systempreferences:com.apple.Sound-Settings.extension",
            keywords: ["sound", "audio", "volume", "shengyin", "sy", "yinliang", "yl", "maikefeng", "声音", "音量", "麦克风"]
        ),
        SystemSettingItem(
            id: "battery",
            title: "电池",
            subtitle: "系统设置 · 电量健康、低电量模式与充电",
            iconName: "battery.100percent",
            urlString: "x-apple.systempreferences:com.apple.Battery-Settings.extension",
            keywords: ["battery", "power", "dianchi", "dc", "dianliang", "电池", "电源", "充电"]
        ),
        SystemSettingItem(
            id: "storage",
            title: "储存空间",
            subtitle: "系统设置 · 磁盘占用与清理",
            iconName: "externaldrive.fill",
            urlString: "x-apple.systempreferences:com.apple.settings.Storage",
            keywords: ["storage", "disk", "chucun", "cc", "cipan", "kongjian", "储存", "存储", "磁盘空间"]
        ),
        SystemSettingItem(
            id: "login-items",
            title: "登录项与扩展",
            subtitle: "系统设置 · 开机自启与后台允许",
            iconName: "power",
            urlString: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension",
            keywords: ["login", "startup", "denglxiang", "dlx", "kaiji", "kj", "ziqi", "zq", "登录项", "开机自启"]
        ),
        SystemSettingItem(
            id: "software-update",
            title: "软件更新",
            subtitle: "系统设置 · macOS 系统更新",
            iconName: "arrow.triangle.2.circlepath.circle",
            urlString: "x-apple.systempreferences:com.apple.Software-Update-Settings.extension",
            keywords: ["update", "macos", "ruanjiangengxin", "rjgx", "gengxin", "gx", "软件更新", "系统更新"]
        ),
        SystemSettingItem(
            id: "notifications",
            title: "通知",
            subtitle: "系统设置 · 应用通知横幅与角标",
            iconName: "bell.badge.fill",
            urlString: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
            keywords: ["notifications", "tongzhi", "tz", "通知"]
        ),
        SystemSettingItem(
            id: "focus",
            title: "专注模式",
            subtitle: "系统设置 · 勿扰与专注时段",
            iconName: "moon.fill",
            urlString: "x-apple.systempreferences:com.apple.Focus-Settings.extension",
            keywords: ["focus", "dnd", "zhuanzhu", "zz", "wurao", "wr", "专注", "勿扰"]
        ),
        SystemSettingItem(
            id: "appearance",
            title: "外观",
            subtitle: "系统设置 · 深色 / 浅色模式与强调色",
            iconName: "circle.lefthalf.filled",
            urlString: "x-apple.systempreferences:com.apple.Appearance-Settings.extension",
            keywords: ["appearance", "dark", "theme", "waiguan", "wg", "shense", "外观", "深色模式", "主题"]
        ),
        SystemSettingItem(
            id: "desktop-dock",
            title: "桌面与程序坞",
            subtitle: "系统设置 · Dock 大小、自动隐藏与触发角",
            iconName: "dock.rectangle",
            urlString: "x-apple.systempreferences:com.apple.Desktop-Settings.extension",
            keywords: ["desktop", "dock", "zhuomian", "zm", "chengxuwu", "cxw", "桌面", "程序坞"]
        ),
        SystemSettingItem(
            id: "control-center",
            title: "控制中心",
            subtitle: "系统设置 · 菜单栏图标与状态显示",
            iconName: "switch.2",
            urlString: "x-apple.systempreferences:com.apple.ControlCenter-Settings.extension",
            keywords: ["control", "menubar", "kongzhizhongxin", "kzzx", "caidanlan", "控制中心", "菜单栏"]
        ),
        SystemSettingItem(
            id: "wallpaper",
            title: "墙纸",
            subtitle: "系统设置 · 桌面壁纸与动态背景",
            iconName: "photo.on.rectangle",
            urlString: "x-apple.systempreferences:com.apple.Wallpaper-Settings.extension",
            keywords: ["wallpaper", "qiangzhi", "qz", "bizhi", "bz", "墙纸", "壁纸"]
        ),
        SystemSettingItem(
            id: "lock-screen",
            title: "锁定屏幕",
            subtitle: "系统设置 · 息屏时间与锁屏密码",
            iconName: "lock.fill",
            urlString: "x-apple.systempreferences:com.apple.Lock-Screen-Settings.extension",
            keywords: ["lock", "screen", "suoping", "sp", "xiping", "锁屏", "锁定屏幕"]
        ),
        SystemSettingItem(
            id: "touch-id",
            title: "触控 ID 与密码",
            subtitle: "系统设置 · 指纹解锁与登录密码",
            iconName: "touchid",
            urlString: "x-apple.systempreferences:com.apple.Touch-ID-Settings.extension",
            keywords: ["touchid", "password", "zhiwen", "zw", "mima", "mm", "触控id", "指纹", "密码"]
        ),
        SystemSettingItem(
            id: "users",
            title: "用户与群组",
            subtitle: "系统设置 · 账户管理与登录权限",
            iconName: "person.2.fill",
            urlString: "x-apple.systempreferences:com.apple.Users-Groups-Settings.extension",
            keywords: ["users", "groups", "yonghu", "yh", "zhanghu", "用户", "群组"]
        ),
        SystemSettingItem(
            id: "spotlight",
            title: "聚焦",
            subtitle: "系统设置 · Spotlight 搜索与索引范围",
            iconName: "magnifyingglass",
            urlString: "x-apple.systempreferences:com.apple.Spotlight-Settings.extension",
            keywords: ["spotlight", "jujiao", "jj", "聚焦", "搜索索引"]
        ),
        SystemSettingItem(
            id: "date-time",
            title: "日期与时间",
            subtitle: "系统设置 · 时区与自动校时",
            iconName: "clock.fill",
            urlString: "x-apple.systempreferences:com.apple.Date-Time-Settings.extension",
            keywords: ["date", "time", "riqi", "rq", "shijian", "sj", "shiqu", "日期", "时间", "时区"]
        ),
        SystemSettingItem(
            id: "language-region",
            title: "语言与地区",
            subtitle: "系统设置 · 系统语言、日期格式与单位",
            iconName: "globe",
            urlString: "x-apple.systempreferences:com.apple.Localization-Settings.extension",
            keywords: ["language", "region", "yuyan", "yy", "diqu", "dq", "语言", "地区"]
        ),
        SystemSettingItem(
            id: "sharing",
            title: "共享",
            subtitle: "系统设置 · 隔空播放、文件共享与远程登录",
            iconName: "shared.with.you",
            urlString: "x-apple.systempreferences:com.apple.Sharing-Settings.extension",
            keywords: ["sharing", "ssh", "gongxiang", "gx", "共享", "远程登录"]
        ),
        SystemSettingItem(
            id: "time-machine",
            title: "时间机器",
            subtitle: "系统设置 · Time Machine 备份",
            iconName: "clock.arrow.circlepath",
            urlString: "x-apple.systempreferences:com.apple.Time-Machine-Settings.extension",
            keywords: ["timemachine", "backup", "shijianjiqi", "sjjq", "beifen", "bf", "时间机器", "备份"]
        ),
        SystemSettingItem(
            id: "printers",
            title: "打印机与扫描仪",
            subtitle: "系统设置 · 打印队列与扫描设备",
            iconName: "printer.fill",
            urlString: "x-apple.systempreferences:com.apple.Print-Scan-Settings.extension",
            keywords: ["printer", "scanner", "dayinji", "dyj", "saomiaoyi", "打印机", "扫描仪"]
        ),
        SystemSettingItem(
            id: "apple-id",
            title: "Apple 账户",
            subtitle: "系统设置 · iCloud、媒体与设备",
            iconName: "person.crop.circle.fill",
            urlString: "x-apple.systempreferences:com.apple.systempreferences.AppleIDSettings",
            keywords: ["appleid", "icloud", "zhanghu", "Apple账户", "iCloud"]
        )
    ]

    static func search(_ query: String) -> [SystemSettingItem] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return [] }

        return all.compactMap { item -> (SystemSettingItem, Int)? in
            let title = item.title.lowercased()
            let sub = item.subtitle.lowercased()

            var score = 0
            if title == q || item.keywords.contains(q) {
                score = 115
            } else if title.hasPrefix(q) {
                score = 95
            } else if item.keywords.contains(where: { $0.hasPrefix(q) }) {
                score = 85
            } else if title.contains(q) || item.keywords.contains(where: { $0.contains(q) }) {
                score = 65
            } else if sub.contains(q) {
                score = 45
            }
            return score > 0 ? (item, score) : nil
        }
        .sorted { $0.1 > $1.1 }
        .map(\.0)
    }

    static func open(_ item: SystemSettingItem) {
        guard let url = URL(string: item.urlString) else { return }
        NSWorkspace.shared.open(url)
    }
}
