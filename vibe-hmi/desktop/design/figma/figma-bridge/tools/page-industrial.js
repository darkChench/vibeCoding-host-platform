'use strict';
// 「工业主题提案」(2026-12-16 用户给的任务书:专业工业仪器软件的样子,不是组件拼接出来的后台)。推到 Figma 文件「上位机」新开的一页
// 「工业主题提案」里,深浅两套,和原来的 100 帧互不影响(用户定的)。
// 这一版只画窗口框架 + 实时监控(用户定的:先做这一页,看过再推广到别的页面):
//   I01_monitor  提案_实时监控(默认:采样中、分组分图)/ .未连接 / .状态异常 / .状态详情 / .曲线下拉 / .联动 / 提案_窗口骨架(各块标尺寸)
//   I00_studies  提案_样式表(颜色、字号、控件、读数格、窗口按钮、标题栏、导航项的各种状态)
// 外壳和面板的构件在 lib-industrial.js;字号用 tokens-industrial.json 里新加的 micro / control / headline / data
const fs = require('fs');
const path = require('path');
const L = require('./lib');
const X = require('./lib-industrial');
const { T, Icon, Row, Col } = L;
const { I, Btn, IconBtn, Pick, Drop, Seg, Shell, contentCol, TilesPanel, StatusPanel, Chart, dot, vDiv, spacer } = X;

const ROOT = path.resolve(__dirname, '..', '..');
const TYPE = JSON.parse(fs.readFileSync(path.join(ROOT, 'design', 'tokens-industrial.json'), 'utf8')).type;
const PAGE = '工业主题提案';
const AT = '14:32:05';
const { READINGS } = require('./data');

// 示例曲线照 pages-a.js 里实时监控的那五条(按真实量级编,最后一点就是读数格上的当前值);颜色 = 参数在采样参数里的序号
const CURVES = {
  pressure: { name: '压力', unit: 'MPa', color: X.CHART[0], amp: 0.004, now: 0.407, text: '0.4070', seed: 11 },
  temperature: { name: '温度', unit: '℃', color: X.CHART[1], amp: 1, now: 23.6, text: '23.60', seed: 13 },
  P20: { name: '密度', unit: 'Mpa', color: X.CHART[2], amp: 0.004, now: 0.4, text: '0.4000', seed: 15 },
  midu: { name: '密度（kg）', unit: 'kg/m3', color: X.CHART[3], amp: 0.05, now: 31.918, text: '31.9180', seed: 17 },
  PPM20: { name: '微水PPM20', unit: 'PPM', color: X.CHART[4], amp: 3, now: 486.2, text: '486.2', seed: 19 },
};
// 一条示例曲线:60 个点(最近 1 分钟),最后一点正好是当前值(整条线上下平移过去)
const curve = (key, n) => {
  const c = CURVES[key];
  const v = L.walk(c.seed, n, c.now, c.amp);
  const delta = c.now - v[n - 1];
  return v.map((x) => x + delta);
};
// 默认的四张图:keys 是这张图里的曲线,range 是纵轴范围,labels 是刻度(上到下)
const GROUPS = [
  { keys: ['pressure', 'P20'], unit: 'MPa', range: [0.395, 0.415], labels: ['0.415', '0.410', '0.405', '0.400', '0.395'] },
  { keys: ['temperature'], unit: '℃', range: [22, 26], labels: ['26', '25', '24', '23', '22'] },
  { keys: ['midu'], unit: 'kg/m3', range: [31.9, 32.1], labels: ['32.10', '32.05', '32.00', '31.95', '31.90'] },
  { keys: ['PPM20'], unit: 'PPM', range: [480, 500], labels: ['500', '495', '490', '485', '480'] },
];
const X_LABELS = ['14:31:05', '14:31:35', '14:32:05'];
// 状态监测的示例参数(同 pages-a.js)。allOn 是全部读数 1;statusWith 按序号改几个:
// state 是 off(读数 0)| odd(读数不是 0 / 1)| fail(这一轮没读到)
const STATUS = [
  { name: 'preheat_ok', label: '预热成功' }, { name: 'sensor_ready', label: '传感器就绪' }, { name: 'heater_on', label: '加热器工作' },
  { name: 'fan_ok', label: '风机运转' }, { name: 'chamber_ok', label: '气室正常' },
];
const allOn = () => STATUS.map((p) => Object.assign({}, p, { state: 'on', value: '1', at: AT }));
const statusWith = (patches) => allOn().map((p, i) => (patches[i] ? Object.assign({}, p, patches[i]) : p));

