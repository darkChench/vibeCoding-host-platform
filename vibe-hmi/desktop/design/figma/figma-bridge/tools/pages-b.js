'use strict';
// 页面规格 05、06、08:状态策略、参数配置、报警记录。(国网配置 07 在 page-gw.js)
const L = require('./lib');
const { C, T, Icon, Row, Col, Tag, Button, Select, Input, Segmented, Field, InfoRow, Card, Table, Pagination, ResizeLines, MetricGrid, Page, Dialog } = L;
const { PARAMS, ALARMS } = require('./data');

const spec = (key, section, frames) => ({ page: '页面', section, key, cols: 1, frames });
const levelTag = (level) => Tag(level, level === '严重' ? 'danger' : level === '警告' ? 'warning' : 'default');
const ackTag = (acked) => acked ? Tag('已确认', 'default') : Tag('未确认', 'warning');
// 一行里放几个字段,每个字段占满自己那一格
const fields = (items, gap) => Row(items.map((it) => Col([it], { w: 'fill' })), { name: '一行字段', w: 'fill', gap: gap == null ? 16 : gap });
const three = (a, b, c) => fields([a, b, c]);
const text = (label, value, o = {}) => Field(label, Input(value || o.ph || '', Object.assign({ w: 'fill', placeholder: !value }, o)), { labelW: o.labelW || 84 });
// 标签在控件上面的字段(表单字段多、一行放四个时用)
const stacked = (label, control) => Col([T(label, { style: 'caption', color: C.sub }), control], { name: '字段/' + label, w: 'fill', gap: 2 });
const ph = (value) => Input(value, { w: 'fill', placeholder: true });
const pick = (value) => Select(value, { w: 'fill' });
const choice = (label, value, o = {}) => Field(label, Select(value, Object.assign({ w: 'fill' }, o)), { labelW: o.labelW || 84 });

/* ======== 05 状态策略 ======== */

function statusPolicy() {
  const info = (label, value) => InfoRow(label, value, { labelW: 104 });
  return spec('P05_policy', '05 状态策略', [
    Page({
      name: '05_状态策略', active: 'statusPolicy', connected: true, tags: L.TAGS, title: '状态策略', subtitle: '多久没通讯算离线、对哪些设备生效',
      note: '左边是表单("保存状态策略"是主操作)，右边把策略翻译成四行一目了然的预览。改左边的数字，右边的标签和文字跟着变。两张卡撑满整页，内容从上往下排。',
      body: [Row([
        Card({
          title: '离线判定策略', w: 520, h: 'fill', gap: 20,
          extra: [Button('恢复默认策略', { kind: 'secondary', size: 'sm', icon: 'refresh' }), Button('保存状态策略', { kind: 'primary', size: 'sm', icon: 'save' })],
          children: [
            Field('启用离线判定', L.Switch(true), { labelW: 112 }),
            Field('无通讯超时', Row([Input('10', { w: 110, name: '超时' }), Select('秒', { w: 120, name: '时间单位' })], { name: '超时', gap: 8 }), { labelW: 112 }),
            Field('作用范围', Select('全部设备', { w: 238, name: '作用范围' }), { labelW: 112 }),
            Col([
              info('判定依据', '最后通讯时间超过阈值'),
              info('在线 → 离线', '超过 10 秒无通讯'),
              info('告警 → 离线', '超过 10 秒无通讯'),
              info('离线恢复', '收到有效响应后恢复在线'),
            ], { name: '判定说明', w: 'fill', padding: 12, gap: 12, fill: C.alt, radius: 'radius/sm' }),
          ],
        }),
        Card({
          title: '状态转换预览', tag: Tag('10 秒', 'warning'), h: 'fill', gap: 20,
          children: [
            Table({
              rowH: 48,
              columns: [{ title: '当前状态', w: 104 }, { title: '条件' }, { title: '设备总览显示', w: 124 }],
              rows: [
                [Tag('在线', 'success'), '10 秒 内有通讯', Tag('在线', 'success')],
                [Tag('在线', 'success'), '超过 10 秒无通讯', Tag('离线', 'default')],
                [Tag('告警', 'warning'), '10 秒 内有通讯', Tag('告警', 'warning')],
                [Tag('告警', 'warning'), '超过 10 秒无通讯', Tag('离线', 'default')],
              ],
            }),
            Col([
              T('作用范围：全部设备', { bold: true }),
              T('关掉"启用离线判定"后，设备不再因为没通讯而变成离线；报警的判定不受影响。', { style: 'caption', color: C.sub, w: 360 }),
            ], { name: '说明', w: 'fill', padding: 12, gap: 4, fill: C.alt, radius: 'radius/sm' }),
          ],
        }),
      ], { name: '两栏', w: 'fill', h: 'fill', gap: 16 })],
    }),
  ]);
}

/* ======== 06 参数配置 ======== */

