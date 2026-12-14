# LiteTools

纯 Swift（AppKit + SwiftUI + WebKit）原生打造的极轻量 macOS 效率启动器与工具箱，零第三方依赖。

## 核心功能

- **应用快速启动**：扫描本机 `.app`，支持中英文、拼音全拼与首字母匹配，回车秒开。
- **本机文件搜索**：结合 macOS Spotlight（`mdfind`）与 `~/Downloads` / `~/Desktop` 浅层直扫，平时零常驻索引内存；支持 `⏎` 直接打开与 `⌘⏎` 在 Finder 中定位。
- **剪贴板历史（文本 + 图片）**：0.6 秒轻量监听，自动去重置顶并本地持久化（`~/Library/Application Support/LiteTools/`），图片以 PNG 独立存储并做缩略图缓存，默认保留 100 条。
- **系统设置直达**：内置 30+ 常用 macOS 系统设置面板与隐私子项（Wi-Fi、蓝牙、网络、隐私与安全性、完全磁盘访问、键盘、显示器等），支持中英文与拼音直达。
- **内置 JSON 处理工具**：基于 `WKWebView`（关闭窗口即释放），默认进入 JSON 格式化（格式化、压缩、非标准 JSON 修复、转义、URL / Unicode 编解码、JS 过滤），顶部可一键切换 JSON 对比（Diff）。
- **菜单栏常驻**：无 Dock 图标，提供托盘快捷入口与偏好设置（自定义全局快捷键、开机自启、剪贴板条数上限）。

## 快捷键

| 场景 | 快捷键 | 说明 |
| --- | --- | --- |
| 全局 | `⌘ + Space` | 呼出 / 隐藏搜索框（可在「偏好设置…」中修改） |
| 列表 | `↑` / `↓` | 上下选择结果 |
| 列表 | `⏎` | 打开应用 / 文件 / 系统设置，或写回剪贴板 |
| 列表 | `⌘ + ⏎` | 在 Finder 中定位选中的文件 |
| 列表 | `Tab` | 循环切换分类（全部 / 应用 / 文件 / 剪贴板） |
| 列表 | `Esc` | 隐藏搜索框 |

## 环境要求

- macOS 14.0+
- Swift 6.0+（Xcode 或 Xcode Command Line Tools）

## 构建与安装

```zsh
git clone https://github.com/Qka6666/LiteTools.git
cd LiteTools
./build.sh
```

构建完成后会生成 `dist/LiteTools.app`（release 编译 + ad-hoc 签名），拖入 `/Applications` 即可使用：

```zsh
rm -rf /Applications/LiteTools.app
ditto dist/LiteTools.app /Applications/LiteTools.app
open /Applications/LiteTools.app
```

> 若系统自带「聚焦搜索」也占用了 `⌘ + Space`，可在「系统设置 → 键盘 → 键盘快捷键 → 聚焦」中关闭聚焦快捷键，或在 LiteTools「偏好设置…」里录制其他全局热键。

## 项目结构

```text
LiteTools/
├── Package.swift
├── build.sh                          # release 编译、Info.plist 生成与签名打包脚本
├── Resources/
│   ├── AppIcon.icns                  # macOS 应用图标
│   └── plugins/jsonedit/             # 内置 JSON 格式化与对比前端资源
└── Sources/LiteTools/
    ├── LiteToolsApp.swift            # 应用入口、菜单栏、主菜单快捷键与面板调度
    ├── FloatingPanel.swift           # 悬浮搜索框 NSPanel 封装
    ├── HotKeyManager.swift           # 基于 Carbon 的全局热键注册与格式化
    ├── SettingsStore.swift           # UserDefaults 配置与开机自启管理
    ├── SettingsView.swift            # 偏好设置界面
    ├── LauncherView.swift            # 主搜索界面与结果渲染
    ├── AppScanner.swift              # 本机 .app 扫描与拼音匹配
    ├── FileSearcher.swift            # Spotlight + 下载/桌面浅层直扫文件搜索
    ├── SystemSettingsSearcher.swift  # 系统设置面板 URL Scheme 映射与检索
    ├── ClipboardManager.swift        # 剪贴板文本/图片监听与持久化
    └── PluginWindowController.swift  # WKWebView 插件窗口管理与桥接
```
