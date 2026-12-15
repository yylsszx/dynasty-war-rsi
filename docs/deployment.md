# 部署指南

## 构建

```bash
npm ci
npm run build   # tsc --noEmit + vite build → dist/
```

产物为纯静态文件（相对路径 `base: './'`），无后端依赖。

## Cloudflare Pages（当前托管）

### 方式一：CI 自动部署（推荐，与 GitHub 同步）

仓库已含 `.github/workflows/deploy-pages.yml`：

1. 仓库 Settings → Secrets and variables → Actions 添加 Secret：
   - `CLOUDFLARE_API_TOKEN`：具备 Cloudflare → Workers & Pages → Edit 权限的 API Token
   - `CLOUDFLARE_ACCOUNT_ID`：账户 ID（Dash 右侧栏可见）
2. 推送到 `main` 即自动构建并部署到 `dynasty-war-rsi.pages.dev`。

### 方式二：Wrangler 手动部署

```bash
npm ci && npm run build
npx wrangler pages deploy dist --project-name dynasty-war-rsi
```

### 方式三：Git 集成（Pages 控制台连接仓库）

- 构建命令：`npm ci && npm run build`
- 输出目录：`dist`
- 环境变量：`NODE_VERSION=20`

## 其他静态托管

- **任意 nginx/静态服务器**：将 `dist/` 置于站点根目录即可。
- **GitHub Pages**：`vite.config.ts` 已用相对路径 `base:'./'`，可直接用 `gh-pages` 或 Actions 上传 `dist/`。

## 预训练权重更新

`src/data/pretrained/{micro,macro,report}.json` 随构建打包。更新方式：

```bash
npm run train -- --minutes 30 --envs 8 --resume   # 续训
git add src/data/pretrained && git commit -m "weights: vX"
```

## 性能要点

- Phaser 优先 WebGL；软渲染/无头环境由启动看门狗（3s）自动回退 Canvas 2D。
- 粒子规模在设置页可调（120/300/600）；意图可视化与小地图为低频刷新（8Hz/3Hz）。
- 模拟固定 60tps 与渲染解耦，倍速 1×-8× 由单帧切片上限（12 tick）保护。