// 卡头的操作:新增、关联(2026-12-14 加的:从别的设备把已有的参数关联过来)、编辑、删除、上移下移、分类筛选。
// 分类筛选的标签并进了下拉框——卡头多了一个按钮,带着标签放不下
// filter:卡头的分类筛选选了什么(不写是"全部分类";2026-12-22"开关参数"那一帧只看"配置参数")
const paramTools = (filter) => [
  Button('新增参数', { kind: 'secondary', size: 'sm', icon: 'plus' }), Button('关联参数', { kind: 'secondary', size: 'sm', icon: 'link' }),
  Button('编辑勾选', { kind: 'secondary', size: 'sm', icon: 'pencil' }), Button('删除勾选', { kind: 'dangerGhost', size: 'sm', icon: 'trash' }),
  Button('上移', { kind: 'ghost', size: 'sm', icon: 'arrowUp' }), Button('下移', { kind: 'ghost', size: 'sm', icon: 'arrowDown' }),
  Select(filter || '全部分类', { w: 112, name: '分类筛选' }),
];
// 参数表:参数名那一格比别的列宽(放得下用户配置里最长的名字,如 snpm602b_press);说明占剩下的。
// 2026-12-15 起名字后面不再带"关联 N 台"的标签(用户去掉的;要看一条参数关联着哪几台,勾上点"编辑勾选"),列宽没动
// 2026-12-16 起表头能拖之后,界面按自己的规矩算每一列多宽:没拖过的按默认宽度排,多出来的给"说明"(占剩下的那一列);放不下时
// "说明"先缩到自己的最窄,还不够没拖过的列按同一个比例一起缩。1280 宽的窗口里表格 952 宽(勾选列 44),默认的 176 + 110 + … + 130
// 放不下,实际是下面这一组(照界面的 fitColumnWidths 算的):参数名 168、显示名 105、地址 72、分类 80、类型 80、权限 57、单位 69、
// 小数 53、范围 124、说明 100(它的最窄)
const PARAM_COLUMNS = [
  { title: '参数名', w: 168, mono: true }, { title: '显示名', w: 105 }, { title: '地址', w: 72, mono: true }, { title: '分类', w: 80 },
  { title: '类型', w: 80, mono: true }, { title: '权限', w: 57 }, { title: '单位', w: 69 }, { title: '小数', w: 53, align: 'right' },
  { title: '范围', w: 124 }, { title: '说明', w: 100 },
];
// "显示名"拖到 156 之后(别的没拖过的列按同一个比例让了一点;同样照 fitColumnWidths 算的)。"拖列宽"那一帧用。
// 拖到 200 的话"小数"那一列会缩到最窄的 44,表头的字放不下,所以这一帧只拖到放得下那条长显示名的宽度
const PARAM_COLUMNS_DRAG = [
  { title: '参数名', w: 153, mono: true }, { title: '显示名', w: 156 }, { title: '地址', w: 68, mono: true }, { title: '分类', w: 73 },
  { title: '类型', w: 80, mono: true }, { title: '权限', w: 52 }, { title: '单位', w: 63 }, { title: '小数', w: 49, align: 'right' },
  { title: '范围', w: 113 }, { title: '说明', w: 101 },
];
// "开关参数"那一帧用的列宽(变送器1 的这张表拖过列宽、记在本机:显示名和说明加宽)。十列加勾选列还是 952
const PARAM_COLUMNS_P2 = [
  { title: '参数名', w: 140, mono: true }, { title: '显示名', w: 162 }, { title: '地址', w: 72, mono: true }, { title: '分类', w: 80 },
  { title: '类型', w: 80, mono: true }, { title: '权限', w: 57 }, { title: '单位', w: 60 }, { title: '小数', w: 53, align: 'right' },
  { title: '范围', w: 72 }, { title: '说明', w: 132 },
];
// 一条参数(data.js 里 PARAMS 那样的数组)变成表里的一行
const paramRow = (p) => [p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9]];
// 变送器2(新加的那台)自己的三条(关联了 pressure、temperature、P20 之后再加的):1006 被 density 占着、SO2 和变送器1 的重名。
// 多压力传感器设备(离线的那台)上的八条:都是用户配置里的真值,名字比变送器1 的长——挑选框的列宽是照它们量的(和界面一样)。
// "关联之后""被占用"两帧和挑选框里用
const OWN2 = [
  ['density', '密度', '1006', '采样参数', 'float', '只读', 'kg/m3', '3', '', ''],
  ['relay', '继电器', '1012', '配置参数', 'uint16', '读写', '-', '0', '', ''],
  ['SO2', '二氧化硫', '1050', '采样参数', 'float', '只读', 'ppm', '4', '', ''],
];
const OTHER = [
  ['MPM3808_press', 'MPM3808压力', '1300', '采样参数', 'float', '只读', 'Mpa', '4', '', ''],
  ['MPM3808_temp', 'MPM3808温度', '1302', '采样参数', 'float', '只读', '℃', '2', '', ''],
  ['snpm602b_press', 'snpm602b压力', '1304', '采样参数', 'float', '只读', 'Mpa', '4', '', ''],
  ['snpm602b_temp', 'snpm602b温度', '1306', '采样参数', 'float', '只读', '℃', '2', '', ''],
  ['cps121_press', 'cps121压力', '1308', '采样参数', 'float', '只读', 'Mpa', '4', '', ''],
  ['cps121_temp', 'cps121温度', '1310', '采样参数', 'float', '只读', '℃', '2', '', ''],
  ['scce_press', 'scce压力', '1312', '采样参数', 'float', '只读', 'Mpa', '4', '', ''],
  ['scce_temp', 'scce温度', '1314', '采样参数', 'float', '只读', '℃', '2', '', ''],
];
// 变送器2 关联之后表里的六行:前三条是从变送器1 关联来的
const ROWS2 = PARAMS.slice(0, 3).map(paramRow).concat(OWN2.map(paramRow));
// 变送器1 的参数多了一页放不下("分页""拖列宽"两帧用的;2026-12-16 起这一张表分页,每页 10 / 20 / 30 / 100 条,默认 10):
// 在真实的那八条后面再编七条,一共十五条(两页)。第三条的显示名故意很长——用户的截图里就是它被截断
const PARAMS_MORE = [
  ['sample_period', '采样周期', '1016', '配置参数', 'uint16', '读写', 'ms', '0', '200 ~ 5000', ''],
  ['device_addr', '设备地址', '1018', '配置参数', 'uint16', '读写', '-', '0', '1 ~ 247', ''],
  ['preheat_ok', '所有通道预热成功状态', '1020', '状态参数', 'uint16', '只读', '-', '0', '', '状态展示选了"是"'],
  ['relay', '继电器', '1022', '配置参数', 'uint16', '读写', '-', '0', '', ''],
  ['flow', '流量', '1024', '采样参数', 'float', '只读', 'm3/h', '2', '', ''],
  ['tank_level', '罐位', '1026', '采样参数', 'float', '只读', 'mm', '1', '', ''],
  ['backup_pressure', '备用压力', '1028', '采样参数', 'float', '只读', 'MPa', '4', '', ''],
];
// 第 1 页的十行:默认列宽下那条长显示名被截断(格子里的文字不折行、超出截断),拖宽之后露出来
const LONG_NAME = PARAMS_MORE[2][1];
const pageOne = (label) => PARAMS.map(paramRow).concat(PARAMS_MORE.map((p) => paramRow(p.slice(0, 1).concat([label], p.slice(2))))).slice(0, 10);
const PARAMS_PAGED = pageOne(LONG_NAME.slice(0, 5) + '…');
const PARAMS_PAGED_WIDE = pageOne(LONG_NAME);
// 2026-12-22「设备读写」(page-rw.js)的示例:变送器1 上新加的一条开关型参数(只有 0 / 1 两个值),排在最后(变送器1 现在 16 条)。
// "开关参数"那一帧用卡头的分类筛选只看"配置参数",表里是继电器和它两条
const PUMP = ['pumpSwitch', '循环泵控制开关', '1030', '配置参数', 'uint16', '读写', '-', '0', '0 ~ 1', '1 启动，0 停止'];
const PUMP_ROWS = [paramRow(PARAMS_MORE[3]), paramRow(PUMP)];
// 拖列宽时两道线的坐标(帧的 overlay 用绝对坐标;2026-12-16 晚上推上去之后在 Figma 里量的,和预演差 1 ～ 6):表格左缘 285、勾选列 44、
// 参数名 153、显示名 156 → 右缘 638;表头从 193 起,表格底边 598(十行都在)
const PARAM_GUIDE_X = 638;
const PARAM_TABLE = { top: 193, bottom: 598 };

