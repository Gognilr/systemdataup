/* 保留策略 · 显式绑定与跟随默认是两种不同的任务范围。 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import {
  esc, fmtDT, tableHtml, emptyState, toast, confirmModal, formModal, openModal, actBtn
} from '../ui.js';
import { loading, syncInFlightButtons } from '../app.js';
import { can, isCurrent, mountDuty, position, repaint, failure } from '../duty.js';
import { mapLimited, readTask } from './schedule-scope.js';
import { read, allPages } from './storage-scope.js';

const resource = 'retention-policies';
const counts = [
  ['keepLastCount','最近'], ['keepWeeklyCount','周'], ['keepMonthlyCount','月'], ['keepYearlyCount','年']
];
const known = n => Number.isSafeInteger(n) && n >= 0;
const bound = row => known(row.boundTaskCount) ? row.boundTaskCount : '未知';
const applies = row => `显式绑定 ${bound(row)} 个任务${row.isDefault ? '，另含跟随默认的任务' : ''}`;

function rules(row) {
  const parts = counts.filter(([key]) => row[key] > 0).map(([key, label]) => label + ' ' + row[key] + ' 份');
  return parts.length ? parts.join(' · ') : '缺少保留规则，清理时每单元兜底保留最新一份';
}

function policyTable(items) {
  const def = items.find(row => row.isDefault);
  const editable = can('backups.manage');
  const columns = [
    {l:'策略 / 作用范围', render: row => `<b>${esc(row.name)}</b> ${row.isDefault ? '<span class="status status--busy pill">默认</span>' : ''}
      <span class="sub">${esc(applies(row))}</span>`},
    {l:'每个业务单元保留', render: row => esc(rules(row))},
    {l:'最短保护', render: row => row.minimumRetentionDays === 0 ? '按份数' : known(row.minimumRetentionDays) ? row.minimumRetentionDays + ' 天' : '未知'},
    {l:'回收站', render: row => row.recycleBinDays > 0 ? esc(row.recycleBinDays) + ' 天' : '期限异常'},
    {l:'更新时间', render: row => row.updatedAt ? fmtDT(row.updatedAt) : '未知'}
  ];
  if (editable || can('tasks.read')) columns.push({l:'操作', render: row => {
    const button = (label, action, allowed = true, why = '') => actBtn({
      label, action, view:'retention', id:row.id, allowed, why, cls:action === 'del' ? 'danger' : ''
    });
    const links = [];
    if (can('tasks.read')) links.push(button('适用任务','scope'));
    if (editable) {
      links.push(button('设为默认','setdefault', !row.isDefault, '已是默认策略'));
      links.push(button('编辑','edit'));
      links.push(button('删除','del', !row.isDefault && row.boundTaskCount === 0,
        row.isDefault ? '请先切换默认策略' : '请先核对并解除任务绑定'));
    }
    return `<div class="duty-actions">${links.join('')}</div>`;
  }});
  return `<section class="card policy-intro">
    <header>${def ? `<h2>默认策略　${esc(def.name)}</h2>` : '<h2 class="cell-warn">未配置默认策略</h2>'}
    <span class="hint">${def ? '未指定策略的任务在下轮清理时跟随默认' : '未指定策略的任务跳过版本保留计算'}</span></header>
    <div class="policy-steps">
      <div><b>保留可用版本</b><p>各业务单元分别计算，最近、周、月、年取并集，最短保护期内额外保留。</p></div>
      <div><b>移入回收站</b><p>跳过锁定及受恢复保护的版本。回收期内可还原，文件仍占用空间。</p></div>
      <div><b>到期清理</b><p>后台再次核对保护和仓库根后尝试物理删除。无清理预览，实际释放量未知。</p></div>
    </div>
    <details data-rules><summary data-focus="policy-rules">清理与保护条件</summary>
      <p>按上传时间选各周期内的最新一份，已隔离版本不参与。停用任务仍可参与计算。未过期的保留锁、版本锁和受保护的恢复请求均会阻止清理。大比例回收可能触发保护，首次清理有条件豁免。</p>
      <p>保存策略只修改规则，已在回收站的版本沿用原到期时间。还原需在备份集操作，文件物理删除后无法从回收站撤回。</p>
    </details>
  </section>
  <div class="duty-results" data-results tabindex="-1"><h2>全部策略</h2><span>共 ${items.length} 条 · 份数重叠只计一次</span></div>
  ${tableHtml(columns,items,{rowKey:row=>row.id, empty:emptyState('first',{glyph:'◫',title:'暂无保留策略',sub:'未指定策略的任务将保留所有可用版本。'})})}`;
}

export async function vRetention() {
  const st = App.state.retention ??= {};
  const view = mountDuty('retention','保留策略',`
    <section class="duty-head" data-preserve-action-focus>
      <div class="duty-title"><h1>保留策略</h1>${can('backups.manage') ? '' : '<span>只读</span>'}</div>
      <div class="duty-tools"><span id="policyRead" role="status"></span><button data-refresh>刷新</button>
        ${can('backups.read') && can('backups.manage') ? '<button class="primary" data-ui-action="act" data-view="retention" data-action="create">＋ 新建策略</button>' : ''}</div>
    </section>
    <div id="vwrap" class="watch-table" data-preserve-action-focus>${loading()}</div>`, st);
  if (!view) return;
  const wrap = view.querySelector('#vwrap');
  const notice = view.querySelector('#policyRead');
  let rows = [], version = 0;
  const find = id => rows.find(x => x.id === id);
  if (!can('backups.read')) {
    wrap.innerHTML = '<div class="duty-empty" role="alert">无权限读取保留策略</div>';
    return;
  }
  async function load(saved = false) {
    if (!isCurrent(view)) return;
    const create = view.querySelector('[data-action=create]');
    const token = ++version;
    notice.textContent = '正在读取…';
    try {
      const items = await read(resource);
      if (!isCurrent(view) || token !== version) return;
      repaint(view, () => {
        const expanded = wrap.querySelector('[data-rules]')?.open;
        wrap.innerHTML = policyTable(items);
        if (expanded) wrap.querySelector('[data-rules]').open = true;
        syncInFlightButtons(wrap);
      });
      if (create) create.disabled = false;
      rows = items;
      notice.textContent = saved ? '已保存 · 已回读当前策略' : '';
    } catch (e) {
      if (!isCurrent(view) || token !== version) return;
      if (create && e.status === 403) create.disabled = true;
      rows = [];
      notice.textContent = saved ? '已提交，回读失败' : '';
      repaint(view, () => {
        wrap.innerHTML = `<div class="duty-empty" role="alert">策略列表${failure(e)}，请刷新重试</div>`;
      });
    }
  }
  LOADERS.retention = () => load();
  view.querySelector('[data-refresh]').onclick = LOADERS.retention;
  ACTIONS['retention:scope'] = id => {
    if (can('tasks.read') && isCurrent(view) && find(id)) {
      const source = position(view);
      return taskScope(find(id), () => { st.returnTo = source; });
    }
  };
  if (can('backups.manage')) {
    ACTIONS['retention:create'] = () => editPolicy(view, load);
    ACTIONS['retention:edit'] = id => { if (find(id)) editPolicy(view, load, find(id)); };
    ACTIONS['retention:del'] = async id => {
      const row = find(id);
      if (!isCurrent(view) || !row || row.isDefault || row.boundTaskCount !== 0) return;
      if (!await confirmModal(`删除保留策略「${row.name}」？当前无显式绑定，删除无法撤销。此操作只删除规则，现有备份不会被删除。`)) return;
      if (!isCurrent(view) || !can('backups.manage')) return;
      await api(`/api/v1/admin/${resource}/${id}`,{method:'DELETE'});
      toast('策略已删除','ok');
      await load(true);
    };
    ACTIONS['retention:setdefault'] = async id => {
      const row = find(id);
      if (!isCurrent(view) || !row || row.isDefault) return;
      const previous = rows.find(x => x.isDefault)?.name || '未配置';
      if (!await confirmModal(`默认策略由「${previous}」切换为「${row.name}」？${rules(row)}，最短保护 ${row.minimumRetentionDays} 天，回收站 ${row.recycleBinDays} 天。新旧任务中未指定策略的任务下轮清理起采用新规则，显式绑定不变。可切回其他策略，已物理删除的文件无法撤回。`)) return;
      if (!isCurrent(view) || !can('backups.manage')) return;
      await api(`/api/v1/admin/${resource}/${id}/set-default`,{method:'POST'});
      toast('默认策略已切换','ok');
      await load(true);
    };
  }
  await load();
}

// 列表没有 retentionPolicyId。按需核对任务详情，缺少字段不能当作跟随默认。
async function taskScope(row, onNavigate) {
  const ov = openModal('适用任务 · ' + row.name, `<p>${esc(applies(row))}。按当前任务配置核对，清理前仍会检查各版本的保护状态。</p>
    <div class="watch-table" data-scope>${loading()}</div>`, {wide:true});
  const root = ov.querySelector('[data-scope]');
  root.addEventListener('click', e => {
    if (e.target.closest('a[href]') && !e.ctrlKey && !e.metaKey && !e.shiftKey) onNavigate();
  });
  try {
    const tasks = await allPages('backup-tasks', t => t.id, () => ov.isConnected);
    const records = await mapLimited(tasks, async t => {
      if (!ov.isConnected) return;
      try {
        const detail = await readTask(t.id);
        if (detail.id === t.id && (detail.retentionPolicyId === null || detail.retentionPolicyId)) return detail;
      } catch { /* 部分不可读时仍展示已核对的任务。 */ }
    });
    if (!ov.isConnected) return;
    const unknown = records.filter(t => !t).length;
    const matches = records.filter(t => t && (t.retentionPolicyId === row.id || (row.isDefault && t.retentionPolicyId === null)));
    const direct = matches.filter(t => t.retentionPolicyId === row.id).length;
    const mismatch = direct !== row.boundTaskCount;
    root.innerHTML = `<div class="duty-results">已确认 ${matches.length} 个适用任务 · 核对范围 ${tasks.length} 个任务</div>
      ${unknown || mismatch ? `<div class="notice warning">${unknown} 个任务未能核对。${mismatch ? '显式绑定数与列表不一致，请刷新。' : '范围可能不完整。'}</div>` : ''}
      ${tableHtml([
        {l:'任务',render:t=>`<a href="#/tasks/${encodeURIComponent(t.id)}">${esc(t.name)}</a>`},
        {l:'客户端',render:t=>esc(t.clientDisplayName || t.clientHostname || '未知')},
        {l:'任务状态',render:t=>t.enabled === true ? '启用' : t.enabled === false ? '停用' : '未知'},
        {l:'适用方式',render:t=>t.retentionPolicyId ? '显式绑定' : '跟随默认'}
      ], matches, {empty:'<div class="empty">本次未查到可确认的适用任务</div>'})}`;
  } catch (e) {
    if (ov.isConnected) root.textContent = '任务范围' + failure(e) + '，请重新打开核对。';
  }
}

