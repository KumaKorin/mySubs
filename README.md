# ⚡ Clash 订阅分发中心 (mySubs v2.1)

<p align="center">
  <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
  <img src="https://img.shields.io/badge/Cloudflare-D1-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare D1" />
  <img src="https://img.shields.io/badge/Framework-Hono-E36209?style=flat-square&logo=hono&logoColor=white" alt="Hono" />
  <img src="https://img.shields.io/badge/Frontend-React_18_%2B_Vite-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/Styling-Tailwind_CSS-38B2AC?style=flat-square&logo=tailwind-css&logoColor=white" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/TypeScript-100%25-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
</p>

基于 **Cloudflare Workers (Hono + 全量 TypeScript + Cron Triggers)** + **Cloudflare D1 (持久主库)** + **KV (边缘聚合缓存)** + **React 18 SPA (Vite + Tailwind CSS + Radix UI Colors)** 构建的现代化、免运维 Clash / Mihomo 订阅管理与分发中心。

---

## 🌟 核心特性与 v2.1 升级

- 🚀 **前后端全栈 TypeScript 工程化与性能优化**：
  - **后端**：采用 **Hono** 分层架构（中间件、路由控制器、服务层、D1 持久层、前后端共享模型与解析器）。KV 升级为单 Key 聚合缓存消除 N+1 读写放大，内存缓存 AES/HMAC `CryptoKey`，`/sub` 边缘缓存保留完整 Profile 元信息，打开控制台不再误清全球缓存。
  - **前端**：采用 **React 18 + React Router + Vite + Tailwind CSS**，按路由懒加载拆包；配色采用 **Radix UI Colors** 深浅双主题规范与 0.5px 精细边框。
  - **网络与审计稳定性**：上游拉取统一具备超时保护与代理响应头过滤（剔除逐跳头与 `content-encoding`/`content-length`）；Cron 定时任务按配置保留天数自动清理历史审计日志。
- 📡 **流量耗尽自动停用与恢复巡检 (v2.1 新增)**：
  - 内置 Cloudflare Workers Cron 定时任务（默认每小时巡检一次，支持在后台随时一键全量巡检）。
  - 自动解析上游 `subscription-userinfo` 报头，支持按单源或全局保留流量阈值 (MB) 与订阅到期时间自动停用耗尽源，并从 `/sub` 与聚合订阅下发中自动排除。
  - 巡检或代理拉取检测到流量重置或续费恢复后，自动解除停用状态并恢复下发，同时支持单源手动恢复。
- 🧩 **配置文件图形化编辑 (v2.1 新增)**：
  - 全局配置文件与 Profile 专属 Base YAML 均支持 **图形化编辑** 与 **YAML 源码** 双向切换，未改动字段原样保留。
  - 覆盖 6 大配置分区：**基础与网络**、**TUN 与嗅探**、**DNS 配置**、**策略组**（支持搜索、排序、复制，重命名自动同步规则引用）、**分流规则**（搜索、按策略筛选、分页、行内编辑与优先级调整）和 **规则集 (`rule-providers`)**。
- 🔗 **多订阅聚合合并引擎 (v2.1 新增)**：
  - 支持在资源池创建 **聚合合并订阅**（`/provider/merged/:id`），将多个相同或不同外部订阅源、手动节点源合并为一个逻辑订阅源下发。
  - 支持按协议地址端口去重、按节点名去重、保留全部节点三种去重模式，并提供冲突加来源前缀、全量前缀、数字序号三种防重名策略。
  - 自动跳过流量耗尽或已到期子源，并将子源流量汇总到聚合响应头 `subscription-userinfo` 中展示。
- 🎭 **全协议伪装手动节点源与分享链接导入 (v2.1 完善)**：
  - 完整支持 **SOCKS5、HTTP/HTTPS、Shadowsocks（含 `obfs` / `v2ray-plugin` / `shadow-tls` 插件与 `udp-over-tcp`）、VMess（TCP/WS/gRPC/H2/HTTP + `ws-opts.headers.Host`）、VLESS（TLS/Reality + `short-id` + `client-fingerprint` + `flow`）、Trojan（TCP/WS/gRPC）、Hysteria2（端口跳跃 `ports` + `salamander` 混淆）与 TUIC（`alpn`/`udp-relay-mode`/`reduce-rtt`）** 全部 8 种主流协议，严格遵循 Mihomo / Clash Meta 规范并支持 `dialer-proxy` 链式代理与任意扩展 YAML 深度合并。
  - 支持批量粘贴分享链接（`vless://`、`vmess://`、`ss://`、`trojan://`、`hy2://`、`hysteria2://`、`tuic://`、`socks5://`、`http://`）、Base64 订阅内容或 Clash YAML 一键解析导入。