const listCard = (rows, o = {}) => Card({
  title: 'Modbus RTU 参数定义', tag: Tag('已同步', 'success'), extra: paramTools(o.filter),
  // 空态里的两个都是次要按钮:这一页的主按钮是表单的"保存定义"
  children: [o.empty
    ? L.Empty('「变送器2」还没有参数', { h: 'hug', button: Row([Button('从其他设备关联参数', { icon: 'link' }), Button('自己新增一条', { icon: 'plus' })], { name: '空态操作', gap: 8 }) })
    : Table({ checkbox: true, checked: o.checked || [], rowH: 36, columns: o.columns || PARAM_COLUMNS, rows }),
    // o.pagination 是表格下面的分页条(一共 10 条以内不画,调用方不传就是没有)。要调用 Pagination:2026-12-16 晚上第一遍把这个参数对象直接放进来了,
    // 构建器把它画成一个默认 100 高的空画框——卡片下面多出一块空白、分页条没出来
    o.pagination ? Pagination(o.pagination) : null],
});
// 一行字段:每格一样宽;[字段, 2] 的那一格占两格(2026-12-22 说明挪过来时占两格)
const formGrid = (cells) => Row(cells.map(([item, grow]) => Col([item], { w: 'fill', ...(grow ? { grow } : {}) })), { name: '一行字段', w: 'fill', gap: 16 });
const formRow = (items) => formGrid(items.map(([label, control]) => [stacked(label, control)]));
const filled = (value) => Input(value, { w: 'fill' });
const blankRows = [
  formRow([['参数名', ph('如：temperature')], ['显示名', ph('如：温度')], ['Modbus 地址', ph('0x0000 或 4096')], ['参数分类', pick('采样参数')]]),
  formRow([['数据类型', pick('uint16')], ['访问权限', pick('只读')], ['单位', ph('如：℃；没有单位可留空')], ['小数位数', ph('0')]]),
  // 第三行是"画在哪"的四个下拉:曲线展示(实时监控的趋势区)、状态展示(实时监控页"状态监测"一栏的红灯 / 绿灯,2026-12-15 加的)、
  // 按钮展示和关联到设备读写(2026-12-22 加的,「设备读写」页用:关联到设备读写选"是"的才出现在那一页,按钮展示选"是"的在那边画成开关)。
  // 为了放它们,最小值、最大值和说明挪到第四行(说明占两格),表单不变高
  formRow([['曲线展示', pick('否')], ['状态展示', pick('否')], ['按钮展示', pick('否')], ['关联到设备读写', pick('否')]]),
  formGrid([[stacked('最小值', ph('可不填'))], [stacked('最大值', ph('可不填'))], [stacked('说明', ph('可选')), 2]]),
];
// 编辑 pressure(从变送器1 关联来的那一条)时表单里的值
const editRows = [
  formRow([['参数名', Input('pressure', { w: 'fill', mono: true })], ['显示名', filled('压力')], ['Modbus 地址', Input('1000', { w: 'fill', mono: true })], ['参数分类', pick('采样参数')]]),
  formRow([['数据类型', pick('float')], ['访问权限', pick('只读')], ['单位', filled('MPa')], ['小数位数', filled('4')]]),
  formRow([['曲线展示', pick('是')], ['状态展示', pick('否')], ['按钮展示', pick('否')], ['关联到设备读写', pick('否')]]),
  formGrid([[stacked('最小值', filled('-1.0'))], [stacked('最大值', filled('1.0'))], [stacked('说明', ph('可选')), 2]]),
];
// 编辑它时表单里的值:"按钮展示""关联到设备读写"都是"是"
const pumpRows = [
  formRow([['参数名', Input('pumpSwitch', { w: 'fill', mono: true })], ['显示名', filled('循环泵控制开关')], ['Modbus 地址', Input('1030', { w: 'fill', mono: true })], ['参数分类', pick('配置参数')]]),
  formRow([['数据类型', pick('uint16')], ['访问权限', pick('读写')], ['单位', filled('-')], ['小数位数', filled('0')]]),
  formRow([['曲线展示', pick('否')], ['状态展示', pick('否')], ['按钮展示', pick('是')], ['关联到设备读写', pick('是')]]),
  formGrid([[stacked('最小值', filled('0'))], [stacked('最大值', filled('1'))], [stacked('说明', filled('1 启动，0 停止')), 2]]),
];
const formCard = (o = {}) => Card({
  title: o.title || '新增参数', tag: o.tags ? Row(o.tags, { name: '标签', gap: 8 }) : Tag('表单'), subtitle: o.subtitle, gap: 12,
  children: [
    // blankRows / editRows 本身就是三行,要摊开
    ...(o.rows || blankRows),
    Row(o.buttons || [Button('保存定义', { kind: 'primary', icon: 'save' })], { name: '按钮', gap: 8, crossAlign: 'center', ...(o.spread ? { w: 'fill' } : {}) }),
  ],
});
// 泵单次控制时间:用户设备上真实有的一条(uint32、读写、占两个寄存器 3702 / 3703、关联到设备读写)。"字序"两帧用,表里是它和循环泵控制开关。
// 表里参数名那一格 140 宽放不下 20 个字符,照界面截断(表单里的框是全名)
const ONCE = ['pump_once_ctrl_time', '泵单次控制时间', '3702', '配置参数', 'uint32', '读写', 'ms', '0', '', ''];
const ONCE_ROWS = [paramRow(PUMP), paramRow(ONCE).map((cell, i) => (i === 0 ? cell.slice(0, 13) + '…' : cell))];
// "字序"的两档(2026-12-25 加的):int32 / uint32 / float32 占两个寄存器,有的设备把 32 位数低字在前存;读、写都按它来,老的参数一律高字在前。
// 起因是用户报的"uint32 写 1000 读回来是 196608"——后来(2026-12-28)查清是他从机代码的错、和字序无关,这个设置他选了留着
const WORD_ORDERS = ['高字在前（标准）', '低字在前'];
// 编辑泵单次控制时间时表单里的值:类型是 uint32,第四行在最大值后面多一个"字序"下拉,说明跟着占一格(别的类型第四行还是三个字段)。
// o.open:"字序"的下拉开着(框是主色细边、里面的字变淡);列表挂在帧的 overlay 上(WORD_DROP)
const onceRows = (o = {}) => [
  formRow([['参数名', Input('pump_once_ctrl_time', { w: 'fill', mono: true })], ['显示名', filled('泵单次控制时间')], ['Modbus 地址', Input('3702', { w: 'fill', mono: true })], ['参数分类', pick('配置参数')]]),
  formRow([['数据类型', pick('uint32')], ['访问权限', pick('读写')], ['单位', filled('ms')], ['小数位数', filled('0')]]),
  formRow([['曲线展示', pick('否')], ['状态展示', pick('否')], ['按钮展示', pick('否')], ['关联到设备读写', pick('是')]]),
  formRow([['最小值', ph('可不填')], ['最大值', ph('可不填')], ['字序', pick('高字在前（标准）', { open: o.open })], ['说明', ph('可选')]]),
];
// "字序"下拉开着的列表:每一档 36 高、选中的那档浅蓝底(和别的开着的下拉一个画法)。挂在下拉框下面 4、左缘对齐、和框一样宽
// (正好盖在表单底下的按钮行上)。坐标是推上去之后在 Figma 里量的(下拉框 @768,612、225.5×36;预演量的是 618,差 6——
// out/check-rw-1228.js),别照预演的写
const wordOrderDrop = (x, y, w) => Col(WORD_ORDERS.map((label) => Row([T(label, { grow: 1, bold: label === WORD_ORDERS[0] })], {
  name: '项/' + label, w: 'fill', h: 36, padding: [0, 12], crossAlign: 'center', radius: 'radius/sm', fill: label === WORD_ORDERS[0] ? C.soft : null,
})), { name: '字序下拉', x, y, w, h: 'hug', padding: 4, fill: C.surface, stroke: C.border, radius: 'radius/md' });
const WORD_DROP = { x: 768, y: 652, w: 226 };
const paramsPage = (o) => Page(Object.assign({
  active: 'params', connected: true, tags: o.tags || L.TAGS, title: '参数配置',
  // 2026-12-16 页头右边多了"从寄存器管理系统导入"(设备下拉框左边):卡头本来就快满了,放不进去
  actions: [Button('从寄存器管理系统导入', { kind: 'secondary', icon: 'download', name: '导入参数' }), T('设备', { color: C.sub }), Select(o.device + ' (slave 1)', { w: 200, name: '当前设备' })],
}, o));
// 变送器2 关联之后的样子("关联之后"和"关联参数.被占用"两帧的底)
const linkedPage = (o) => paramsPage(Object.assign({
  device: '变送器2', subtitle: '变送器2 · Modbus RTU 参数定义', tags: TAGS2_LINKED,
  body: [
    listCard(ROWS2, { checked: [0] }),
    formCard({
      title: '编辑参数：pressure', tags: [Tag('关联 1 台', 'primary'), Tag('表单')], subtitle: '保存后，「变送器1」上的这条参数一起改。', rows: editRows, spread: true,
      buttons: [Button('保存定义', { kind: 'primary', icon: 'save' }), Button('取消修改', { kind: 'ghost' }), Row([], { name: '撑开', grow: 1, h: 1 }), Button('解除关联', { kind: 'ghost', icon: 'linkOff' })],
    }),
  ],
}, o));
// 挑选框里的表:同一条定义已经挂在哪几台,以及能不能加到这台设备上。列宽是照用户配置里最长的名字量的(界面的 ParamLinkDialog.tsx 一样):
// 参数名放得下 snpm602b_press(14 个等宽字符),显示名放得下"snpm602b压力",最右边一列放得下"和 density（1006）地址重叠"。
// 2026-12-14 界面做完之后从 860 加宽到 920——示例名字短的时候 860 够用,真名字不够
const CAND_COLUMNS = [
  { title: '参数名', w: 136, mono: true }, { title: '显示名', w: 116 }, { title: '地址', w: 72, mono: true }, { title: '类型', w: 76, mono: true },
  { title: '单位', w: 64 }, { title: '已在这些设备上', w: 136 }, { title: '添加到这台设备' },
];
// 只露出表头加 7 行,其余的裁掉——界面上是在这 7 行里滚动。高度取 294(36 + 6×37 + 36):第 7 行下面那道线被裁掉,肉眼看不出;
// 这样对话框是 522 高(偶数),居中落在整像素上,导出图能和界面逐像素对上(295 的话对话框 523 高,落在半个像素上,导出图少一行)
const CAND_TABLE_H = 36 + 6 * 37 + 36;
const CAND_MONO = [true, false, true, true, false];
// problem 有值就是勾不了的行:格子里的字都是次要色,最右边用红字写明和谁撞上了
const candRow = (p, devices, problem) => [p[0], p[1], p[2], p[4], p[6]]
  .map((v, i) => (problem ? T(v, { style: 'caption', color: C.sub, mono: CAND_MONO[i] }) : v))
  .concat([
    Row(devices.map((d) => Tag(d)), { name: '已在的设备', gap: 4 }),
    problem
      ? Row([Icon('x', 12, C.danger), T(problem, { style: 'caption', color: C.danger })], { name: '不能添加', gap: 6, crossAlign: 'center' })
      : Row([Icon('check', 12, C.success), T('可以添加', { style: 'caption', color: C.success })], { name: '可以添加', gap: 6, crossAlign: 'center' }),
  ]);