function validatePolicy(v) {
  if (v.name.length > 128) return '策略名称不能超过 128 个字符';
  if (!counts.some(([key]) => v[key])) return '最近份数、周、月、年规则至少填写一项';
  for (const [key,label] of counts) {
    if (v[key] && (!Number.isInteger(+v[key]) || +v[key] < 1 || +v[key] > 2147483647))
      return label + '份数必须为正整数，最大 2147483647';
  }
  if (!known(+v.minimumRetentionDays) || +v.minimumRetentionDays > 36500) return '最短保护期须为 0 到 36500 天的整数';
  if (!Number.isInteger(+v.recycleBinDays) || +v.recycleBinDays < 1 || +v.recycleBinDays > 3650)
    return '回收站期限须为 1 到 3650 天的整数';
}

function editPolicy(view, load, row) {
  if (!isCurrent(view) || !can('backups.manage')) return;
  const fields = [
    {name:'impact',type:'static',html:`<div class="notice">${row ? esc(applies(row)) + '。修改后下轮清理按新规则计算。' : '新策略创建后需绑定任务或设为默认才生效。'}无清理预览，已入回收站的版本沿用原到期时间。</div>`},
    {name:'name',label:'策略名称',value:row?.name,required:true},
    {name:'keepLastCount',label:'每个业务单元保留最近几份',type:'number',value:row ? row.keepLastCount : 7,
      hint:'留空时至少填写一项周期规则。同一版本符合多项规则只计算一次。'},
    {name:'recycleBinDays',label:'回收站保留天数（1–3650）',type:'number',value:row?.recycleBinDays ?? 7,required:true},
    ...counts.slice(1).map(([name,label])=>({name,label:'保留'+label+'版本数',type:'number',value:row?.[name],advanced:true})),
    {name:'minimumRetentionDays',label:'最短保护天数（0–36500）',type:'number',value:row?.minimumRetentionDays ?? 0,advanced:true,
      hint:'未满保护期的版本即使超过份数也会保留。0 表示只按份数和周期计算。'}
  ];
  const ov = formModal(row ? '编辑策略 · '+row.name : '新建保留策略', fields, async values => {
    const body = {name:values.name, minimumRetentionDays:Number(values.minimumRetentionDays), recycleBinDays:Number(values.recycleBinDays)};
    for (const [key] of counts) body[key] = values[key] ? Number(values[key]) : null;
    if (row) {
      const latest = await read(resource+'/'+row.id);
      if (!ov.isConnected || !isCurrent(view)) return;
      if (['id','updatedAt','boundTaskCount','isDefault',...Object.keys(body)].some(k=>latest[k] !== row[k]))
        throw new Error('策略或适用范围已变化，请保留草稿内容，刷新列表后重新核对。');
    }
    if (!isCurrent(view) || !can('backups.manage')) return;
    await api('/api/v1/admin/'+resource+(row ? '/'+row.id : ''),{method:row?'PUT':'POST',body});
    toast(row ? '策略已保存' : '策略已创建','ok');
    await load(true);
  }, row ? '保存' : '创建', {
    persistent:true,
    validate(values) {
      if ([...ov.querySelectorAll('input[type=number]')].some(el => el.validity.badInput))
        return '份数与期限请填写完整整数';
      return validatePolicy(values);
    },
    onMount(overlay, getValues) {
      overlay.querySelector('summary').textContent = '高级选项 · 周、月、年与最短保护期';
      for (const el of overlay.querySelectorAll('input')) {
        el.id = 'policy-' + el.name;
        el.previousElementSibling.htmlFor = el.id;
      }
      const summary = document.createElement('div');
      summary.className = 'notice';
      summary.setAttribute('role','status');
      overlay.querySelector('.mbody').append(summary);
      function preview() {
        const values = getValues();
        summary.textContent = validatePolicy(values) || `待保存 · ${rules(values)} · 最短保护 ${Number(values.minimumRetentionDays)} 天 · 回收站 ${values.recycleBinDays} 天`;
      }
      overlay.addEventListener('input', preview);
      preview();
    }
  });
}
