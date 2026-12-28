using Microsoft.Win32;

using System.Reflection;
using BackupMonitor.Shared.Discovery;
using BackupMonitor.Shared.Security;

namespace BackupMonitor.Agent.Setup;

internal sealed class SetupForm : Form
{
    private readonly TextBox _serverUrl = new();
    private readonly TextBox _displayName = new();
    private readonly TextBox _registrationToken = new();
    private readonly TextBox _expectedFingerprint = new();
    private readonly ComboBox _discoveredServers = new();
    private readonly Button _rescan = new();
    private readonly Button _advancedToggle = new();
    private readonly Control _advancedPanel;
    private readonly Label _status = new();
    private readonly ProgressBar _progress = new();
    private readonly Button _install = new();
    private readonly Button _uninstall = new();
    private readonly Button _stopService = new();
    private readonly Button _startService = new();
    private readonly Button _test = new();
    private readonly Button _cancel = new();
    private readonly AgentInstaller _installer = new();
    private readonly LanDiscoveryClient _discovery = new();
    private bool _busy;

    public SetupForm()
    {
        Text = "BackupMonitor Agent 安装";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(740, 560);
        MinimumSize = new Size(680, 500);
        FormBorderStyle = FormBorderStyle.Sizable;
        AutoScroll = true;
        ShowIcon = true;
        Icon = BrandIcon.ForWindow;

        var root = new TableLayoutPanel
        {
            Dock = DockStyle.Top,
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Padding = new Padding(28, 24, 28, 22),
            ColumnCount = 1,
            RowCount = 9
        };
        root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        Controls.Add(root);

        var title = new Label
        {
            // 版本号跟在标题后面：装之前就该看得见自己拿的是哪一版，
            // 而不是装完之后去 exe 的属性页里找。
            Text = $"安装 BackupMonitor Agent {SetupVersion()}",
            AutoSize = true,
            Font = new Font(Font.FontFamily, 18, FontStyle.Bold),
            Margin = new Padding(0, 0, 0, 6)
        };
        root.Controls.Add(title, 0, 0);

        var intro = new Label
        {
            Text = "安装程序会自动发现服务端并创建服务、配置托盘和自动登记；发现失败时才需要填写地址。",
            AutoSize = true,
            ForeColor = Color.DimGray,
            Margin = new Padding(0, 0, 0, 18)
        };
        root.Controls.Add(intro, 0, 1);

        root.Controls.Add(CreateField("服务端地址（自动发现失败时填写）", _serverUrl, "例如 https://192.168.1.20:5080"), 0, 2);
        root.Controls.Add(CreateField("客户端名称", _displayName, "默认使用当前电脑名称"), 0, 3);

        var discoveryRow = new FlowLayoutPanel
        {
            Dock = DockStyle.Top,
            AutoSize = true,
            WrapContents = false,
            Margin = new Padding(0, 0, 0, 12)
        };
        _discoveredServers.DropDownStyle = ComboBoxStyle.DropDownList;
        _discoveredServers.Width = 470;
        _discoveredServers.SelectedIndexChanged += (_, _) =>
        {
            if (_discoveredServers.SelectedItem is DiscoveredServer server)
                _serverUrl.Text = server.ApiAddress;
        };
        // 没有目标地址就不该让人点「安装 Agent」——点下去只会走到一个校验弹窗，
        // 而这一步真正缺的是「扫到服务端」或「手工填一个地址」。
        _serverUrl.TextChanged += (_, _) => UpdateInstallEnabled();
        _rescan.Text = "重新扫描";
        _rescan.AutoSize = true;
        _rescan.Click += async (_, _) => await DiscoverAsync();
        _advancedToggle.Text = "高级选项";
        _advancedToggle.AutoSize = true;
        _advancedToggle.Click += (_, _) => ToggleAdvanced();
        discoveryRow.Controls.Add(_discoveredServers);
        discoveryRow.Controls.Add(_rescan);
        discoveryRow.Controls.Add(_advancedToggle);
        root.Controls.Add(discoveryRow, 0, 4);

        var advanced = new TableLayoutPanel
        {
            ColumnCount = 1,
            RowCount = 2,
            AutoSize = true,
            AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Dock = DockStyle.Fill,
            Margin = new Padding(0)
        };
        advanced.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        advanced.Controls.Add(
            CreateField(
                "注册令牌（Secure 高级模式）",
                _registrationToken,
                "LAN 自动登记模式无需填写；仅在 Secure 模式下使用。" + Environment.NewLine),
            0,
            0);
        _registrationToken.UseSystemPasswordChar = true;
        advanced.Controls.Add(
            CreateField(
                "服务端证书指纹（可选，批量装机建议填写）",
                _expectedFingerprint,
                "在服务端安装器上点「查看服务端指纹」取得。填了就精确比对，装机时不再打扰你；"
                + Environment.NewLine
                + "留空则安装过程中会把指纹显示出来，由你与服务端屏幕逐段核对后确认。"),
            0,
            1);
        _advancedPanel = advanced;
        _advancedPanel.Visible = false;
        root.Controls.Add(_advancedPanel, 0, 5);

        _status.AutoSize = true;
        _status.ForeColor = Color.DimGray;
        _status.Text = "安装前会自动从服务端获取安全配置，请保持网络畅通。";
        _status.Margin = new Padding(0, 14, 0, 8);
        root.Controls.Add(_status, 0, 6);

        _progress.Dock = DockStyle.Fill;
        _progress.Height = 18;
        _progress.Style = ProgressBarStyle.Continuous;
        _progress.Minimum = 0;
        _progress.Maximum = 100;
        _progress.Value = 0;
        root.Controls.Add(_progress, 0, 7);

        var buttons = new FlowLayoutPanel
        {
            Dock = DockStyle.Bottom,
            FlowDirection = FlowDirection.RightToLeft,
            AutoSize = true,
            Margin = new Padding(0, 18, 0, 0)
        };
        _cancel.Text = "取消";
        _cancel.AutoSize = true;
        _cancel.DialogResult = DialogResult.Cancel;
        _cancel.Click += (_, _) => Close();

        _install.Text = "安装 Agent";
        _install.AutoSize = true;
        _install.Font = new Font(_install.Font, FontStyle.Bold);
        _install.Click += async (_, _) => await InstallAsync();

        _uninstall.Text = "卸载 Agent";
        _uninstall.AutoSize = true;
        _uninstall.Visible = false;
        _uninstall.Click += async (_, _) => await UninstallAsync();

        _stopService.Text = "停止服务";
        _stopService.AutoSize = true;
        _stopService.Visible = false;
        _stopService.Click += async (_, _) => await StopServiceAsync();

        _startService.Text = "启动服务";
        _startService.AutoSize = true;
        _startService.Visible = false;
        _startService.Click += async (_, _) => await StartServiceAsync();

        _test.Text = "测试连接";
        _test.AutoSize = true;
        _test.Click += async (_, _) => await TestConnectionAsync();

        buttons.Controls.Add(_cancel);
        buttons.Controls.Add(_uninstall);
        buttons.Controls.Add(_startService);
        buttons.Controls.Add(_stopService);
        buttons.Controls.Add(_install);
        buttons.Controls.Add(_test);
        root.Controls.Add(buttons, 0, 8);

        _install.Enabled = false;
        _test.Enabled = false;
        AcceptButton = _install;
        CancelButton = _cancel;
        Load += (_, _) => LoadDefaults();
        Load += (_, _) => UpdateMaintenanceState();
        Load += async (_, _) => await DiscoverAsync();
    }