const linkDialog = (o) => Dialog({
  title: '给「变送器2」关联参数', w: 920, footNote: '已勾选 ' + o.checked.length + ' 条',
  body: [
    T('从其他设备已有的参数里挑。关联后是同一条定义：以后在任何一台设备上改了它，关联着的设备一起变。'),
    Row([
      Row([Icon('search', 14), T('参数名、显示名、地址', { color: C.sub, grow: 1 })], { name: '搜索框', w: 'fill', h: 32, padding: [0, 10], gap: 8, crossAlign: 'center', radius: 'radius/sm', fill: C.surface, stroke: C.border }),
      Select('全部设备', { w: 120, h: 32, name: '来源设备' }),
      Button('勾选能添加的', { size: 'sm' }),
    ], { name: '工具行', w: 'fill', gap: 8, crossAlign: 'center' }),
    Table({ checkbox: true, checked: o.checked, disabled: o.disabled, rowH: 36, columns: CAND_COLUMNS, rows: o.rows, h: CAND_TABLE_H, scroll: true }),
  ],
  buttons: [Button('取消', { kind: 'secondary' }), Button('关联选中的参数', { kind: 'primary', icon: 'link' })],
});
// 第一次打开:变送器2 一条参数都没有,别的设备上的都能加(变送器1 八条、多压力传感器设备八条,一共十六条,只露出前七行)。勾了前三条
const FIRST = [].concat(PARAMS.map((p) => candRow(p, ['变送器1'])), OTHER.map((p) => candRow(p, ['多压力传感器设备'])));
// 关联了三条、又自己加了三条之后再打开(十三条):midu 的地址 1006 被自己的 density 占着,SO2 和自己的重名。勾了 PPM20、H2S
const SECOND = [
  candRow(PARAMS[3], ['变送器1'], '和 density（1006）地址重叠'),
  candRow(PARAMS[4], ['变送器1']), candRow(PARAMS[5], ['变送器1']),
  candRow(PARAMS[6], ['变送器1'], '名字已被本设备的 SO2 占用'),
  candRow(PARAMS[7], ['变送器1']),
].concat(OTHER.map((p) => candRow(p, ['多压力传感器设备'])));
// 侧栏"实时监控 N 点"是当前设备的采样参数个数:变送器2 一条参数都没有时是 0 点,关联了三条、自己又加了三条之后是 5 点(relay 是配置参数,不算)
const TAGS2_EMPTY = Object.assign({}, L.TAGS, { monitor: { text: '0 点' } });
const TAGS2_LINKED = Object.assign({}, L.TAGS, { monitor: { text: '5 点' } });
const SUB2 = '变送器2 · Modbus RTU 参数定义';
const EMPTY_BODY = [listCard([], { empty: true }), formCard()];

