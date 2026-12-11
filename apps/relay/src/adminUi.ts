// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off globalConsole:off extendsNativeError:off globalFetch:off

export function renderAdminUiHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>T4 Relay Console</title>
  <style>
    :root {
      --bg: #f6f7f9;
      --surface: #ffffff;
      --surface-muted: #f1f3f6;
      --border: #e2e6ec;
      --border-strong: #cbd2dc;
      --text: #111827;
      --text-muted: #5b6474;
      --primary: #2563eb;
      --primary-hover: #1d4ed8;
      --primary-fg: #ffffff;
      --danger: #dc2626;
      --danger-bg: #fef2f2;
      --danger-border: #fecaca;
      --success: #15803d;
      --success-bg: #f0fdf4;
      --success-border: #bbf7d0;
      --warn: #b45309;
      --warn-bg: #fffbeb;
      --warn-border: #fde68a;
      --radius: 10px;
      --shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 8px 24px rgba(15, 23, 42, 0.06);
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", "PingFang SC", "Microsoft YaHei", sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    :root[data-theme="dark"] {
      --bg: #0c0f14;
      --surface: #141922;
      --surface-muted: #1b2230;
      --border: #263042;
      --border-strong: #37455e;
      --text: #eef2f8;
      --text-muted: #93a1b7;
      --primary: #3b82f6;
      --primary-hover: #2563eb;
      --primary-fg: #ffffff;
      --danger: #f87171;
      --danger-bg: rgba(220, 38, 38, 0.14);
      --danger-border: rgba(248, 113, 113, 0.35);
      --success: #4ade80;
      --success-bg: rgba(22, 163, 74, 0.14);
      --success-border: rgba(74, 222, 128, 0.32);
      --warn: #fbbf24;
      --warn-bg: rgba(217, 119, 6, 0.14);
      --warn-border: rgba(251, 191, 36, 0.32);
      --shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 12px 32px rgba(0, 0, 0, 0.45);
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    button, input, select {
      font: inherit;
      color: inherit;
    }
    .hidden { display: none !important; }
    .mono { font-family: var(--font-mono); font-size: 12px; }
    .muted { color: var(--text-muted); }

    /* Auth layout */
    .auth-shell {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .auth-card {
      width: 100%;
      max-width: 420px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: var(--shadow);
      padding: 28px;
    }
    .auth-brand {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 18px;
    }
    .brand-mark {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 16px;
      letter-spacing: -0.01em;
    }
    .brand-badge {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      background: var(--primary);
      color: var(--primary-fg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 13px;
    }
    .auth-title {
      margin: 0 0 6px;
      font-size: 20px;
      font-weight: 650;
    }
    .auth-desc {
      margin: 0 0 20px;
      color: var(--text-muted);
      font-size: 13px;
    }

    /* App shell */
    .app-header {
      position: sticky;
      top: 0;
      z-index: 20;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
    }
    .header-inner {
      max-width: 1120px;
      margin: 0 auto;
      padding: 12px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .nav-bar {
      max-width: 1120px;
      margin: 0 auto;
      padding: 0 20px;
      display: flex;
      gap: 4px;
      overflow-x: auto;
    }
    .nav-tab {
      border: none;
      background: transparent;
      color: var(--text-muted);
      padding: 10px 14px;
      font-weight: 500;
      cursor: pointer;
      border-bottom: 2px solid transparent;
      white-space: nowrap;
      transition: color 0.15s, border-color 0.15s;
    }
    .nav-tab:hover { color: var(--text); }
    .nav-tab.active {
      color: var(--primary);
      border-bottom-color: var(--primary);
    }
    .app-main {
      max-width: 1120px;
      margin: 0 auto;
      padding: 24px 20px 48px;
    }

    /* Components */
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px 20px;
      margin-bottom: 16px;
    }
    .card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .card-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
    }
    .card-subtitle {
      margin: 2px 0 0;
      font-size: 12.5px;
      color: var(--text-muted);
    }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .stat-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px;
    }
    .stat-label {
      font-size: 12px;
      color: var(--text-muted);
      margin-bottom: 6px;
    }
    .stat-value {
      font-size: 26px;
      font-weight: 700;
      letter-spacing: -0.02em;
      line-height: 1.2;
    }
    .stat-sub {
      margin-top: 4px;
      font-size: 12px;
      color: var(--text-muted);
    }

    .field { margin-bottom: 14px; }
    .field label {
      display: block;
      font-size: 12.5px;
      font-weight: 500;
      margin-bottom: 6px;
    }
    .input, .select {
      width: 100%;
      height: 36px;
      padding: 0 11px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--text);
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    .input:focus, .select:focus {
      border-color: var(--primary);
      box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.16);
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: 34px;
      padding: 0 13px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--text);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s, border-color 0.15s, opacity 0.15s;
    }
    .btn:hover:not(:disabled) { background: var(--surface-muted); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-sm { height: 28px; padding: 0 10px; font-size: 12px; border-radius: 6px; }
    .btn-primary {
      background: var(--primary);
      border-color: var(--primary);
      color: var(--primary-fg);
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--primary-hover);
      border-color: var(--primary-hover);
    }
    .btn-danger {
      color: var(--danger);
      border-color: var(--danger-border);
      background: var(--danger-bg);
    }
    .btn-danger:hover:not(:disabled) { opacity: 0.88; }
    .btn-ghost {
      border-color: transparent;
      background: transparent;
    }
    .btn-ghost:hover:not(:disabled) { background: var(--surface-muted); }
    .btn-block { width: 100%; height: 38px; }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--surface-muted);
      color: var(--text-muted);
    }
    .badge-online {
      color: var(--success);
      background: var(--success-bg);
      border-color: var(--success-border);
    }
    .badge-admin {
      color: var(--primary);
      background: rgba(59, 130, 246, 0.12);
      border-color: rgba(59, 130, 246, 0.3);
    }
    .badge-danger {
      color: var(--danger);
      background: var(--danger-bg);
      border-color: var(--danger-border);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
      display: inline-block;
    }

    .alert {
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 13px;
      margin-bottom: 14px;
      border: 1px solid var(--border);
      background: var(--surface-muted);
    }
    .alert-danger {
      color: var(--danger);
      background: var(--danger-bg);
      border-color: var(--danger-border);
    }
    .alert-warn {
      color: var(--warn);
      background: var(--warn-bg);
      border-color: var(--warn-border);
    }
    .alert-success {
      color: var(--success);
      background: var(--success-bg);
      border-color: var(--success-border);
    }

    .kv-list {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 12px;
    }
    .kv-item {
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface-muted);
    }
    .kv-label {
      font-size: 11.5px;
      color: var(--text-muted);
      margin-bottom: 4px;
    }
    .kv-value {
      font-weight: 500;
      word-break: break-all;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .form-inline {
      display: grid;
      grid-template-columns: minmax(140px, 1fr) minmax(160px, 1fr) 120px auto;
      gap: 10px;
      align-items: end;
    }
    @media (max-width: 720px) {
      .form-inline { grid-template-columns: 1fr; }
    }

    .table-wrap {
      width: 100%;
      overflow-x: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    th, td {
      text-align: left;
      padding: 10px 10px;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    th {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.03em;
      white-space: nowrap;
    }
    tr:last-child td { border-bottom: none; }
    .row-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      justify-content: flex-end;
      flex-wrap: wrap;
    }
    .empty-state {
      text-align: center;
      padding: 28px 16px;
      color: var(--text-muted);
      font-size: 13px;
    }

    .toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .search-input { width: 220px; height: 32px; }

    .setting-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }

    /* Modal */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.55);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 50;
    }
    .modal-box {
      width: 100%;
      max-width: 420px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: var(--shadow);
      padding: 20px 22px;
    }
    .modal-title {
      margin: 0 0 8px;
      font-size: 16px;
      font-weight: 650;
    }
    .modal-desc {
      margin: 0 0 16px;
      font-size: 13px;
      color: var(--text-muted);
    }
    .modal-footer {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 18px;
    }

    /* Toast */
    .toast-stack {
      position: fixed;
      top: 16px;
      right: 16px;
      z-index: 60;
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-width: 340px;
    }
    .toast {
      background: var(--surface);
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      padding: 10px 14px;
      box-shadow: var(--shadow);
      font-size: 13px;
    }
    .toast.error {
      border-color: var(--danger-border);
      color: var(--danger);
    }
    .toast.success {
      border-color: var(--success-border);
      color: var(--success);
    }
  </style>