/* ---------------- 尺寸 ---------------- */
// 窗口 1280×836 = 标题栏 36 + 页面区 1280×800。导航 60,内容区左右各 12 → 面板左缘 72、宽 1196;
// 趋势里一张图占一半(598),图比格子窄两边各 8。页头下面 720 高:上面 4、下面 12,面板之间 8——
// 实时点位 = 面板头 34 + 读数 76,状态条收起 38,剩下的(536)给趋势;状态详情每展开一行,趋势跟着让
// Figma 里带边框的自动布局画板,每条边线都占 1 像素:面板比内容高出 2,里面的东西从 y + 1 开始排(2026-12-16 推上去量出来的;
// 预演不算这 2 像素,所以预演里会多出几个像素的余量,不算错)
const STROKE = 2;
const PANEL_X = 60 + 12;
const PANEL_W = 1280 - PANEL_X - 12;
const CELL_W = PANEL_W / 2;
const CHART_W = CELL_W - 16;
const PLOT_L = 56; // 纵轴刻度占的宽
const PLOT_R = 12;
const PLOT_W = CHART_W - PLOT_L - PLOT_R;
const TILES_H = 34 + 76 + STROKE;
const STATUS_H = 38 + STROKE;
const TOOLBAR_H = 40;
const HEAD_H = 30;
const SEG_W = 50 + 50 + 63 + 8; // 分段选择"分组 / 叠加 / 归一化"的宽(归一化是三个字)
const P1_Y = 36 + 40 + 40 + 4; // 实时点位面板的上缘
const P2_Y = P1_Y + TILES_H + 8; // 状态条
const P3_Y = P2_Y + STATUS_H + 8; // 趋势面板
// 导航里第 index 项的上缘(第一组、没有分组线):上边距 8,一项 40、间隔 4
const NAV_Y = (index) => 36 + 8 + index * 44;

/* ---------------- 趋势 ---------------- */
// 一张图:图头 30 高(曲线的圆点和名字、单位 …… 当前值、量程、"更多"),下面是图。border 写这张图要画哪几边的分隔线
function chartCell(g, o) {
  const chartH = o.h - HEAD_H;
  const box = { L: PLOT_L, R: CHART_W - PLOT_R, Tp: 10, B: chartH - 24 };
  return Col([
    Row([
      ...g.keys.flatMap((k) => [dot(CURVES[k].color, 8), T(CURVES[k].name, { style: 'control', bold: true, name: '曲线名' })]),
      T(g.unit, { style: 'caption', color: I.muted, name: '单位' }),
      spacer(),
      ...g.keys.map((k) => T(CURVES[k].text, { style: 'control', mono: true, bold: true, color: CURVES[k].color, name: '当前值' })),
      T(g.range[0] + ' ~ ' + g.range[1], { style: 'caption', color: I.muted, name: '量程' }),
      IconBtn('more', { size: 16, w: 22, h: 22, name: '更多' }),
    ], { name: '图头', w: 'fill', h: HEAD_H, gap: 8, crossAlign: 'center' }),
    Chart({
      w: CHART_W, h: chartH, left: PLOT_L, right: PLOT_R, top: 10, bottom: 24,
      series: g.keys.map((k) => ({ color: CURVES[k].color, points: L.toPoints(curve(k, 60), box, g.range[0], g.range[1]) })),
      yLabels: g.labels,
      // 竖网格线:图区的 1/4、1/2、3/4
      xTicks: [0.25, 0.5, 0.75].map((f) => PLOT_L + f * PLOT_W),
      xLabels: [{ at: PLOT_L + 40, label: X_LABELS[0] }, { at: PLOT_L + PLOT_W / 2, label: X_LABELS[1] }, { at: CHART_W - PLOT_R - 40, label: X_LABELS[2] }],
      ...(o.cursorX == null ? {} : { cursorX: o.cursorX }),
    }),
  ], Object.assign({ name: '图/' + g.keys.map((k) => CURVES[k].name).join('、'), w: 'fill', h: o.h, padding: [0, 8] }, o.border ? { stroke: I.divider, strokeSides: o.border } : {}));
}