/* ---- 从寄存器管理系统导入参数(用户 2026-12-16 给的任务书;界面先做的,设计稿同日傍晚补) ---- */
// 三种样子都在一个对话框里,都在整扇窗口里居中:连接设置(560 宽)→ 选产品(920 宽)→ 勾选寄存器(1100 宽,2026-12-25 起;原 920)
const IMPORT_TITLE = '从寄存器管理系统导入参数';
const SERVER = 'http://192.168.0.188:8080';
const importBody = [listCard(PARAMS.map(paramRow), { checked: [0] }), formCard()];
const importPage = (name, note, overlay) => paramsPage({ name, note, overlay, device: '变送器1', subtitle: '变送器1 · Modbus RTU 参数定义', tags: L.TAGS_SAMPLING, body: importBody });
const regmgrSettings = () => Dialog({
  title: IMPORT_TITLE, w: 560, name: '对话框/导入参数.连接设置',
  body: [
    T('先填寄存器管理系统的连接设置。密码只存在这台电脑上，保存后不显示明文。'),
    Col([
      Field('服务器地址', Input(SERVER, { w: 'fill', name: '服务器地址' }), { labelW: 88 }),
      Field('用户名', Input('', { w: 'fill', name: '用户名' }), { labelW: 88 }),
      Field('密码', Input('', { w: 'fill', name: '密码', suffix: Icon('eye', 16, C.sub) }), { labelW: 88 }),
      // 两个框都是空的:界面里没有占位文字(密码只在存过之后才提示「已保存,留空就是不改」);字段之间 8(2026-12-16 晚上照截图改的,原来 12)
    ], { name: '连接设置', w: 'fill', gap: 8 }),
  ],
  buttons: [Button('测试连接', { icon: 'plug' }), Button('保存', { kind: 'primary', icon: 'save' })],
});
// 顶上那一行:连的是哪个地址、哪个账号(连得上是绿色的勾 + "已连接");右边是"修改"
const regmgrConnected = () => Row([
  Icon('circleCheck', 14, C.success), T('已连接：' + SERVER + ' · admin'),
  Row([], { name: '撑开', grow: 1, h: 1 }), Button('修改', { kind: 'ghost', size: 'sm' }),
], { name: '连接情况行', w: 'fill', gap: 8, crossAlign: 'center' });
const radio = (on) => Row(on ? [{ type: 'rect', name: '点', w: 8, h: 8, radius: 4, fill: C.primary }] : [], {
  name: '单选', w: 16, h: 16, radius: 8, align: 'center', crossAlign: 'center', stroke: C.primary, strokeWeight: on ? 2 : 1,
});
// 产品表:一行一个(单选),名称后面带"已停用"的灰标签
const PRODUCTS = [['变压器A', 'TX-100', '12 条', false], ['空产品', 'E-1', '0 条', false], ['开关柜B', 'KG-20', '0 条', true]];
const regmgrProducts = () => Dialog({
  title: IMPORT_TITLE, w: 920, name: '对话框/导入参数.选产品',
  body: [
    regmgrConnected(),
    T('选一个产品：把它名下启用的寄存器导入「变送器1」的参数。'),
    Table({
      // 行高 44(界面里这一张表是组件库默认的内边距 11,量出来每行 45 = 44 + 1 的行线;设计稿的 rowH 不含行线,写 44。2026-12-16 晚上照截图改的,原来 40)
      rowH: 44, name: '产品表',
      columns: [{ title: '', w: 44 }, { title: '产品名称' }, { title: '型号', w: 200 }, { title: '寄存器', w: 100, align: 'right' }],
      rows: PRODUCTS.map((p) => [
        radio(false),
        p[3] ? Row([T(p[0]), Tag('已停用')], { name: '产品名', gap: 6, crossAlign: 'center' }) : T(p[0]),
        T(p[1]), T(p[2], { align: 'right' }),
      ]),
    }),
  ],
  buttons: [Button('取消', { kind: 'secondary' }), Button('下一步', { kind: 'primary', disabled: true })],
});
// 寄存器清单:前七列定宽,"能不能导入"占剩下的(放得下"地址已被参数「pressure」占用"——原因是重点,不截断)。
// 界面里原来是 68 / 150 / 104 / 76 / 52 / 64 / 84、占剩下的 230;2026-12-16 晚上对照的时候"导入后的分类"两边都改成 100
// (表头六个字 70 宽,84 的时候压到了右边的内边距;设计稿的格子里也放不下)、"变量名"让到 136,占剩下的 228(RegmgrImportDialog.tsx 同步改了)
// 2026-12-25 用户提"列不能拖动,名字长了不能直接看全":清单和两张主表一样能拖列宽(表头每一列右边有把手,平时看不见,见"拖列宽"那一帧),
// 变量名、中文名默认各 208(放得下寄存器管理系统里最长的名字:变量名 25 个字符、中文名 15 个汉字),对话框跟着 920 → 1100,
// "能不能导入"占剩下的 232。界面 2026-12-25 先改的,设计稿 2026-12-28 照界面补的。
// 能导入的默认都勾上、写着绿色的"可以导入";不能导入的行勾选框和字都是次要色、勾不了,最右边红字写原因。只露出七行,其余的在表里滚动
const REG_COLUMNS = [
  { title: '地址', w: 68, mono: true }, { title: '变量名', w: 208, mono: true }, { title: '中文名', w: 208 }, { title: '类型', w: 76, mono: true },
  { title: '读写', w: 52 }, { title: '单位', w: 64 }, { title: '导入后的分类', w: 100 }, { title: '能不能导入' },
];
// "拖列宽"那一帧:变量名从 208 拖到 224,正好放下那条 27 个字符的长名字;"能不能导入"让出 16,到它的最窄 216(界面里 fitColumnWidths 的规矩),
// 那一列里最长的一条原因("字符串或字节数组，上位机不支持")跟着截断。别的列不动
const REG_COLUMNS_DRAG = [
  { title: '地址', w: 68, mono: true }, { title: '变量名', w: 224, mono: true }, { title: '中文名', w: 208 }, { title: '类型', w: 76, mono: true },
  { title: '读写', w: 52 }, { title: '单位', w: 64 }, { title: '导入后的分类', w: 100 }, { title: '能不能导入' },
];
// "拖列宽"那一帧的两道线(帧的 overlay 用绝对坐标):参考线在"变量名"表头那一格的右缘,从表头顶到表格底。
// 推上去之后在 Figma 里量的(out/check-rw-1228.js):对话框 1100 宽居中在 90、内边距 24 → 表格 @114,320、294 高(表头 36 + 七行 37 上下各差一点);
// 勾选列 44 + 地址 68 + 变量名 224 → 450。和界面上量的(对话框 90～1190、110～690)一样
const REG_GUIDE = { x: 450, top: 320, bottom: 614 };
const REG_MONO = [true, true, false, true, false, false, false];
// 名字长的两条(第三行):变量名 LONG_VAR 27 个字符——比寄存器管理系统里最长的 25 个还长 2 个,默认的 208 差一点放不下,界面里截断成"…"
// (设计稿照界面截断);中文名是那边一条真的 15 个汉字的,这里去掉两个字放得下。"拖列宽"那一帧里换成没截断的
const LONG_VAR = 'ch4_prediction_quality_flag';
const REGISTERS = [
  ['2', 'backup_pressure', '备用压力', 'float', '只读', '无', '采样参数', '地址已被参数「pressure」占用'],
  ['100', 'oil_temp', '油温', 'float', '只读', '℃', '采样参数', ''],
  ['102', LONG_VAR.slice(0, 24) + '…', '密度（自适应）算法模式时间', 'float', '只读', '—', '采样参数', ''],
  ['104', 'set_point', '设定值', 'int16', '读写', 'kV', '配置参数', ''],
  ['106', 'big_count', '大计数', 'int32', '只读', '无', '采样参数', ''],
  ['108', 'serial_no', '序列号', 'uint32', '只读', '无', '采样参数', ''],
  ['110', 'device_name', '设备名', 'char', '—', '—', '—', '字符串或字节数组，上位机不支持'],
];
// "拖列宽"那一帧的示例:变量名拖宽之后露出来;最后一列窄了,最长的那条原因截断
const REGISTERS_DRAG = REGISTERS.map((r) => (r[0] === '102' ? [r[0], LONG_VAR].concat(r.slice(2))
  : r[0] === '110' ? r.slice(0, 7).concat(['字符串或字节数组，上位机不…']) : r));
