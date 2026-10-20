using System.Linq.Expressions;
using BackupMonitor.Core.Entities.Backup;
using BackupMonitor.Core.Enums;

namespace BackupMonitor.Infrastructure.Services;

/// <summary>
/// 任务预检异常的唯一查询规则。计划逾期由 MissedBackupWorker 按任务或备份计划及其宽限期产生告警，
/// 不应再由待办页按固定的扫描/成功时间重复推断。
/// </summary>
public static class BackupTaskTodoRules
{
    private static readonly PrecheckStatus[] HealthyStatuses =
        [PrecheckStatus.Passed, PrecheckStatus.NoNewBackup, PrecheckStatus.NotScanned];

    public static Expression<Func<BackupTask, bool>> ProblematicTaskPredicate { get; } =
        task => task.Enabled
            && task.LastPrecheckStatus.HasValue
            && !HealthyStatuses.Contains(task.LastPrecheckStatus.Value);
}
