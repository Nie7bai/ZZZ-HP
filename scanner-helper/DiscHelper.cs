using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class DiscHelper
{
    const string Scheme = @"Software\Classes\zzz-hp-scan";
    const string ScannerName = "ZZZ-Scanner.Next.exe";
    const int Port = 22359;
    const string Title = "ZZZ-HP 扫盘助手";
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        try
        {
            if (args.Length == 0) { Configure(); return; }
            if (args.Length != 1) return;
            var match = Regex.Match(args[0], @"\Azzz-hp-scan://start/([a-f0-9]{64})/?\z");
            if (!match.Success) return;
            using (var key = Registry.CurrentUser.OpenSubKey(Scheme))
            {
                if (key != null) Serve(match.Groups[1].Value, key.GetValue("Scanner") as string, Confirm);
            }
        }
        catch (SocketException) { MessageBox.Show("本机连接不可用，请检查是否已有扫描任务。", Title); }
        catch (Exception ex) { MessageBox.Show(ex.Message, Title); }
    }

    static void Configure()
    {
        var choice = MessageBox.Show("是：选择已解压的 " + ScannerName + " 并为当前用户注册 zzz-hp-scan 链接。请保留助手和扫描器的位置。\n\n否：移除本助手的链接注册。", Title, MessageBoxButtons.YesNoCancel);
        if (choice == DialogResult.Cancel) return;
        if (choice == DialogResult.No)
        {
            Registry.CurrentUser.DeleteSubKeyTree(Scheme, false);
            MessageBox.Show("已移除网页唤起设置。", Title);
            return;
        }
        using (var dialog = new OpenFileDialog { Filter = "ZZZ-Scanner.Next|" + ScannerName, Title = "选择可信的独立扫描器" })
        {
            if (dialog.ShowDialog() != DialogResult.OK) return;
            if (!ValidScanner(dialog.FileName)) throw new InvalidOperationException("请选择本地完整解压的 " + ScannerName);
            using (var key = Registry.CurrentUser.CreateSubKey(Scheme))
            {
                key.SetValue("", "URL:ZZZ-HP Scanner");
                key.SetValue("URL Protocol", "");
                key.SetValue("Scanner", dialog.FileName);
                using (var command = key.CreateSubKey(@"shell\open\command"))
                    command.SetValue("", "\"" + Application.ExecutablePath + "\" \"%1\"");
            }
        }
        MessageBox.Show("设置完成。返回驱动盘仓库，点击「开始扫描」。", Title);
    }

    static bool ValidScanner(string path)
    {
        return !String.IsNullOrEmpty(path) && Regex.IsMatch(path, @"^[a-zA-Z]:\\") &&
            Path.GetFileName(path).Equals(ScannerName, StringComparison.OrdinalIgnoreCase) && File.Exists(path);
    }

    // One short-lived listener per browser launch. No API for paths, CLI flags or saved scans.
    internal static void Serve(string ticket, string scanner, Func<string,TcpClient,bool> confirm)
    {
        var listener = new TcpListener(IPAddress.Loopback, Port);
        listener.ExclusiveAddressUse = true;
        listener.Start();
        var deadline = Stopwatch.StartNew();
        try
        {
            while (deadline.Elapsed.TotalSeconds < 60)
            {
                if (!listener.Pending()) { Thread.Sleep(40); continue; }
                using (var client = listener.AcceptTcpClient())
                {
                    client.ReceiveTimeout = 1500;
                    client.SendTimeout = 5000;
                    var stream = client.GetStream();
                    bool accepted = false;
                    try
                    {
                        var headers = ReadHeaders(stream);
                        string request = "/v1/" + ticket + " HTTP/1.1\r\n";
                        bool preflight = headers.StartsWith("OPTIONS " + request, StringComparison.Ordinal);
                        if (!preflight && !headers.StartsWith("POST " + request, StringComparison.Ordinal)) continue;
                        var origins = Regex.Matches(headers, @"(?im)^Origin: (https?://[a-z0-9.-]+(?::[0-9]+)?)\r$");
                        if (origins.Count != 1 || !Regex.IsMatch(headers, @"(?im)^Host: 127\.0\.0\.1:22359\r$")) continue;
                        string origin = origins[0].Groups[1].Value;
                        Uri uri;
                        if (!Uri.TryCreate(origin, UriKind.Absolute, out uri) || (uri.Scheme != "https" && !uri.IsLoopback)) continue;
                        // Deliver the first progress line without waiting for browser MIME sniffing.
                        Write(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n" +
                            "Access-Control-Allow-Origin: " + origin + "\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Private-Network: true\r\n\r\n");
                        if (preflight) continue;
                        accepted = true;
                        listener.Stop();
                        Write(stream, "confirm\n");
                        if (!ValidScanner(scanner)) { Write(stream, "missing\n"); return; }
                        if (!confirm(origin, client)) { Write(stream, "cancel\n"); return; }
                        if (!Disconnected(client)) Scan(client, scanner);
                        return;
                    }
                    catch (IOException) { if (accepted) return; }
                    catch (SocketException) { if (accepted) return; }
                }
            }
        }
        finally { listener.Stop(); }
    }

    static string ReadHeaders(NetworkStream stream)
    {
        byte[] buffer = new byte[16384];
        int size = 0;
        var timer = Stopwatch.StartNew();
        while (size < buffer.Length && timer.Elapsed.TotalSeconds < 3)
        {
            int n = stream.Read(buffer, size, buffer.Length - size);
            if (n == 0) break;
            size += n;
            string text = Encoding.ASCII.GetString(buffer, 0, size);
            int end = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            if (end >= 0) return text.Substring(0, end + 2);
        }
        return "";
    }

    static void Write(NetworkStream stream, string text)
    {
        var data = Utf8.GetBytes(text);
        stream.Write(data, 0, data.Length);
    }

    static bool Disconnected(TcpClient client)
    {
        return client.Client.Poll(0, SelectMode.SelectRead) && client.Available == 0;
    }

    static bool Confirm(string origin, TcpClient client)
    {
        using (var form = new Form { Text = Title, ClientSize = new Size(490, 182), TopMost = true,
            StartPosition = FormStartPosition.CenterScreen, FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, MinimizeBox = false, AutoScaleMode = AutoScaleMode.Dpi })
        using (var timer = new System.Windows.Forms.Timer { Interval = 300 })
        {
            form.Controls.Add(new Label { Left = 18, Top = 15, Width = 460, Text = "仅允许你信任的仓库网页读取本次扫描结果，请核对地址。" });
            form.Controls.Add(new TextBox { Left = 18, Top = 41, Width = 450, ReadOnly = true, Text = origin });
            form.Controls.Add(new Label { Left = 18, Top = 78, Width = 460, Height = 46,
                Text = "请先打开游戏驱动盘仓库。扫描将占用鼠标和前台窗口。\n按 F8 中止。取消或关闭网页不会导入数据。" });
            var cancel = new Button { Left = 249, Top = 132, Width = 90, Height = 32, Text = "取消", DialogResult = DialogResult.Cancel };
            form.Controls.Add(cancel);
            form.CancelButton = cancel;
            form.Controls.Add(new Button { Left = 350, Top = 132, Width = 118, Height = 32, Text = "允许并扫描", DialogResult = DialogResult.OK });
            var clock = Stopwatch.StartNew();
            timer.Tick += delegate {
                if (clock.Elapsed.TotalSeconds > 90 || Disconnected(client)) form.Close();
            };
            timer.Start();
            return form.ShowDialog() == DialogResult.OK;
        }
    }

    [DllImport("user32.dll")]
    static extern short GetAsyncKeyState(int key);

    static void Scan(TcpClient client, string scanner)
    {
        var stream = client.GetStream();
        string directory = Path.GetDirectoryName(scanner);
        string root = Path.Combine(directory, "Scans", "HP-" + Guid.NewGuid().ToString("N"));
        var start = new ProcessStartInfo(scanner, "--scan-once --rarities S --max-items 0") {
            UseShellExecute = false, WorkingDirectory = directory, CreateNoWindow = true,
            RedirectStandardOutput = true
        };
        start.EnvironmentVariables["ZZZ_SCANNER_OUTPUT_ROOT"] = root;
        using (var process = new Process { StartInfo = start })
        {
            int completed = 0;
            process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                if (e.Data == null) return;
                var match = Regex.Match(e.Data, @"\bcompleted=(\d{1,6})\b");
                if (match.Success) Interlocked.Exchange(ref completed, Int32.Parse(match.Groups[1].Value));
            };
            try { process.Start(); }
            catch (System.ComponentModel.Win32Exception) { Write(stream, "launch-error\n"); return; }
            try
            {
                process.BeginOutputReadLine();
                var timer = Stopwatch.StartNew();
                var heartbeat = Stopwatch.StartNew();
                Write(stream, "progress 0\n");
                while (!process.WaitForExit(75))
                {
                    if (Disconnected(client)) return;
                    if (GetAsyncKeyState((int)Keys.F8) < 0 || timer.Elapsed.TotalHours >= 1)
                    {
                        Write(stream, "cancel\n");
                        return;
                    }
                    if (heartbeat.ElapsedMilliseconds >= 1000)
                    {
                        Write(stream, "progress " + Volatile.Read(ref completed) + "\n");
                        heartbeat.Restart();
                    }
                }
                if (process.ExitCode != 0)
                {
                    Write(stream, process.ExitCode == 73 ? "busy\n" : "failed\n");
                    return;
                }
                var dirs = Directory.Exists(root) ? Directory.GetDirectories(root) : new string[0];
                if (dirs.Length != 1) { Write(stream, "no-export\n"); return; }
                var file = new FileInfo(Path.Combine(dirs[0], "export.json"));
                if (!file.Exists || file.Length == 0 || file.Length > 16777216 ||
                    (file.Attributes & FileAttributes.ReparsePoint) != 0)
                { Write(stream, "no-export\n"); return; }
                var data = File.ReadAllBytes(file.FullName);
                Write(stream, "result " + data.Length + "\n");
                stream.Write(data, 0, data.Length);
            }
            finally
            {
                try { if (!process.HasExited) process.Kill(); }
                catch (InvalidOperationException) { }
            }
        }
    }
}
