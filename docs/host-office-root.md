# 宿主双列表 Tab 根页面

根目录 `HostOfficeRoot.txt` 是可复制的 Vue 2.6.14 / Element UI 2.15 单文件组件，不接入本系统
Vue 3 路由，也不改变 API、协作、转换服务或数据库。宿主应已全局安装 Element UI 及其 CSS。

## 接入

1. 将 `HostOfficeRoot.txt` 保存为宿主的 `HostOfficeRoot.vue`，将已有 `HostOfficeHome.txt` 保存为
   同目录 `HostOfficeHome.vue`。也可自行修改 import 路径。
2. 在根组件中取消旧列表 import 的注释，并换成真实路径，例如：

   ```js
   import HostLegacyList from '@/views/documents/index.vue'
   ```

   **同时删除 `const HostLegacyList = null`。** 旧组件未知，项目没有伪造旧列表；未配置时第二个
   Tab 显示接入提示。需要传入 props 时填写 `legacyListProps`。
3. 宿主原文档菜单路由改为加载 `HostOfficeRoot.vue`；旧列表作为组件嵌入，不需要 iframe 或额外窗口。
   若旧列表只在 `beforeRouteEnter` 中加载数据，需由宿主调整为可嵌入的组件初始化方式；Tab 不会
   为子组件触发路由进入钩子。旧列表依赖的路由参数、Vuex、权限和接口仍属于宿主。
4. `HostOfficeHome.vue` 的用户 ID 接入点、同源代理、Cookie 和 AUTH_MODE 沿用原有配置，见
   [宿主登录](./host-login.md) 和根目录 `host-office-nginx.txt`。根组件自身不调用登录接口。

## 切换与布局

- 默认打开“协作文档”，另一个 Tab 为“原文档列表”。两者渲染实际 Vue 组件。
- 使用 `lazy + v-if`，不使用 keep-alive：切走销毁，回切重新创建。不会在后台保留隐藏的列表实例；
  筛选、分页、滚动位置等临时状态不缓存。旧列表自己的轮询和监听器仍需在其销毁钩子中清理。
- 协作页回切时按原逻辑重新调用 host-login 和列表接口；已有有效同身份 Cookie/Session 的复用
  仍由 API 负责，不因 Tab 而主动退出登录或清 Cookie。
- 新建、导入、重命名、成员权限提交期间，拒绝切走协作 Tab 并显示提示；普通列表读取、初始化
  或失败状态允许切走，由既有 Home 生命周期取消请求和忽略迟到结果。
- 页面导航或根组件销毁仍可能发生于写请求期间；取消 HTTP 不代表服务端回滚，不自动重放操作。
- 顶部 Tab 固定；Office 侧栏和外层不随文档列表滚动，旧列表在自己的面板内滚动。样式只限定在
  `host-office-root` 下，不修改宿主 body、全局 Element UI 主题或原 `HostOfficeHome.txt`。
- 父容器须有明确高度，默认 `height="100%"`。如果宿主顶部占 120px，可以在宿主模板中使用：

  ```html
  <host-office-root height="calc(100vh - 120px)" />
  ```

  120px 是示例，应替换为实际合计高度。也可以由宿主父容器设置高度后使用默认值。

## 验证

执行 `npm run verify:host-root`，使用真实 Vue 2.6.14 / Element UI 2.15.14 和 Chromium；复用
首页测试的固定版本运行时缓存，或由 `HOST_OFFICE_TEST_RUNTIME_DIR` 离线提供四个运行时资源。
测试挂载现有 Home 的真实组件；HTTP 响应及宿主旧列表是显式测试夹具，不修改 MySQL/对象存储，
也不冒充实际宿主旧页面验收。覆盖延迟挂载、配置提示、Tab 切换与销毁、旧页 props、重复切换、
写入保护、读取取消、迟到弹窗、登录失败和容器滚动/高度。截图位于
`test-results/host-office-root/office.png`。实际旧列表路径由用户配置后，仍需在内网宿主验收。

本轮 13 项通过；原首页真实 MySQL/API 回归 `npm run verify:host-home` 的 16 项通过，
前后端类型检查及生产构建通过。四服务镜像、生产依赖与原 Home 页面源码未改动；测试脚本
抽取共享的固定版本 Vue 2/Element UI 运行时加载工具，避免将 Vue 2 安装进 Vue 3 工作区。
