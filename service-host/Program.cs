using System.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

var builder = Host.CreateApplicationBuilder(args);

builder.Services.AddWindowsService(options =>
{
    options.ServiceName = "EnterpriseITNetworkManagerService";
});

builder.Services.AddHostedService<BackendServiceSupervisor>();

var host = builder.Build();
await host.RunAsync();

public sealed class BackendServiceSupervisor(ILogger<BackendServiceSupervisor> logger) : BackgroundService
{
    private readonly string _installDir = ResolveInstallDir();
    private readonly string _dataDir = ResolveDataDir();
    private Process? _serverProc;
    private Process? _workerProc;

    private static string ResolveInstallDir()
    {
        var baseDir = AppContext.BaseDirectory;
        // Binary lives in <InstallDir>\resources\runtime\service\EITServiceHost.exe
        foreach (var candidate in new[]
        {
            Path.GetFullPath(Path.Combine(baseDir, "..")),
            Path.GetFullPath(baseDir),
            Path.GetFullPath(Path.Combine(baseDir, "..", "..")),
        })
        {
            if (File.Exists(Path.Combine(candidate, "node", "node.exe"))) return candidate;
        }
        return Path.GetFullPath(Path.Combine(baseDir, ".."));
    }

    private static string ResolveDataDir()
    {
        var envDir = Environment.GetEnvironmentVariable("EIT_DATA_DIR");
        if (!string.IsNullOrWhiteSpace(envDir)) return Path.GetFullPath(envDir);
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "EnterpriseITNetworkManager");
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var nodeExe = Path.Combine(_installDir, "node", "node.exe");
        var appDir = Path.Combine(_installDir, "app");
        var serverJs = Path.Combine(appDir, "server.js");
        var workerJs = Path.Combine(appDir, "scripts", "worker.cjs");
        var logDir = Path.Combine(_dataDir, "logs");
        Directory.CreateDirectory(logDir);
        var hostLog = Path.Combine(logDir, "service-host.log");
        await File.AppendAllTextAsync(hostLog, $"[{DateTimeOffset.Now:O}] EITServiceHost starting. InstallDir={_installDir} DataDir={_dataDir}\n", stoppingToken);

        logger.LogInformation("EITServiceHost starting. InstallDir={InstallDir}, DataDir={DataDir}", _installDir, _dataDir);

        if (!File.Exists(nodeExe) || !File.Exists(serverJs))
        {
            var errMsg = $"Missing bundled Node runtime ({nodeExe}) or Next.js standalone server ({serverJs})";
            await File.AppendAllTextAsync(hostLog, $"[{DateTimeOffset.Now:O}] ERROR: {errMsg}\n", stoppingToken);
            logger.LogError("{Message}", errMsg);
            return;
        }

        // Apply pending safe migrations on startup before serving requests
        var migrateJs = Path.Combine(appDir, "scripts", "migrate-standalone.cjs");
        if (File.Exists(migrateJs))
        {
            var migExit = await RunOneShotNodeAsync(nodeExe, migrateJs, appDir, logDir, stoppingToken);
            if (migExit != 0)
            {
                await File.AppendAllTextAsync(hostLog, $"[{DateTimeOffset.Now:O}] ERROR: Pre-flight migration exited with code {migExit}\n", stoppingToken);
                logger.LogError("Database pre-flight migration exited with code {Code}.", migExit);
                return;
            }
        }

        var serverTask = SuperviseChildAsync("NextServer", nodeExe, serverJs, appDir, Path.Combine(logDir, "server-service.log"), p => _serverProc = p, stoppingToken);
        var workerTask = File.Exists(workerJs)
            ? SuperviseChildAsync("BackgroundWorker", nodeExe, workerJs, appDir, Path.Combine(logDir, "worker-service.log"), p => _workerProc = p, stoppingToken)
            : Task.CompletedTask;