- 🛡️ **安全与差分分发体系**：
  - **隐蔽安全入口 (`SECURE_ENTRANCE`)**：未携带安全前缀的请求直接返回 HTTP 200 `Hello World` 伪装响应。
  - **AES-256-GCM 加密入库 + HMAC-SHA256 签名鉴权**：上游订阅链接加密存储在 D1 与 KV 中。
  - **多模式代理差分**：支持直连暴露、Worker 代理中转、302 防扫描跳转与自定义请求代理模板，每个 Profile 可独立继承全局或覆盖代理和 GitHub 规则加速（`/gh-proxy`）策略。

---

## 🛠️ 快速上手与部署步骤

### 前置要求
1. 安装 **[Node.js](https://nodejs.org/)** (v18.0.0 及以上版本)
2. 一个 **[Cloudflare](https://dash.cloudflare.com/)** 账户，已安装并登录 Wrangler CLI (`npx wrangler login`)

---

### 第一步：克隆并安装依赖

```bash
git clone -b v2 https://github.com/KumaKorin/mySubs.git
cd mySubs

npm install
```

---

### 第二步：创建 Cloudflare D1 数据库与 KV 命名空间

1. **创建 D1 数据库**：
   ```bash
   npx wrangler d1 create subs_db
   ```
   终端会输出配置块：
   ```toml
   [[d1_databases]]
   binding = "DB"
   database_name = "subs_db"
   database_id = "xxxx-xxxx-xxxx-xxxx"
   ```

2. **创建 KV 命名空间**：
   ```bash
   npx wrangler kv:namespace create SUBS_KV
   ```
   终端会输出 KV ID：
   ```toml
   [[kv_namespaces]]
   binding = "SUBS_KV"
   id = "yyyyyyyyyyyyyyyyyyyyyyyy"
   ```

---

### 第三步：配置 `wrangler.toml`

打开项目根目录下的 `wrangler.toml`，将 D1 与 KV ID 填入对应字段，并保留定时巡检 `[triggers]` 配置：

```toml
name = "my-subs"
main = "src/server/index.ts"
compatibility_date = "2024-09-01"

# 静态前端 SPA 资产托管 (Cloudflare Workers Assets)
[assets]
directory = "./dist/client"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = true

# D1 数据库绑定 (主数据存储与请求日志)
[[d1_databases]]
binding = "DB"
database_name = "subs_db"
database_id = "<你的_D1_DATABASE_ID>"

# KV 命名空间绑定 (边缘聚合缓存层)
[[kv_namespaces]]
binding = "SUBS_KV"
id = "<你的_KV_ID>"

[vars]
ADMIN_TOKEN = "admin123456"                     # 管理员登录密码（生产建议改用 secret）
APP_SECRET = "a_secure_random_key_32bytes_long" # 加密密钥（至少 32 位随机字符串）
SECURE_ENTRANCE = "/secret_gate"                # 安全隐蔽入口路径，必须以 / 开头

# 定时触发器: 每小时巡检已启用自动停用策略的订阅源流量并清理过期日志
[triggers]
crons = ["0 * * * *"]
```

---

### 第四步：初始化 D1 数据库表结构

全新部署时运行 `schema.sql` 完成表初始化（**生产环境必须携带 `--remote` 参数**）：

```bash
# 1. 本地开发环境初始化 (Local D1)
npx wrangler d1 execute subs_db --local --file=./schema.sql

# 2. 生产远程环境初始化 (Remote D1)
npx wrangler d1 execute subs_db --remote --file=./schema.sql
```

> [!TIP]
> **从 v2.0 升级到 v2.1 无需删表或手动迁移**：服务端会在首次访问 D1 时自动检测缺失列并幂等执行 `ALTER TABLE` 完成平滑升级。

---

### 第五步：设置密钥环境变量 (Secrets，推荐)

生产环境建议使用 Cloudflare Secrets 存放管理员密码与加密主密钥：

```bash
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put APP_SECRET
npx wrangler secret put SECURE_ENTRANCE

# (可选) 启用 MIAOMC Passport OAuth 登录 (必须同时配置 APP_SECRET 与 SUBS_KV 绑定；在开放平台注册回调地址: https://<域名><SECURE_ENTRANCE>/api/auth/passport/callback)
npx wrangler secret put PASSPORT_APP_ID
npx wrangler secret put PASSPORT_APP_SECRET
# 逗号/分号/换行分隔的初始管理员白名单（默认 fail-closed：合并后为空拒绝所有 Passport 登录）
# 仅精确匹配 Passport 返回的不可变 subject_id
npx wrangler secret put PASSPORT_WHITELIST
# 可选覆盖: PASSPORT_BASE_URL (默认 https://passport.miaomc.cn/api/v1), PASSPORT_CALLBACK_URL (生产环境建议显式配置)
```

---

### 第六步：本地开发与类型检查

```bash
# TypeScript 静态类型检查
npm run typecheck

# 编译前端并启动本地 Worker 服务
npm run dev

# 仅启动前端 Vite 开发服务
npm run dev:client
```

---

### 第七步：一键打包并部署至 Cloudflare

```bash
npm run deploy
```

部署完成后将同步上线 Workers Assets 静态前端、后端 API 与每小时 Cron 流量巡检任务。

---

## 🔒 使用指南

### 1. 访问后台控制面板
打开 `https://<你的域名><SECURE_ENTRANCE>/`（例如 `https://my-subs.your-subdomain.workers.dev/secret_gate/`），若已配置并启用 **MIAOMC Passport**，登录页将优先展示 Passport 授权入口并将 `ADMIN_TOKEN` 折叠为降级登录项（管理员白名单仅精确匹配 `subject_id`，可在环境变量 `PASSPORT_WHITELIST` 与顶栏「系统设置 → MIAOMC Passport 登录与管理员白名单」中组合维护）。

### 2. 配置流量耗尽自动停用与恢复
1. 在「Provider 资源池」中编辑目标外部订阅源，开启 **流量用尽自动关闭，恢复后自动打开**，按需填写保留流量阈值 (MB，设为 `0` 时沿用全局系统设置)。
2. 在顶栏「系统设置」中配置全局默认保留流量阈值、到期是否自动停用以及审计日志保留天数。
3. Worker 每小时通过 Cron 自动巡检，也可在资源池顶部点击「巡检流量」立即检测。

### 3. 合并多个相同或双账号订阅
1. 在「Provider 资源池」点击「聚合合并订阅」，勾选需要合并的多个外部订阅或手动节点源。
2. 选择节点去重策略（合并相同订阅推荐 **按协议与地址端口去重**；保留双账号全部节点可选择 **保留全部节点** 配合 **仅重名时添加来源前缀**），开启 **自动跳过流量耗尽或已到期子源** 与 **汇总子源总流量至响应头**。
3. 保存资源池后，可点击「预览合并结果」检查节点数与各子源状态，再在「Profile 订阅配置」中勾选启用该聚合源。

### 4. 图形化修改配置文件
在「全局 Base YAML」页面，或在「Profile 订阅配置」关闭「继承全局配置」后，使用顶栏切换 **图形化编辑** 与 **YAML 源码**，按分区调整端口、TUN、嗅探、DNS、策略组、分流规则与规则集。

### 5. 客户端导入订阅
在「Profile 订阅配置」勾选所需订阅源并保存，点击「复制订阅」获取分发地址：
`https://<你的域名><SECURE_ENTRANCE>/sub?token=<PROFILE_TOKEN>`

---

## 📂 目录结构说明

```text
mySubs/
├── wrangler.toml                  # Cloudflare Workers、D1、KV、Assets 与 Cron 配置
├── package.json                   # 依赖与构建脚本 (Vite, Hono, Tailwind)
├── schema.sql                     # D1 数据库表结构与索引定义
├── tsconfig.json                  # TypeScript 严格模式配置
├── vite.config.ts                 # 前端 Vite 打包与分包配置
├── tailwind.config.js             # Tailwind 主题变量映射
├── src/
│   ├── shared/                    # 【前后端共享核心模块】
│   │   ├── manual-nodes.ts        # 8 协议 Clash/Mihomo 序列化、反序列化与分享链接解析引擎
│   │   └── traffic.ts             # subscription-userinfo 解析、耗尽判定与多源流量汇总
│   │
│   ├── server/                    # 【后端 Cloudflare Worker (Hono + TypeScript)】
│   │   ├── index.ts               # Worker fetch 与 scheduled (Cron) 统一入口
│   │   ├── constants/             # 默认 Base Clash/Mihomo 配置模板
│   │   ├── middlewares/           # auth.ts (HMAC Cookie 鉴权)
│   │   ├── routes/                # sub.ts, gh.ts, provider.ts 以及 api/ REST 控制器
│   │   ├── services/              # yaml.ts, merger.ts, traffic-monitor.ts, cache.ts, crypto.ts, passport.ts
│   │   ├── db/                    # client.ts (D1 自动迁移), queries.ts (CRUD 与日志统计)
│   │   ├── utils/                 # http.ts (客户端信息、超时 fetch、响应头过滤)
│   │   └── types/                 # env.ts, models.ts
│   │
│   └── client/                    # 【前端 React SPA (Vite + React Router + Tailwind)】
│       ├── index.html             # HTML 入口
│       ├── main.tsx               # React 挂载入口
│       ├── App.tsx                # 按路由懒加载与布局体系
│       ├── components/            # 通用组件与 editor/ (YamlEditor, ConfigVisualEditor)
│       ├── context/               # DataContext, DialogContext
│       ├── pages/                 # Profiles, Providers (含 ManualNodeModal), BaseYaml, Logs, Login
│       ├── services/              # api.ts (统一请求封装)
│       └── styles/                # index.css (Radix UI Colors 与 0.5px 边框规范)
```

---

## 📄 核心 API 接口说明

| 路径 | 方法 | 鉴权要求 | 说明 |
| :--- | :--- | :--- | :--- |
| `<SECURE_ENTRANCE>/sub?token=<TOKEN>` | `GET` | Token 校验 | 拉取动态装配后的 Clash / Mihomo YAML 订阅（自动排除已自动停用的源） |
| `<SECURE_ENTRANCE>/provider/custom/:id` | `GET` | Token 校验 | 下发伪装手动节点源 YAML |
| `<SECURE_ENTRANCE>/provider/proxy/:id` | `GET` | Token 校验 | 外部订阅源中转代理或 302 防扫描跳转（实时同步流量与启停状态） |
| `<SECURE_ENTRANCE>/provider/merged/:id` | `GET` | Token 校验 | 下发多订阅聚合合并后的节点与汇总流量报头（支持 `?refresh=1` 强制刷新） |
| `<SECURE_ENTRANCE>/gh-proxy` | `GET` | Token 校验 | GitHub 规则集代理加速分发 |
| `<SECURE_ENTRANCE>/api/auth/methods` | `GET` | 免登录 | 查询当前启用的登录方式（`ADMIN_TOKEN` / MIAOMC Passport）及签名失败通知 |
| `<SECURE_ENTRANCE>/api/auth/me` | `GET` | Cookie | 校验当前会话状态并返回登录方式与用户信息 |
| `<SECURE_ENTRANCE>/api/auth/login` | `POST` | 免登录 | 管理员密钥登录并写入签名 Cookie |
| `<SECURE_ENTRANCE>/api/auth/passport/login` | `GET` | 免登录 | 发起 MIAOMC Passport OAuth 登录跳转（含 CSRF Ticket Cookie） |
| `<SECURE_ENTRANCE>/api/auth/passport/callback` | `GET` | 免登录 | Passport 回调兑换 Token、校验白名单并签发会话 |
| `<SECURE_ENTRANCE>/api/auth/logout` | `POST` | 验签可选 | 校验 Cookie 签名后删除 KV 会话并清除本地 Cookie |
| `<SECURE_ENTRANCE>/api/config/data` | `GET` | Cookie | 控制台初始化全量配置数据（含 `authInfo`） |
| `<SECURE_ENTRANCE>/api/config/preview` | `GET` | Cookie | 实时预览指定 Profile（`?profileId=`）下发配置与被自动排除源提示 |
| `<SECURE_ENTRANCE>/api/config/settings` | `GET/POST` | Cookie | 读取与保存系统设置（代理模板、GitHub 加速、流量巡检、日志保留天数、Passport 开关与动态白名单） |
| `<SECURE_ENTRANCE>/api/config/sync-kv` | `POST` | Cookie | 手动将 D1 数据全量同步预热至 KV 缓存 |
| `<SECURE_ENTRANCE>/api/profiles` | `GET/POST` | Cookie | 维护 Profile 订阅分组、差分代理与启用源 |
| `<SECURE_ENTRANCE>/api/providers` | `GET/POST` | Cookie | 维护外部订阅、手动节点源与聚合合并源 |
| `<SECURE_ENTRANCE>/api/providers/check-traffic` | `POST` | Cookie | 批量巡检外部订阅流量并触发自动停用或恢复 |
| `<SECURE_ENTRANCE>/api/providers/:id/refresh-traffic` | `POST` | Cookie | 刷新单个订阅源或聚合源的最新流量与状态 |
| `<SECURE_ENTRANCE>/api/providers/:id/restore` | `POST` | Cookie | 手动解除单个订阅源的自动停用状态 |
| `<SECURE_ENTRANCE>/api/providers/:id/merged-preview` | `GET` | Cookie | 在线预览聚合合并源的节点合并结果与各子源详情 |
| `<SECURE_ENTRANCE>/api/logs` | `GET` | Cookie | 分页与按类型/异常筛选请求审计流水 |
| `<SECURE_ENTRANCE>/api/logs/clear` | `POST` | Cookie | 清空全部或按保留天数清理审计日志 |
| `<SECURE_ENTRANCE>/api/stats` | `GET` | Cookie | 获取今日请求量、异常数与分类型统计大盘 |

---

## 📄 License

MIT License © 2026 [KumaKorin](https://github.com/KumaKorin)