</head>
<body>
  <div id="toast-stack" class="toast-stack" aria-live="polite"></div>

  <div id="auth-view" class="auth-shell">
    <div class="auth-card">
      <div class="auth-brand">
        <span class="brand-mark">
          <span class="brand-badge">T4</span>
          <span>T4 Relay</span>
        </span>
        <div class="header-actions">
          <button type="button" id="auth-lang-btn" class="btn btn-sm btn-ghost"></button>
          <button type="button" id="auth-theme-btn" class="btn btn-sm btn-ghost"></button>
        </div>
      </div>

      <h1 id="auth-title" class="auth-title"></h1>
      <p id="auth-desc" class="auth-desc"></p>

      <div id="auth-bootstrap-hint" class="alert alert-warn hidden"></div>
      <div id="auth-error" class="alert alert-danger hidden"></div>

      <form id="auth-form">
        <div class="field">
          <label for="auth-username" id="label-auth-username"></label>
          <input id="auth-username" class="input" type="text" autocomplete="username" required />
        </div>
        <div class="field">
          <label for="auth-password" id="label-auth-password"></label>
          <input id="auth-password" class="input" type="password" autocomplete="current-password" required />
        </div>
        <button id="auth-submit" type="submit" class="btn btn-primary btn-block"></button>
      </form>

      <div id="auth-mode-wrap" style="margin-top: 14px; text-align: center;">
        <button id="auth-mode-btn" type="button" class="btn btn-sm btn-ghost"></button>
      </div>
    </div>
  </div>

  <div id="app-view" class="hidden">
    <header class="app-header">
      <div class="header-inner">
        <span class="brand-mark">
          <span class="brand-badge">T4</span>
          <span id="header-title"></span>
          <span id="header-version" class="badge mono"></span>
        </span>
        <div class="header-actions">
          <span id="header-user" class="badge"></span>
          <button type="button" id="refresh-btn" class="btn btn-sm"></button>
          <button type="button" id="lang-btn" class="btn btn-sm btn-ghost"></button>
          <button type="button" id="theme-btn" class="btn btn-sm btn-ghost"></button>
          <button type="button" id="signout-btn" class="btn btn-sm"></button>
        </div>
      </div>
      <nav id="nav-bar" class="nav-bar" aria-label="Console navigation"></nav>
    </header>

    <main class="app-main">
      <section id="panel-overview" class="hidden"></section>
      <section id="panel-devices" class="hidden"></section>
      <section id="panel-users" class="hidden"></section>
      <section id="panel-sessions" class="hidden"></section>
      <section id="panel-security" class="hidden"></section>
    </main>
  </div>

  <div id="modal-root" class="modal-backdrop hidden" role="dialog" aria-modal="true">
    <div class="modal-box">
      <h2 id="modal-title" class="modal-title"></h2>
      <p id="modal-desc" class="modal-desc"></p>
      <div id="modal-body"></div>
      <div id="modal-footer" class="modal-footer"></div>
    </div>
  </div>

  <script>
    (function () {
      const STORAGE_SESSION_KEY = "t4_relay_admin_session_v1";
      const STORAGE_THEME_KEY = "t4_relay_admin_theme_v1";
      const STORAGE_LANG_KEY = "t4_relay_admin_lang_v1";

      const I18N = {
        zh: {
          consoleTitle: "T4 Relay 管理后台",
          signInTitle: "登录自建中继后台",
          registerTitle: "注册中继账户",
          signInDesc: "使用管理员或普通用户账号登录，查看在线隧道、绑定设备并管理多账户。",
          registerDesc: "此中继服务器当前开放自助注册，创建后可在多台设备上登录发现彼此。",
          bootstrapHint: "当前服务器尚未创建任何账户。请在服务器终端运行：t4-relay user create admin <密码> --admin",
          username: "用户名",
          password: "密码",
          signIn: "登录",
          register: "创建账户",
          signingIn: "正在提交...",
          switchToRegister: "没有账户？注册新账户",
          switchToSignIn: "已有账户？返回登录",
          refresh: "刷新",
          signOut: "退出登录",
          themeLight: "浅色",
          themeDark: "深色",
          langToggle: "EN",
          tabOverview: "总览",
          tabDevices: "设备与隧道",
          tabUsers: "用户管理",
          tabSessions: "登录会话",
          tabSecurity: "账户安全",
          statOnlineTunnels: "在线隧道",
          statLinkedDevices: "已绑定设备",
          statUsers: "注册用户",
          statSessions: "活跃会话",
          statDisabledSuffix: "个已禁用",
          serverInfoTitle: "服务器信息",
          serverInfoDesc: "在 T4 Code（Web / Desktop / Mobile）登录弹窗中填写以下服务器地址。",
          publicUrl: "接入地址",
          copy: "复制",
          copied: "已复制到剪贴板",
          version: "服务版本",
          uptime: "运行时长",
          runtime: "运行环境",
          regPolicyTitle: "注册策略",
          regPolicyDesc: "控制是否允许外部用户通过客户端或网页自行注册新账户。",
          regClosed: "仅管理员创建（推荐）",
          regOpen: "开放自助注册",
          switchToOpen: "切换为开放注册",
          switchToClosed: "切换为仅管理员创建",
          regUpdated: "注册策略已更新",
          devicesTitle: "已绑定设备与反向隧道",
          devicesDescAdmin: "展示全部账户下已绑定的 T4 Code 主机及实时隧道连接状态。",
          devicesDescUser: "展示当前账户下已绑定的 T4 Code 主机及实时隧道连接状态。",
          searchDevices: "搜索设备名称、ID 或用户...",
          colDevice: "设备",
          colOwner: "所属账户",
          colStatus: "隧道状态",
          colEndpoint: "代理地址",
          colActivity: "连接 / 活跃时间",
          colActions: "操作",
          online: "在线",
          offline: "离线",
          disconnect: "断开隧道",
          deregister: "解绑设备",
          noDevices: "暂无已绑定设备。在任意电脑的 T4 Code 中登录此中继并发布环境后会自动出现在这里。",
          confirmDisconnectTitle: "断开在线隧道？",
          confirmDisconnectDesc: "将主动断开该设备的反向隧道连接（主机通常会按退避间隔自动重连）。",
          confirmDeregisterTitle: "解绑此设备？",
          confirmDeregisterDesc: "将从该账户移除设备绑定并立即断开隧道，不影响主机本地项目与数据。",
          tunnelDisconnected: "已断开设备隧道",
          deviceDeregistered: "已解绑设备",
          usersTitle: "用户管理",
          usersDesc: "创建、禁用、重置密码或管理此中继服务器上的多账户。",
          createUser: "创建用户",
          passwordPlaceholder: "密码（至少 6 位）",
          roleUser: "普通用户",
          roleAdmin: "管理员",
          statusActive: "正常",
          statusDisabled: "已禁用",
          searchUsers: "搜索用户名...",
          colUser: "用户名",
          colRole: "角色",
          colUserStatus: "状态",
          colCreated: "创建时间",
          resetPwd: "改密",
          disable: "禁用",
          enable: "启用",
          promote: "设为管理员",
          demote: "取消管理员",
          delete: "删除",
          youBadge: "当前",
          userCreated: "用户已创建",
          userUpdated: "用户状态已更新",
          userDeleted: "用户已删除",
          resetPwdTitle: "重置用户密码",
          resetPwdDesc: "重置后，该用户所有已登录的会话将立即失效。",
          newPassword: "新密码（至少 6 位）",
          confirmDeleteUserTitle: "确认删除账户？",
          confirmDeleteUserDesc: "删除后该账户下的所有设备绑定与登录会话也会一并清除，且不可恢复。",
          sessionsTitle: "活跃登录会话",
          sessionsDescAdmin: "查看全站尚未过期的客户端登录会话，可随时踢出异常会话。",
          sessionsDescUser: "查看当前账户在各客户端的活跃会话，可随时吊销。",
          colSessionDevice: "客户端标识",
          colSessionCreated: "登录时间",
          colSessionExpires: "过期时间",
          revoke: "踢出",
          sessionRevoked: "会话已吊销",
          noSessions: "暂无活跃登录会话。",
          securityTitle: "修改当前账户密码",
          securityDesc: "修改密码后，本账户其他设备上的旧刷新令牌会失效。",
          currentPassword: "当前密码",
          confirmNewPassword: "确认新密码",
          passwordMismatch: "两次输入的新密码不一致。",
          updatePassword: "更新密码",
          passwordUpdated: "密码已更新",
          cancel: "取消",
          confirm: "确认",
          save: "保存",
          connectedAt: "连接于",
          lastSeen: "最后活跃",
          linkedAt: "绑定于",
          never: "从未",
          unknownDevice: "未命名客户端",
          loadError: "加载数据失败",
          signedOut: "已退出登录",
          userAccountSummary: "当前账户概览",
          userAccountDesc: "你正在以普通用户身份登录，可查看并管理自己名下的设备与会话。"
        },
        en: {
          consoleTitle: "T4 Relay Console",
          signInTitle: "Sign in to T4 Relay",
          registerTitle: "Create Relay Account",
          signInDesc: "Sign in to inspect online tunnels, linked devices, sessions, and server accounts.",
          registerDesc: "Public registration is enabled on this relay. Create an account to connect your devices.",
          bootstrapHint: "No accounts exist yet. Create the first admin from the server terminal: t4-relay user create admin <password> --admin",
          username: "Username",
          password: "Password",
          signIn: "Sign in",
          register: "Create account",
          signingIn: "Submitting...",
          switchToRegister: "Need an account? Register",
          switchToSignIn: "Already have an account? Sign in",
          refresh: "Refresh",
          signOut: "Sign out",
          themeLight: "Light",
          themeDark: "Dark",
          langToggle: "中文",
          tabOverview: "Overview",
          tabDevices: "Devices & Tunnels",
          tabUsers: "Users",
          tabSessions: "Sessions",
          tabSecurity: "Security",
          statOnlineTunnels: "Online Tunnels",
          statLinkedDevices: "Linked Devices",
          statUsers: "Users",
          statSessions: "Active Sessions",
          statDisabledSuffix: "disabled",
          serverInfoTitle: "Server Information",
          serverInfoDesc: "Use this server address when signing in from T4 Code (Web, Desktop, or Mobile).",
          publicUrl: "Relay Address",
          copy: "Copy",
          copied: "Copied to clipboard",
          version: "Version",
          uptime: "Uptime",
          runtime: "Runtime",
          regPolicyTitle: "Registration Policy",
          regPolicyDesc: "Control whether new users can self-register from clients or this console.",
          regClosed: "Admin-only (recommended)",
          regOpen: "Open public sign-up",
          switchToOpen: "Enable public sign-up",
          switchToClosed: "Switch to admin-only",
          regUpdated: "Registration policy updated",
          devicesTitle: "Linked Devices & Tunnels",
          devicesDescAdmin: "All T4 Code environments registered across accounts and their live tunnel status.",
          devicesDescUser: "T4 Code environments linked to your account and their live tunnel status.",
          searchDevices: "Filter by device name, ID, or owner...",
          colDevice: "Device",
          colOwner: "Account",
          colStatus: "Tunnel",
          colEndpoint: "Proxy URL",
          colActivity: "Connected / Activity",
          colActions: "Actions",
          online: "Online",
          offline: "Offline",
          disconnect: "Disconnect",
          deregister: "Deregister",
          noDevices: "No devices linked yet. Sign in to this relay inside T4 Code and publish an environment.",
          confirmDisconnectTitle: "Disconnect live tunnel?",
          confirmDisconnectDesc: "This closes the host's active reverse tunnel connection (it may reconnect automatically).",
          confirmDeregisterTitle: "Deregister this device?",
          confirmDeregisterDesc: "Removes the device link from this relay and disconnects its tunnel. Local data on the host is untouched.",
          tunnelDisconnected: "Tunnel disconnected",
          deviceDeregistered: "Device deregistered",
          usersTitle: "User Accounts",
          usersDesc: "Create, disable, reset passwords, or manage roles on this relay server.",
          createUser: "Create user",
          passwordPlaceholder: "Password (min 6 chars)",
          roleUser: "User",
          roleAdmin: "Admin",
          statusActive: "Active",
          statusDisabled: "Disabled",
          searchUsers: "Search username...",
          colUser: "Username",
          colRole: "Role",
          colUserStatus: "Status",
          colCreated: "Created",
          resetPwd: "Password",
          disable: "Disable",
          enable: "Enable",
          promote: "Make admin",
          demote: "Remove admin",
          delete: "Delete",
          youBadge: "You",
          userCreated: "Account created",
          userUpdated: "Account updated",
          userDeleted: "Account deleted",
          resetPwdTitle: "Reset user password",
          resetPwdDesc: "All active sessions for this user will be revoked immediately.",
          newPassword: "New password (min 6 chars)",
          confirmDeleteUserTitle: "Delete this user?",
          confirmDeleteUserDesc: "Deletes the account along with all of its linked devices and sessions. This cannot be undone.",
          sessionsTitle: "Active Sessions",
          sessionsDescAdmin: "Non-expired client sessions across all accounts. Revoke any session at any time.",
          sessionsDescUser: "Active client sessions on your account. Revoke any session at any time.",
          colSessionDevice: "Client",
          colSessionCreated: "Signed in",
          colSessionExpires: "Expires",
          revoke: "Revoke",
          sessionRevoked: "Session revoked",
          noSessions: "No active sessions.",
          securityTitle: "Change Password",
          securityDesc: "Updating your password revokes other refresh sessions on this account.",
          currentPassword: "Current password",
          confirmNewPassword: "Confirm new password",
          passwordMismatch: "New passwords do not match.",
          updatePassword: "Update password",
          passwordUpdated: "Password updated",
          cancel: "Cancel",
          confirm: "Confirm",
          save: "Save",
          connectedAt: "Connected",
          lastSeen: "Last seen",
          linkedAt: "Linked",
          never: "Never",
          unknownDevice: "Unnamed client",
          loadError: "Failed to load data",
          signedOut: "Signed out",
          userAccountSummary: "Account Summary",
          userAccountDesc: "Signed in as a standard user. You can view and manage your own devices and sessions."
        }
      };

      const state = {
        lang: loadLang(),
        theme: loadTheme(),
        authMode: "signin",
        serverInfo: null,
        session: loadSession(),
        user: null,
        tab: "overview",
        overview: null,
        devices: [],
        users: [],
        sessions: [],
        deviceQuery: "",
        userQuery: "",
        sse: null,
        refreshTimer: null
      };

      function loadLang() {
        try {
          const saved = localStorage.getItem(STORAGE_LANG_KEY);
          if (saved === "zh" || saved === "en") return saved;
        } catch {}
        return (navigator.language || "").toLowerCase().startsWith("zh") ? "zh" : "en";
      }

      function loadTheme() {
        try {
          const saved = localStorage.getItem(STORAGE_THEME_KEY);
          if (saved === "dark" || saved === "light") return saved;
        } catch {}
        return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
      }

      function loadSession() {
        try {
          const raw = localStorage.getItem(STORAGE_SESSION_KEY);
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          if (parsed && parsed.accessToken && parsed.refreshToken) return parsed;
        } catch {}
        return null;
      }

      function saveSession(session) {
        state.session = session;
        try {
          if (session) {
            localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(session));
          } else {
            localStorage.removeItem(STORAGE_SESSION_KEY);
          }
        } catch {}
      }

      function t(key) {
        return (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;
      }

      function applyTheme() {
        document.documentElement.setAttribute("data-theme", state.theme);
      }

      function el(tag, attrs, children) {
        const node = document.createElement(tag);
        if (attrs) {
          for (const [k, v] of Object.entries(attrs)) {
            if (v === undefined || v === null || v === false) continue;
            if (k === "className") node.className = v;
            else if (k === "text") node.textContent = String(v);
            else if (k.startsWith("on") && typeof v === "function") {
              node.addEventListener(k.slice(2).toLowerCase(), v);
            } else if (k === "disabled" && v === true) {
              node.disabled = true;
            } else {
              node.setAttribute(k, String(v));
            }
          }
        }
        if (children !== undefined && children !== null) {
          const list = Array.isArray(children) ? children : [children];
          for (const child of list) {
            if (child === undefined || child === null || child === false) continue;
            if (typeof child === "string" || typeof child === "number") {
              node.appendChild(document.createTextNode(String(child)));
            } else {
              node.appendChild(child);
            }
          }
        }
        return node;
      }

      function toast(message, variant) {
        const stack = document.getElementById("toast-stack");
        const item = el("div", {
          className: "toast" + (variant ? " " + variant : ""),
          text: message
        });
        stack.appendChild(item);
        setTimeout(() => {
          item.remove();
        }, 3200);
      }

      function formatDate(iso) {
        if (!iso) return t("never");
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        return d.toLocaleString(state.lang === "zh" ? "zh-CN" : "en-US", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit"
        });
      }

      function formatUptime(seconds) {
        const s = Math.max(0, Math.floor(seconds || 0));
        const d = Math.floor(s / 86400);
        const h = Math.floor((s % 86400) / 3600);
        const m = Math.floor((s % 3600) / 60);
        const rem = s % 60;
        if (d > 0) return d + "d " + h + "h " + m + "m";
        if (h > 0) return h + "h " + m + "m";
        if (m > 0) return m + "m " + rem + "s";
        return rem + "s";
      }

      async function copyText(text) {
        try {
          await navigator.clipboard.writeText(text);
          toast(t("copied"), "success");
        } catch {
          const input = el("textarea", { style: "position:fixed;opacity:0" }, text);
          document.body.appendChild(input);
          input.select();
          document.execCommand("copy");
          input.remove();
          toast(t("copied"), "success");
        }
      }

      let refreshPromise = null;
      async function refreshAccessToken() {
        if (!state.session || !state.session.refreshToken) return null;
        if (refreshPromise) return refreshPromise;
        refreshPromise = (async () => {
          try {
            const res = await fetch("/v1/auth/refresh", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ refreshToken: state.session.refreshToken })
            });
            if (!res.ok) {
              saveSession(null);
              return null;
            }
            const data = await res.json();
            const updated = {
              accessToken: data.accessToken,
              refreshToken: data.refreshToken,
              expiresAt: Date.now() + (data.expiresIn || 900) * 1000
            };
            saveSession(updated);
            state.user = data.user;
            return updated.accessToken;
          } catch {
            return null;
          } finally {
            refreshPromise = null;
          }
        })();
        return refreshPromise;
      }

      async function getValidToken() {
        if (!state.session) return null;
        if (state.session.expiresAt && state.session.expiresAt - Date.now() < 30000) {
          return refreshAccessToken();
        }
        return state.session.accessToken;
      }

      async function api(path, options) {
        const opts = options || {};
        const headers = Object.assign({}, opts.headers || {});
        if (opts.body !== undefined) {
          headers["content-type"] = "application/json";
        }
        if (opts.auth !== false) {
          const token = await getValidToken();
          if (!token) throw new Error("Not authenticated");
          headers["authorization"] = "Bearer " + token;
        }
        let res = await fetch(path, {
          method: opts.method || "GET",
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
        });
        if (res.status === 401 && opts.auth !== false && state.session && state.session.refreshToken) {
          const newToken = await refreshAccessToken();
          if (newToken) {
            headers["authorization"] = "Bearer " + newToken;
            res = await fetch(path, {
              method: opts.method || "GET",
              headers,
              body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
            });
          } else {
            handleSessionExpired();
            throw new Error("Session expired");
          }
        }
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch {}
        if (!res.ok) {
          const msg = (data && (data.message || data.reason || data.code)) || ("HTTP " + res.status);
          throw new Error(msg);
        }
        return data;
      }

      function closeModal() {
        document.getElementById("modal-root").classList.add("hidden");
      }

      function openModal(opts) {
        document.getElementById("modal-title").textContent = opts.title || "";
        const descEl = document.getElementById("modal-desc");
        descEl.textContent = opts.desc || "";
        descEl.classList.toggle("hidden", !opts.desc);
        const bodyEl = document.getElementById("modal-body");
        bodyEl.replaceChildren();
        if (opts.body) bodyEl.appendChild(opts.body);
        const footerEl = document.getElementById("modal-footer");
        footerEl.replaceChildren();
        footerEl.appendChild(
          el("button", { type: "button", className: "btn", text: t("cancel"), onClick: closeModal })
        );
        if (opts.onConfirm) {
          const confirmBtn = el("button", {
            type: "button",
            className: "btn " + (opts.danger ? "btn-danger" : "btn-primary"),
            text: opts.confirmLabel || t("confirm"),
            onClick: async () => {
              confirmBtn.disabled = true;
              try {
                const ok = await opts.onConfirm();
                if (ok !== false) closeModal();
              } catch (err) {
                toast(err.message || String(err), "error");
              } finally {
                confirmBtn.disabled = false;
              }
            }
          });
          footerEl.appendChild(confirmBtn);
        }
        document.getElementById("modal-root").classList.remove("hidden");
      }

      function disconnectSse() {
        if (state.sse) {
          state.sse.close();
          state.sse = null;
        }
      }

      async function connectSse() {
        disconnectSse();
        if (!state.session || typeof EventSource === "undefined") return;
        const token = await getValidToken();
        if (!token) return;
        const es = new EventSource("/v1/events?token=" + encodeURIComponent(token));
        const scheduleRefresh = () => {
          if (state.refreshTimer) clearTimeout(state.refreshTimer);
          state.refreshTimer = setTimeout(() => {
            void loadDashboardData();
          }, 250);
        };
        es.addEventListener("environment_online", scheduleRefresh);
        es.addEventListener("environment_offline", scheduleRefresh);
        es.addEventListener("environment_linked", scheduleRefresh);
        es.addEventListener("environment_unlinked", scheduleRefresh);
        state.sse = es;
      }

      function handleSessionExpired() {
        disconnectSse();
        saveSession(null);
        state.user = null;
        renderAuthView();
      }

      function renderAuthView() {
        document.getElementById("app-view").classList.add("hidden");
        document.getElementById("auth-view").classList.remove("hidden");
        const isReg = state.authMode === "register";
        document.getElementById("auth-lang-btn").textContent = t("langToggle");
        document.getElementById("auth-theme-btn").textContent =
          state.theme === "dark" ? t("themeLight") : t("themeDark");
        document.getElementById("auth-title").textContent = isReg ? t("registerTitle") : t("signInTitle");
        document.getElementById("auth-desc").textContent = isReg ? t("registerDesc") : t("signInDesc");
        document.getElementById("label-auth-username").textContent = t("username");
        document.getElementById("label-auth-password").textContent = t("password");
        document.getElementById("auth-password").setAttribute(
          "autocomplete",
          isReg ? "new-password" : "current-password"
        );
        document.getElementById("auth-submit").textContent = isReg ? t("register") : t("signIn");

        const hintEl = document.getElementById("auth-bootstrap-hint");
        const hasUsers = state.serverInfo ? state.serverInfo.hasUsers !== false : true;
        hintEl.textContent = t("bootstrapHint");
        hintEl.classList.toggle("hidden", hasUsers);

        const canRegister = state.serverInfo && state.serverInfo.registrationMode === "open";
        const modeWrap = document.getElementById("auth-mode-wrap");
        const modeBtn = document.getElementById("auth-mode-btn");
        modeWrap.classList.toggle("hidden", !canRegister && !isReg);
        modeBtn.textContent = isReg ? t("switchToSignIn") : t("switchToRegister");
      }

      function isAdmin() {
        return Boolean(state.user && state.user.role === "admin");
      }

      function renderHeaderAndNav() {
        document.getElementById("header-title").textContent = t("consoleTitle");
        const ver = (state.overview && state.overview.version) || (state.serverInfo && state.serverInfo.version) || "";
        document.getElementById("header-version").textContent = ver ? "v" + ver : "";

        const userBadge = document.getElementById("header-user");
        userBadge.replaceChildren();
        userBadge.className = "badge" + (isAdmin() ? " badge-admin" : "");
        userBadge.textContent = state.user
          ? state.user.username + " · " + (isAdmin() ? t("roleAdmin") : t("roleUser"))
          : "";

        document.getElementById("refresh-btn").textContent = t("refresh");
        document.getElementById("lang-btn").textContent = t("langToggle");
        document.getElementById("theme-btn").textContent =
          state.theme === "dark" ? t("themeLight") : t("themeDark");
        document.getElementById("signout-btn").textContent = t("signOut");

        const tabs = [
          { id: "overview", label: t("tabOverview") },
          { id: "devices", label: t("tabDevices") },
          ...(isAdmin() ? [{ id: "users", label: t("tabUsers") }] : []),
          { id: "sessions", label: t("tabSessions") },
          { id: "security", label: t("tabSecurity") }
        ];
        if (!tabs.some((item) => item.id === state.tab)) {
          state.tab = "overview";
        }
        const nav = document.getElementById("nav-bar");
        nav.replaceChildren(
          ...tabs.map((item) =>
            el("button", {
              type: "button",
              className: "nav-tab" + (state.tab === item.id ? " active" : ""),
              text: item.label,
              onClick: () => {
                state.tab = item.id;
                renderAppView();
              }
            })
          )
        );
      }

      function renderOverviewPanel() {
        const panel = document.getElementById("panel-overview");
        panel.replaceChildren();

        const onlineCount = state.devices.filter((d) => d.online).length;
        const totalDevices = state.devices.length;
        const publicUrl = (state.overview && state.overview.publicUrl) || window.location.origin;

        const stats = el("div", { className: "stats-grid" }, [
          el("div", { className: "stat-card" }, [
            el("div", { className: "stat-label", text: t("statOnlineTunnels") }),
            el("div", { className: "stat-value", text: isAdmin() && state.overview ? state.overview.onlineTunnels : onlineCount })
          ]),
          el("div", { className: "stat-card" }, [
            el("div", { className: "stat-label", text: t("statLinkedDevices") }),
            el("div", { className: "stat-value", text: isAdmin() && state.overview ? state.overview.totalEnvironments : totalDevices })
          ]),
          isAdmin() && state.overview
            ? el("div", { className: "stat-card" }, [
                el("div", { className: "stat-label", text: t("statUsers") }),
                el("div", { className: "stat-value", text: state.overview.totalUsers }),
                state.overview.disabledUsers > 0
                  ? el("div", {
                      className: "stat-sub",
                      text: state.overview.disabledUsers + " " + t("statDisabledSuffix")
                    })
                  : null
              ])
            : null,
          el("div", { className: "stat-card" }, [
            el("div", { className: "stat-label", text: t("statSessions") }),
            el("div", { className: "stat-value", text: isAdmin() && state.overview ? state.overview.activeSessions : state.sessions.length })
          ])
        ]);
        panel.appendChild(stats);

        const infoCard = el("div", { className: "card" }, [
          el("div", { className: "card-header" }, [
            el("div", {}, [
              el("h2", { className: "card-title", text: t("serverInfoTitle") }),
              el("p", { className: "card-subtitle", text: t("serverInfoDesc") })
            ])
          ]),
          el("div", { className: "kv-list" }, [
            el("div", { className: "kv-item" }, [
              el("div", { className: "kv-label", text: t("publicUrl") }),
              el("div", { className: "kv-value" }, [
                el("span", { className: "mono", text: publicUrl }),
                el("button", {
                  type: "button",
                  className: "btn btn-sm",
                  text: t("copy"),
                  onClick: () => void copyText(publicUrl)
                })
              ])
            ]),
            el("div", { className: "kv-item" }, [
              el("div", { className: "kv-label", text: t("version") }),
              el("div", {
                className: "kv-value mono",
                text: "t4-relay v" + ((state.overview && state.overview.version) || (state.serverInfo && state.serverInfo.version) || "0.1.0")
              })
            ]),
            isAdmin() && state.overview
              ? el("div", { className: "kv-item" }, [
                  el("div", { className: "kv-label", text: t("uptime") }),
                  el("div", { className: "kv-value mono", text: formatUptime(state.overview.uptimeSeconds) })
                ])
              : null,
            isAdmin() && state.overview
              ? el("div", { className: "kv-item" }, [
                  el("div", { className: "kv-label", text: t("runtime") }),
                  el("div", { className: "kv-value mono", text: "Node " + state.overview.nodeVersion })
                ])
              : null
          ])
        ]);
        panel.appendChild(infoCard);

        if (isAdmin() && state.overview) {
          const isOpen = state.overview.registrationMode === "open";
          const policyCard = el("div", { className: "card" }, [
            el("div", { className: "setting-row" }, [
              el("div", {}, [
                el("h2", { className: "card-title", text: t("regPolicyTitle") }),
                el("p", { className: "card-subtitle", text: t("regPolicyDesc") })
              ]),
              el("div", { className: "toolbar" }, [
                el("span", {
                  className: "badge " + (isOpen ? "badge-online" : ""),
                  text: isOpen ? t("regOpen") : t("regClosed")
                }),
                el("button", {
                  type: "button",
                  className: "btn btn-sm",
                  text: isOpen ? t("switchToClosed") : t("switchToOpen"),
                  onClick: async () => {
                    const nextMode = isOpen ? "closed" : "open";
                    try {
                      await api("/v1/admin/settings", {
                        method: "PATCH",
                        body: { registrationMode: nextMode }
                      });
                      toast(t("regUpdated"), "success");
                      await loadDashboardData();
                    } catch (err) {
                      toast(err.message, "error");
                    }
                  }
                })
              ])
            ])
          ]);
          panel.appendChild(policyCard);
        } else {
          panel.appendChild(
            el("div", { className: "card" }, [
              el("h2", { className: "card-title", text: t("userAccountSummary") }),
              el("p", { className: "card-subtitle", text: t("userAccountDesc") })
            ])
          );
        }
      }

      function renderDevicesPanel() {
        const panel = document.getElementById("panel-devices");
        panel.replaceChildren();

        const query = state.deviceQuery.trim().toLowerCase();
        const filtered = state.devices.filter((d) => {
          if (!query) return true;
          return (
            (d.label || "").toLowerCase().includes(query) ||
            (d.environmentId || "").toLowerCase().includes(query) ||
            (d.username || "").toLowerCase().includes(query)
          );
        });

        const searchInput = el("input", {
          type: "search",
          className: "input search-input",
          placeholder: t("searchDevices"),
          value: state.deviceQuery,
          onInput: (e) => {
            state.deviceQuery = e.target.value;
            renderDevicesPanel();
            const active = panel.querySelector("input[type=search]");
            if (active) {
              active.focus();
              active.setSelectionRange(state.deviceQuery.length, state.deviceQuery.length);
            }
          }
        });

        const card = el("div", { className: "card" }, [
          el("div", { className: "card-header" }, [
            el("div", {}, [
              el("h2", { className: "card-title", text: t("devicesTitle") }),
              el("p", {
                className: "card-subtitle",
                text: isAdmin() ? t("devicesDescAdmin") : t("devicesDescUser")
              })
            ]),
            el("div", { className: "toolbar" }, [searchInput])
          ])
        ]);

        if (filtered.length === 0) {
          card.appendChild(el("div", { className: "empty-state", text: t("noDevices") }));
          panel.appendChild(card);
          return;
        }

        const thead = el("thead", {}, [
          el("tr", {}, [
            el("th", { text: t("colDevice") }),
            isAdmin() ? el("th", { text: t("colOwner") }) : null,
            el("th", { text: t("colStatus") }),
            el("th", { text: t("colEndpoint") }),
            el("th", { text: t("colActivity") }),
            el("th", { style: "text-align:right", text: t("colActions") })
          ])
        ]);

        const tbody = el(
          "tbody",
          {},
          filtered.map((item) => {
            const endpointUrl = item.endpoint && item.endpoint.httpBaseUrl ? item.endpoint.httpBaseUrl : "";
            const actions = [];
            if (isAdmin() && item.online) {
              actions.push(
                el("button", {
                  type: "button",
                  className: "btn btn-sm",
                  text: t("disconnect"),
                  onClick: () => {
                    openModal({
                      title: t("confirmDisconnectTitle"),
                      desc: item.label + ": " + t("confirmDisconnectDesc"),
                      confirmLabel: t("disconnect"),
                      onConfirm: async () => {
                        await api(
                          "/v1/admin/environments/" + encodeURIComponent(item.environmentId) + "/disconnect",
                          { method: "POST" }
                        );
                        toast(t("tunnelDisconnected"), "success");
                        await loadDashboardData();
                      }
                    });
                  }
                })
              );
            }
            actions.push(
              el("button", {
                type: "button",
                className: "btn btn-sm btn-danger",
                text: t("deregister"),
                onClick: () => {
                  openModal({
                    title: t("confirmDeregisterTitle"),
                    desc: item.label + ": " + t("confirmDeregisterDesc"),
                    confirmLabel: t("deregister"),
                    danger: true,
                    onConfirm: async () => {
                      const path = isAdmin()
                        ? "/v1/admin/environments/" + encodeURIComponent(item.environmentId)
                        : "/v1/client/environment-links/" + encodeURIComponent(item.environmentId);
                      await api(path, { method: "DELETE" });
                      toast(t("deviceDeregistered"), "success");
                      await loadDashboardData();
                    }
                  });
                }
              })
            );

            return el("tr", {}, [
              el("td", {}, [
                el("div", { style: "font-weight:600", text: item.label }),
                el("div", { className: "mono muted", text: item.environmentId })
              ]),
              isAdmin() ? el("td", { text: item.username || item.userId }) : null,
              el("td", {}, [
                el("span", { className: "badge" + (item.online ? " badge-online" : "") }, [
                  el("span", { className: "dot" }),
                  item.online ? t("online") : t("offline")
                ])
              ]),
              el("td", {}, [
                endpointUrl
                  ? el("div", { className: "toolbar" }, [
                      el("span", { className: "mono", text: endpointUrl }),
                      el("button", {
                        type: "button",
                        className: "btn btn-sm btn-ghost",
                        text: t("copy"),
                        onClick: () => void copyText(endpointUrl)
                      })
                    ])
                  : el("span", { className: "muted", text: "-" })
              ]),
              el("td", {}, [
                item.online && item.connectedAt
                  ? el("div", { text: t("connectedAt") + ": " + formatDate(item.connectedAt) })
                  : el("div", { text: t("lastSeen") + ": " + formatDate(item.lastSeenAt) }),
                el("div", { className: "muted", style: "font-size:12px", text: t("linkedAt") + ": " + formatDate(item.linkedAt) })
              ]),
              el("td", {}, [el("div", { className: "row-actions" }, actions)])
            ]);
          })
        );

        card.appendChild(el("div", { className: "table-wrap" }, [el("table", {}, [thead, tbody])]));
        panel.appendChild(card);
      }

      function renderUsersPanel() {
        const panel = document.getElementById("panel-users");
        panel.replaceChildren();
        if (!isAdmin()) return;

        const usernameInput = el("input", {
          type: "text",
          className: "input",
          placeholder: t("username"),
          required: true
        });
        const passwordInput = el("input", {
          type: "password",
          className: "input",
          placeholder: t("passwordPlaceholder"),
          minlength: "6",
          required: true
        });
        const roleSelect = el("select", { className: "select" }, [
          el("option", { value: "user", text: t("roleUser") }),
          el("option", { value: "admin", text: t("roleAdmin") })
        ]);
        const createBtn = el("button", { type: "submit", className: "btn btn-primary", text: t("createUser") });

        const createForm = el(
          "form",
          {
            className: "form-inline",
            onSubmit: async (e) => {
              e.preventDefault();
              createBtn.disabled = true;
              try {
                await api("/v1/admin/users", {
                  method: "POST",
                  body: {
                    username: usernameInput.value.trim(),
                    password: passwordInput.value,
                    role: roleSelect.value
                  }
                });
                usernameInput.value = "";
                passwordInput.value = "";
                roleSelect.value = "user";
                toast(t("userCreated"), "success");
                await loadDashboardData();
              } catch (err) {
                toast(err.message, "error");
              } finally {
                createBtn.disabled = false;
              }
            }
          },
          [
            el("div", {}, [el("label", { style: "display:block;font-size:12px;margin-bottom:4px", text: t("username") }), usernameInput]),
            el("div", {}, [el("label", { style: "display:block;font-size:12px;margin-bottom:4px", text: t("password") }), passwordInput]),
            el("div", {}, [el("label", { style: "display:block;font-size:12px;margin-bottom:4px", text: t("colRole") }), roleSelect]),
            createBtn
          ]
        );

        panel.appendChild(
          el("div", { className: "card" }, [
            el("div", { className: "card-header" }, [
              el("div", {}, [
                el("h2", { className: "card-title", text: t("createUser") }),
                el("p", { className: "card-subtitle", text: t("usersDesc") })
              ])
            ]),
            createForm
          ])
        );

        const query = state.userQuery.trim().toLowerCase();
        const filtered = state.users.filter((u) => !query || u.username.toLowerCase().includes(query));

        const searchInput = el("input", {
          type: "search",
          className: "input search-input",
          placeholder: t("searchUsers"),
          value: state.userQuery,
          onInput: (e) => {
            state.userQuery = e.target.value;
            renderUsersPanel();
            const active = panel.querySelector("input[type=search]");
            if (active) {
              active.focus();
              active.setSelectionRange(state.userQuery.length, state.userQuery.length);
            }
          }
        });

        const listCard = el("div", { className: "card" }, [
          el("div", { className: "card-header" }, [
            el("h2", { className: "card-title", text: t("usersTitle") + " (" + state.users.length + ")" }),
            el("div", { className: "toolbar" }, [searchInput])
          ])
        ]);

        const thead = el("thead", {}, [
          el("tr", {}, [
            el("th", { text: t("colUser") }),
            el("th", { text: t("colRole") }),
            el("th", { text: t("colUserStatus") }),
            el("th", { text: t("colCreated") }),
            el("th", { style: "text-align:right", text: t("colActions") })
          ])
        ]);

        const tbody = el(
          "tbody",
          {},
          filtered.map((u) => {
            const isSelf = state.user && u.id === state.user.id;
            const actions = [
              el("button", {
                type: "button",
                className: "btn btn-sm",
                text: t("resetPwd"),
                onClick: () => {
                  const pwdInput = el("input", {
                    type: "password",
                    className: "input",
                    placeholder: t("newPassword"),
                    minlength: "6"
                  });
                  openModal({
                    title: t("resetPwdTitle") + " · " + u.username,
                    desc: t("resetPwdDesc"),
                    body: el("div", { className: "field" }, [pwdInput]),
                    confirmLabel: t("save"),
                    onConfirm: async () => {
                      if (!pwdInput.value || pwdInput.value.length < 6) {
                        toast(t("newPassword"), "error");
                        return false;
                      }
                      await api("/v1/admin/users/" + encodeURIComponent(u.id), {
                        method: "PATCH",
                        body: { password: pwdInput.value }
                      });
                      toast(t("passwordUpdated"), "success");
                      await loadDashboardData();
                      return true;
                    }
                  });
                  setTimeout(() => pwdInput.focus(), 20);
                }
              })
            ];

            if (!isSelf) {
              actions.push(
                el("button", {
                  type: "button",
                  className: "btn btn-sm",
                  text: u.disabled ? t("enable") : t("disable"),
                  onClick: async () => {
                    try {
                      await api("/v1/admin/users/" + encodeURIComponent(u.id), {
                        method: "PATCH",
                        body: { disabled: !u.disabled }
                      });
                      toast(t("userUpdated"), "success");
                      await loadDashboardData();
                    } catch (err) {
                      toast(err.message, "error");
                    }
                  }
                }),
                el("button", {
                  type: "button",
                  className: "btn btn-sm",
                  text: u.role === "admin" ? t("demote") : t("promote"),
                  onClick: async () => {
                    try {
                      await api("/v1/admin/users/" + encodeURIComponent(u.id), {
                        method: "PATCH",
                        body: { role: u.role === "admin" ? "user" : "admin" }
                      });
                      toast(t("userUpdated"), "success");
                      await loadDashboardData();
                    } catch (err) {
                      toast(err.message, "error");
                    }
                  }
                }),
                el("button", {
                  type: "button",
                  className: "btn btn-sm btn-danger",
                  text: t("delete"),
                  onClick: () => {
                    openModal({
                      title: t("confirmDeleteUserTitle"),
                      desc: u.username + ": " + t("confirmDeleteUserDesc"),
                      confirmLabel: t("delete"),
                      danger: true,
                      onConfirm: async () => {
                        await api("/v1/admin/users/" + encodeURIComponent(u.id), { method: "DELETE" });
                        toast(t("userDeleted"), "success");
                        await loadDashboardData();
                      }
                    });
                  }
                })
              );
            }

            return el("tr", {}, [
              el("td", {}, [
                el("div", { className: "toolbar" }, [
                  el("span", { style: "font-weight:600", text: u.username }),
                  isSelf ? el("span", { className: "badge", text: t("youBadge") }) : null
                ]),
                el("div", { className: "mono muted", text: u.id })
              ]),
              el("td", {}, [
                el("span", {
                  className: "badge" + (u.role === "admin" ? " badge-admin" : ""),
                  text: u.role === "admin" ? t("roleAdmin") : t("roleUser")
                })
              ]),
              el("td", {}, [
                el("span", {
                  className: "badge " + (u.disabled ? "badge-danger" : "badge-online"),
                  text: u.disabled ? t("statusDisabled") : t("statusActive")
                })
              ]),
              el("td", { text: formatDate(u.createdAt) }),
              el("td", {}, [el("div", { className: "row-actions" }, actions)])
            ]);
          })
        );

        listCard.appendChild(el("div", { className: "table-wrap" }, [el("table", {}, [thead, tbody])]));
        panel.appendChild(listCard);
      }

      function renderSessionsPanel() {
        const panel = document.getElementById("panel-sessions");
        panel.replaceChildren();

        const card = el("div", { className: "card" }, [
          el("div", { className: "card-header" }, [
            el("div", {}, [
              el("h2", { className: "card-title", text: t("sessionsTitle") + " (" + state.sessions.length + ")" }),
              el("p", {
                className: "card-subtitle",
                text: isAdmin() ? t("sessionsDescAdmin") : t("sessionsDescUser")
              })
            ])
          ])
        ]);

        if (state.sessions.length === 0) {
          card.appendChild(el("div", { className: "empty-state", text: t("noSessions") }));
          panel.appendChild(card);
          return;
        }

        const thead = el("thead", {}, [
          el("tr", {}, [
            isAdmin() ? el("th", { text: t("colOwner") }) : null,
            el("th", { text: t("colSessionDevice") }),
            el("th", { text: t("colSessionCreated") }),
            el("th", { text: t("colSessionExpires") }),
            el("th", { style: "text-align:right", text: t("colActions") })
          ])
        ]);

        const tbody = el(
          "tbody",
          {},
          state.sessions.map((s) =>
            el("tr", {}, [
              isAdmin() ? el("td", { style: "font-weight:600", text: s.username || s.userId }) : null,
              el("td", {}, [
                el("div", { text: s.deviceLabel || t("unknownDevice") }),
                el("div", { className: "mono muted", text: s.id })
              ]),
              el("td", { text: formatDate(s.createdAt) }),
              el("td", { text: formatDate(s.expiresAt) }),
              el("td", {}, [
                el("div", { className: "row-actions" }, [
                  el("button", {
                    type: "button",
                    className: "btn btn-sm btn-danger",
                    text: t("revoke"),
                    onClick: async () => {
                      try {
                        const path = isAdmin()
                          ? "/v1/admin/sessions/" + encodeURIComponent(s.id)
                          : "/v1/auth/sessions/" + encodeURIComponent(s.id);
                        await api(path, { method: "DELETE" });
                        toast(t("sessionRevoked"), "success");
                        await loadDashboardData();
                      } catch (err) {
                        toast(err.message, "error");
                      }
                    }
                  })
                ])
              ])
            ])
          )
        );

        card.appendChild(el("div", { className: "table-wrap" }, [el("table", {}, [thead, tbody])]));
        panel.appendChild(card);
      }

      function renderSecurityPanel() {
        const panel = document.getElementById("panel-security");
        panel.replaceChildren();

        const currentInput = el("input", { type: "password", className: "input", autocomplete: "current-password", required: true });
        const newInput = el("input", { type: "password", className: "input", autocomplete: "new-password", minlength: "6", required: true });
        const confirmInput = el("input", { type: "password", className: "input", autocomplete: "new-password", minlength: "6", required: true });
        const submitBtn = el("button", { type: "submit", className: "btn btn-primary", text: t("updatePassword") });

        const form = el(
          "form",
          {
            style: "max-width:420px",
            onSubmit: async (e) => {
              e.preventDefault();
              if (newInput.value !== confirmInput.value) {
                toast(t("passwordMismatch"), "error");
                return;
              }
              submitBtn.disabled = true;
              try {
                await api("/v1/auth/password", {
                  method: "POST",
                  body: {
                    currentPassword: currentInput.value,
                    newPassword: newInput.value
                  }
                });
                currentInput.value = "";
                newInput.value = "";
                confirmInput.value = "";
                toast(t("passwordUpdated"), "success");
                await loadDashboardData();
              } catch (err) {
                toast(err.message, "error");
              } finally {
                submitBtn.disabled = false;
              }
            }
          },
          [
            el("div", { className: "field" }, [el("label", { text: t("currentPassword") }), currentInput]),
            el("div", { className: "field" }, [el("label", { text: t("newPassword") }), newInput]),
            el("div", { className: "field" }, [el("label", { text: t("confirmNewPassword") }), confirmInput]),
            submitBtn
          ]
        );

        panel.appendChild(
          el("div", { className: "card" }, [
            el("div", { className: "card-header" }, [
              el("div", {}, [
                el("h2", { className: "card-title", text: t("securityTitle") }),
                el("p", { className: "card-subtitle", text: t("securityDesc") })
              ])
            ]),
            form
          ])
        );
      }

      function renderAppView() {
        document.getElementById("auth-view").classList.add("hidden");
        document.getElementById("app-view").classList.remove("hidden");
        renderHeaderAndNav();

        const panels = ["overview", "devices", "users", "sessions", "security"];
        for (const id of panels) {
          document.getElementById("panel-" + id).classList.toggle("hidden", state.tab !== id);
        }

        if (state.tab === "overview") renderOverviewPanel();
        else if (state.tab === "devices") renderDevicesPanel();
        else if (state.tab === "users") renderUsersPanel();
        else if (state.tab === "sessions") renderSessionsPanel();
        else if (state.tab === "security") renderSecurityPanel();
      }

      async function loadDashboardData() {
        try {
          const me = await api("/v1/auth/me");
          state.user = me.user;
          if (isAdmin()) {
            const [overview, envData, usersData, sessionsData] = await Promise.all([
              api("/v1/admin/overview"),
              api("/v1/admin/environments"),
              api("/v1/admin/users"),
              api("/v1/admin/sessions")
            ]);
            state.overview = overview;
            state.devices = envData.environments || [];
            state.users = usersData.users || [];
            state.sessions = sessionsData.sessions || [];
          } else {
            const [envData, sessionsData] = await Promise.all([
              api("/v1/auth/environments"),
              api("/v1/auth/sessions")
            ]);
            state.overview = null;
            state.devices = envData.environments || [];
            state.users = [];
            state.sessions = sessionsData.sessions || [];
          }
          renderAppView();
        } catch (err) {
          if (!state.session) {
            renderAuthView();
          } else {
            toast((err && err.message) || t("loadError"), "error");
          }
        }
      }

      function toggleLang() {
        state.lang = state.lang === "zh" ? "en" : "zh";
        try { localStorage.setItem(STORAGE_LANG_KEY, state.lang); } catch {}
        if (state.user) renderAppView();
        else renderAuthView();
      }

      function toggleTheme() {
        state.theme = state.theme === "dark" ? "light" : "dark";
        try { localStorage.setItem(STORAGE_THEME_KEY, state.theme); } catch {}
        applyTheme();
        if (state.user) renderAppView();
        else renderAuthView();
      }

      document.getElementById("auth-lang-btn").addEventListener("click", toggleLang);
      document.getElementById("lang-btn").addEventListener("click", toggleLang);
      document.getElementById("auth-theme-btn").addEventListener("click", toggleTheme);
      document.getElementById("theme-btn").addEventListener("click", toggleTheme);
      document.getElementById("refresh-btn").addEventListener("click", () => void loadDashboardData());

      document.getElementById("auth-mode-btn").addEventListener("click", () => {
        state.authMode = state.authMode === "signin" ? "register" : "signin";
        document.getElementById("auth-error").classList.add("hidden");
        renderAuthView();
      });

      document.getElementById("signout-btn").addEventListener("click", async () => {
        const refreshToken = state.session && state.session.refreshToken;
        disconnectSse();
        saveSession(null);
        state.user = null;
        try {
          await fetch("/v1/auth/logout", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(refreshToken ? { refreshToken } : {})
          });
        } catch {}
        toast(t("signedOut"));
        renderAuthView();
      });

      document.getElementById("auth-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errEl = document.getElementById("auth-error");
        errEl.classList.add("hidden");
        const btn = document.getElementById("auth-submit");
        btn.disabled = true;
        btn.textContent = t("signingIn");
        try {
          const username = document.getElementById("auth-username").value.trim();
          const password = document.getElementById("auth-password").value;
          const endpoint = state.authMode === "register" ? "/v1/auth/register" : "/v1/auth/login";
          const data = await api(endpoint, {
            method: "POST",
            auth: false,
            body: { username, password, deviceLabel: "Relay Console (Web)" }
          });
          saveSession({
            accessToken: data.accessToken,
            refreshToken: data.refreshToken,
            expiresAt: Date.now() + (data.expiresIn || 900) * 1000
          });
          state.user = data.user;
          document.getElementById("auth-password").value = "";
          await loadDashboardData();
          void connectSse();
        } catch (err) {
          errEl.textContent = (err && err.message) || t("loadError");
          errEl.classList.remove("hidden");
        } finally {
          btn.disabled = false;
          btn.textContent = state.authMode === "register" ? t("register") : t("signIn");
        }
      });

      document.getElementById("modal-root").addEventListener("click", (e) => {
        if (e.target === e.currentTarget) closeModal();
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeModal();
      });

      async function boot() {
        applyTheme();
        try {
          state.serverInfo = await api("/v1/auth/info", { auth: false });
        } catch {}
        if (state.session) {
          await loadDashboardData();
          if (state.user) {
            void connectSse();
            return;
          }
        }
        renderAuthView();
      }

      void boot();
    })();
  </script>
</body>
</html>`;
}