const regRow = (r) => r.slice(0, 7)
  .map((v, i) => (r[7] ? T(v, { style: 'caption', color: C.sub, mono: REG_MONO[i] }) : v))
  .concat([Row([Icon(r[7] ? 'x' : 'check', 12, r[7] ? C.danger : C.success), T(r[7] || '可以导入', { style: 'caption', color: r[7] ? C.danger : C.success, name: '能不能导入' })], { name: '能不能导入', gap: 6, crossAlign: 'center' })]);
// o.drag:正在拖"变量名"的列宽(列宽换成拖到的,示例里那条长名字露出来)。对话框 1100 宽(2026-12-25 从 920 加宽的,见 REG_COLUMNS 上面)
const regmgrRegisters = (o = {}) => Dialog({
  title: IMPORT_TITLE, w: 1100, name: '对话框/导入参数.勾选寄存器', footNote: '已勾选 7 条',
  body: [
    regmgrConnected(),
    // "‹ 换一个产品"是小号的文字按钮:32 高、12 的字、主要色,左右各 12(界面里量的);这一行因为它是 32 高(2026-12-16 晚上改的,原来只有 22)
    Row([
      Row([Icon('chevronLeft', 16, C.text), T('换一个产品', { style: 'caption' })], { name: '按钮/换一个产品', h: 32, padding: [0, 12], gap: 8, crossAlign: 'center' }),
      T('产品：变压器A（TX-100）', { bold: true }), T('· 启用的寄存器 12 条', { color: C.sub }),
    ], { name: '产品行', w: 'fill', gap: 8, crossAlign: 'center' }),
    Row([Button('全选', { size: 'sm' }), Button('全不选', { size: 'sm' }), Row([], { name: '撑开', grow: 1, h: 1 }), T('能导入的 7 条，不能导入的 5 条', { style: 'caption', color: C.sub, name: '统计' })], { name: '清单工具行', w: 'fill', gap: 8, crossAlign: 'center' }),
    Table({ checkbox: true, headerChecked: true, checked: [1, 2, 3, 4, 5], disabled: [0, 6], rowH: 36, columns: o.drag ? REG_COLUMNS_DRAG : REG_COLUMNS, rows: (o.drag ? REGISTERS_DRAG : REGISTERS).map(regRow), name: '寄存器清单' }),
  ],
  buttons: [Button('取消', { kind: 'secondary' }), Button('导入 7 条', { kind: 'primary', icon: 'download' })],
});