        await Task.WhenAll(serverTask, workerTask);
    }

    private Dictionary<string, string> BuildRuntimeEnv()
    {
        var env = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var envFile = Path.Combine(_dataDir, "config", ".env.production");
        if (File.Exists(envFile))
        {
            foreach (var raw in File.ReadAllLines(envFile))
            {
                var line = raw.Trim();
                if (string.IsNullOrEmpty(line) || line.StartsWith('#')) continue;
                var eq = line.IndexOf('=');
                if (eq <= 0) continue;
                var key = line[..eq].Trim();
                var val = line[(eq + 1)..].Trim().Trim('"');
                env[key] = val;
            }
        }

        env["NODE_ENV"] = "production";
        env["EIT_DESKTOP_MODE"] = "WINDOWS_SERVICE";
        env["EIT_INSTALL_MODE"] = "SERVER_SERVICE";
        env["EIT_DATA_DIR"] = _dataDir;
        if (!env.ContainsKey("DATABASE_PATH"))
        {
            env["DATABASE_PATH"] = Path.Combine(_dataDir, "database", "endpoint-manager.sqlite");
        }
        if (!env.ContainsKey("PORT")) env["PORT"] = "3443";
        if (!env.ContainsKey("HOSTNAME")) env["HOSTNAME"] = "127.0.0.1";
        return env;
    }

    private async Task<int> RunOneShotNodeAsync(string nodeExe, string scriptPath, string workDir, string logDir, CancellationToken ct)
    {
        var psi = CreateNodePsi(nodeExe, scriptPath, workDir);
        using var proc = Process.Start(psi);
        if (proc == null) return -1;
        var outTask = proc.StandardOutput.ReadToEndAsync(ct);
        var errTask = proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);
        var stdOut = await outTask;
        var stdErr = await errTask;
        if (!string.IsNullOrWhiteSpace(stdOut) || !string.IsNullOrWhiteSpace(stdErr))
        {
            await File.AppendAllTextAsync(
                Path.Combine(logDir, "migrate-service.log"),
                $"[{DateTimeOffset.UtcNow:O}] exit={proc.ExitCode}\n{stdOut}\n{stdErr}\n",
                ct);
        }
        return proc.ExitCode;
    }

    private ProcessStartInfo CreateNodePsi(string nodeExe, string scriptPath, string workDir)
    {
        var psi = new ProcessStartInfo
        {
            FileName = nodeExe,
            Arguments = $"\"{scriptPath}\"",
            WorkingDirectory = workDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        psi.Environment.Remove("ELECTRON_RUN_AS_NODE");
        foreach (var kv in BuildRuntimeEnv())
        {
            psi.Environment[kv.Key] = kv.Value;
        }
        return psi;
    }

    private async Task SuperviseChildAsync(
        string label,
        string nodeExe,
        string scriptPath,
        string workDir,
        string logFile,
        Action<Process?> assignProc,
        CancellationToken stoppingToken)
    {
        var rapidFailures = new Queue<DateTimeOffset>();
        while (!stoppingToken.IsCancellationRequested)
        {
            Process? proc = null;
            try
            {
                var psi = CreateNodePsi(nodeExe, scriptPath, workDir);
                proc = Process.Start(psi);
                assignProc(proc);
                if (proc == null) throw new InvalidOperationException($"Unable to start {label}");

                _ = PipeLogsAsync(proc, logFile, stoppingToken);
                await proc.WaitForExitAsync(stoppingToken);

                if (stoppingToken.IsCancellationRequested) break;

                var now = DateTimeOffset.UtcNow;
                rapidFailures.Enqueue(now);
                while (rapidFailures.Count > 0 && now - rapidFailures.Peek() > TimeSpan.FromMinutes(3))
                {
                    rapidFailures.Dequeue();
                }

                if (rapidFailures.Count >= 6)
                {
                    logger.LogError("{Label} exceeded 6 restarts in 3 minutes (exit={Code}). Stopping supervisor safely.", label, proc.ExitCode);
                    break;
                }

                var delaySeconds = Math.Min(60, rapidFailures.Count * 5);
                logger.LogWarning("{Label} exited unexpectedly with code {Code}; restarting in {Delay}s.", label, proc.ExitCode, delaySeconds);
                await Task.Delay(TimeSpan.FromSeconds(delaySeconds), stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Error supervising {Label}. Retrying in 10s.", label);
                await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);
            }
            finally
            {
                if (stoppingToken.IsCancellationRequested)
                {
                    TerminateProc(proc);
                }
                assignProc(null);
                proc?.Dispose();
            }
        }
    }

    private static async Task PipeLogsAsync(Process proc, string logFile, CancellationToken ct)
    {
        try
        {
            await using var writer = new StreamWriter(new FileStream(logFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) { AutoFlush = true };
            var t1 = PumpStreamAsync(proc.StandardOutput, writer, ct);
            var t2 = PumpStreamAsync(proc.StandardError, writer, ct);
            await Task.WhenAll(t1, t2);
        }
        catch { /* best effort logging */ }
    }

    private static async Task PumpStreamAsync(StreamReader reader, StreamWriter writer, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(ct);
            if (line == null) break;
            await writer.WriteLineAsync($"[{DateTimeOffset.Now:O}] {line}");
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        logger.LogInformation("EITServiceHost stopping cleanly...");
        await base.StopAsync(cancellationToken);
        TerminateProc(_serverProc);
        TerminateProc(_workerProc);
    }

    private static void TerminateProc(Process? proc)
    {
        if (proc == null) return;
        try
        {
            if (!proc.HasExited) proc.Kill(entireProcessTree: true);
        }
        catch { }
    }
}
