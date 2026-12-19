using System;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class ScannerSetup
{
    const string Version = "1.0.53";
    const string Archive = "ZZZ-Scanner.Next-win-x64-self-contained.zip";
    const string Url = "https://github.com/ZztIsolation/ZZZ-Scanner.Next/releases/download/scanner-" + Version + "/" + Archive;
    const string Expected = "F1C651FE07B77A98F2581FD64C73A032B29F5A51CAE1252BE79909E2BAE84CD8";
    const long Bytes = 84966188;
    static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ZZZ-HP");
    static readonly string Cache = Path.Combine(Home, "Packages", Version);
    static readonly string Runtime = Path.Combine(Home, "Scanner", Version);
    static readonly string Helper = Path.Combine(Home, "ZZZ-HP-Scanner.exe");
    internal static readonly string ScannerPath = Path.Combine(Runtime, "ZZZ-Scanner.Next.exe");

    internal static bool CheckRuntime()
    {
        string zip = Path.Combine(Cache, "scanner.zip");
        if (!File.Exists(zip)) return false;
        using (var file = File.OpenRead(zip))
        using (var sha = SHA256.Create())
        {
            if (!Trusted(zip)) return false;
            using (var archive = new ZipArchive(file, ZipArchiveMode.Read))
            foreach (var entry in archive.Entries)
            {
                if (entry.Name.Length == 0) continue;
                var path = Path.Combine(Runtime, entry.FullName);
                if (!File.Exists(path)) return false;
                using (var expected = entry.Open())
                using (var actual = File.OpenRead(path))
                    if (!System.Linq.Enumerable.SequenceEqual(sha.ComputeHash(expected), sha.ComputeHash(actual)))
                        return false;
            }
        }
        return true;
    }

    static bool Trusted(string file)
    {
        if (!File.Exists(file) || new FileInfo(file).Length != Bytes) return false;
        using (var sha = SHA256.Create())
        using (var stream = File.OpenRead(file))
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "") == Expected;
    }

    internal static string Package(string cache, Action<string,int> update, CancellationToken cancel)
    {
        Directory.CreateDirectory(cache);
        string zip = Path.Combine(cache, "scanner.zip");
        if (Trusted(zip)) return zip;
        string offline = Path.Combine(Application.StartupPath, Archive);
        if (Trusted(offline)) { File.Copy(offline, zip, true); return zip; }
        string temp = Path.Combine(cache, Guid.NewGuid().ToString("N") + ".part");
        try
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var request = WebRequest.CreateHttp(Url);
            request.UserAgent = "ZZZ-HP-Scanner/1";
            request.Timeout = 60000;
            request.ReadWriteTimeout = 30000;
            update("正在获取扫描组件（约 81 MiB）…", 1);
            using (cancel.Register(request.Abort))
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var input = response.GetResponseStream())
            using (var output = File.Open(temp, FileMode.CreateNew, FileAccess.Write))
            {
                if (response.ResponseUri.Scheme != "https") throw new InvalidDataException("下载地址无效。");
                byte[] block = new byte[131072];
                int count, last = 0;
                while ((count = input.Read(block, 0, block.Length)) > 0)
                {
                    cancel.ThrowIfCancellationRequested();
                    if (output.Length + count > Bytes) throw new InvalidDataException("下载大小异常。");
                    output.Write(block, 0, count);
                    int percent = (int)(output.Length * 100 / Bytes);
                    if (percent > last)
                    {
                        update("正在下载扫描组件 · " + percent + "%", percent * 85 / 100);
                        last = percent;
                    }
                }
            }
            update("正在校验扫描组件…", 86);
            if (!Trusted(temp)) throw new InvalidDataException("扫描组件校验失败，已停止安装。");
            if (File.Exists(zip)) File.Replace(temp, zip, null);
            else File.Move(temp, zip);
            return zip;
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    static void Unpack(string zip, Action<string,int> update, CancellationToken cancel)
    {
        update("正在准备识别模型和运行环境…", 88);
        // Rebuild only the managed files on repair. Never remove the user's Scans directory.
        Directory.CreateDirectory(Runtime);
        using (var file = File.OpenRead(zip))
        {
            // Keep the package open and read-only between verification and extraction.
            if (!Trusted(zip)) throw new InvalidDataException("扫描组件校验失败。");
            using (var archive = new ZipArchive(file, ZipArchiveMode.Read))
            foreach (var entry in archive.Entries)
            {
                cancel.ThrowIfCancellationRequested();
                if (entry.Name.Length == 0) continue;
                var path = Path.GetFullPath(Path.Combine(Runtime, entry.FullName));
                if (!path.StartsWith(Runtime + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("扫描组件路径无效。");
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                entry.ExtractToFile(path, true);
            }
        }
    }

    internal static void Install(Action<string,int> update, CancellationToken cancel)
    {
        bool owns;
        using (var mutex = new Mutex(true, @"Local\ZZZ-HP-Scanner-Setup", out owns))
        {
            if (!owns) throw new InvalidOperationException("已有安装任务正在进行。");
            if (!Environment.Is64BitOperatingSystem) throw new PlatformNotSupportedException("需要 Windows x64。");
            Unpack(Package(Cache, update, cancel), update, cancel);
            cancel.ThrowIfCancellationRequested();
            string scanner = Path.Combine(Runtime, "ZZZ-Scanner.Next.exe");
            if (!File.Exists(scanner)) throw new InvalidDataException("扫描组件不完整。");
            update("正在启用网页唤起…", 98);
            if (!String.Equals(Application.ExecutablePath, Helper, StringComparison.OrdinalIgnoreCase))
                File.Copy(Application.ExecutablePath, Helper, true);
            using (var key = Registry.CurrentUser.CreateSubKey(DiscHelper.Scheme))
            {
                key.SetValue("", "URL:ZZZ-HP Scanner");
                key.SetValue("URL Protocol", "");
                key.SetValue("Scanner", scanner);
                using (var command = key.CreateSubKey(@"shell\open\command"))
                    command.SetValue("", "\"" + Helper + "\" \"%1\"");
            }
        }
    }

    internal static void Show()
    {
        using (var window = new Form { Text = "ZZZ-HP 扫盘助手", ClientSize = new Size(450, 155),
            StartPosition = FormStartPosition.CenterScreen, FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, MinimizeBox = false, AutoScaleMode = AutoScaleMode.Dpi })
        using (var cancel = new CancellationTokenSource())
        {
            var label = new Label { Left = 20, Top = 16, Width = 410, Height = 48, Text = "正在检查本机扫描组件…" };
            var bar = new ProgressBar { Left = 20, Top = 66, Width = 410, Height = 16 };
            var close = new Button { Left = 335, Top = 102, Width = 95, Height = 32, Text = "取消" };
            var remove = new Button { Left = 20, Top = 102, Width = 128, Height = 32, Text = "注销网页唤起", Visible = false };
            window.Controls.AddRange(new Control[]{label,bar,close,remove});
            bool running = true;
            close.Click += delegate { window.Close(); };
            remove.Click += delegate { Registry.CurrentUser.DeleteSubKeyTree(DiscHelper.Scheme, false); window.Close(); };
            window.FormClosing += delegate(object sender, FormClosingEventArgs e) {
                if (running) { e.Cancel = true; cancel.Cancel(); close.Enabled = false; }
            };
            window.Shown += async delegate {
                Action<string,int> update = (text, percent) => window.Invoke(new Action(delegate { label.Text = text; bar.Value = percent; }));
                try
                {
                    await Task.Run(() => Install(update, cancel.Token));
                    bar.Value = 100;
                    label.Text = "设置完成。回到驱动盘仓库，点击「开始扫描」。\n下载的安装文件可以删除。";
                    remove.Visible = true;
                }
                catch (Exception ex) { label.Text = "未能完成设置，请检查网络或关闭扫描器后重新运行。\n" + ex.Message; }
                running = false;
                close.Text = "关闭";
                if (cancel.IsCancellationRequested) window.Close();
            };
            Application.Run(window);
        }
    }
}
