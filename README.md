# X-Frame-Work Community

浏览器里的游戏动画帧工作台。导入视频、动图或图片序列，在本机编辑、整理并导出素材。无需账号和数据库。

![剑客动作示例](landing/blade-4.8df6378680a8c46f.webp)

## 快速开始

使用 Node.js 22 和 npm，在仓库根目录执行

```sh
npm ci
npm start
```

打开 [工作台](http://127.0.0.1:4173/) 或 [动作演示](http://127.0.0.1:4173/landing/)。建议用桌面版 Edge 或 Chrome。端口可以通过环境变量 PORT 设置。

1. 导入视频并选择取帧范围，或直接拖入图片、GIF、APNG、SVG 与精灵图。
2. 点开缩略图编辑画面，使用图层、画笔、橡皮、填充、选区、色键清理与光影工具。把常用操作批量应用到工作集。
3. 整理播放顺序和帧时长，选择原尺寸、预设或自定义尺寸。可导出 PNG 序列、精灵图、GIF、APNG、SVG、SCML、MP4 或 WebM。视频格式支持取决于浏览器和系统编码器。

用「保存工程」将帧和编辑记录存为本地文件。跨版本编辑前请保留原文件，社区版不支持的操作可能无法回放。

## 构建与测试

`npm run build` 生成静态目录 `dist/`，部署时将其作为站点根目录。使用 HTTP 服务打开，直接双击 HTML 文件无法加载全部模块。

```sh
npx playwright install chromium
npm test
```

已安装 Microsoft Edge 时也可以直接执行 `BROWSER_CHANNEL=msedge npm test`。

- `runtime-plain/src` 维护工作台界面、交互、工程和导出流程。
- `runtime/runtime` 维护媒体解码、像素计算、编辑回放和编码。
- `rebuild` 提供几何、光影、循环分析与图集处理模块。
- `landing` 包含中英文演示页和透明帧素材。
- `tools` 包含构建工具与算法入口，`tests` 包含浏览器用例。

## 许可

Copyright © 2026 Sirhap。项目自有代码采用 [GNU GPL 第 3 版](LICENSE)（GPL-3.0-only），不附带担保。第三方组件保留各自许可，详见 [第三方说明](THIRD_PARTY.md)。
