using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Security.Principal;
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
    internal const string Scheme = @"Software\Classes\zzz-hp-scan";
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
            if (args.Length == 0) { ScannerSetup.Show(); return; }
            if (args.Length == 1 && args[0] == "--install")
            {
                try { ScannerSetup.Install(delegate {}, CancellationToken.None); }
                catch (Exception error) { Console.Error.WriteLine(error.Message); Environment.ExitCode = 1; }
                return;
            }
            if (args.Length == 2 && args[0] == "--scan-worker" && Regex.IsMatch(args[1], @"\A[a-f0-9]{32}\z"))
            {
                RunWorker(args[1], ScannerSetup.ScannerPath, ScannerSetup.CheckRuntime);
                return;
            }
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

    static bool ValidScanner(string path)
    {
        return !String.IsNullOrEmpty(path) && Regex.IsMatch(path, @"^[a-zA-Z]:\\") &&
            Path.GetFileName(path).Equals(ScannerName, StringComparison.OrdinalIgnoreCase) && File.Exists(path);
    }

    // One short-lived listener per browser launch. No API for paths, CLI flags or saved scans.
    internal static void Serve(string ticket, string scanner, Func<string,TcpClient,bool> confirm, Func<string,Process> launch = null)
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
                        string path = "/v1/" + ticket;
                        bool maxOnly = headers.StartsWith("POST " + path + "/max HTTP/1.1\r\n", StringComparison.Ordinal)
                            || headers.StartsWith("OPTIONS " + path + "/max HTTP/1.1\r\n", StringComparison.Ordinal);
                        string request = path + (maxOnly ? "/max" : "") + " HTTP/1.1\r\n";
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
                        if (!Disconnected(client)) Scan(client, scanner, launch ?? LaunchWorker, maxOnly);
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
            form.Controls.Add(new Label { Left = 18, Top = 78, Width = 460, Height = 52,
                Text = "请打开游戏驱动盘仓库。扫描会占用鼠标和前台，F8 停止。\n若游戏权限较高，Windows 会请求本次扫描授权。" });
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

    static string JobRoot(string scanner, string id)
    {
        return Path.Combine(Path.GetDirectoryName(scanner), "Scans", "HP-" + id);
    }

    internal static string Failure(string root)
    {
        var dirs = Directory.Exists(root) ? Directory.GetDirectories(root) : new string[0];
        if (dirs.Length != 1) return "failed";
        var report = new FileInfo(Path.Combine(dirs[0], "scan-once-result.json"));
        if (!report.Exists || report.Length > 65536) return "failed";
        var text = File.ReadAllText(report.FullName);
        if (text.Contains("ScannerElevationRequiredException") &&
            Regex.IsMatch(text, @"""Visited""\s*:\s*0\s*[,}]")) return "permission";
        return "failed";
    }

    static Process LaunchWorker(string id)
    {
        return Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--scan-worker " + id) {
            UseShellExecute = true, Verb = "runas"
        });
    }

    // Only the one-shot worker needs Windows consent. No HTTP listener or path arguments there.
    internal static void RunWorker(string id, string scanner, Func<bool> verify)
    {
        using (var pipe = new NamedPipeClientStream(".", "ZZZ-HP-" + id, PipeDirection.InOut,
            PipeOptions.Asynchronous, TokenImpersonationLevel.Identification))
        {
            pipe.Connect(5000);
            int scope = pipe.ReadByte(); // 1 = all S discs, 2 = stop at first non-15
            if (scope != 1 && scope != 2) return;
            var ended = pipe.ReadAsync(new byte[1], 0, 1);
            using (var writer = new StreamWriter(pipe, Utf8) { AutoFlush = true })
            {
                if (!verify()) { writer.WriteLine("integrity"); return; }
                if (ended.IsCompleted) return;
                writer.WriteLine(RunOnce(scanner, JobRoot(scanner,id), () => ended.IsCompleted, writer.WriteLine, scope == 2));
            }
        }
    }

    static string Retry(TcpClient client, string id, Func<string,Process> launch, bool maxOnly)
    {
        using (var pipe = new NamedPipeServerStream("ZZZ-HP-" + id, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
        {
            var connection = pipe.BeginWaitForConnection(null, null);
            Process worker;
            try { worker = launch(id); }
            catch (System.ComponentModel.Win32Exception ex) { return ex.NativeErrorCode == 1223 ? "uac-cancel" : "permission"; }
            if (worker == null) return "permission";
            using (worker)
            {
                if (!connection.AsyncWaitHandle.WaitOne(8000)) return "permission";
                pipe.EndWaitForConnection(connection);
                if (Disconnected(client)) return "cancel";
                pipe.WriteByte((byte)(maxOnly ? 2 : 1));
                using (var reader = new StreamReader(pipe, Utf8))
                {
                    while (true)
                    {
                        var read = reader.ReadLineAsync();
                        while (!read.IsCompleted)
                        {
                            if (Disconnected(client)) return "cancel";
                            Thread.Sleep(80);
                        }
                        string line = read.GetAwaiter().GetResult();
                        if (line == null) return "permission";
                        if (!Regex.IsMatch(line, @"^progress [0-9]{1,6}$")) return line;
                        Write(client.GetStream(), line + "\n");
                    }
                }
            }
        }
    }

    static void Scan(TcpClient client, string scanner, Func<string,Process> launch, bool maxOnly)
    {
        var stream = client.GetStream();
        string root = JobRoot(scanner, Guid.NewGuid().ToString("N"));
        var result = RunOnce(scanner, root, () => Disconnected(client), line => Write(stream,line+"\n"), maxOnly);
        if (result == "permission" && !Disconnected(client))
        {
            string id = Guid.NewGuid().ToString("N");
            root = JobRoot(scanner, id);
            Write(stream, "elevation\n");
            result = Retry(client, id, launch, maxOnly);
        }
        if (result != "ok") { Write(stream, result + "\n"); return; }
        var dirs = Directory.Exists(root) ? Directory.GetDirectories(root) : new string[0];
        if (dirs.Length != 1) { Write(stream, "no-export\n"); return; }
        var file = new FileInfo(Path.Combine(dirs[0], "export.json"));
        // The CLI can exit successfully on a level boundary but still mark its output partial.
        if (!file.Exists && StoppedAtLevel(dirs[0]))
        {
            file = new FileInfo(Path.Combine(dirs[0], "export.partial.json"));
            Write(stream, "level-stop\n");
        }
        if (!file.Exists || file.Length == 0 || file.Length > 16777216 ||
            (file.Attributes & FileAttributes.ReparsePoint) != 0)
        { Write(stream, "no-export\n"); return; }
        var data = File.ReadAllBytes(file.FullName);
        Write(stream, "result " + data.Length + "\n");
        stream.Write(data, 0, data.Length);
    }

    internal static bool StoppedAtLevel(string dir)
    {
        var report = new FileInfo(Path.Combine(dir, "scan-once-result.json"));
        var log = Path.Combine(dir, "scan.log");
        if (!report.Exists || report.Length > 65536 || !File.Exists(log)) return false;
        string text = File.ReadAllText(report.FullName);
        if (!Regex.IsMatch(text, @"""Success""\s*:\s*true\s*[,}]") ||
            !Regex.IsMatch(text, @"""Failed""\s*:\s*0\s*[,}]")) return false;
        string terminal = null;
        foreach (var line in File.ReadLines(log))
            if (line.Contains("SCAN_TERMINAL:")) terminal = line;
        return terminal != null && terminal.Contains("terminationCode=non_level_15_stop,");
    }

    static string RunOnce(string scanner, string root, Func<bool> stopped, Action<string> progress, bool maxOnly)
    {
        string directory = Path.GetDirectoryName(scanner);
        string arguments = "--scan-once --rarities S --max-items 0" + (maxOnly ? "" : " --include-non15");
        var start = new ProcessStartInfo(scanner, arguments) {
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
            catch (System.ComponentModel.Win32Exception) { return "launch-error"; }
            try
            {
                process.BeginOutputReadLine();
                var timer = Stopwatch.StartNew();
                var heartbeat = Stopwatch.StartNew();
                progress("progress 0");
                while (!process.WaitForExit(75))
                {
                    if (stopped() || GetAsyncKeyState((int)Keys.F8) < 0 || timer.Elapsed.TotalHours >= 1)
                        return "cancel";
                    if (heartbeat.ElapsedMilliseconds >= 1000)
                    {
                        progress("progress " + Volatile.Read(ref completed));
                        heartbeat.Restart();
                    }
                }
                if (process.ExitCode == 73) return "busy";
                return process.ExitCode == 0 ? "ok" : Failure(root);
            }
            finally
            {
                try { if (!process.HasExited) process.Kill(); }
                catch (InvalidOperationException) { }
            }
        }
    }
}
