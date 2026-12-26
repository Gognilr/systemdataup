using System.IO.Compression;
using System.Security.AccessControl;
using System.Security.Principal;
using BackupMonitor.Server.Setup;

namespace BackupMonitor.Infrastructure.Tests;

/// <summary>
/// 在独立临时目录调用 Windows 管理台。只覆盖读取配置和本地文件预检，
/// 包中没有可恢复的密钥或数据库，不需要运行中的服务、PostgreSQL 或安装包。
/// </summary>
public sealed class ServerMaintenanceSmokeTests : IDisposable
{
    private readonly DirectoryInfo _root = Directory.CreateTempSubdirectory("BackupMonitor.Maintenance.");
    private readonly ServerMaintenance _maintenance = new();
    private string Install => Path.Combine(_root.FullName, "Install");
    private string Data => Path.Combine(_root.FullName, "Data");
    private string Package => Path.Combine(_root.FullName, "test.bmbp");

    public ServerMaintenanceSmokeTests()
    {
        Directory.CreateDirectory(Install);
        // Reproduce an isolated install directory. A shared TEMP can have custom
        // inherited rules which Windows won't allow the importer to canonicalize.
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        using var identity = WindowsIdentity.GetCurrent();
        acl.AddAccessRule(new FileSystemAccessRule(identity.User!, FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
        new DirectoryInfo(Data).Create(acl);
    }

    public void Dispose() => _root.Delete(recursive: true);

    [Fact]
    public void GetInstalledApiPort_ReadsInstalledHttpsEndpoint()
    {
        File.WriteAllText(Path.Combine(Install, "appsettings.Turnkey.json"), """
            { "Kestrel": { "Endpoints": { "Https": { "Url": "https://localhost:15443" } } } }
            """);

        Assert.Equal(15443, _maintenance.GetInstalledApiPort(Install));
    }

    [Fact]
    public async Task ExportBackupPackage_MissingCertificate_PreservesPreviousPackage()
    {
        File.WriteAllText(Path.Combine(Data, "server-secrets.json"), "{}");
        File.WriteAllText(Path.Combine(Data, "client-ca.pfx"), "test-ca");
        File.WriteAllText(Package, "previous-package");

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _maintenance.ExportBackupPackageAsync(Install, Data, Package, CancellationToken.None));

        Assert.Contains("server-certificate.pfx", error.Message);
        Assert.Equal("previous-package", File.ReadAllText(Package));
    }

    [Theory]
    [InlineData("server-secrets.json")]
    [InlineData("client-ca.pfx")]
    [InlineData("server-certificate.pfx")]
    public async Task ExportBackupPackage_RefusesToOverwriteLiveMaterial(string targetName)
    {
        File.WriteAllText(Path.Combine(Data, "server-secrets.json"), "{}");
        File.WriteAllText(Path.Combine(Data, "client-ca.pfx"), "test-ca");
        File.WriteAllText(Path.Combine(Data, "server-certificate.pfx"), "test-tls");
        var target = Path.Combine(Data, targetName);
        var original = File.ReadAllBytes(target);

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _maintenance.ExportBackupPackageAsync(Install, Data, target, CancellationToken.None));

        Assert.Contains("不能覆盖", error.Message);
        Assert.Equal(original, File.ReadAllBytes(target));
    }

    [Fact]
    public async Task ImportBackupPackage_MissingPackage_StopsBeforeReadingLocalSecrets()
    {
        var error = await Assert.ThrowsAsync<FileNotFoundException>(() =>
            _maintenance.ImportBackupPackageAsync(Install, Data, Package, CancellationToken.None));

        Assert.Equal(Package, error.FileName);
        Assert.Empty(Directory.EnumerateFileSystemEntries(Data));
    }

    [Theory]
    [InlineData(null, "manifest.json")]
    [InlineData("""{"FormatVersion":999}""", "999")]
    public async Task ImportBackupPackage_RejectsInvalidManifest_AndRemovesWorkspace(
        string? manifest, string expectedReason)
    {
        const string localSecrets = """{"PostgresPassword":"fictional-test-value"}""";
        var secretsPath = Path.Combine(Data, "server-secrets.json");
        File.WriteAllText(secretsPath, localSecrets);
        using (var zip = ZipFile.Open(Package, ZipArchiveMode.Create))
        {
            if (manifest is not null)
            {
                using var writer = new StreamWriter(zip.CreateEntry("manifest.json").Open());
                writer.Write(manifest);
            }
        }

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            _maintenance.ImportBackupPackageAsync(Install, Data, Package, CancellationToken.None));

        Assert.Contains(expectedReason, error.Message);
        Assert.Equal(secretsPath, Assert.Single(Directory.EnumerateFileSystemEntries(Data)));
        Assert.Equal(localSecrets, File.ReadAllText(secretsPath));
    }
}
