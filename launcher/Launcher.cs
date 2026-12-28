using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("Transcript Trimmer Batch")]
[assembly: AssemblyDescription("Batch Silero VAD & OpenRouter Audio Transcript Trimmer")]
[assembly: AssemblyProduct("Transcript Trimmer Batch")]
[assembly: AssemblyVersion("1.0.1.0")]
[assembly: AssemblyFileVersion("1.0.1.0")]

internal static class Program
{
    private const int ATTACH_PARENT_PROCESS = -1;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AttachConsole(int dwProcessId);

    [STAThread]
    private static int Main(string[] args)
    {
#if CONSOLE_CLI
        bool isHeadlessBatch = true;
        if (args.Length == 0)
        {
            args = new[] { "--help" };
        }
#else
        bool isHeadlessBatch = false;
        foreach (string arg in args)
        {
            if (string.Equals(arg, "--batch", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(arg, "--help", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(arg, "-h", StringComparison.OrdinalIgnoreCase))
            {
                isHeadlessBatch = true;
                break;
            }
        }

        if (isHeadlessBatch)
        {
            AttachConsole(ATTACH_PARENT_PROCESS);
        }
#endif

        try
        {
            string rootDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string electronExe = Path.Combine(rootDir, "node_modules", "electron", "dist", "electron.exe");
            string mainBundle = Path.Combine(rootDir, "dist-electron", "main.js");
            string rendererIndex = Path.Combine(rootDir, "dist", "index.html");

            if (!File.Exists(electronExe))
            {
                string msg = "Electron runtime was not found at:\n" + electronExe + "\n\nPlease run 'npm install' in the project folder first.";
                if (isHeadlessBatch) Console.Error.WriteLine(msg);
                else MessageBox.Show(msg, "Transcript Trimmer Batch", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }

            if (!File.Exists(mainBundle) || !File.Exists(rendererIndex))
            {
                var buildInfo = new ProcessStartInfo
                {
                    FileName = "cmd.exe",
                    Arguments = "/c npm run build",
                    WorkingDirectory = rootDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardError = true
                };

                using (var buildProc = Process.Start(buildInfo))
                {
                    string err = buildProc.StandardError.ReadToEnd();
                    buildProc.WaitForExit();
                    if (buildProc.ExitCode != 0)
                    {
                        string msg = "Failed to build Transcript Trimmer Batch before launching:\n\n" + err;
                        if (isHeadlessBatch) Console.Error.WriteLine(msg);
                        else MessageBox.Show(msg, "Transcript Trimmer Batch", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return buildProc.ExitCode;
                    }
                }
            }

            var argBuilder = new StringBuilder(".");
            foreach (string arg in args)
            {
                if (!string.IsNullOrWhiteSpace(arg))
                {
                    argBuilder.Append(" \"");
                    argBuilder.Append(arg.Replace("\"", "\\\""));
                    argBuilder.Append("\"");
                }
            }

            var startInfo = new ProcessStartInfo
            {
                FileName = electronExe,
                Arguments = argBuilder.ToString(),
                WorkingDirectory = rootDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = isHeadlessBatch,
                RedirectStandardError = isHeadlessBatch
            };

            var proc = Process.Start(startInfo);
            if (isHeadlessBatch && proc != null)
            {
                proc.OutputDataReceived += (s, e) => { if (e.Data != null) Console.Out.WriteLine(e.Data); };
                proc.ErrorDataReceived += (s, e) => { if (e.Data != null) Console.Error.WriteLine(e.Data); };
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                proc.WaitForExit();
                return proc.ExitCode;
            }
            return 0;
        }
        catch (Exception ex)
        {
            string msg = "Could not launch Transcript Trimmer Batch:\n\n" + ex.Message;
            if (isHeadlessBatch) Console.Error.WriteLine(msg);
            else MessageBox.Show(msg, "Transcript Trimmer Batch", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
