# ZZZ-HP Windows 扫盘助手

在「驱动盘仓库 → OCR 扫盘 → 首次使用？安装助手」下载并运行一次助手。助手自动获取 [ZZZ-Scanner.Next 1.0.53](https://github.com/ZztIsolation/ZZZ-Scanner.Next/releases/tag/scanner-1.0.53) 的 Windows x64 自包含包（约 81 MiB），校验 SHA-256、解压、安装并注册网页唤起。无需手动选择扫描程序。

## 使用

1. 看到「设置完成」即可关闭安装窗口。助手和组件安装在 `%LOCALAPPDATA%\ZZZ-HP`，下载文件可以删除。只注册当前用户的 `HKCU\Software\Classes\zzz-hp-scan`。再次运行助手可修复安装，并可在完成后选择「注销网页唤起」。注销不会删除已有扫描文件。
2. 打开游戏中的驱动盘仓库，检查筛选条件。默认勾选「只扫满级盘」，请先按等级降序排列，扫描将在第一张未满 15 级的盘处停止，之前的结果仍可确认入库。取消勾选可扫描所有等级的 S 盘。在网页版仓库点「开始扫描」。允许浏览器打开应用和访问本地网络。助手每次显示请求来源，请核对完整地址，仅对自己刚发起的请求选择「允许并扫描」。陌生网站也可能请求唤起，务必拒绝。
3. 游戏权限较高时，Windows 会请求为本次扫描授权。只在自己刚发起扫描、确认程序是安装目录中的 ZZZ-HP-Scanner.exe 时允许。取消后不会导入，也可用普通权限启动游戏再试。扫描期间不要切换窗口或移动鼠标。按 F8 或点网页的「取消扫描」中止。扫描结束后回到网页核对结果，确认后才写入浏览器库存。上游将低等级识别标为实验性功能，请核对等级和词条。
4. 连接失败时检查浏览器权限、助手路径及本机 22359 端口占用。也可以直接运行独立版，再在仓库点击「导入 JSON」选择扫描文件。中断后不要将残缺结果视为完整仓库快照。

## 工作方式

- 首次安装固定使用上述发布版本及校验值。网络不可用时可将同一版本的 `ZZZ-Scanner.Next-win-x64-self-contained.zip` 原样放在安装文件旁。安装先校验缓存，再尝试同目录离线包，最后联网下载。未通过校验的包不会解压。安装与后续网页唤起分开，扫码登录不参与。

- 网页生成一次性随机标识，通过 `zzz-hp-scan://start/<标识>` 请求系统启动助手。助手只监听 `127.0.0.1:22359`，60 秒内等待同一标识的请求。允许 HTTPS 或本机回环来源，按请求显示来源并要求用户确认。此设计没有固定生产域名白名单。网页无法指定程序路径、命令行参数或任意文件。
- 单次连接先返回状态行，用户确认后默认执行 `--scan-once --rarities S --max-items 0`。默认请求路径带 `/max`，取消勾选后去掉该后缀并追加命令行参数 `--include-non15`。授权重试沿用同一选项。通过 `ZZZ_SCANNER_OUTPUT_ROOT` 隔离每次任务。优先读取本次 `Scans/HP-<随机目录>/<批次>/export.json`。若本次进程成功、报告成功且失败数为零、终止码为 non_level_15_stop，则允许读取该批次的 export.partial.json 并明确提示仅为部分扫描。其他残缺结果、非零退出、目录异常、缺失或超过 16 MiB 均拒绝回传。手动停止可能留下部分文件。扫描期间若网页断开，助手尝试结束自己启动的进程。单次最长一小时。
- 网页验证完整字节数后复用文件导入预览。进度和盘面只通过本机连接传递。网页接收结果后已有仓库版本检查仍生效。没有后台常驻服务。
- 普通进程失败时检查本次目录中的 `scan-once-result.json`。只有明确出现 `ScannerElevationRequiredException` 且 `Visited` 为零时才请求一次 Windows 授权。获得授权的单次工作进程不开网页端口，只从安装目录校验并启动固定扫描器，通过本机管道报告进度和结束状态。原助手从新的任务目录读取结果，拒绝授权、二次失败和中断均不再重试。调试时可在 `%LOCALAPPDATA%\ZZZ-HP\Scanner\1.0.53\Scans` 查找各次任务对应的日志。

## 构建与复核

在 Windows 上从仓库根执行 `./scanner-helper/build.ps1`，调用系统 .NET Framework 4.x 的 C# 编译器，输出前端公开下载文件 `zzz-hp/public/ZZZ-HP-Scanner.exe` 并打印 SHA-256。更新源码时应同步构建。此开发版本未签名。上游命令及输出目录依据 [Program.cs](https://github.com/ZztIsolation/ZZZ-Scanner.Next/blob/scanner-1.0.53/Program.cs) 与 [AppPaths.cs](https://github.com/ZztIsolation/ZZZ-Scanner.Next/blob/scanner-1.0.53/Core/AppPaths.cs)。

在 `zzz-hp/` 用 `npx vite-node scripts/test-local-disc-scanner.mjs` 检查流解析，`npx vite-node scripts/test-scanner-helper-windows.mjs` 在 Windows 临时目录编译模拟扫描器，使用真实本机连接检查助手及仓库。测试替代系统唤起、原生授权窗口和游戏，不写注册表。测试代码不编入下载版。
