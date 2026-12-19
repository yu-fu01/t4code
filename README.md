<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T4 Code logo" />
</p>

<h1 align="center">T4 Code</h1>

<p align="center">基于 T3 Code 的个人分支：可自托管中继、可与 T3 Code 并存的编码 Agent 控制台。</p>

> [!NOTE]
> T4 Code 是 [T3 Code](https://github.com/pingdotgg/t3code) 的**非官方个人分支**，与 T3 Tools, Inc. 没有任何关联，也未获其认可。

## 简介

T4 Code 与上游 T3 Code 一样，在你自己的机器上运行编码 Agent（Claude Code、Codex、OpenCode、Grok Build、Antigravity、Kiro、Pi、Muse Code、fx 以及任意 [ACP](./docs/user/providers-acp.md) Agent），并通过桌面端、Web 和手机端统一控制它们。它直接驱动你已登录的 Agent 订阅，不转售任何 token。

本分支在保留上游全部功能的基础上，主要做了三件事：**改名以便与 T3 Code 共存**、**去掉依赖 T3 官方后端的部分**、**新增可自托管的 T4 Connect 中继**。

## 与 T3 Code 的区别

| 项目           | T3 Code（上游）                    | T4 Code（本分支）                                                                                                                            |
| -------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 命令行         | `t3`                               | `t4`                                                                                                                                         |
| 数据目录       | `~/.t3`                            | `~/.t4`                                                                                                                                      |
| 默认端口       | `3773`                             | `3874`                                                                                                                                       |
| URL Scheme     | `t3code://`                        | `t4code://`（另有 `t4code-dev://`、`t4code-preview://`）                                                                                     |
| 应用 ID / 包名 | `com.t3tools.t3code`               | `com.example.t4code`（桌面端、iOS、Android 均独立）                                                                                          |
| 远程中继       | T3 Connect（官方托管，需 T3 账号） | T4 Connect（[`apps/relay`](./apps/relay/README.md)，自托管，账号密码登录）                                                                   |
| 手机推送通知   | 官方推送服务                       | 中继 WebSocket 实时推送 + 可选的自配 FCM / Webhook                                                                                           |
| 产品数据统计   | 默认开启                           | 默认关闭（没有 T4 后端）                                                                                                                     |
| 自动更新       | 从 npm / GitHub Release 自动更新   | 桌面端（Windows / Linux）与 Android 从本仓库 GitHub Releases 检测并下载更新；CLI `t4 update` 与服务端自更新仍禁用（避免被上游 T3 Code 覆盖） |
| 安装方式       | 官网下载、包管理器、应用商店       | GitHub Actions 编译安装包，或本地源码编译                                                                                                    |

此外还有一些本分支独有的改进：

- **自托管中继 `apps/relay`**：多账号密码认证、同账号设备自动发现、在线状态实时更新、单端口多路复用的反向 WebSocket 隧道（NAT 后的机器也能通过公网 IP / 域名访问），自带 Web 管理后台，支持 Docker Compose + Caddy 自动 HTTPS。
- **路径前缀中继兼容**：通过中继（`/e/<environmentId>` 前缀）访问时，文件下载、资源 URL 和 DPoP 校验都能正常工作，也支持反向代理转发的源地址。
- **手机端**：工作区文件下载、编辑并重新发送最近一条消息（包括已停止的回合）。
- **改名脚本 `scripts/rebrand/`**：同步上游后重新执行即可完成 T3 → T4 的机械替换与图标重新生成，避免手动解决改名冲突。

## 与 T3 Code 共存

T4 Code 的命令名、数据目录、端口、应用 ID、URL Scheme、Electron userData 目录、系统服务名都与 T3 Code 不同，因此**可以在同一台机器、同一部手机上同时安装和运行两者**，互不影响：

- 两者的线程、设置、密钥分别存放在 `~/.t3` 和 `~/.t4`，不会互相读写。
- 默认端口不同（`3773` / `3874`），浏览器中属于不同的源，本地存储也相互隔离。
- 手机上是两个独立的 App（包名不同），可以同时安装。
- T4 Connect 与 T3 Connect 是两套独立的中继，账号互不相通。

## 用 GitHub Actions 编译安装包

不想在本地配置编译环境的话，可以直接在 GitHub 上编译全部平台的安装包（fork 本仓库后同样可用）：

1. 打开仓库的 **Actions → Build T4**，点击 **Run workflow**。
2. 勾选需要的平台，macOS 再选择架构（`arm64` 对应 Apple Silicon，`x64` 对应 Intel）。勾选 `android` 后，`android_arch` 默认选择 `both`，分别编译 ARM64 手机包和 x86_64 模拟器包。也可以只选 `arm64-v8a` 或 `x86_64`。
3. 运行完成后，在运行详情页底部的 **Artifacts** 中下载（保留 30 天）。
4. 勾选 **release** 时，编译成功后会自动把安装包发布到 **Releases**（标签默认 `v<版本号>`，可在 `release_tag` 中自定义；同名 Release 已存在时替换其中的文件）。

| 平台    | 产物                       | 说明                                                                                                      |
| ------- | -------------------------- | --------------------------------------------------------------------------------------------------------- |
| Linux   | `.AppImage`、`.deb`（x64） | 发布 `latest-linux.yml` 与 `.blockmap`，支持应用内检测并自动更新                                          |
| Windows | `.exe` 安装包（x64）       | 不包含 WSL 运行时；发布 `latest.yml` 与 `.blockmap`，支持自动更新                                         |
| macOS   | `.dmg`、`.zip`             | 未签名，首次打开需在“系统设置 → 隐私与安全性”中允许；可检测新版本并跳转手动下载                           |
| Android | `.apk`（按架构分包）       | ARM64 使用 `android-latest.json`，x86_64 使用 `android-latest-x86_64.json`。两包均支持 SHA-256 校验与安装 |
| iOS     | 未签名 `.ipa`              | 需用自己的 Apple ID 通过 Sideloadly、AltStore 等工具重新签名后安装                                        |

桌面端和 iOS 安装包均未签名。可选配置（仓库的 **Settings → Secrets and variables → Actions**）：

- 变量 `T4_RELAY_URL`：编译进客户端的默认中继地址，例如 `https://relay.example.com`。不设置也可以在应用里手动填写。
- 密钥 `ANDROID_GOOGLE_SERVICES_JSON`：Firebase 的 `google-services.json` 内容，设置后 Android 支持 FCM 推送。
- 密钥 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`：固定 Android 发布签名密钥（base64 编码的 `.keystore`/`.jks`），配置后各版本 APK 签名一致，可在手机上直接覆盖升级。

## 本地编译环境要求

推荐先安装 [Vite+](https://viteplus.dev/guide/)，`vp` 会自动下载并使用 `package.json` 中固定的 Node 和 pnpm 版本：

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

### 通用（所有目标都需要）

| 依赖         | 版本                                  | 说明                                                                      |
| ------------ | ------------------------------------- | ------------------------------------------------------------------------- |
| Vite+ (`vp`) | 1.9.0                                 | 见 `pnpm-workspace.yaml`                                                  |
| Node.js      | 26.14.0                               | `package.json` 的 `engines.node`，由 vp 管理                              |
| pnpm         | 12.26.0                               | `package.json` 的 `packageManager`，由 vp 管理                            |
| Git          | 任意较新版本                          | Windows 上请启用 `core.longpaths=true`                                    |
| Rust         | stable（需支持 edition 2024，≥ 1.85） | 编译 `native/resource-monitor`；旧版本可用 `RUSTUP_TOOLCHAIN=stable` 覆盖 |

### 桌面端（Electron 44.10.1）

- **Linux AppImage / deb**：在 Linux 上编译，需要 C/C++ 工具链、`libsecret` 开发头文件、`pkg-config`、ImageMagick，以及 Electron 运行库（`gtk3`、`nss`、`alsa`、`gbm`）。

  ```sh
  # Ubuntu 24.04 / Debian 13（22.04 / Debian 12 请改用 libgtk-3-0 和 libasound2）
  sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1
  ```

  默认的 glibc 上限是 2.39（Ubuntu 24.04）。如果只在本机使用、而本机 glibc 更新，可以设置 `T3CODE_LINUX_GLIBC_CEILING=<本机 glibc 版本>` 放宽检查（这样生成的包不适合分发给旧系统）。

- **macOS DMG**：Xcode Command Line Tools（`xcode-select --install`）和 Rust。交叉 / 通用架构需要：

  ```sh
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
  ```

- **Windows 安装包**：Rust、Python 3、Visual Studio Build Tools（勾选“使用 C++ 的桌面开发”、Windows SDK、MSVC、Spectre 缓解库），并添加目标：

  ```powershell
  rustup target add x86_64-pc-windows-msvc   # 或 aarch64-pc-windows-msvc
  ```

### 手机端（Expo SDK 58 / React Native 0.88.1）

| 依赖                           | 版本                                         |
| ------------------------------ | -------------------------------------------- |
| JDK                            | 17（Android Gradle Plugin 9.x 要求 ≥ 17）    |
| Android SDK Platform           | 37（compileSdk 37，targetSdk 36，minSdk 24） |
| Android Build Tools            | 37.0.0                                       |
| Android NDK                    | 27.1.12297006                                |
| Gradle                         | 9.4.1（由 wrapper 自动下载）                 |
| Android Gradle Plugin / Kotlin | 9.2.1 / 2.2.0                                |
| iOS                            | macOS + Xcode（含 iOS SDK）和 CocoaPods      |

Release 版 Android 编译内存占用较大（约 8 GB），内存不足的机器建议只编译 `arm64-v8a` 并减少 Gradle worker 数。

### 中继服务（`apps/relay`）

Docker + Docker Compose，或 Node.js ≥ 22.16。

## 本地编译

```sh
git clone https://github.com/yu-fu01/t4code.git
cd t4code
vp i
```

### 开发模式

```sh
vp run dev            # 服务端 + Web
vp run dev:desktop    # Electron 桌面端
```

打开开发服务输出的配对 URL 即可使用。

### 桌面安装包

产物输出到 `release/` 目录（未签名）：

```sh
vp run dist:desktop:linux        # Linux AppImage (x64)
vp run dist:desktop:dmg:arm64    # macOS Apple Silicon
vp run dist:desktop:dmg:x64      # macOS Intel
vp run dist:desktop:win:x64      # Windows NSIS 安装包
# 更多选项：vp run dist:desktop:artifact --help
```

没有 Mac 也可以用上面的 [GitHub Actions](#用-github-actions-编译安装包) 编译 macOS 和 iOS 安装包。

### Android APK

```sh
cd apps/mobile
export APP_VARIANT=production EXPO_NO_GIT_STATUS=1
npx expo prebuild --clean --platform android
cd android
for abi in arm64-v8a x86_64; do
  export T4_ANDROID_ABI="$abi"
  ./gradlew assembleRelease "-PreactNativeArchitectures=$abi" || exit 1
  cp app/build/outputs/apk/release/app-release.apk "../T4-Code-$abi.apk" || exit 1
done
```

`APP_VARIANT` 可选 `development`、`preview`、`production`，三者包名不同，可以同时安装。更多说明见 [apps/mobile/README.md](./apps/mobile/README.md)。

### 自托管中继

```sh
cd apps/relay
export T4_RELAY_ADMIN_USER=admin
export T4_RELAY_ADMIN_PASSWORD='change-me-strong-password'
docker compose up -d --build
```

配置域名和自动 HTTPS、命令行账号管理等内容见 [apps/relay/README.md](./apps/relay/README.md)。部署完成后，在桌面端 / Web / 手机端的账号设置中填入中继地址并登录，同一账号下的设备会自动互相发现。

## 使用前提

T4 Code 需要至少一个已安装并登录的 Agent。例如安装 [Claude Code](https://claude.com/product/claude-code) 后执行 `claude auth login`，或安装 [Codex CLI](https://developers.openai.com/codex/cli) 后执行 `codex login`。各 Agent 的配置方法见 [Provider 设置](./docs/user/install.md#providers)。

## 文档

`docs/` 下的文档大部分沿用上游，涉及官方下载、T3 Connect 托管服务、自动更新的部分不适用于本分支。

- [远程访问](./docs/user/remote-access.md)
- [权限模式](./docs/user/permission-modes.md)
- [源码管理](./docs/user/source-control.md)
- [通过 MCP 连接外部 Agent](./docs/user/outside-agents.md)
- [开发手册](./docs/operations/00_development.md) · [架构概览](./docs/internals/01_architecture.md)
- [全部文档](./docs/README.md)

## 同步上游

改名是由脚本机械完成的。同步上游时，在上游最新代码上重新执行脚本，而不是手动合并改名冲突：

```sh
git fetch upstream
node scripts/rebrand/rebrand.mjs           # 预览将要替换的内容
node scripts/rebrand/rebrand.mjs --apply   # 应用 T3 → T4 改名
bash scripts/rebrand/icons.sh              # 重新生成 T4 图标（需要 ImageMagick 7）
```

## 反馈

问题和建议请提交到本仓库的 [Issues](https://github.com/yu-fu01/t4code/issues)。上游 T3 Code 的问题请勿反馈到这里，也请不要因为本分支的问题去打扰上游维护者。

## 许可与商标

源代码遵循 [MIT License](./LICENSE)。

MIT 许可**仅适用于源代码**，不授予任何 T3 Tools, Inc. 的商标、品牌或商业外观权利。本分支已替换为独立的 T4 名称和图标，并明确声明为非官方项目。完整的商标与分支政策见 [TRADEMARK.md](./TRADEMARK.md)。
