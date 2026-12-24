# 第三方组件

[浏览器库许可](runtime/static/vendor/) 和 [压缩组件许可](runtime/static/wasm/) 随构建一起提供。工作台页脚的「开源许可」可打开许可全文。

| 组件 | 用途 | 许可 |
| --- | --- | --- |
| JSZip 3.10.2 | 工程与 ZIP 读写 | MIT 或 GPL-3.0 |
| pako 1.0.11、zlib | 压缩 | MIT、Zlib |
| UPNG.js 2.1.0 | PNG、APNG | MIT |
| Sortable 1.15.7 | 帧排序 | MIT |
| gifenc 1.0.3、gifuct-js 2.1.2、js-binary-schema-parser 2.0.3 | GIF 编解码 | MIT |
| mp4-muxer 5.2.1 | MP4 封装 | MIT |
| Mediabunny 1.55.2 | 视频读写 | MPL-2.0 |
| gifsicle-wasm-browser 1.5.19、Gifsicle 1.92 | GIF 压缩 | MIT、GPL-2.0 |
| Zopfli 1.0.15 | PNG 压缩 | Apache-2.0 |

[浏览器模块](runtime/runtime/vendor/) 保留各自的署名与修改说明。gifuct-js 修正了透明索引读取，mp4-muxer 增加了写入前的时长修正接口。

构建时从锁定的 npm 依赖复制 [Mediabunny](https://www.npmjs.com/package/mediabunny/v/1.55.2) 和 [gifsicle-wasm-browser](https://www.npmjs.com/package/gifsicle-wasm-browser/v/1.5.19)。构建与测试工具的版本记录在 package-lock.json。