function params() {
  return spec('P06_params', '06 参数配置', [
    paramsPage({
      name: '06_参数配置', device: '变送器1', subtitle: '变送器1 · Modbus RTU 参数定义', tags: L.TAGS_SAMPLING,
      note: '上面是参数表(十列，勾一行编辑、勾几行删除，上下移调顺序)，下面是新增表单，一行放四个字段。地址、范围都是设备手册里的真值。2026-12-14 起卡头多了"关联参数"(从别的设备把已有的参数关联过来，见后面四帧);表里不带"关联 N 台"的标签(2026-12-15 用户去掉的;要看一条参数关联着哪几台,勾上点"编辑勾选")。表单第三行多了"状态展示"(2026-12-15 新加,默认"否"):选"是"的参数在实时监控页的"状态监测"一栏里按读数 0 / 1 画成红灯 / 绿灯;2026-12-22 起第三行是四个"画在哪"的下拉(又多了"按钮展示""关联到设备读写",给「设备读写」页用,见最后一帧),最小值、最大值和说明挪到第四行。分类筛选的标签并进了下拉框。这一帧画的是实时监控开着采样时切过来的样子:导航栏"实时监控"是绿色的"采集中"——2026-12-15 起离开实时监控采样不再停。变送器1 有八条参数,表就画八行,下面的表单被窗口底边裁掉一截(界面上是整页滚动)。',
      body: [
        listCard(PARAMS.map(paramRow), { checked: [0] }),
        formCard(),
      ],
    }),
    paramsPage({
      name: '06_参数配置.空', device: '变送器2', subtitle: SUB2, tags: TAGS2_EMPTY,
      note: '刚新增的设备一条参数都没有:列表里是空态，直接给两个入口——"从其他设备关联参数"(打开下一帧的对话框)和"自己新增一条"(用下面的表单)。别的设备也都还没有参数时不给"从其他设备关联参数"(卡头的"关联参数"点了会说明没有可关联的)，只留"自己新增一条"。两个都是次要按钮:这一页的主按钮是表单的"保存定义"。',
      // 侧栏"实时监控"这一项写的是当前设备的采样参数个数:这一台还没有,是 0 点(关联之后那两帧是 5 点)

      body: EMPTY_BODY,
    }),
    paramsPage({
      name: '06_参数配置.关联参数', device: '变送器2', subtitle: SUB2, tags: TAGS2_EMPTY,
      note: '点了"关联参数"(卡头的按钮，或者空态里的那一个):从别的设备已有的参数里挑。能搜、能按设备筛;"已在这些设备上"写的是这条定义已经挂在哪几台。左下角是勾了几条，"关联选中的参数"一次全加进来——有一条加不了就全都不加。关联后是同一条定义:以后在任何一台设备上改了它，关联着的设备一起变。候选多的时候表里只露七行,在里面滚动(这里画的是十六条里的前七行)。宽 920、列宽都是照用户配置里最长的名字量的。',
      // 滚动条平时看不见,鼠标停上去才出现在表格右边的留白里(不占表格的宽度),所以这里不画

      body: EMPTY_BODY,
      overlay: linkDialog({ checked: [0, 1, 2], rows: FIRST }),
    }),
    linkedPage({
      name: '06_参数配置.关联参数.被占用',
      note: '变送器2 已经有了几条(三条关联来的、三条自己加的)之后再打开挑选框:名字或地址在这台设备上已被占用的行是灰的、不能勾，右边写明和谁撞上了(midu 的地址 1006 被自己的 density 占着;SO2 和自己的重名)。能加的照常勾。',
      overlay: linkDialog({ checked: [1, 2], disabled: [0, 3], rows: SECOND }),
    }),
    linkedPage({
      name: '06_参数配置.关联之后',
      note: '关联之后:变送器2 的表里，前三条是从变送器1 关联来的(表里不带标签;"关联 1 台"只在编辑关联着的参数时出现在表单标题旁,2026-12-15 起表里不标了)。勾一条点"编辑勾选":表单标题旁写明保存后哪几台一起改，右下角的"解除关联"让这台设备改成独立的一份(别的设备不动)。删除只删这台设备上的。',
    }),
    importPage('06_参数配置.导入参数',
      '点了页头的"从寄存器管理系统导入"(2026-12-16 用户给的任务书):寄存器管理系统(他另一个项目,局域网里的网页服务)里每个产品名下录好了寄存器,选产品、勾寄存器,一次导成这台设备的参数;导入之后两边不再联动。按钮在页头右边(设备下拉框左边)而不是卡头——1280 宽的窗口里卡头放不下。第一次用先填连接设置(560 宽):服务器地址默认填好、用户名、密码;"测试连接"的结果另弹一个框;密码只存在这台电脑上,保存后不显示明文,没配置过时没有"取消"。见后面两帧。',
      regmgrSettings()),
    importPage('06_参数配置.导入参数.选产品',
      '连上之后选产品(920 宽):顶上一行是"已连接：地址 · 用户名"和"修改";产品一行一个(名称、型号、寄存器条数),已停用的排在后面、带灰标签;单选,主操作"下一步"(没选时是灰的)。',
      regmgrProducts()),
    importPage('06_参数配置.导入参数.勾选寄存器',
      '勾选寄存器(1100 宽。2026-12-25 用户提"列不能拖动,名字长了不能直接看全"之后:变量名、中文名两列各 208,放得下寄存器管理系统里最长的名字,对话框从 920 加宽到这里;清单和两张主表一样能拖列宽,见下一帧):产品名和"换一个产品";工具行"全选""全不选";清单最多露出七行、多了在里面滚动。能导入的默认都勾上、写着绿色的"可以导入";不能导入的(字符串这类、名字当不了参数名、名字或地址在这台设备上已被占用)是灰的、勾不了,最右边红字写原因。名字特别长的(第三行那一条,变量名 27 个字符)默认差一点放不下、截断成"…",停上去看全文。左下角"已勾选 n 条",主操作"导入 n 条"。导入后轻提示"已导入 n 条到「设备」",有跳过的另弹一个框列出是哪几条、为什么;参数表、侧栏的点数跟着变。',
      regmgrRegisters()),
    importPage('06_参数配置.导入参数.拖列宽',
      '正在拖清单里"变量名"这一列的列宽(2026-12-25 用户提的"列不能拖动,名字长了不能直接看全"):做法和 02、06 两张主表一样——按住表头右边的把手左右拖,把手上是一道主色的竖线,表格右缘有一条参考线跟着鼠标。默认的 208 已经放得下寄存器管理系统里最长的名字(变量名 25 个字符、中文名 15 个汉字);更长的(这一条 27 个字符)默认差一点、截断成"…",停上去看全文,或者像这样把列拖宽——这里从 208 拖到了 224,整条名字露出来了;"能不能导入"让出 16、到它的最窄 216,那一列里最长的原因跟着截断,别的列不动。松手后记在本机,双击把手恢复默认宽度。',
      regmgrRegisters({ drag: true }).concat(ResizeLines(REG_GUIDE.x, REG_GUIDE.top, REG_GUIDE.bottom))),
    paramsPage({
      name: '06_参数配置.分页', device: '变送器1', subtitle: '变送器1 · Modbus RTU 参数定义', tags: L.TAGS_SAMPLING,
      note: '参数多了一页放不下(2026-12-16 用户提的,做法照寄存器管理系统):表格下面一条分页条——左边"共 N 条",右边上一页、页码、下一页和"每页几条"(10 / 20 / 30 / 100,默认 10,记在本机)。一共 10 条以内不画,和分页之前一样。勾选跨页保留,表头全选只选当前页;新增 / 关联 / 导入之后翻到新行所在的那一页。表头每一列的文字右边有一条 9 宽的把手,平时看不见,鼠标停上去或拖动时是一道主色的竖线(见下一帧)。格子里的文字不折行、超出截断(第三行那个长显示名);双击任何一格复制全文。',
      body: [listCard(PARAMS_PAGED, { pagination: { total: 15, page: 1, pages: [1, 2] } }), formCard()],
    }),
    paramsPage({
      name: '06_参数配置.拖列宽', device: '变送器1', subtitle: '变送器1 · Modbus RTU 参数定义', tags: L.TAGS_SAMPLING,
      note: '正在拖"显示名"这一列的列宽:按住表头右边的把手左右拖,把手上是一道主色的竖线,表格右缘有一条参考线跟着鼠标。这里从 105 拖到了 156,第三行那个长显示名露出来了;别的没拖过的列按同一个比例让了一点("说明"已经在最窄上)。拖过的列就是拖到的宽度、不再让;松手后记在本机,双击把手恢复默认宽度。',
      body: [listCard(PARAMS_PAGED_WIDE, { columns: PARAM_COLUMNS_DRAG, pagination: { total: 15, page: 1, pages: [1, 2] } }), formCard()],
      // 浮层要当 Page 的选项传:挂在节点上的 overlay 构建器不认(第一遍推上去两道线没画出来)
      overlay: ResizeLines(PARAM_GUIDE_X, PARAM_TABLE.top, PARAM_TABLE.bottom),
    }),
    paramsPage({
      name: '06_参数配置.开关参数', device: '变送器1', subtitle: '变送器1 · Modbus RTU 参数定义', tags: L.TAGS_SAMPLING,
      note: '2026-12-22 用户新提的「设备读写」页(page-rw.js 的 15):新增 / 编辑参数的表单多了两个下拉——"按钮展示"和"关联到设备读写",和"曲线展示""状态展示"并排在第三行(都是"这条参数画在哪");最小值、最大值和说明挪到第四行(说明占两格),表单不变高。"关联到设备读写"选"是"的参数出现在设备读写页;"按钮展示"选"是"的在那边画成开关(给只有 0 / 1 两个值的参数用,比如循环泵控制开关)——选"是"时"关联到设备读写"自动变成"是",把"关联到设备读写"改回"否","按钮展示"也回到"否"。参数表里不列这两项(表已经有十列);要看哪几条关联到了设备读写,去那一页看。这一帧用卡头的分类筛选只看"配置参数"(变送器1 现在 16 条,筛出来两条:继电器和新加的"循环泵控制开关"),勾上它点"编辑勾选"。',
      body: [listCard(PUMP_ROWS, { checked: [1], filter: '配置参数', columns: PARAM_COLUMNS_P2 }), formCard({ title: '编辑参数：pumpSwitch', rows: pumpRows, buttons: [Button('保存定义', { kind: 'primary', icon: 'save' }), Button('取消修改', { kind: 'ghost' })] })],
    }),
    paramsPage({
      name: '06_参数配置.字序', device: '变送器1', subtitle: '变送器1 · Modbus RTU 参数定义', tags: L.TAGS_SAMPLING,
      note: '2026-12-25 加的"字序":类型是 int32 / uint32 / float32 的参数占两个寄存器,有的设备把 32 位数低字在前存——这一类参数的表单第四行在最大值后面多一个"字序"下拉,说明跟着占一格(别的类型第四行还是最小值、最大值、说明三个);读和写都按它来,老的参数没有这一项、一律高字在前。两档:"高字在前（标准）"(默认,Modbus 常见的写法)和"低字在前"(见下一帧)。起因是用户报的"uint32 写 1000 读回来是 196608"——后来(2026-12-28)查清是他从机代码的错、和字序无关,这个设置他选了留着(真的低字在前的设备用得上)。这一帧编辑的是用户设备上真实有的一条"泵单次控制时间"(uint32、读写、关联到设备读写),表里用分类筛选只看"配置参数"。设备寄存器页的寄存器没有这一项(它们的定义来自寄存器管理系统)。',
      body: [listCard(ONCE_ROWS, { checked: [1], filter: '配置参数', columns: PARAM_COLUMNS_P2 }), formCard({ title: '编辑参数：pump_once_ctrl_time', rows: onceRows(), buttons: [Button('保存定义', { kind: 'primary', icon: 'save' }), Button('取消修改', { kind: 'ghost' })] })],
    }),
    paramsPage({
      name: '06_参数配置.字序.下拉', device: '变送器1', subtitle: '变送器1 · Modbus RTU 参数定义', tags: L.TAGS_SAMPLING,
      note: '点开"字序":两档——"高字在前（标准）"(选中的那档浅蓝底)和"低字在前"。列表挂在下拉框下面 4、左缘对齐、和框一样宽,盖在表单底下的按钮行上。按设备的寄存器手册选;选错了读回来的 32 位数会是另一个数(两个寄存器对调)。',
      body: [listCard(ONCE_ROWS, { checked: [1], filter: '配置参数', columns: PARAM_COLUMNS_P2 }), formCard({ title: '编辑参数：pump_once_ctrl_time', rows: onceRows({ open: true }), buttons: [Button('保存定义', { kind: 'primary', icon: 'save' }), Button('取消修改', { kind: 'ghost' })] })],
      overlay: [wordOrderDrop(WORD_DROP.x, WORD_DROP.y, WORD_DROP.w)],
    }),
  ]);
}

