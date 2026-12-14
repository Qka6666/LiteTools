# LiteTools

纯 Swift（AppKit + SwiftUI + WebKit）原生打造的极轻量 macOS 效率启动器与工具箱，零第三方依赖。

## 核心功能

- **应用快速启动**：扫描本机 `.app`，支持中英文、拼音全拼与首字母匹配，回车秒开。
- **本机文件搜索**：结合 macOS Spotlight（`mdfind`）与 `~/Downloads` / `~/Desktop` 浅层直扫，平时零常驻索引内存；支持 `⏎` 直接打开与 `⌘⏎` 在 Finder 中定位。
- **剪贴板历史（文本 + 图片）**：0.6 秒轻量监听，自动去重置顶并本地持久化（`~/Library/Application Support/LiteTools/`），图片以 PNG 独立存储并做缩略图缓存，默认保留 100 条。
- **系统设置直达**：内置 30+ 常用 macOS 系统设置面板与隐私子项（Wi-Fi、蓝牙、网络、隐私与安全性、完全磁盘访问、键盘、显示器等），支持中英文与拼音直达。
- **内嵌简易计算器**：在搜索框直接输入算式（支持 `+ - * / ^ % ()` 及 `sqrt()`、`abs()`、`round()`、`pi` 等），实时置顶计算结果，`⏎` 直接复制到剪贴板。
- **内置 JSON 处理工具**：基于 `WKWebView`（关闭窗口即释放），默认进入 JSON 格式化（格式化、压缩、非标准 JSON 修复、转义、URL / Unicode 编解码、JS 过滤），顶部可一键切换 JSON 对比（Diff）。
- **OCR 文字识别**：接入 macOS 原生 `Vision` 框架离线高精度识别中英文，支持「提取纯文字 / 保留排版」、原生框选截图识别（`screencapture -i`）、拖拽/选图，以及打开时自动读取剪贴板图片。
- **中英互译**：支持自动检测中英文互译与历史记录；默认零配置可用，支持手动切换模式（`自动：Google 翻译 → MyMemory → Apple 系统离线兜底`、`系统离线（macOS 15+ 断网可用）`、`Google 翻译`、`MyMemory`）。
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

- **系统版本**：macOS 14.0（Sonoma）及以上
- **CPU 架构**：当前 [Releases](https://github.com/Qka6666/LiteTools/releases) 安装包为 **Apple Silicon（`arm64`）** 构建；如需源码编译或打通用包，需 Swift 6.0+（Xcode 或 Xcode Command Line Tools）

## 安装与使用

### 方式一：直接下载安装包（推荐）

1. 前往 [Releases 页面](https://github.com/Qka6666/LiteTools/releases) 下载最新版 `LiteTools-v*.zip` 并解压，将 `LiteTools.app` 拖入 `/Applications`。
2. **首次打开解除 Gatekeeper 拦截（必看）**：
   由于本应用未购买 Apple Developer ID 进行官方公证，从浏览器、微信或飞书下载后会被 macOS 加上 `com.apple.quarantine` 隔离属性，直接双击可能提示「无法打开」或「已损坏」。请在终端执行一次以下命令后即可正常双击启动：

   ```zsh
   xattr -dr com.apple.quarantine /Applications/LiteTools.app
   ```

3. 启动后菜单栏会出现闪电图标（⚡️），默认按 **`⌘ + Space`** 呼出搜索框（若与系统「聚焦搜索」冲突，可在「系统设置 → 键盘 → 键盘快捷键 → 聚焦」中关闭聚焦快捷键，或在 LiteTools「偏好设置…」中修改热键）。

### 方式二：从源码构建

```zsh
git clone https://github.com/Qka6666/LiteTools.git
cd LiteTools
./build.sh
```

构建完成后会生成 `dist/LiteTools.app`（release 编译 + ad-hoc 签名），安装到应用程序目录并启动：

```zsh
rm -rf /Applications/LiteTools.app
ditto dist/LiteTools.app /Applications/LiteTools.app
open /Applications/LiteTools.app
```

> 如需构建兼容 **Apple Silicon + Intel（Universal Binary）** 的通用安装包，可将 `build.sh` 中的构建命令改为：
> `swift build -c release --arch arm64 --arch x86_64`

## 项目结构

```text
LiteTools/
├── Package.swift
├── build.sh                          # release 编译、Info.plist 生成与签名打包脚本
├── Resources/
│   ├── AppIcon.icns                  # macOS 应用图标
│   └── plugins/
│       ├── jsonedit/                 # 内置 JSON 格式化与对比前端资源
│       ├── ocr/                      # OCR 文字识别前端资源
│       └── translate/                # 中英互译前端资源
└── Sources/LiteTools/
    ├── LiteToolsApp.swift            # 应用入口、菜单栏、主菜单快捷键与面板调度
    ├── FloatingPanel.swift           # 悬浮搜索框 NSPanel 封装
    ├── HotKeyManager.swift           # 基于 Carbon 的全局热键注册与格式化
    ├── SettingsStore.swift           # UserDefaults 配置与开机自启管理
    ├── SettingsView.swift            # 偏好设置界面
    ├── LauncherView.swift            # 主搜索界面与结果渲染
    ├── AppScanner.swift              # 本机 .app 扫描与拼音匹配
    ├── CalculatorEngine.swift        # 面板内嵌安全数学表达式求值器
    ├── FileSearcher.swift            # Spotlight + 下载/桌面浅层直扫文件搜索
    ├── SystemSettingsSearcher.swift  # 系统设置面板 URL Scheme 映射与检索
    ├── ClipboardManager.swift        # 剪贴板文本/图片监听与持久化
    ├── OfflineTranslator.swift       # macOS 15+ Apple 原生离线翻译封装
    └── PluginWindowController.swift  # WKWebView 插件窗口管理、Vision OCR 与翻译桥接
```