// 短周期趋势面板:第一行是工具行(40 高,分三组:画法 | 曲线和量程 | 时间、通讯间隔、采样 …… 右边一句操作提示),
// 下面是图区(两张一行,格子之间只有细线)。empty 是串口没连接时的图区:只有一句提示
function trendPanel(o = {}) {
  const sampling = !!o.sampling;
  const groups = o.groups || GROUPS;
  const areaH = o.h - TOOLBAR_H - STROKE;
  const tail = o.zoomed
    ? [T('正在看 14:31:20 ～ 14:31:40（20 秒）', { style: 'caption', color: I.primary, name: '窗口' }), Btn('回到最新', { icon: 'skipForward' })]
    : [T('滚轮缩放 · 拖动平移 · 双击回到最新', { style: 'caption', color: I.muted, name: '操作提示' })];
  const toolbar = Row([
    Btn('独立', { w: 50, active: !!o.single }),
    Seg(['分组', '叠加', '归一化'], o.mode || '分组'),
    vDiv(),
    Drop('曲线 ' + groups.reduce((n, g) => n + g.keys.length, 0), { w: 92, open: !!o.curvesOpen }),
    Row([L.Checkbox(o.autoRange !== false), T('自动量程', { style: 'control', color: I.sub, name: '文字' })], { name: '自动量程', gap: 6, crossAlign: 'center' }),
    vDiv(),
    Pick('时间范围', '1 分钟', { w: 144, h: 28 }),
    Pick('通讯间隔', '每 1 秒', { w: 144, h: 28 }),
    sampling ? Btn('暂停', { icon: 'pause', w: 64 }) : Btn('开始采样', { icon: 'play', w: 84, disabled: o.disabled }),
    Btn('清除', { icon: 'eraser', w: 64, disabled: o.disabled }),
    spacer(),
    ...tail,
  ], { name: '工具行', w: 'fill', h: TOOLBAR_H, padding: [0, 8], gap: 8, crossAlign: 'center', stroke: I.divider, strokeSides: 'bottom' });
  let area;
  if (o.empty) {
    area = Col([
      spacer('撑开'),
      Row([Icon('plug', 22, I.muted)], { name: '空态图标', w: 44, h: 44, radius: 22, align: 'center', crossAlign: 'center', fill: I.panel }),
      T('串口未连接：在上方工具栏连接串口后，就能开始采样', { style: 'control', color: I.sub, name: '说明' }),
      spacer('撑开'),
    ], { name: '空态', w: 'fill', h: areaH, gap: 10, align: 'center', crossAlign: 'center' });
  } else {
    const rowH = Math.floor(areaH / Math.ceil(groups.length / 2));
    const rows = [];
    for (let i = 0; i < groups.length; i += 2) {
      const last = i + 2 >= groups.length;
      rows.push(Row(groups.slice(i, i + 2).map((g, k) => chartCell(g, {
        h: rowH,
        border: (k === 0 ? 'right' : '') + (last ? '' : ' bottom'),
        cursorX: o.cursorFrac == null ? null : PLOT_L + o.cursorFrac * PLOT_W,
      })), { name: '图行', w: 'fill', h: rowH }));
    }
    area = Col(rows, { name: '图区', w: 'fill', h: areaH });
  }
  return Col([toolbar, area], { name: '短周期趋势', w: 'fill', h: o.h, fill: I.surface, stroke: I.border, radius: 'radius/md' });
}

