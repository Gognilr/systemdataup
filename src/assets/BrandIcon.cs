using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace BackupMonitor;

internal static class BrandIcon
{
    // Pinned owner for the process lifetime; a single-file publish needs no loose ICO.
    private static readonly Stream Stream = typeof(BrandIcon).Assembly.GetManifestResourceStream("BackupMonitor.Brand.ico")
        ?? throw new InvalidOperationException("Missing embedded brand icon.");
    internal static readonly Icon ForWindow = new(Stream, 32, 32);
    private static readonly Icon Small = LoadSmall();

    private static Icon LoadSmall()
    {
        Stream.Position = 0;
        return new Icon(Stream, 16, 16);
    }

    internal static Icon WithStatus(Color color)
    {
        using var bitmap = new Bitmap(16, 16);
        using (var graphics = Graphics.FromImage(bitmap))
        using (var brush = new SolidBrush(color))
        using (var border = new Pen(Color.White, 1))
        {
            graphics.Clear(Color.Transparent);
            graphics.DrawIconUnstretched(Small, new Rectangle(0, 0, 16, 16));
            // Keep the existing runtime colour distinct from the brand accent.
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.FillEllipse(brush, 9, 9, 6, 6);
            graphics.DrawEllipse(border, 9, 9, 6, 6);
        }
        var handle = bitmap.GetHicon();
        try
        {
            using var icon = Icon.FromHandle(handle);
            return (Icon)icon.Clone();
        }
        finally { DestroyIcon(handle); }
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr handle);
}
