using BackupMonitor.Core.Enums;
using BackupMonitor.Infrastructure.Common;
using BackupMonitor.Infrastructure.Data;
using BackupMonitor.Infrastructure.Security;
using BackupMonitor.Shared.Models.Agent;
using Microsoft.EntityFrameworkCore;

namespace BackupMonitor.Infrastructure.Services;

/// <summary>Agent 配置同步服务（设计书 11.2）</summary>
public interface IAgentConfigService
{
    /// <summary>客户端当前应持有的最新配置版本。</summary>
    Task<long> GetRequiredVersionAsync(Guid clientId, CancellationToken ct = default);

    /// <summary>生成完整下发配置</summary>
    Task<AgentConfigResponse> GetConfigAsync(Guid clientId, long currentVersion, CancellationToken ct = default);
}

/// <summary>Agent 配置同步实现</summary>
public class AgentConfigService : IAgentConfigService
{
    private readonly AppDbContext _db;
    private readonly SystemSettingsProvider _settings;
    private readonly CommandSigner _signer;

    public AgentConfigService(AppDbContext db, SystemSettingsProvider settings, CommandSigner signer)
    {
        _db = db;
        _settings = settings;
        _signer = signer;
    }

    public async Task<long> GetRequiredVersionAsync(Guid clientId, CancellationToken ct = default) =>
        await ComputeVersionAsync(clientId, ct);

    /// <summary>
    /// 每个任务从 1 开始独立递增。求和才能让新增任务和低版本任务的修改都可见。
    /// 删除任务时把它的版本转入客户端修订号，避免回退。两部分必须在同一快照中读取。
    /// </summary>
    private Task<long> ComputeVersionAsync(Guid clientId, CancellationToken ct) =>
        _db.Clients
            .Where(c => c.Id == clientId)
            .Select(c => c.ConfigRevision + _db.BackupTasks
                .Where(t => t.ClientId == c.Id).Sum(t => t.ConfigVersion))
            .FirstOrDefaultAsync(ct);

    public async Task<AgentConfigResponse> GetConfigAsync(Guid clientId, long currentVersion, CancellationToken ct = default)
    {
        // 先读版本，避免并发编辑把旧任务列表标成最新，错过下一次心跳刷新。
        var version = await ComputeVersionAsync(clientId, ct);
        var tasks = await _db.BackupTasks.AsNoTracking()
            .Where(t => t.ClientId == clientId)
            .OrderBy(t => t.Priority).ThenBy(t => t.CreatedAt)
            .ToListAsync(ct);

        // 进了备份计划的任务由服务端计划驱动，它自己的扫描计划不再下发——
        // 两者都留着的话，同一个任务一天会跑两次（一次 Agent 按 cron 触发，一次计划驱动）。
        //
        // 只有**启用中**的计划才接管任务的扫描。停用计划时 backup_plan_items 是原样保留的，
        // 不看这个条件的话，停用计划 = 计划不再触发（PromoteDuePlansAsync 只推进 Enabled 的计划）
        // + 任务自己的 cron 也被抹掉，这些任务从此一次都不再备份，
        // 而且漏备份巡检看不见它们（它只认有 cron 的任务）。
        var plannedTaskIds = await _db.BackupPlanItems
            .Where(i => i.Task.ClientId == clientId && i.Plan.Enabled)
            .Select(i => i.TaskId)
            .ToListAsync(ct);

        var services = await _db.MonitoredServiceDefinitions
            .Where(d => d.ClientId == clientId && d.Enabled)
            .OrderBy(d => d.ServiceName)
            .ToListAsync(ct);

        var fingerprints = await LoadQuickFingerprintsAsync(tasks.Select(t => t.Id).ToList(), ct);

        var response = new AgentConfigResponse
        {
            Version = version,
            IssuedAt = DateTime.UtcNow,
            Tasks = tasks.Select(t => new AgentTaskConfigDto
            {
                TaskId = t.Id,
                Name = t.Name,
                ApplicationName = t.ApplicationName,
                SourcePath = t.SourcePath,
                RecognizerType = EnumMapping.ToSnakeCase(t.RecognizerType),
                TaskMode = EnumMapping.ToSnakeCase(t.TaskMode),
                Enabled = t.Enabled,
                ScanSchedule = plannedTaskIds.Contains(t.Id) ? null : t.ScanSchedule,
                ScheduleTimezone = t.ScheduleTimezone,
                StabilityIntervalSeconds = t.StabilityIntervalSeconds,
                MaxStabilityWaitSeconds = t.MaxStabilityWaitSeconds,
                BandwidthLimitKbps = t.BandwidthLimitKbps,
                ChunkSizeBytes = t.ChunkSizeBytes,
                MaxParallelChunks = t.MaxParallelChunks,
                MaxParallelFiles = t.MaxParallelFiles,
                MaxParallelHashes = t.MaxParallelHashes,
                RandomDelayMinutes = t.RandomDelayMinutes,
                RecognizerConfig = t.RecognizerConfig,
                ConfigVersion = t.ConfigVersion,
                LastQuickFingerprints = fingerprints.TryGetValue(t.Id, out var f) ? f : []
            }).ToList(),
            MonitoredServices = services.Select(d => new AgentMonitoredServiceDto
            {
                ServiceName = d.ServiceName,
                DisplayName = d.DisplayName,
                ExpectedState = EnumMapping.ToSnakeCase(d.ExpectedState),
                AlertOnMismatch = d.AlertOnMismatch
            }).ToList(),
            GlobalSettings = new AgentGlobalSettingsDto
            {
                HeartbeatIntervalSeconds = await _settings.GetIntAsync("heartbeat_interval_seconds", 60, ct),
                MaxConcurrentUploads = await _settings.GetIntAsync("max_concurrent_uploads", 2, ct),
                // 过渡期的预备指纹（R9）。空字符串按「不在过渡期」处理，
                // 让配置里干净地没有这个字段，而不是下发一个空串让 Agent 去分辨。
                NextServerCertificateFingerprint = NormalizeFingerprint(
                    await _settings.GetStringAsync(NextServerFingerprintKey, ct))
            }
        };

        // 配置签名（防篡改）；规范化逻辑与 Agent 共用，避免两端 JSON 漂移。
        response.Signature = _signer.SignConfig(response, clientId);

        return response;
    }

