using BackupMonitor.Core.Entities.Backup;
using BackupMonitor.Core.Enums;
using BackupMonitor.Infrastructure.Data;
using BackupMonitor.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace BackupMonitor.Infrastructure.Tests;

public sealed class BackupTaskTodoRulesTests
{
    private static readonly Func<BackupTask, bool> IsProblematic =
        BackupTaskTodoRules.ProblematicTaskPredicate.Compile();

    [Theory]
    [InlineData(PrecheckStatus.Passed)]
    [InlineData(PrecheckStatus.NoNewBackup)]
    [InlineData(PrecheckStatus.NotScanned)]
    public void 正常预检不会仅因扫描或成功时间久远而进入任务待办(PrecheckStatus status)
    {
        var oldTask = new BackupTask
        {
            Enabled = true,
            LastPrecheckStatus = status,
            LastScanAt = DateTime.UtcNow.AddDays(-10),
            LastSuccessAt = DateTime.UtcNow.AddDays(-20)
        };

        Assert.False(IsProblematic(oldTask));
    }

    [Theory]
    [InlineData(PrecheckStatus.StillChanging)]
    [InlineData(PrecheckStatus.RequiredFileMissing)]
    [InlineData(PrecheckStatus.SizeAbnormal)]
    [InlineData(PrecheckStatus.PathNotFound)]
    [InlineData(PrecheckStatus.AccessDenied)]
    [InlineData(PrecheckStatus.Failed)]
    public void 预检失败进入任务待办(PrecheckStatus status)
    {
        var task = new BackupTask { Enabled = true, LastPrecheckStatus = status };

        Assert.True(IsProblematic(task));
    }

    [Fact]
    public void 已停用任务不进入任务待办()
    {
        var task = new BackupTask { Enabled = false, LastPrecheckStatus = PrecheckStatus.PathNotFound };

        Assert.False(IsProblematic(task));
    }

    [Fact]
    public void 共用待办判定可翻译为PostgreSQL查询()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql("Host=localhost;Database=todo_rules;Username=test;Password=test")
            .Options;
        using var db = new AppDbContext(options);

        var sql = db.BackupTasks.AsNoTracking()
            .Where(BackupTaskTodoRules.ProblematicTaskPredicate)
            .ToQueryString();

        Assert.Contains("last_precheck_status", sql, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("enabled", sql, StringComparison.OrdinalIgnoreCase);
    }
}