/* ======== 09 报警记录 ======== */

function alarms() {
  const sm = (name, kind, icon) => Button(name, { kind, size: 'sm', icon });
  const normal = Page({
    name: '08_报警记录', active: 'alarms', connected: true, tags: L.TAGS, title: '报警记录', subtitle: '共 128 条 · 2 条未确认',
    note: '工具行左边是四个动作(确认勾选是主操作)，右边是三个筛选。未确认的用警告色标出来，级别用颜色 + 文字。',
    body: [Card({
      title: '报警记录', tag: Tag('2 未确认', 'warning'),
      toolbar: [
        sm('确认勾选', 'primary', 'check'), sm('确认全部未确认', 'secondary'), sm('删除选中', 'dangerGhost', 'trash'), sm('导出报警', 'secondary', 'download'),
        Row([], { name: '撑开', grow: 1, h: 1 }),
        Select('全部设备', { w: 150, placeholder: true, name: '按设备筛选' }), Select('全部级别', { w: 120, placeholder: true, name: '级别' }), L.Checkbox(false, '只看未确认'),
      ],
      children: [Table({
        checkbox: true, rowH: 40,
        columns: [{ title: '时间', w: 190, mono: true }, { title: '内容' }, { title: '设备', w: 170 }, { title: '级别', w: 90 }, { title: '状态', w: 100 }, { title: '确认信息', w: 210 }],
        rows: ALARMS.slice(0, 10).map((a) => [a[0], a[1], a[2], levelTag(a[3]), ackTag(a[4]), a[5]]),
        footer: Row([T('共 128 条', { style: 'caption', color: C.sub }), Row([], { name: '撑开', grow: 1, h: 1 }), L.IconButton('chevronLeft', { h: 32, w: 32 }), T('1 / 11', { style: 'caption', color: C.sub }), L.IconButton('chevronRight', { h: 32, w: 32 })], { name: '分页', w: 'fill', gap: 8, crossAlign: 'center', padding: [8, 0, 0, 0] }),
      })],
    })],
  });
  return spec('P08_alarms', '08 报警记录', [
    normal,
    Page({
      name: '08_报警记录.空', active: 'alarms', connected: true, tags: Object.assign({}, L.TAGS, { alarms: null }), title: '报警记录', subtitle: '还没有报警',
      note: '一条记录都没有：筛选照旧可用，动作都是灰的。',
      body: [Card({ title: '报警记录', tag: Tag('暂无记录'), h: 'fill', toolbar: [sm('确认勾选', 'primary', 'check'), sm('确认全部未确认', 'secondary'), sm('删除选中', 'dangerGhost', 'trash'), sm('导出报警', 'secondary', 'download')].map((b) => Object.assign({}, b, { opacity: 0.45 })), children: [L.Empty('暂无报警记录', { h: 'fill', icon: 'bell' })] })],
    }),
  ]);
}

module.exports = { statusPolicy, params, alarms };