// "曲线"下拉(展开的样子):每条曲线一行——勾选、圆点、名字、当前值、单位;底部一行文字按钮
function curveMenu(x, y) {
  const item = (k) => Row([
    L.Checkbox(true),
    dot(CURVES[k].color, 8),
    T(CURVES[k].name, { style: 'control', grow: 1, name: '曲线名' }),
    T(CURVES[k].text, { style: 'caption', mono: true, color: I.sub, name: '当前值' }),
    T(CURVES[k].unit, { style: 'caption', color: I.muted, w: 44, name: '单位' }),
  ], { name: '项/' + CURVES[k].name, w: 'fill', h: 28, padding: [0, 8], gap: 8, crossAlign: 'center' });
  return Col([
    Row([T('点一下显示 / 不显示这条曲线', { style: 'caption', color: I.muted, name: '说明' })], { name: '说明', w: 'fill', h: 28, padding: [0, 8], crossAlign: 'center' }),
    ...Object.keys(CURVES).map(item),
    Row([{ type: 'rect', name: '线', w: 'fill', h: 1, fill: I.divider }], { name: '分隔线', w: 'fill', h: 9, padding: [4, 0], crossAlign: 'center' }),
    Row(['全选', '全不选', '重新自动分组'].map((l) => T(l, { style: 'caption', color: I.primary, name: '操作/' + l })), {
      name: '底部操作', w: 'fill', h: 32, padding: [0, 8], gap: 16, align: 'spaceBetween', crossAlign: 'center',
    }),
  ], { name: '曲线菜单', x, y, w: 244, h: 'hug', padding: 4, fill: I.surface, stroke: I.border, radius: 'radius/md' });
}

// 悬浮联动的提示框:第一行是时刻,下面每条曲线一行
function trendTip(x, y) {
  return L.Tooltip({
    title: '14:31:36', x, y,
    rows: [['pressure', '0.4078'], ['temperature', '24.31'], ['P20', '0.4021'], ['midu', '31.9740'], ['PPM20', '489.6']]
      .map(([k, value]) => ({ name: CURVES[k].name, value, unit: CURVES[k].unit, color: CURVES[k].color })),
  });
}

/* ---------------- 整页 ---------------- */
// 一帧实时监控:o 里挑状态。内容区的高度是定死的(720),所以状态详情展开几行,趋势就让出多少。
// 状态详情展开时多出来的高度 = 表头 26 + 每行 26(面板头还是 38;推上去量过,行下面的线不占高度)
function monitorFrame(name, o = {}, note) {
  const sampling = o.sampling !== false;
  const status = o.status || allOn();
  const statusH = o.statusOpen ? STATUS_H + 26 * (status.length + 1) : STATUS_H;
  const trendH = X.CONTENT_H - 4 - 12 - TILES_H - 8 - statusH - 8;
  return Object.assign(X.Shell({
    nav: { active: 'monitor', sampling, alarms: 2, hover: o.navHover },
    toolbar: Object.assign({ connected: sampling }, o.toolbar || {}),
    head: { title: '实时监控', subtitle: '变送器1 · 8 个采样参数', actions: [Pick('设备', '变送器1 (slave 1)', { w: 260 })] },
    content: contentCol([
      TilesPanel({ sampling, readings: o.readings || READINGS, at: AT, states: o.readingStates }),
      StatusPanel({ sampling, list: status, open: o.statusOpen }),
      trendPanel(Object.assign({ sampling, h: trendH }, o.trend || {})),
    ]),
    overlay: o.overlay,
  }), { name, note });
}

// 窗口骨架:在默认那一帧左边放五条说明(序号对着窗口上的圆标记),窗口往右挪 300
function skeletonNotes() {
  const badge = (n, x, y) => Row([T(String(n), { style: 'micro', bold: true, color: I.onPrimary, name: '序号' })], {
    name: '标记/' + n, x, y, w: 18, h: 18, radius: 9, align: 'center', crossAlign: 'center', fill: I.primary,
  });
  const notes = [
    [1, '标题栏 36', '软件名 + 版本 + 工作区名。整条都能拖动,双击最大化 / 还原;右边的最小化、最大化、关闭各 46×36'],
    [2, '串口工具栏 40', '通信配置(串口 ~ 停止位、高级设置)| 连接状态 + 连接 / 断开 | 时间、主题。控件一律 30 高'],
    [3, '页头 40', '页面名 + 一句说明,这一页的常用控件放右边'],
    [4, '内容区 720', '四周 12,面板之间 8。实时点位 112 · 状态条 40 · 趋势 536;窗口最小时(1024 × 716)在这一块里滚动'],
    [5, '导航栏 60', '纯图标,12 个入口分三组;鼠标停上去出名字。采样中绿点、有未确认的报警黄点'],
  ];
  return [
    Col(notes.map(([n, title, text]) => Row([
      badge(n),
      Col([T(title, { style: 'control', bold: true, name: '名字' }), T(text, { style: 'caption', color: I.sub, w: 226, name: '说明' })], { name: '文字', gap: 2 }),
    ], { name: '标注/' + title, w: 'fill', padding: [10, 12], gap: 10, crossAlign: 'start', fill: I.surface, stroke: I.border, radius: X.R })), {
      name: '窗口骨架标注', x: 8, y: 8, w: 280, h: 'hug', gap: 10,
    }),
    badge(1, 291, 9), badge(2, 351, 47), badge(3, 351, 87), badge(5, 291, 700), badge(4, 291, 392),
  ];
}

