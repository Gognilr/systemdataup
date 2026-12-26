using System.Runtime.InteropServices;

namespace BackupMonitor.Infrastructure.Common;

/// <summary>按目录所在的卷查询服务账户可见空间。缺目录时不能改查上级盘符。</summary>
internal static class VolumeCapacity
{
    public static (long FreeBytes, long TotalBytes)? Read(string directory)
    {
        if (!Path.IsPathFullyQualified(directory) || !Directory.Exists(directory))
            return null;

        var full = Path.GetFullPath(directory);
        long free, total;
        if (OperatingSystem.IsWindows())
        {
            // DriveInfo 在 Windows 上取盘符根，会漏掉挂载到 NTFS 子目录的卷。
            // UNC 路径也要求结尾的目录分隔符。
            if (!Path.EndsInDirectorySeparator(full))
                full += Path.DirectorySeparatorChar;
            if (!GetDiskFreeSpaceEx(full, out free, out total, out _))
                return null;
        }
        else
        {
            // Unix DriveInfo 对传入的目录调用 statfs，保留容器的挂载点。
            var drive = new DriveInfo(full);
            free = drive.AvailableFreeSpace;
            total = drive.TotalSize;
        }

        return total > 0 && free >= 0 && free <= total ? (free, total) : null;
    }

    [DllImport("kernel32.dll", EntryPoint = "GetDiskFreeSpaceExW", ExactSpelling = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetDiskFreeSpaceEx(string directory, out long available, out long total, out long free);
}