    private Control CreateField(string labelText, TextBox input, string hint)
    {
        var wrap = new TableLayoutPanel
        {
            Dock = DockStyle.Top,
            ColumnCount = 1,
            RowCount = 3,
            AutoSize = true,
            Margin = new Padding(0, 0, 0, 12)
        };
        wrap.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        var label = new Label
        {
            Text = labelText,
            AutoSize = true,
            Font = new Font(Font.FontFamily, 9, FontStyle.Bold),
            Margin = new Padding(0, 0, 0, 4)
        };
        input.Dock = DockStyle.Top;
        input.Height = 28;
        input.Margin = new Padding(0, 0, 0, 3);
        input.Font = new Font(Font.FontFamily, 10);
        var hintLabel = new Label
        {
            Text = hint,
            AutoSize = true,
            ForeColor = Color.Gray,
            Font = new Font(Font.FontFamily, 8),
            Margin = new Padding(0)
        };
        wrap.Controls.Add(label, 0, 0);
        wrap.Controls.Add(input, 0, 1);
        wrap.Controls.Add(hintLabel, 0, 2);
        return wrap;
    }

    private void LoadDefaults()
    {
        _displayName.Text = Environment.MachineName;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\BackupMonitor\AgentSetup");
            // 不再预填 https://127.0.0.1:5080：客户端机器上本机几乎不可能是服务端，
            // 这个「看着有效」的默认值会让安装按钮在什么都没扫到时依然可点。
            _serverUrl.Text = key?.GetValue("ServerUrl") as string ?? string.Empty;
        }
        catch
        {
            _serverUrl.Text = string.Empty;
        }
        _serverUrl.SelectAll();
        _serverUrl.Focus();
        UpdateInstallEnabled();
    }

    private async Task TestConnectionAsync()
    {
        if (!TryReadInputs(out var serverUrl, out _, out _))
            return;

        SetBusy(true, "正在测试服务端连接…");
        try
        {
            await _installer.GetBootstrapAsync(serverUrl, CancellationToken.None);
            SetStatus("连接成功，可以开始安装。", Color.DarkGreen, 0);
            MessageBox.Show(this, "服务端连接成功，安全配置可用。", "连接成功", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        catch (Exception ex)
        {
            SetStatus("连接失败：" + ex.Message, Color.Firebrick, 0);
            MessageBox.Show(this, ex.Message, "无法连接服务端", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            SetBusy(false);
        }
    }

    private async Task DiscoverAsync()
    {
        _rescan.Enabled = false;
        _discoveredServers.Enabled = false;
        SetStatus("正在扫描局域网 BackupMonitor Server…", Color.DimGray, 2);
        try
        {
            var servers = await _discovery.DiscoverAsync(TimeSpan.FromSeconds(10), CancellationToken.None);
            _discoveredServers.Items.Clear();
            foreach (var server in servers)
                _discoveredServers.Items.Add(server);

            _discoveredServers.DisplayMember = nameof(DiscoveredServer.DisplayName);
            if (servers.Count == 1)
            {
                _discoveredServers.SelectedIndex = 0;
                SetStatus("已发现 1 台服务端，可以直接安装。", Color.DarkGreen, 5);
            }
            else if (servers.Count > 1)
            {
                _serverUrl.Clear();
                SetStatus($"已发现 {servers.Count} 台服务端，请选择目标。", Color.DarkOrange, 5);
            }
            else
            {
                SetStatus(
                    HasServerTarget()
                        ? "未发现服务端；将使用上方填写的地址安装。"
                        : "未发现服务端；请在上方手工填写服务端地址后再安装。",
                    Color.DarkOrange,
                    5);
            }
        }
        catch (Exception ex)
        {
            SetStatus("自动发现失败，请手工填写服务端地址：" + ex.Message, Color.DarkOrange, 5);
        }
        finally
        {
            _rescan.Enabled = true;
            _discoveredServers.Enabled = true;
            UpdateInstallEnabled();
        }
    }

    /// <summary>
    /// 带外核对关卡：把本次连接实际使用的服务端证书指纹亮给操作员，由人来判断
    /// 对面是不是真服务端。自签名证书没有公共 CA 背书，这个判断计算机做不了——
    /// 中间人可以让「响应体里的指纹」和「实际出示的证书」自洽。
    ///
    /// 默认按钮设为「否」：这种确认框最大的风险是被顺手点掉。
    /// </summary>
    private Task<bool> ConfirmServerFingerprintAsync(string fingerprint)
    {
        var choice = MessageBox.Show(
            this,
            "请与服务端安装器上「查看服务端指纹」显示的值逐段核对："
            + Environment.NewLine + Environment.NewLine
            + CertificateFingerprint.ToDisplayBlock(fingerprint)
            + Environment.NewLine + Environment.NewLine
            + "完全一致才点「是」。"
            + Environment.NewLine
            + "不一致说明这条连接可能已被他人接管，请点「否」并联系管理员。"
            + Environment.NewLine + Environment.NewLine
            + "提示：在「高级选项」里预先填入指纹，可免去每台机器的人工核对。",
            "核对服务端证书指纹",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2);

        return Task.FromResult(choice == DialogResult.Yes);
    }

    private async Task InstallAsync()
    {
        if (!TryReadInputs(out var serverUrl, out var displayName, out var registrationToken))
            return;

        var progress = new Progress<InstallProgress>(item => SetStatus(item.Message, Color.DimGray, item.Percent));
        SetBusy(true, "正在准备安装…");
        try
        {
            await _installer.InstallAsync(
                serverUrl,
                displayName,
                registrationToken,
                _expectedFingerprint.Text,
                SelectedDiscoveredInstanceId(serverUrl),
                ConfirmServerFingerprintAsync,
                progress,
                CancellationToken.None);
            SetStatus("安装完成，正在自动登记并上线。", Color.DarkGreen, 100);
            MessageBox.Show(
                this,
                "BackupMonitor Agent 已安装并启动。\n\n安装器已提交自动登记，服务端上线后会在客户端页面显示这台电脑。",
                "安装完成",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information);
            Close();
            UpdateMaintenanceState();
        }
        catch (Exception ex)
        {
            SetStatus("安装失败：" + ex.Message, Color.Firebrick, 0);
            MessageBox.Show(this, ex.Message, "安装失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            SetBusy(false);
        }
    }

    private async Task UninstallAsync()
    {
        var choice = MessageBox.Show(
            this,
            "将停止并删除 BackupMonitor Agent 服务、托盘自启动和客户端文件。\n\n选择“是”同时删除客户端运行数据和本地证书；选择“否”保留运行数据；选择“取消”放弃。",
            "卸载 Agent",
            MessageBoxButtons.YesNoCancel,
            MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2);
        if (choice == DialogResult.Cancel)
            return;

        SetBusy(true, "正在卸载 Agent…");
        try
        {
            await _installer.UninstallAsync(choice == DialogResult.Yes, CancellationToken.None);
            SetStatus("Agent 已卸载。", Color.DarkGreen, 100);
            MessageBox.Show(this, "Agent 服务、托盘自启动和安装文件已移除。", "卸载完成", MessageBoxButtons.OK, MessageBoxIcon.Information);
            UpdateMaintenanceState();
        }
        catch (Exception ex)
        {
            SetStatus("卸载失败：" + ex.Message, Color.Firebrick, 0);
            MessageBox.Show(this, ex.Message, "卸载失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            SetBusy(false);
        }
    }

    private void UpdateMaintenanceState()
    {
        var installed = AgentInstaller.IsInstalled();
        _uninstall.Visible = installed;
        _stopService.Visible = installed;
        _startService.Visible = installed;
        _install.Text = installed ? "修复/重新安装" : "安装 Agent";
        if (installed)
            SetStatus(
                $"检测到已安装的 Agent（服务{AgentInstaller.GetServiceStatusText()}），可启停服务、修复/重新安装或卸载。",
                Color.DimGray, _progress.Value);
    }

    /// <summary>
    /// 停止 Agent 服务。停掉之后这台机器的备份就没人看着了，所以要确认；
    /// 但这个按钮必须有——现场要做磁盘维护、要临时腾带宽、要排查是不是 Agent
    /// 影响了业务软件时，不该逼着人去 services.msc 里找一个服务名。
    /// </summary>
    private async Task StopServiceAsync()
    {
        var answer = MessageBox.Show(
            this,
            "停止后这台机器将不再扫描、预检和上传备份，服务端会把它记为离线，直到重新启动服务。"
            + Environment.NewLine + Environment.NewLine
            + "确定要停止 Agent 服务吗？",
            "停止 Agent 服务",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning,
            MessageBoxDefaultButton.Button2);
        if (answer != DialogResult.Yes)
            return;

        SetBusy(true, "正在停止 Agent 服务…");
        try
        {
            await Task.Run(() => _installer.StopService());
            SetStatus($"Agent 服务已停止（当前{AgentInstaller.GetServiceStatusText()}）。", Color.DimGray, _progress.Value);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, ex.Message, "停止失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            SetBusy(false);
            UpdateMaintenanceState();
        }
    }

    private async Task StartServiceAsync()
    {
        SetBusy(true, "正在启动 Agent 服务…");
        try
        {
            await Task.Run(() => _installer.StartService());
            SetStatus($"Agent 服务已启动（当前{AgentInstaller.GetServiceStatusText()}）。", Color.DimGray, _progress.Value);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, ex.Message, "启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            SetBusy(false);
            UpdateMaintenanceState();
        }
    }

    private bool TryReadInputs(out string serverUrl, out string displayName, out string registrationToken)
    {
        serverUrl = _serverUrl.Text.Trim().TrimEnd('/');
        displayName = string.IsNullOrWhiteSpace(_displayName.Text) ? Environment.MachineName : _displayName.Text.Trim();
        registrationToken = _registrationToken.Text.Trim();

        if (!Uri.TryCreate(serverUrl, UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            MessageBox.Show(this, "请输入有效的 HTTP 或 HTTPS 服务端地址。", "输入不完整", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            _serverUrl.Focus();
            return false;
        }

        return true;
    }

    /// <summary>
    /// 本次安装的目标地址对应的发现实例 ID（方案 C 的锚点来源之一）。
    ///
    /// 只有列表里选中的那台、且地址栏没被人再改过时才返回它：选完服务端又手工
    /// 改了地址，说明用户装的已经不是列表里那台，把上一台的实例 ID 带下去
    /// 会让安装器拿一个不相干的值去和服务端自报的实例 ID 做比对。
    /// </summary>
    private string? SelectedDiscoveredInstanceId(string serverUrl)
    {
        if (_discoveredServers.SelectedItem is not DiscoveredServer server)
            return null;

        return string.Equals(server.ApiAddress.TrimEnd('/'), serverUrl, StringComparison.OrdinalIgnoreCase)
            ? server.InstanceId
            : null;
    }

    /// <summary>
    /// 有没有一个可以安装到的服务端：扫到并选中，或者人工填了一个合法地址。
    /// </summary>
    private bool HasServerTarget()
    {
        var text = _serverUrl.Text.Trim().TrimEnd('/');
        return Uri.TryCreate(text, UriKind.Absolute, out var uri)
            && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps);
    }

    private void UpdateInstallEnabled()
    {
        var ready = !_busy && HasServerTarget();
        _install.Enabled = ready;
        _test.Enabled = ready;
    }

    private void ToggleAdvanced()
    {
        _advancedPanel.Visible = !_advancedPanel.Visible;
        _advancedToggle.Text = _advancedPanel.Visible ? "隐藏高级选项" : "高级选项";
    }

    private void SetBusy(bool busy, string? message = null)
    {
        _serverUrl.Enabled = !busy;
        _displayName.Enabled = !busy;
        _registrationToken.Enabled = !busy && _advancedPanel.Visible;
        _expectedFingerprint.Enabled = !busy && _advancedPanel.Visible;
        _discoveredServers.Enabled = !busy;
        _rescan.Enabled = !busy;
        _advancedToggle.Enabled = !busy;
        _busy = busy;
        UpdateInstallEnabled();
        _uninstall.Enabled = !busy;
        _stopService.Enabled = !busy;
        _startService.Enabled = !busy;
        if (message is not null)
            SetStatus(message, Color.DimGray, busy ? Math.Max(1, _progress.Value) : _progress.Value);
        UseWaitCursor = busy;
    }

    private void SetStatus(string message, Color color, int percent)
    {
        _status.Text = message;
        _status.ForeColor = color;
        _progress.Value = Math.Clamp(percent, 0, 100);
    }

    /// <summary>
    /// 安装器自己的版本，也就是它将要装下去的那一版客户端——两者随同一次构建产出。
    /// </summary>
    private static string SetupVersion()
    {
        var assembly = Assembly.GetExecutingAssembly();
        var version = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
            ?? assembly.GetName().Version?.ToString(3);
        return string.IsNullOrWhiteSpace(version) ? "" : "v" + version.Split('+')[0];
    }

}