function monitor() {
  // 浮层的坐标(根画板的绝对坐标,2026-12-16 推上去之后按 Figma 里量出来的位置校准):面板里的东西从面板左缘 + 1 开始;
  // "曲线"按钮在工具行里排第 5(独立 50、分段选择 171、竖线 1,间隔都是 8);图区第一张图的原点在工具行下面
  const DROP_X = PANEL_X + 1 + 8 + 50 + 8 + SEG_W + 8 + 1 + 8;
  const DROP_Y = P3_Y + 1 + (TOOLBAR_H - 28) / 2 + 28 + 4;
  const CHART_X = PANEL_X + 1 + 8;
  const CHART_Y = P3_Y + 1 + TOOLBAR_H + HEAD_H;
  const f = monitorFrame;
  return {
    page: PAGE, section: '提案 01 实时监控', key: 'I01', cols: 1, themes: ['industrialLight', 'industrial'],
    frames: [
      f('提案_实时监控', {}, '默认的样子(采样中、分组分图)。窗口 1280×836:标题栏 36 + 串口工具栏 40 + 页头 40 + 内容 720。内容区从上到下:'
        + '实时点位(8 格一行,数值 22 号等宽粗体)、状态监测(一条 38 高,重点是异常的个数)、短周期趋势(工具行分三组,图两张一行、格子之间只有细线)'),
      f('提案_实时监控.未连接', { sampling: false, trend: { empty: true, disabled: true } },
        '串口没连接:整页的骨架还在,读数是 --、状态是"未采样"、图区只有一句提示(和现在"整页空态"不同——连上之前也看得出东西会出现在哪)'),
      f('提案_实时监控.状态异常', {
        readings: READINGS.map((r, i) => (i === 3 ? Object.assign({}, r, { error: '读取失败：无数据' }) : r)),
        readingStates: READINGS.map((r, i) => (i === 3 ? 'fail' : 'ok')),
        status: statusWith({ 0: { state: 'off', value: '0' }, 4: { state: 'fail', error: '超时' } }),
      }, '有异常时:读数格里读不到的那一格数值是红色的 -- 并写原因;状态条把"异常 N"放大成红色,后面跟是哪几个、怎么回事'),
      f('提案_实时监控.状态详情', { statusOpen: true, status: statusWith({ 0: { state: 'off', value: '0' }, 2: { state: 'odd', value: '2' } }) },
        '点了"详情"展开成一张紧凑的表(一行 26 高):状态点、显示名、参数名、读数、说明;有问题的行铺同色的浅底。趋势让出这些高度'),
      f('提案_实时监控.曲线下拉', {
        navHover: 'deviceManage', toolbar: { hover: 'advanced' },
        overlay: [curveMenu(DROP_X, DROP_Y), X.NavTip('设备管理', '3 台', 64, NAV_Y(1) + 6)],
      }, '"曲线"下拉:每条一行(勾选、颜色、当前值),底部"全选 / 全不选 / 重新自动分组"。顺带画了导航项停上去的提示、串口工具栏里图标的悬停'),
      f('提案_实时监控.联动', { trend: { cursorFrac: 0.42 }, overlay: [trendTip(CHART_X + PLOT_L + 0.42 * PLOT_W + 14, CHART_Y + 40)] },
        '鼠标停在任意一张图上:所有图同一条竖虚线,一个提示框列出这一时刻的每条曲线'),
      { name: '提案_窗口骨架', extends: '提案_实时监控', w: 1580, set: [{ path: '窗口', x: 300 }, { add: skeletonNotes() }],
        note: '窗口骨架:五条说明的序号对着窗口上的圆标记' },
    ],
  };
}

