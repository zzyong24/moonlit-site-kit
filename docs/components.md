# 组件选型与接入

[首页](../README.md) · [服务端安装](../INSTALL.md) · [验收方法](../VERIFY.md)

## 本地体验

```sh
npm run demo
```

用终端显示的本机地址打开演练。第一轮选免费预览，尝试切回本地版，再恢复同一预览。第二轮切到仅支付，选两次包并取消，再走一次成功流程。核对付款后连续下载同一文件两次，底部的已兑换次数应保持为 1。模拟交付显示文件名、字节和内容，不会写入下载目录。刷新后从头开始。

这套演练只使用内置色样，不读取相册。`demo/fixture.mjs` 是模拟商户和模型，仅供测试，绝不能放进生产脚本。

## 生成本站配置

```sh
npm run new -- color-map preview
npm run status -- color-map
```

如果首页示例已运行，直接打开原目录即可。`sites/color-map/project.json` 记录短名和模式。`site.json` 留给本地配置，`free` 模式没有该文件。短名确定后要保持稳定。

| 要填的项 | 例子或检查方法 |
| --- | --- |
| `host`、`siteId` | 最终主域名与引擎实际站点 ID。域名不含协议和路径 |
| `products` | `price` 用美分，`credits` 用正整数。`390` 对应 3.90 美元。每份作品解锁用 1 次 |
| `ai.prompt` | 英文模板中仅放一个 `{{framing}}`。说明要保留的细节和允许改变的部分 |
| `ai.framing` | 用户可选的取景描述。整图或局部由编辑器实际提供选区，文字选项只约束模型 |
| `ai.trial`、`ai.paid` | 试用和已购的站点日上限、网络上限。试用另有累计上限 |
| `ai.budget` | 代理实际执行的每日与累计任务上限。先估算单次总成本，再决定数量 |

参考 [仅支付](../examples/tiles.json)、[数字油画](../examples/paint.json)、[宠物图案](../examples/portraits.json)。所有示例域名、站点 ID、商品、价格和限额都用于演练。`paid` 模式将 `ai.trial` 设为 `null`。

现有站先把相关的公开设置整理成 `sites/color-map/current-settings.json`，格式为 `{"site":"mapstudio.example","settings":{}}`。请填入真实的已有非敏感配置供差异对照。同名设置存在差异会停止。未提供文件时无法判断与已有站点的冲突。

```sh
npm run build:site -- color-map v1
npm run verify:site -- color-map v1
```

文件在 `dist/color-map/v1/`。每次构建指定新版本名，禁止覆盖旧版本。只想先看一份完整示例，可在根目录执行 `node bin/build.mjs examples/paint.json dist/example-01`，再用 `node bin/check.mjs examples/paint.json dist/example-01` 核对。

| 产物 | 放哪里 |
| --- | --- |
| `browser.js` 与 `panel.css` | 页面，提供 `window.GFSKit` 和面板样式 |
| `install.json` | 部署侧，记录配置结构。不要整份贴给网页 |
| `settings-delta.json` | 只有提供现站设置时生成，检查增量再应用 |
| `worker.mjs`、`wrangler.example.jsonc` | 只在使用 AI 的模式生成，给独立的站点服务使用，默认禁止生成 |
| `manifest.json` | 版本、目标和各产物摘要，用于复核 |

## 产品只接三个动作

用哥飞工具时，`html` 提供 `<div data-commerce></div>` 容器，`css` 合入样式，`js` 先放构建的浏览器脚本再接下方代码。`editor` 是产品已有的编辑器，需对应实际接口。完整可运行样例见 [demo/main.mjs](../demo/main.mjs)。

```js
const kit = window.GFSKit
const ui = kit.connect(root.querySelector('[data-commerce]'), {
  lang: 'zh', // 英文面板用 en
  current() {
    const v = editor.snapshot()
    if (!v) return null
    return {
      source: v.originalFile,
      version: JSON.stringify([v.layoutId, v.cropRect, v.previewJob || 'local']),
      image: v.selectedJpeg,
      framing: kit.ai?.framing[v.userChoiceIndex],
      activePreview: v.previewMode,
      data: v
    }
  },
  preview(result, item) {
    return editor.showPreview(result.image, result.job, result.mode, item.data)
  },
  async build(item) {
    return {name:'print.pdf', blob:await editor.makePdf(item.data)}
  }
})
editor.onChange(() => ui.refresh())
// 移除工具时调用 ui.destroy()
```

**当前作品 `current`。** `source` 是原始文件或稳定项目标识，决定用户买的单位。同一文件不同取景共用一次解锁时，保留原文件。各版本分别收费时，要让标识体现版本并向用户说明。`version` 记录付款时选择的布局、裁剪和预览结果。支付页返回后恢复同一份输入，没保留原图时请用户重选。

**展示结果 `preview`。** 只在用户确认后提交当前选中的 JPEG，最大 5 MB。产品端先去除无关元数据。预览返回一个图像 Blob 与任务信息。保持原图和选区 JPEG 不变，切换增强结果时更新版本和 `activePreview`，值为 `trial`、`paid` 或空。纯支付站可省略这一动作、图像和取景选项。

**创建文件 `build`。** 回调只构建文件。面板在构建前后核对账号和权益，两次通过后才触发保存。需要保密的高清文件应在服务器验证权益后发放，预览图请单独生成。不要把高清原件藏在页面里。

最后按 [接入清单](../INSTALL.md) 配置真实服务并核对回调。运行示例、通过本地测试或构建成功都不会自动部署。