    /// <summary>
    /// 每个任务 / 业务单元最近一次候选备份集的 QuickFingerprint，供 Agent 的两段式扫描当基线。
    ///
    /// 取「最近一次预检」的那一条而不是「最近一次入库」的：基线要回答的是
    /// 「磁盘上这份和 Agent 上次看到的那份是不是同一个」，与它有没有传上来无关。
    ///
    /// 没有业务单元的候选归到 root，与 BackupScanner 拼 candidateKey 时的
    /// `businessUnit?.ExternalKey ?? "root"` 是同一个口径——两边对不上的话，
    /// 基线永远命中不了，两段式退化成每次都算全量哈希（慢，但不会答错）。
    /// </summary>
    private async Task<Dictionary<Guid, List<AgentUnitFingerprintDto>>> LoadQuickFingerprintsAsync(
        List<Guid> taskIds, CancellationToken ct)
    {
        if (taskIds.Count == 0)
            return [];

        var rows = await _db.CandidateBackupSets.AsNoTracking()
            .Where(c => taskIds.Contains(c.TaskId) && c.QuickFingerprint != null)
            .Select(c => new
            {
                c.TaskId,
                ExternalKey = c.BusinessUnit == null ? null : c.BusinessUnit.ExternalKey,
                c.QuickFingerprint,
                c.PrecheckedAt,
                c.UpdatedAt
            })
            .ToListAsync(ct);

        return rows
            .GroupBy(r => r.TaskId)
            .ToDictionary(
                g => g.Key,
                g => g
                    .GroupBy(r => string.IsNullOrWhiteSpace(r.ExternalKey) ? "root" : r.ExternalKey!)
                    .Select(unit => new AgentUnitFingerprintDto
                    {
                        ExternalKey = unit.Key,
                        QuickFingerprint = unit
                            .OrderByDescending(r => r.PrecheckedAt ?? r.UpdatedAt)
                            .ThenByDescending(r => r.UpdatedAt)
                            .First().QuickFingerprint!
                    })
                    .OrderBy(f => f.ExternalKey, StringComparer.Ordinal)
                    .ToList());
    }

    /// <summary>过渡期预备指纹的 system_settings 键（R9）。</summary>
    public const string NextServerFingerprintKey = "server_certificate_next_fingerprint";

    /// <summary>
    /// 指纹归一化：去掉冒号、空格，统一大写。
    /// 空串一律当成 null——「不在过渡期」和「过渡指纹是空字符串」必须是同一件事，
    /// 否则 Agent 那边要为一个空串专门写一条判断，而漏掉那条判断的后果是它去比对空指纹。
    /// </summary>
    private static string? NormalizeFingerprint(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;

        var cleaned = value.Replace(":", string.Empty).Replace(" ", string.Empty).Trim().ToUpperInvariant();
        return cleaned.Length == 0 ? null : cleaned;
    }
}