/* ---------------- 样式表 ---------------- */
function studies() {
  const cap = (text, o = {}) => T(text, Object.assign({ style: 'caption', color: I.muted }, o));
  const section = (title, note, body) => Col([
    Row([T(title, { style: 'headline', name: '小节' }), note ? cap(note, { name: '说明' }) : null], { name: '小节标题', w: 'fill', gap: 12, crossAlign: 'end' }),
    body,
  ], { name: '小节/' + title, w: 'fill', gap: 12 });
  // 一个样张:东西在上,名字在下
  const piece = (node, text) => Col([node, cap(text, { name: '标注' })], { name: '样张/' + text, gap: 6, crossAlign: 'center' });
  const strip = (items, name, gap) => Row([].concat(items), { name, w: 'fill', gap: gap == null ? 28 : gap, crossAlign: 'start' });

  const swatch = (name) => Col([
    { type: 'rect', name: '色块', w: 64, h: 30, radius: X.R, fill: 'color/' + name, stroke: I.border },
    cap(name, { color: I.sub, name: '名字' }),
    T('{{hex:color/' + name + '}}', { style: 'micro', mono: true, name: '色值' }),
  ], { name: '颜色/' + name, gap: 2 });
  const swatchRow = (title, names) => Row([cap(title, { w: 88, name: '组' })].concat(names.map(swatch)), { name: '色卡/' + title, w: 'fill', gap: 16, crossAlign: 'start' });
  const colors = Col([
    swatchRow('底和面', ['bg', 'surface', 'surface/alt', 'hover']),
    swatchRow('线和格', ['border', 'divider', 'grid']),
    swatchRow('文字', ['text/primary', 'text/secondary', 'text/muted']),
    swatchRow('主色和状态色', ['primary', 'primary/soft', 'success', 'success/soft', 'warning', 'warning/soft', 'danger', 'danger/soft']),
    swatchRow('曲线', Array.from({ length: 10 }, (_, i) => 'chart/' + (i + 1))),
  ], { name: '色卡', w: 'fill', gap: 14 });

  const sample = {
    micro: '刻度、色值 14:32:05', caption: '说明、次要信息', control: '控件里的文字、面板标题', body: '正文、表格里的内容',
    headline: '页头标题', title: '对话框标题', value: '读数 0.4070', data: '读数格 0.4070', display: '大数 0.4070',
  };
  const types = Col(Object.keys(sample).map((role) => {
    const t = TYPE[role];
    return Row([
      T(sample[role], { style: role, bold: t.weight === 'bold', w: 400, name: '样张' }),
      cap(role + ' ' + t.size + ' / ' + t.lineHeight + (t.weight === 'bold' ? ' 粗' : ''), { w: 160, mono: true, name: '字号' }),
    ], { name: '字号/' + role, w: 'fill', crossAlign: 'center' });
  }), { name: '字号', w: 'fill', gap: 4 });

  const controls = Col([
    strip([
      piece(Btn('连接', { kind: 'primary', w: 64, h: 30 }), '主按钮(一页一个)'),
      piece(Btn('断开', { w: 64, h: 30 }), '次要按钮'),
      piece(Btn('清除', { kind: 'ghost' }), '没有底的'),
      piece(Btn('独立', { w: 50, active: true }), '开关打开时'),
      piece(Btn('暂停', { icon: 'pause', w: 64 }), '带图标 · 工具行 28 高'),
      piece(Btn('开始采样', { icon: 'play', w: 84, disabled: true }), '不可点'),
    ], '按钮'),
    strip([
      piece(Pick('串口', 'COM47', { w: 128 }), '下拉框 · 工具栏 30 高'),
      piece(Pick('波特率', '9600', { w: 116, focus: true }), '拿到焦点'),
      piece(Pick('串口', '选择串口', { w: 128, placeholder: true }), '占位文字'),
      piece(Drop('曲线 5', { w: 92 }), '带箭头的按钮'),
      piece(Drop('曲线 5', { w: 92, open: true }), '打开时'),
      piece(Seg(['分组', '叠加', '归一化'], '分组'), '分段选择 28 高'),
    ], '下拉和分段'),
    strip([
      piece(L.Checkbox(true, '自动量程'), '勾选'),
      piece(L.Checkbox(false, '自动量程'), '没勾'),
      piece(L.Switch(true), '开'),
      piece(L.Switch(false), '关'),
      piece(X.Conn(true), '连接状态'),
      piece(X.Conn(false), '没连接'),
      piece(IconBtn('sliders', { size: 16 }), '图标按钮'),
      piece(IconBtn('sliders', { hover: true }), '停上去'),
    ], '勾选、开关、状态'),
  ], { name: '控件', w: 'fill', gap: 22 });

  const tiles = TilesPanel({
    sampling: true, at: AT, states: ['ok', 'fail', 'idle', 'ok'],
    readings: READINGS.slice(0, 4).map((r, i) => (i === 1 ? Object.assign({}, r, { error: '读取失败：无数据' }) : r)),
  });

  const winButtons = (o) => Row([X.WinBtn('min', o.min), X.WinBtn(o.restore ? 'restore' : 'max'), X.WinBtn('close', o.close)], { name: '窗口按钮', gap: 0, fill: I.bg });
  const titleSample = (o, text) => piece(Col([X.TitleBar(o)], { name: '标题栏', w: 560, stroke: I.border }), text);
  const win = Col([
    strip([
      piece(winButtons({}), '平时'),
      piece(winButtons({ min: true }), '停在最小化上'),
      piece(winButtons({ close: true }), '停在关闭上'),
      piece(winButtons({ restore: true }), '最大化之后(还原)'),
    ], '窗口按钮 46×36'),
    titleSample({}, '标题栏:平时'),
    titleSample({ closeHover: true }, '停在关闭按钮上'),
    titleSample({ maximized: true }, '最大化之后'),
  ], { name: '窗口按钮和标题栏', w: 'fill', gap: 16 });

  const nav = Row([
    X.Nav({ active: 'monitor', sampling: true, alarms: 2, hover: 'deviceManage' }),
    Col([
      cap('鼠标停上去:名字 + 状态'),
      Row([X.NavTip('设备管理', '3 台', 0, 0)], { name: '提示/设备管理' }),
      Row([X.NavTip('实时监控', '采集中 · 8 个参数', 0, 0)], { name: '提示/实时监控' }),
      Row([X.NavTip('报警记录', '2 条未确认', 0, 0)], { name: '提示/报警记录' }),
    ], { name: '提示样张', gap: 10 }),
  ], { name: '导航样张', w: 'fill', h: 600, gap: 20, crossAlign: 'start' });

  return {
    page: PAGE, section: '提案 00 样式与骨架', key: 'I00', cols: 1, themes: ['industrialLight', 'industrial'],
    frames: [{
      // 高度写死(预演里量出来内容是 2288,再多留 12):构建器按画板声明的高度排分区,写 hug 分区会只有一小条
      name: '提案_样式表', w: 1280, h: 2300, layout: 'vertical', padding: [16, 24, 24, 24], gap: 24, fill: I.bg,
      note: '工业主题的样式表:颜色、字号、控件、读数格、窗口按钮、标题栏、导航项。深色一套的颜色是用户给的;浅色是照着推的',
      children: [
        Row([T('工业主题 · 样式表', { style: 'title', name: '标题' }), cap('深浅各一份;控件圆角 4、面板圆角 6', { name: '说明' })], {
          name: '页头', w: 'fill', gap: 12, crossAlign: 'end',
        }),
        section('颜色', '深色是用户给的;浅色是照着推的——主色和状态色取同色相更深的一阶,保证白字压得住、浅底上看得清', colors),
        section('字号', '思源黑体;数值、刻度、参数名用等宽的字体(小数点对得齐)', types),
        section('控件', '输入类的控件用比工具栏更深一层的底 + 细边,看得出是凹进去的;连接 / 断开等宽,切换时不跳', controls),
        section('读数格', '实时点位里的一格:名称 + 单位 / 等宽粗体的数值 / 时刻;读不到时写原因。第二格读失败、第三格还没读到数', tiles),
        section('窗口按钮和标题栏', '标题栏 36 高,和应用同一个底;整条可拖动,右边的按钮不拖', win),
        section('导航项', '60 宽,项 40×40、图标 20;当前项低饱和蓝的底,停上去是 hover 色;右上角的小点是状态', nav),
      ],
    }],
  };
}

module.exports = { I01_monitor: monitor, I00_studies: studies };
