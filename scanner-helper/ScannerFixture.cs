// Compile as a separate console test entry point. Never bundled with the Windows helper.
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class ScannerFixture
{
    public static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--test-download")
        {
            var cache = Path.Combine(Path.GetTempPath(), "hp-ocr-network-" + Guid.NewGuid().ToString("N"));
            try
            {
                var package = ScannerSetup.Package(cache, delegate {}, CancellationToken.None);
                Console.WriteLine("Verified cold download: " + new FileInfo(package).Length);
                return 0;
            }
            catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
        }
        if (args.Length == 2 && args[0] == "serve" &&
            System.Text.RegularExpressions.Regex.IsMatch(args[1], @"\A[a-f0-9]{64}\z"))
        {
            DiscHelper.Serve(args[1], Process.GetCurrentProcess().MainModule.FileName,
                (origin, client) => origin == "http://localhost:5173" && Environment.GetEnvironmentVariable("FIXTURE_MODE") != "deny");
            return 0;
        }
        if (String.Join(" ",args) != "--scan-once --rarities S --max-items 0") return 3;
        var mode = Environment.GetEnvironmentVariable("FIXTURE_MODE");
        string root = Environment.GetEnvironmentVariable("ZZZ_SCANNER_OUTPUT_ROOT");
        if (String.IsNullOrEmpty(root)) return 4;
        Directory.CreateDirectory(root);
        File.WriteAllText(Path.Combine(root, "pid.txt"), Process.GetCurrentProcess().Id.ToString());
        Console.WriteLine("progress=fixture; completed=1; failed=0");
        Thread.Sleep(mode=="slow" ? 30000 : 1500);
        if (mode=="empty") return 0;
        string dir = Directory.CreateDirectory(Path.Combine(root,"fixture")).FullName;
        File.WriteAllText(Path.Combine(dir,"export.json"),
          @"[{""序号"":1,""名称"":""折枝剑歌"",""槽位"":1,""品质"":""S"",""等级"":15,""最大等级"":15,""主属性"":{""生命值"":2200},""副属性"":[{""攻击力"":""6%""},{""暴击率"":""4.8%""},{""暴击伤害"":""14.4%""},{""攻击力"":38}]}]");
        return mode=="failed" ? 1 : 0;
    }
}
