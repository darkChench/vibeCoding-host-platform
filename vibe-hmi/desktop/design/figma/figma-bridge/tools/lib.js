'use strict';
// 上位机设计稿的构件库。每个函数都返回规格里的一个节点(纯 JSON),gen-pages.js 用它们拼出各页。
// 尺寸是桌面端的(窗口 1280×800):字号比 LVGL 那套(800×480 的近距离小屏)小一号,颜色、圆角、间距原样沿用。
// 这里只认三种状态色:success / warning / danger,再加 default(灰)。颜色永远配文字,不只靠颜色。

const C = {
  bg: 'color/bg', surface: 'color/surface', alt: 'color/surface/alt',
  text: 'color/text/primary', sub: 'color/text/secondary', border: 'color/border', divider: 'color/divider',
  primary: 'color/primary', soft: 'color/primary/soft', onPrimary: 'color/on/primary',
  success: 'color/success', successSoft: 'color/success/soft',
  warning: 'color/warning', warningSoft: 'color/warning/soft',
  danger: 'color/danger', dangerSoft: 'color/danger/soft',
  scrim: 'color/scrim',
};
const TONE = {
  success: { color: C.success, soft: C.successSoft },
  warning: { color: C.warning, soft: C.warningSoft },
  danger: { color: C.danger, soft: C.dangerSoft },
  primary: { color: C.primary, soft: C.soft },
  default: { color: C.sub, soft: C.alt },
};
const CHART = ['color/chart/1', 'color/chart/2', 'color/chart/3', 'color/chart/4', 'color/chart/5', 'color/chart/6', 'color/chart/7', 'color/chart/8', 'color/chart/9', 'color/chart/10'];

// 图标:Lucide 的线稿路径(24×24 视图盒),构建器会把它们包成描边的 svg
const ICON = {
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  unplug: '<path d="m19 5 3-3"/><path d="m2 22 3-3"/><path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z"/><path d="M7.5 13.5 10 11"/><path d="M10.5 16.5 13 14"/><path d="m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z"/>',
  chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1 1 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  sliders: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  circleCheck: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  circleX: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
  arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  download: '<path d="M12 17V3"/><path d="m6 11 6 6 6-6"/><path d="M19 21H5"/>',
  // 上传(设备读写页的"写入全部",2026-12-28 加的):和界面的 UploadIcon(lucide)同一个画法
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  folder: '<path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
  // 收起 / 展开侧栏:三道线,中间那道让出一个实心的小三角箭头(2026-12-14 照寄存器管理系统的图标改的,用户定的;
  // 原来是空心的人字箭头)。图形是 Arco 的 IconMenuFold / IconMenuUnfold(视图盒 48、线宽 4,等比缩到视图盒 24、线宽 2):
  // 闭合的小三角被 2 宽的描边盖满,看上去就是实心的
  menuFold: '<path d="M21 5.5H3"/><path d="M21 12H11"/><path d="M21 18.5H3"/><path d="M6.83 13.456l-2.41-1.559 2.41-1.559v3.118Z"/>',
  menuUnfold: '<path d="M3 5.5h18"/><path d="M11 12h10"/><path d="M3 18.5h18"/><path d="M4 10.441 6.41 12 4 13.559v-3.118Z"/>',
  // 断开的链接("解除关联"),Lucide 1.86 的 link-off
  linkOff: '<path d="M11.328 5.672 12.5 4.5a5 5 0 0 0 8.415 3.51A5 5 0 0 1 19.5 11.5l-1.172 1.172"/><path d="m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11"/><path d="M14.828 9.172 15 9"/><path d="m2 2 20 20"/><path d="m9 15 3-3"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  // 密码框右边的眼睛(2026-12-16 从寄存器管理系统导入参数的连接设置)
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  // 趋势区(2026-12-04):收起点位卡、图卡头的"更多"和拖动把手、"回到最新"
  chevronUp: '<path d="m18 15-6-6-6 6"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  grip: '<circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/>',
  skipForward: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
  // 分类管理(2026-12-21 的提案):Lucide 的 list-tree
  listTree: '<path d="M21 12h-8"/><path d="M21 6H8"/><path d="M21 18h-8"/><path d="M3 6v4c0 1.1.9 2 2 2h3"/><path d="M3 10v6c0 1.1.9 2 2 2h3"/>',
  // 设备读写(2026-12-22 的提案):Lucide 的 toggle-right
  toggle: '<rect width="20" height="12" x="2" y="6" rx="6"/><circle cx="16" cy="12" r="2"/>',
  // 状态监测(2026-12-15):还没读到数时的虚线圈(国网页的传感器状态没读时用的也是它)
  circleDashed: '<path d="M10.1 2.182a10 10 0 0 1 3.8 0"/><path d="M13.9 21.818a10 10 0 0 1-3.8 0"/><path d="M17.609 3.721a10 10 0 0 1 2.69 2.7"/><path d="M2.182 13.9a10 10 0 0 1 0-3.8"/><path d="M20.279 17.609a10 10 0 0 1-2.7 2.69"/><path d="M21.818 10.1a10 10 0 0 1 0 3.8"/><path d="M3.721 6.391a10 10 0 0 1 2.7-2.69"/><path d="M6.391 20.279a10 10 0 0 1-2.69-2.7"/>',
};

/* ---------------- 基础 ---------------- */

function T(text, o = {}) {
  const n = { type: 'text', text: String(text) };
  if (o.name) n.name = o.name;
  n.style = o.style || 'body';
  if (o.bold) n.weight = 'bold';
  if (o.color) n.color = o.color;
  if (o.align) n.align = o.align;
  if (o.valign) n.valign = o.valign;
  if (o.mono) n.mono = true;
  for (const k of ['w', 'h', 'grow', 'opacity', 'x', 'y']) if (o[k] !== undefined && o[k] !== null) n[k] = o[k];
  return n;
}

function Icon(name, size, color) {
  if (!ICON[name]) throw new Error('没有这个图标: ' + name);
  return { type: 'icon', name: '图标/' + name, svg: ICON[name], size: size || 20, color: color || C.sub };
}

function Box(layout, children, o = {}) {
  const n = { layout };
  for (const k of ['name', 'w', 'h', 'padding', 'gap', 'align', 'crossAlign', 'fill', 'stroke', 'strokeWeight', 'strokeSides', 'radius', 'opacity', 'clip', 'x', 'y', 'grow', 'scroll', 'overflow', 'note', 'onClick']) {
    if (o[k] !== undefined) n[k] = o[k];
  }
  n.children = (children || []).filter(Boolean);
  return n;
}
const Row = (children, o) => Box('horizontal', children, o);
const Col = (children, o) => Box('vertical', children, o);

/* ---------------- 小部件 ---------------- */

/** 状态小标签:同色的浅底 + 同色的字。tone: success | warning | danger | primary | default */
function Tag(text, tone = 'default', o = {}) {
  const t = TONE[tone] || TONE.default;
  return Row([o.icon ? Icon(o.icon, 12, t.color) : null, T(text, { style: 'caption', bold: tone !== 'default', color: t.color })], {
    name: o.name || '标签/' + text, h: 22, padding: [0, 8], gap: 4, crossAlign: 'center', radius: 'radius/sm', fill: t.soft,
  });
}

const BTN = {
  primary: { fill: C.primary, color: C.onPrimary },
  secondary: { fill: C.alt, color: C.text },
  ghost: { fill: null, color: C.text },
  danger: { fill: C.danger, color: C.onPrimary },
  dangerGhost: { fill: null, color: C.danger },
};
/** 按钮。kind: primary(一页只放一个) | secondary | ghost | danger | dangerGhost;size 'sm' 是工具行里的小号;active 是开关类按钮打开时的样子 */
function Button(text, o = {}) {
  const k = o.active ? { fill: C.soft, color: C.primary } : BTN[o.kind || 'secondary'];
  const sm = o.size === 'sm';
  return Row([o.icon ? Icon(o.icon, sm ? 14 : 16, k.color) : null, T(text, { style: sm ? 'caption' : 'body', bold: true, color: k.color })], {
    name: '按钮/' + text, h: sm ? 32 : 36, padding: [0, sm ? 12 : 16], gap: sm ? 6 : 8, crossAlign: 'center', radius: 'radius/sm', fill: k.fill,
    ...(o.w ? { w: o.w } : {}), ...(o.align ? { align: o.align } : {}),
    ...(o.disabled ? { opacity: 0.45 } : {}), ...(o.onClick ? { onClick: o.onClick } : {}),
  });
}

/**
 * 图标按钮。默认是 36 的白底细边框方块、18 的次要色图标。
 * ghost 是没有底、没有边框的那一种(2026-12-14 照寄存器系统改的,用户定的):36 见方、鼠标停上去是浅灰底;
 * 顶栏的三个图标按钮(收起 / 展开菜单、高级设置、主题)都是它。顶栏重做成 64 高的那一次,它从 32 见方、16 号图标
 * 改成 36 见方、18 号图标,和顶栏里别的控件一样高(组件样张里画了平时和悬停两个状态)。size / color / w / h / fill / stroke 都能单独改
 */
function IconButton(icon, o = {}) {
  const g = !!o.ghost;
  return Row([Icon(icon, o.size || 18, o.color || (g ? C.primary : C.sub))], {
    name: '图标按钮/' + (o.name || icon), w: o.w || 36, h: o.h || 36, align: 'center', crossAlign: 'center', radius: 'radius/sm',
    fill: o.fill === undefined ? (g ? null : C.surface) : o.fill, stroke: o.stroke === undefined ? (g ? null : C.border) : o.stroke,
    ...(o.onClick ? { onClick: o.onClick } : {}),
  });
}

/** 下拉框(画的是收起的样子)。overflow: 预演按字宽估算说放不下时标成有意的(它把英文字母估得比 Noto Sans SC 宽;只给预演看) */
function Select(value, o = {}) {
  // o.open:下拉列表开着的时候——框是主色细边、框里的字变淡(组件库就这样)。列表本身不在构件里,画在帧的 overlay 上(pages-a 的 pollIntervalDrop)
  return Row([T(value, { style: 'body', color: o.placeholder || o.open ? C.sub : C.text, grow: 1 }), Icon('chevronDown', 16)], {
    name: o.name || '下拉/' + value, w: o.grow ? undefined : (o.w || 160), grow: o.grow, h: o.h || 36, padding: [0, 12], gap: 8, crossAlign: 'center', radius: 'radius/sm',
    ...(o.overflow ? { overflow: true } : {}),
    fill: C.surface, stroke: o.open ? C.primary : (o.stroke || C.border),
  });
}

/** 输入框。placeholder 时字是次要色;focus 画主色描边;readonly 用浅底 */
function Input(value, o = {}) {
  return Row([T(value, { style: o.style || 'body', color: o.placeholder ? C.sub : C.text, mono: o.mono, grow: 1 }), o.suffix || null], {
    name: o.name || '输入框', w: o.grow ? undefined : (o.w || 200), grow: o.grow, h: o.h || 36, padding: [0, 12], gap: 8, crossAlign: 'center', radius: 'radius/sm',
    fill: o.readonly ? C.alt : C.surface, stroke: o.focus ? C.primary : C.border, strokeWeight: o.focus ? 2 : 1,
  });
}

/** 只读的值标签(顶栏的通信格式 8N1):和下拉框一样高、一样的圆角和细边,浅灰底、没有箭头,看得出是只读的 */
function ValueLabel(text, o = {}) {
  return Row([T(text, { style: 'body', grow: 1 })], {
    name: o.name || '只读标签/' + text, w: o.w || 56, h: 36, padding: [0, 12], crossAlign: 'center', radius: 'radius/sm', fill: C.alt, stroke: C.border,
  });
}

/**
 * 连接状态标签(顶栏):已连接是绿色圆点 +「已连接」(成功色的浅底、成功色的字),未连接是灰色圆点 +「未连接」(浅灰底、次要色的字)。
 * 36 高,和旁边的按钮一样高;宽是固定的,两种状态一样宽,连接、断开时右边的按钮不跳
 */
function ConnStatus(connected) {
  const on = !!connected;
  return Row([
    { type: 'rect', name: '圆点', w: 8, h: 8, radius: 4, fill: on ? C.success : C.sub },
    T(on ? '已连接' : '未连接', { style: 'body', bold: true, color: on ? C.success : C.sub }),
  ], { name: '连接状态/' + (on ? '已连接' : '未连接'), w: 84, h: 36, padding: [0, 12], gap: 6, align: 'center', crossAlign: 'center', radius: 'radius/sm', fill: on ? C.successSoft : C.alt });
}

function Switch(on) {
  return Row([{ type: 'rect', name: '滑块', w: 16, h: 16, radius: 8, fill: on ? C.onPrimary : C.text }], {
    name: '开关', w: 36, h: 20, padding: 2, radius: 10, fill: on ? C.primary : C.alt, align: on ? 'end' : 'start', crossAlign: 'center',
  });
}

function Checkbox(checked, label) {
  const box = checked
    ? Row([Icon('check', 12, C.onPrimary)], { name: '勾选框', w: 16, h: 16, align: 'center', crossAlign: 'center', radius: 4, fill: C.primary })
    : Row([], { name: '勾选框', w: 16, h: 16, radius: 4, fill: C.surface, stroke: C.border });
  if (label == null) return box;
  return Row([box, T(label)], { name: '复选/' + label, gap: 8, crossAlign: 'center' });
}

/** 分段选择( mutually exclusive 的几个选项) */
function Segmented(options, active, o = {}) {
  return Row(options.map((x) => Row([T(x, { style: 'caption', bold: x === active, color: x === active ? C.primary : C.sub })], {
    name: '段/' + x, h: o.h || 32, padding: [0, 12], align: 'center', crossAlign: 'center', radius: 4, fill: x === active ? C.surface : null,
  })), { name: '分段选择', padding: 2, gap: 2, radius: 'radius/sm', fill: C.alt });
}

/** 表单的一行:标签 + 控件(+ 说明) */
function Field(label, control, o = {}) {
  return Row([T(label, { w: o.labelW || 96, name: '标签' }), control, typeof o.hint === 'string' ? T(o.hint, { style: 'caption', color: o.hintTone ? TONE[o.hintTone].color : C.sub }) : (o.hint || null)], {
    name: '字段/' + label, w: o.w || 'fill', gap: 12, crossAlign: 'center',
  });
}

/** "名称:值"的一行信息 */
function InfoRow(label, value, o = {}) {
  return Row([T(label, { w: o.labelW || 96, color: C.sub }), typeof value === 'object' ? value : T(value, { mono: o.mono, color: o.color || C.text, grow: 1 })], {
    name: '信息/' + label, w: 'fill', gap: 12, crossAlign: 'center',
  });
}

/** 等宽的一块文字:报文、日志、工具返回 */
function Log(lines, o = {}) {
  return Col(lines.map((l) => T(l, { style: 'caption', mono: true, name: '行', color: o.color || C.text })), {
    name: o.name || '报文', w: o.w || 'fill', padding: 12, gap: 2, fill: o.fill || C.alt, radius: 'radius/sm', ...(o.h ? { h: o.h, scroll: true } : {}),
  });
}

/** 空状态:圆底的图标 + 一句话(+ 一个按钮) */
function Empty(text, o = {}) {
  return Col([
    Row([Icon(o.icon || 'inbox', 28, C.sub)], { name: '图标', w: 48, h: 48, align: 'center', crossAlign: 'center', radius: 24, fill: C.alt }),
    T(text, { style: 'body', color: C.sub, align: 'center', w: o.textW }),
    o.button || null,
  ], { name: '空态', w: 'fill', h: o.h || 'fill', padding: 24, gap: 12, align: 'center', crossAlign: 'center' });
}

/* ---------------- 卡片、表格 ---------------- */

/** 卡片:白底、细边、圆角 10。可以有卡头(标题 + 标签 + 右侧操作)、工具行和内容 */
function Card(o = {}) {
  const kids = [];
  if (o.title || o.extra) {
    kids.push(Row([
      // after:标题组里标签后面再塞几个节点(通用;状态监测那一栏的汇总 2026-12-16 去掉之后,这套设计里暂时没有用到)
      Row([o.title ? T(o.title, { bold: true, name: '标题' }) : null, o.tag || null].concat(o.after || []).concat([o.subtitle ? T(o.subtitle, { style: 'caption', color: C.sub }) : null]), { name: '标题组', gap: 8, crossAlign: 'center' }),
      o.extra && o.extra.length ? Row(o.extra, { name: '操作', gap: 8, crossAlign: 'center' }) : null,
    ], { name: '卡头', w: 'fill', align: 'spaceBetween', crossAlign: 'center' }));
  }
  if (o.toolbar) kids.push(Row(o.toolbar, { name: '工具行', w: 'fill', gap: 8, crossAlign: 'center' }));
  kids.push(...[].concat(o.children || []).filter(Boolean));
  const hasHead = !!(o.title || o.toolbar);
  return Col(kids, {
    name: o.name || '卡片/' + (o.title || ''),
    w: o.w || 'fill', h: o.h, padding: o.padding === undefined ? [hasHead ? 14 : 20, 20, 20, 20] : o.padding,
    gap: o.gap === undefined ? (o.toolbar || hasHead ? 12 : 16) : o.gap, fill: o.fill || C.surface, stroke: C.border, radius: 'radius/md',
    ...(o.scroll ? { scroll: true } : {}), ...(o.noClip ? { clip: false } : {}),
  });
}

/**
 * 表格:一行表头(浅底、次要色小字)+ 等高的行(行间细线)。
 * columns: [{ title, w(数字或省略=均分剩余宽度), align: 'right', mono, color }]
 * rows: 二维数组;单元格可以是字符串,也可以是一个节点(标签、按钮……)
 * checkbox 时 checked 是勾上的行、selected 是浅蓝底的行;disabled 是勾不了的行(只画一个浅一半的空框,
 * 格子里的字要调用方自己画成次要色;2026-12-14 参数关联的挑选框加的)
 * headerChecked 是表头那一格画成勾上的(能勾的行都勾了时;2026-12-16 导入寄存器的清单加的)
 */
function Table(o) {
  const rowH = o.rowH || 40;
  const headH = o.headH || 36;
  const columns = o.columns;
  const cells = (values, header, rowIndex) => {
    const out = [];
    if (o.checkbox) {
      const off = !header && (o.disabled || []).includes(rowIndex);
      out.push(Row([off
        ? Row([], { name: '勾选框', w: 16, h: 16, radius: 4, fill: C.surface, stroke: C.border, opacity: 0.45 })
        : Checkbox(header ? !!o.headerChecked : (o.checked || []).includes(rowIndex))], { name: header ? '表头/勾选' : '勾选', w: 44, h: header ? headH : rowH, padding: [0, 12], crossAlign: 'center' }));
    }
    columns.forEach((col, ci) => {
      const raw = values ? values[ci] : null;
      let child;
      if (raw && typeof raw === 'object') child = raw;
      else {
        const empty = raw == null || raw === '';
        child = T(header ? col.title : (empty ? (col.empty || '—') : raw), {
          style: 'caption', bold: header, color: header || empty ? C.sub : (col.color || C.text),
          align: col.align === 'right' ? 'right' : 'left', mono: col.mono,
          grow: col.w ? 0 : 1,
        });
      }
      out.push(Row([child], { name: header ? '表头/' + col.title : '单元格', w: col.w, grow: col.w ? 0 : 1, h: header ? headH : rowH, padding: [0, 12], crossAlign: 'center', align: col.align === 'right' ? 'end' : 'start' }));
    });
    return out;
  };
  const kids = [Row(cells(null, true), { name: '表头', w: 'fill', fill: C.alt, radius: 'radius/sm' })];
  (o.rows || []).forEach((r, i) => kids.push(Row(cells(r, false, i), {
    name: '行/' + (i + 1), w: 'fill', fill: (o.selected || []).includes(i) ? C.soft : null,
    stroke: i < o.rows.length - 1 ? C.border : null, strokeSides: 'bottom',
  })));
  if (o.footer) kids.push(o.footer);
  return Col(kids, { name: o.name || '表格', w: 'fill', gap: 0, ...(o.h ? { h: o.h, scroll: true } : {}) });
}

/** 拖列宽时的两道线(画在帧的 overlay 上,绝对坐标;2026-12-16):表格右缘跟着鼠标的参考线(从表头顶到表格底),
 *  和表头那一格把手上的竖线(离格子上下各 9、靠着格子右缘往里 5) */
const ResizeLines = (guideX, top, bottom) => [
  { type: 'rect', name: '参考线(跟着鼠标)', x: guideX, y: top, w: 1, h: bottom - top, fill: C.primary },
  { type: 'rect', name: '把手上的竖线', x: guideX - 5, y: top + 9, w: 1, h: 18, fill: C.primary },
];

/**
 * 分页条(2026-12-16 用户提的,做法照他另一个项目「寄存器管理系统」;设备管理、参数配置两张表的下面):左边"共 N 条"是次要色,
 * 右边是上一页、页码(当前页是主色的字 + 主色细框,字不加粗)、下一页,再隔 16 是"每页几条"的下拉。12 的字,和表格隔着 12(卡片自己的间隔)。
 * 尺寸照组件库在界面截图里量的(2026-12-16 晚上;第一版按 32 画的,差了 4):页码格 36×36、间隔 8、圆角 6,上一页 / 下一页也是 36×36(在第一页时
 * "上一页"是淡的),"每页几条"98×36,整行 36 高
 * 一共 10 条以内(最小一档就放得下)不画——调用方自己判断,不传就不画
 */
function Pagination(o) {
  const page = (n) => Row([T(String(n), { style: 'caption', color: n === o.page ? C.primary : C.text })], {
    name: '页码/' + n, w: 36, h: 36, align: 'center', crossAlign: 'center', ...(n === o.page ? { stroke: C.primary, radius: 'radius/sm' } : {}),
  });
  const last = (o.pages || []).length;
  const nav = (name, icon, disabled) => Object.assign(Row([Icon(icon, 12, C.sub)], { name, w: 36, h: 36, align: 'center', crossAlign: 'center' }), disabled ? { opacity: 0.7 } : {});
  return Row([
    T('共 ' + o.total + ' 条', { style: 'caption', color: C.sub, name: '总数' }),
    Row([], { name: '撑开', grow: 1, h: 1 }),
    Row([
      nav('上一页', 'chevronLeft', (o.page || 1) <= 1),
      ...(o.pages || []).map(page),
      nav('下一页', 'chevronRight', (o.page || 1) >= last),
    ], { name: '页码', gap: 8, crossAlign: 'center' }),
    Row([T(o.size || '10 条 / 页', { style: 'caption', name: '每页几条' }), Icon('chevronDown', 12, C.sub)], {
      name: '每页几条', w: 98, h: 36, padding: [0, 11], gap: 4, align: 'spaceBetween', crossAlign: 'center', radius: 'radius/sm', stroke: C.border,
    }),
  ], { name: '分页条', w: 'fill', h: 36, gap: 16, crossAlign: 'center' });
}

/** 指标卡:名称、数值 + 单位、一行说明 */
function Kpi(o) {
  return Col([
    T(o.label, { style: 'caption', color: C.sub, name: '名称' }),
    Row([T(o.value, { style: 'value', name: '数值', color: o.tone ? TONE[o.tone].color : C.text }), o.unit ? T(o.unit, { style: 'caption', color: C.sub }) : null], { name: '数值行', gap: 4, crossAlign: 'end' }),
    o.sub ? (typeof o.sub === 'object' ? o.sub : T(o.sub, { style: 'caption', color: o.subTone ? TONE[o.subTone].color : C.sub, name: '说明' })) : null,
  ], { name: '指标/' + o.label, w: o.w || 'fill', padding: 16, gap: 8, fill: C.surface, stroke: C.border, radius: 'radius/md' });
}

/** 读数卡(实时点位):名称、数值 + 单位、状态行 */
function Metric(o) {
  const state = o.state || 'none';
  const status = state === 'ok'
    ? T('更新于 ' + o.at, { style: 'caption', color: C.sub, name: '状态' })
    : state === 'fail'
      ? Row([Icon('circleX', 12, C.danger), T(o.error || '读取失败：无数据', { style: 'caption', color: C.danger })], { name: '状态', gap: 4, crossAlign: 'center' })
      : T('还没有读到数据', { style: 'caption', color: C.sub, name: '状态' });
  return Col([
    T(o.label, { style: 'caption', color: C.sub, name: '名称' }),
    Row([T(o.value, { style: 'value', name: '数值' }), T(o.unit, { style: 'caption', color: C.sub })], { name: '数值行', gap: 4, crossAlign: 'end' }),
    status,
  ], { name: '读数/' + o.label, w: 'fill', padding: 12, gap: 4, fill: C.surface, stroke: C.border, radius: 'radius/md' });
}

/** 四列的读数网格 */
function MetricGrid(list, cols = 4) {
  const rows = [];
  for (let i = 0; i < list.length; i += cols) rows.push(Row(list.slice(i, i + cols), { name: '读数行', w: 'fill', gap: 12 }));
  return Col(rows, { name: '读数网格', w: 'fill', gap: 12 });
}

/**
 * 状态灯(实时监控页的"状态监测"一栏,2026-12-15):同色的灯芯 + 外面一圈同色的光晕(20% 的不透明度)。tone: success(读数是 1,绿灯)/ danger(读数是 0,红灯)/ warning(读数不是 0 / 1,黄灯)。
 * 外圈 40、灯芯 20;这一层不做自动布局,灯芯用绝对坐标摆在正中(界面里是两层圆叠在一起)
 */
function Lamp(tone, o = {}) {
  const size = o.size || 40;
  const core = Math.round(size / 2);
  return { name: '灯/' + tone, layout: 'none', w: size, h: size, children: [
    { type: 'rect', name: '光晕', x: 0, y: 0, w: size, h: size, radius: size / 2, fill: TONE[tone].color, opacity: 0.2 },
    { type: 'rect', name: '灯芯', x: (size - core) / 2, y: (size - core) / 2, w: core, h: core, radius: core / 2, fill: TONE[tone].color },
  ] };
}

/**
 * 状态格(实时监控页的"状态监测"一栏,2026-12-15):灯在左,右边是参数的显示名和一行"读数 + 时刻 / 状态"。state:
 *   on 读数是 1(绿灯)/ off 读数是 0(红灯)/ odd 读数不是 0 / 1(黄灯,读数照实写)/ fail 这一轮没读到(红的叉圈)/ idle 还没开始采样(灰的虚线圈)。
 * 读数用和灯同一个颜色的字再写一遍(颜色永远配文字)。
 * 高 72(名字 22 + 状态行 22),宽默认 fill:内容区里一行四个、间隔 12,和上面实时点位卡的四列是同一种排法(读数格也是 fill),
 * 两张卡的竖边线才落在同一列上(第一版写死 228 居中,导出图里比读数格偏左 1 像素);样张里一排五个的那种自己传 w
 */
function StatusTile(o) {
  const tone = { on: 'success', off: 'danger', odd: 'warning' }[o.state];
  const fail = o.state === 'fail';
  const valueColor = tone ? TONE[tone].color : C.text;
  const lamp = tone ? Lamp(tone) : Row([Icon(fail ? 'circleX' : 'circleDashed', 28, fail ? C.danger : C.sub)], { name: fail ? '读取失败' : '未采样', w: 40, h: 40, align: 'center', crossAlign: 'center' });
  const status = tone
    ? (o.state === 'odd' ? T('读数不是 0 / 1', { style: 'caption', color: C.warning, name: '状态' }) : T(o.at || '', { style: 'caption', color: C.sub, name: '状态' }))
    : fail ? T(o.error || '读取失败：无数据', { style: 'caption', color: C.danger, name: '状态' })
    : T('未采样', { style: 'caption', color: C.sub, name: '状态' });
  return Row([
    lamp,
    Col([
      T(o.label, { bold: true, name: '名称' }),
      Row([T(tone ? o.value : '--', { bold: true, color: valueColor, name: '读数' }), status], { name: '状态行', gap: 6, crossAlign: 'center' }),
    ], { name: '文字', w: 'fill' }),
  ], { name: '状态格/' + o.label, w: o.w || 'fill', h: 72, padding: [0, 16], gap: 12, crossAlign: 'center', fill: C.surface, stroke: C.border, radius: 'radius/md' });
}

/* ---------------- 图表 ---------------- */

/**
 * 折线图:固定大小的画框里放一段 svg(网格线 + 折线)和刻度文字。
 * series: [{ color: 'color/chart/N', points: [[x, y], …] }],坐标是画框里的像素。
 * cursorX 是一条竖虚线(联动时的准线)的横坐标;yLabels / yLabelsRight 是左边 / 右边最外那根纵轴的刻度,
 * yLabelsOuter / yLabelsRightOuter 是往里第二根的(叠加模式每个分组一根纵轴,这时 left / right 要留出两列刻度的宽度)
 */
function Chart(o) {
  const w = o.w || 960;
  const h = o.h || 260;
  const L = o.left == null ? 56 : o.left;
  const R = w - (o.right == null ? 16 : o.right);
  const Tp = o.top == null ? 16 : o.top;
  const B = h - (o.bottom == null ? 30 : o.bottom);
  const marks = [];
  const yTicks = o.yTicks || 5;
  for (let i = 0; i < yTicks; i++) {
    const y = Math.round(Tp + (i / (yTicks - 1)) * (B - Tp));
    marks.push('<line x1="' + L + '" y1="' + y + '" x2="' + R + '" y2="' + y + '" stroke="{{hex:color/border}}" stroke-width="1"/>');
  }
  (o.series || []).forEach((s) => {
    marks.push('<polyline points="' + s.points.map((p) => p[0] + ',' + Math.round(p[1] * 10) / 10).join(' ') + '" fill="none" stroke="{{hex:' + (s.color || CHART[0]) + '}}" stroke-width="2"/>');
  });
  if (o.cursorX != null) marks.push('<line x1="' + o.cursorX + '" y1="' + Tp + '" x2="' + o.cursorX + '" y2="' + B + '" stroke="{{hex:color/text/secondary}}" stroke-width="1" stroke-dasharray="3 3"/>');
  const kids = [{ type: 'svg', name: '曲线', svg: marks.join(''), w, h }];
  // 有第二根纵轴的那一边,最外那根的刻度往里挪 40,给第二根让位置
  const shiftL = o.yLabelsOuter ? 40 : 0;
  const shiftR = o.yLabelsRightOuter ? 40 : 0;
  (o.yLabelsOuter || []).forEach((label, i) => {
    const y = Tp + (i / (Math.max(o.yLabelsOuter.length, 2) - 1)) * (B - Tp);
    kids.push(T(label, { style: 'caption', color: C.sub, w: L - 10 - shiftL - 4, x: 0, y: Math.round(y - 9), align: 'right', name: '刻度/纵内' }));
  });
  (o.yLabels || []).forEach((label, i) => {
    const y = Tp + (i / (Math.max(o.yLabels.length, 2) - 1)) * (B - Tp);
    kids.push(T(label, { style: 'caption', color: C.sub, w: L - 10 - shiftL, x: shiftL, y: Math.round(y - 9), align: 'right', name: '刻度/纵' }));
  });
  // 右纵轴的刻度(yLabelsRight):和网格线一一对齐,靠左写在图区右边;第二根(yLabelsRightOuter)再往右 40
  (o.yLabelsRight || []).forEach((label, i) => {
    const y = Tp + (i / (Math.max(o.yLabelsRight.length, 2) - 1)) * (B - Tp);
    kids.push(T(label, { style: 'caption', color: C.sub, w: w - R - 10 - shiftR - 4, x: R + 10, y: Math.round(y - 9), align: 'left', name: '刻度/纵右' }));
  });
  (o.yLabelsRightOuter || []).forEach((label, i) => {
    const y = Tp + (i / (Math.max(o.yLabelsRightOuter.length, 2) - 1)) * (B - Tp);
    kids.push(T(label, { style: 'caption', color: C.sub, w: w - R - 50, x: R + 50, y: Math.round(y - 9), align: 'left', name: '刻度/纵右外' }));
  });
  (o.xLabels || []).forEach((label) => {
    kids.push(T(label.label, { style: 'caption', color: C.sub, w: 80, x: Math.round(label.at - 40), y: B + 8, align: 'center', name: '刻度/横' }));
  });
  return { name: '图表', layout: 'none', w, h, clip: false, children: kids };
}

/** 图例:圆点 + 名字,点一下隐藏/显示这条曲线 */
function LegendItem(name, color, active = true) {
  return Row([
    { type: 'rect', name: '圆点', w: 8, h: 8, radius: 4, fill: color, ...(active ? {} : { opacity: 0.4 }) },
    T(name, { style: 'caption', color: active ? C.text : C.sub, ...(active ? {} : { opacity: 0.7 }) }),
  ], { name: '图例/' + name, h: 28, padding: [0, 8], gap: 6, crossAlign: 'center', radius: 'radius/sm', fill: active ? C.alt : null });
}

/**
 * 下拉菜单(画的是展开的样子):浮在页面上的一列,配合 overlay 的 x / y 摆到按钮下面;不写 x / y 就是摆在页面里的一块样例。
 * items 里每一项:{ kind: 'item' | 'check' | 'radio' | 'caption' | 'sep' | 'footer', label, labels(footer:一行里的几个文字按钮), checked, active(灰底,表示停在上面), bold, danger, trail(右边的小字), sub(右边的箭头) }
 */
function Menu(items, o = {}) {
  const rows = items.map((it) => {
    if (it.kind === 'sep') return Row([{ type: 'rect', name: '线', w: 'fill', h: 1, fill: C.border }], { name: '分隔线', w: 'fill', h: 9, padding: [4, 0], crossAlign: 'center' });
    // 底部一行文字按钮(全选 / 全不选 这种),两头对齐
    if (it.kind === 'footer') return Row((it.labels || []).map((l) => T(l, { style: 'caption', color: C.primary, name: '操作/' + l })), { name: '底部操作', w: 'fill', h: 32, padding: [0, 8], gap: 16, align: 'spaceBetween', crossAlign: 'center' });
    if (it.kind === 'caption') return Row([T(it.label, { style: 'caption', color: C.sub })], { name: '说明/' + it.label, w: 'fill', h: 28, padding: [0, 8], crossAlign: 'center' });
    // 单选用"圈 + 点",和复选框区分开
    const mark = it.kind === 'radio'
      ? Row(it.checked ? [{ type: 'rect', name: '点', w: 8, h: 8, radius: 4, fill: C.primary }] : [], { name: '单选圈', w: 16, h: 16, radius: 8, align: 'center', crossAlign: 'center', stroke: C.primary, strokeWeight: it.checked ? 2 : 1 })
      : it.kind === 'check' ? Checkbox(it.checked) : null;
    return Row([
      mark,
      T(it.label, { grow: 1, bold: !!it.bold || it.kind === 'radio' && !!it.checked, color: it.danger ? C.danger : C.text }),
      it.trail ? T(it.trail, { style: 'caption', color: C.sub }) : null,
      it.sub ? Icon('chevronRight', 14) : null,
    ], { name: '项/' + it.label, w: 'fill', h: 32, padding: [0, 8], gap: 8, crossAlign: 'center', radius: 'radius/sm', fill: it.active ? C.alt : null });
  });
  if (o.plain) return Col(rows, { name: o.name || '菜单项', w: o.w || 'fill', h: o.h || 'hug', ...(o.scroll ? { scroll: true } : {}) });
  return Col(rows, {
    name: o.name || '菜单', x: o.x, y: o.y, w: o.w || 220, h: o.h || 'hug', padding: 4, fill: C.surface, stroke: C.border, radius: 'radius/md',
    ...(o.scroll ? { scroll: true } : {}),
  });
}

/** 悬浮提示(趋势图联动的那种):第一行是时刻,下面每条曲线一行——色点、名称、数值、单位。配合 overlay 的 x / y 摆 */
function Tooltip(o) {
  return Col([
    T(o.title, { style: 'caption', color: C.sub, name: '时刻' }),
    Col((o.rows || []).map((r) => Row([
      { type: 'rect', name: '圆点', w: 8, h: 8, radius: 4, fill: r.color },
      T(r.name, { style: 'caption', grow: 1, name: '名称' }),
      T(r.value, { style: 'caption', mono: true, bold: true, name: '数值' }),
      r.unit ? T(r.unit, { style: 'caption', color: C.sub, w: 48, name: '单位' }) : null,
    ], { name: '行/' + r.name, w: 'fill', h: 22, gap: 8, crossAlign: 'center' })), { name: '曲线', w: 'fill' }),
  ], { name: o.name || '悬浮提示', x: o.x, y: o.y, w: o.w || 250, h: 'hug', padding: [10, 12], gap: 4, fill: C.surface, stroke: C.border, radius: 'radius/md' });
}

/**
 * 趋势图卡(实时监控分组分图里的一张,2026-12-04):头 = 拖动把手、色点 + 名称、单位 …… 当前值、量程、"更多";下面是一张小图,自己一根纵轴。
 * o: { title: [{ name, color, hide(只画色点) }], unit, values: ['0.4070', …], range: '0.39 ~ 0.43', w, h, chart: 交给 Chart 的其余参数(series、yLabels、xLabels、cursorX…,left / right 也能在这边改) }
 */
function TrendCard(o) {
  const names = [].concat(o.title || []);
  const head = Row([
    Icon('grip', 14),
    ...names.filter((c) => c.hide).slice(0, 4).map((c) => ({ type: 'rect', name: '圆点', w: 8, h: 8, radius: 4, fill: c.color })),
    ...names.filter((c) => !c.hide).slice(0, 2).flatMap((c) => [{ type: 'rect', name: '圆点', w: 8, h: 8, radius: 4, fill: c.color }, T(c.name, { bold: true })]),
    names.length > 2 ? T(names.length + ' 条曲线', { bold: true }) : null,
    o.unit ? T(o.unit, { style: 'caption', color: C.sub }) : null,
    Row([], { name: '撑开', grow: 1, h: 1 }),
    ...(o.values || []).map((v) => T(v, { mono: true, name: '当前值' })),
    T(o.range, { style: 'caption', color: C.sub, name: '量程' }),
    IconButton('more', { size: 16, w: 28, h: 28, fill: null, stroke: null, name: '更多' }),
  ], { name: '卡头', w: 'fill', h: 36, gap: 8, crossAlign: 'center' });
  // 图高 = 卡高 - 上边距 10 - 卡头 36 - 间隔 2
  // 图比卡窄两边的内边距(各 14)
  return Col([head, Chart(Object.assign({ w: o.w - 28, h: o.h - 48, left: 52, right: 12, top: 6, bottom: 22 }, o.chart))], {
    name: o.name || '图卡', w: o.w, h: o.h, padding: [10, 14, 0, 14], gap: 2, fill: C.surface, stroke: C.border, radius: 'radius/md',
  });
}

/* ---------------- 外壳 ---------------- */

const MENU = [
  { name: '设备', items: [
    { id: 'overview', name: '设备总览', icon: 'grid', frame: '01_设备总览' },
    { id: 'deviceManage', name: '设备管理', icon: 'database', frame: '02_设备管理' },
    { id: 'serial', name: '串口连接', icon: 'plug', frame: '03_串口连接' },
    { id: 'monitor', name: '实时监控', icon: 'chart', frame: '04_实时监控' },
    { id: 'devRw', name: '设备读写', icon: 'toggle', frame: '15_设备读写' },
    { id: 'statusPolicy', name: '状态策略', icon: 'shield', frame: '05_状态策略' },
    { id: 'params', name: '参数配置', icon: 'sliders', frame: '06_参数配置' },
    { id: 'gwConfig', name: '国网配置', icon: 'zap', frame: '07_国网配置' },
    { id: 'devRegs', name: '设备寄存器', icon: 'cpu', frame: '13_设备寄存器' },
    { id: 'regCats', name: '分类管理', icon: 'listTree', frame: '14_分类管理' },
  ] },
  { name: '数据', items: [
    { id: 'alarms', name: '报警记录', icon: 'bell', frame: '08_报警记录' },
    { id: 'history', name: '历史数据', icon: 'history', frame: '09_历史数据' },
    { id: 'settings', name: '系统设置', icon: 'settings', frame: '10_系统设置' },
  ] },
  { name: 'AI', items: [
    { id: 'aiAssistant', name: 'AI 助手', icon: 'bot', frame: '11_AI 助手' },
    { id: 'modelConfig', name: '模型配置', icon: 'link', frame: '12_模型配置' },
  ] },
];

/** 连上串口时侧栏里的状态标签(没连上时串口那项换成"未连接") */
const TAGS = {
  deviceManage: { text: '3 台' },
  serial: { text: 'COM47', tone: 'success' },
  monitor: { text: '8 点' },
  statusPolicy: { text: '10 秒' },
  alarms: { text: '2', tone: 'warning' },
  modelConfig: { text: '已配置', tone: 'success' },
};
/** 采样在后台继续跑的时候(2026-12-15 用户定的:离开实时监控不再停采样),侧栏"实时监控"那一项的"N 点"换成绿色的"采集中" */
const TAGS_SAMPLING = Object.assign({}, TAGS, { monitor: { text: '采集中', tone: 'success' } });

// 侧栏左上角原来有一个品牌图标（主色圆角方块里一道脉冲波，是动态图标）。2026-12-03 用户说它不好看、删掉：
// 品牌那一块只剩产品名和副标题（Logo、波形函数和 S00_动态图标 那一帧一起删了）。
const PRODUCT_NAME = '多参量多协议系统';

/** 侧栏:品牌、三组菜单(当前项是浅蓝底蓝字)、底部的时钟。串口连接状态只在顶栏显示。collapsed 时缩到 64 宽,只留图标。
 *  菜单 15 项(2026-12-22:「设备读写」排在「实时监控」后面——用户上午定的,「设备寄存器」「分类管理」在「设备」组的最后;
 *  原来只给 13、14、15 三页用的那套菜单,他点头之后挪进了 MENU)。菜单项 34 高、分组名上面的留白 6——15 项按原来的 40 / 12
 *  在 800 高的窗口里放不下,收紧一档(界面的 styles.css 也是这两个数);收起时还是 40 见方的图标 */
function Sidebar(o = {}) {
  const items = [];
  if (o.collapsed) {
    // 分组名放不下,用一道细线隔开;状态标签收进鼠标停留时的提示里
    (o.menu || MENU).forEach((g, gi) => {
      if (gi) items.push(Row([{ type: 'rect', name: '分组线', w: 32, h: 1, fill: C.border }], { name: '分组线/' + g.name, w: 'fill', padding: [10, 4] }));
      g.items.forEach((it) => {
        const on = o.active === it.id;
        items.push(Row([Icon(it.icon, 20, on ? C.primary : C.sub)], { name: '菜单项/' + it.name, w: 40, h: 40, align: 'center', crossAlign: 'center', radius: 'radius/sm', fill: on ? C.soft : null, onClick: it.frame }));
      });
    });
    return Col([
      // 品牌那一块不留图标，只占 72 高（24 + 32 + 16），菜单和展开时从同一个高度开始
      Row([], { name: '品牌', w: 'fill', h: 72 }),
      Col(items, { name: '菜单', w: 'fill', h: 'fill', padding: [4, 12], gap: 4 }),
    ], { name: '侧栏', w: 64, h: 'fill', fill: C.surface, stroke: C.border, strokeSides: 'right' });
  }
  (o.menu || MENU).forEach((g) => {
    items.push(Row([T(g.name, { style: 'caption', color: C.sub })], { name: '分组/' + g.name, w: 'fill', padding: [6, 12, 0, 12] }));
    g.items.forEach((it) => {
      const on = o.active === it.id;
      const tag = o.tags && o.tags[it.id];
      items.push(Row([
        Icon(it.icon, 20, on ? C.primary : C.sub),
        T(it.name, { bold: on, color: on ? C.primary : C.sub, ...(tag ? { grow: 1 } : {}) }),
        tag ? Tag(tag.text, tag.tone || 'default') : null,
      ], { name: '菜单项/' + it.name, w: 'fill', h: 34, padding: [0, 12], gap: 12, crossAlign: 'center', radius: 'radius/sm', fill: on ? C.soft : null, onClick: it.frame }));
    });
  });
  return Col([
    Row([Col([T(PRODUCT_NAME, { style: 'title', name: '产品名' }), T('上位机 · v0.1.0', { style: 'caption', color: C.sub })], { name: '名字', gap: 4 })], { name: '品牌', w: 'fill', padding: [20, 20, 12, 20] }),
    Col(items, { name: '菜单', w: 'fill', h: 'fill', padding: [0, 12], gap: 0 }),
    Col([T('14:32:05', { style: 'value', name: '时间' }), T('2026-12-02 周二', { style: 'caption', color: C.sub })], { name: '时钟', w: 'fill', padding: [12, 20, 20, 20], gap: 2 }),
  ], { name: '侧栏', w: 240, h: 'fill', fill: C.surface, stroke: C.border, strokeSides: 'right' });
}

// 顶栏里工作区的名字(界面里是同一个值:ui.tsx 的 WORKSPACE_NAME)
const WORKSPACE_NAME = '设备调试工作台';

// 右边三组之间的那道细线
const groupDivider = () => ({ type: 'rect', name: '组分隔线', w: 1, h: 20, fill: C.border });

/**
 * 顶栏(2026-12-14 按用户给的需求重做;在此之前是 56 高、和内容区同一个底,串口参数悬在中间,不显示连接状态):
 * 64 高、纯白的底,下面一道极浅的分隔线。从左到右四个层次——
 *   工作区入口(收起 / 展开侧栏的按钮 + 工作区名)→ 通信配置(串口、波特率、通信格式、高级设置)
 *   → 连接状态(圆点 + 文字的标签,连接 / 断开)→ 系统操作(主题)。
 * 右边三组之间是一道 20 高的细线、两侧各 12;组里的控件一律 36 高、间距 8;三个图标按钮都是无边框的那种。
 * 第二行(页头)还是页面标题、说明和这一页的控件,不重复工作区名。
 * collapsed 决定画收起还是展开;onToggle 是点了以后跳去的画板名(不写就不连原型);
 * hasPort 写 false 是没有可选的串口(下拉框写未发现串口、连接是灰的),不写就是有
 */
function TopBar(o = {}) {
  const connected = !!o.connected;
  const noPort = !connected && o.hasPort === false;
  return Row([
    Row([
      IconButton(o.collapsed ? 'menuUnfold' : 'menuFold', { ghost: true, name: o.collapsed ? '展开菜单' : '收起菜单', onClick: o.onToggle }),
      T(WORKSPACE_NAME, { style: 'body', bold: true, name: '工作区名' }),
    ], { name: '工作区入口', gap: 12, crossAlign: 'center' }),
    Row([
      Row([
        Select(noPort ? '未发现串口' : 'COM47', { w: 124, name: '串口', placeholder: noPort }),
        Select(o.baud || '9600', { w: 96, name: '波特率' }),
        ValueLabel(o.format || '8N1', { w: 56, name: '通信格式' }),
        IconButton('sliders', { ghost: true, color: C.sub, name: '高级设置' }),
      ], { name: '通信配置', gap: 8, crossAlign: 'center' }),
      groupDivider(),
      Row([
        ConnStatus(connected),
        connected ? Button('断开', { kind: 'secondary', icon: 'unplug' }) : Button('连接', { kind: 'primary', icon: 'plug', disabled: noPort }),
      ], { name: '连接状态', gap: 8, crossAlign: 'center' }),
      groupDivider(),
      IconButton('moon', { ghost: true, color: C.sub, name: '主题' }),
    ], { name: '功能区', gap: 12, crossAlign: 'center' }),
  ], { name: '顶栏', w: 'fill', h: 64, padding: [0, 24], gap: 16, align: 'spaceBetween', crossAlign: 'center', fill: C.surface, stroke: C.divider, strokeSides: 'bottom' });
}

/**
 * 一页:侧栏 + 顶栏、页头、内容。根画板不做自动布局,这样状态帧可以在上面盖遮罩和对话框。
 * body 里的卡片从上往下排;默认页头和卡片在同一个滚动容器里(卡片写 h: 'fill' 撑满,一般滚不动),
 * 高度超出 800 的部分在 Figma 里被裁掉(对应真实界面里的滚动)。
 * fixedHead(实时监控页,2026-12-15 起这样):页头固定,卡片放在下面的"内容视口"里整页上下滚动。
 * Figma 里画不出真滚动:视口是一个不做自动布局、会裁切的画框,里面那一列的 y 写成负的 scrollTop(滚上去多少,调用方算好传进来;
 * 内容视口 654 高,滚到底 = 内容总高 − 654)。里面那一列要写死宽度(主区宽 − 48)、高度写 hug:视口不做自动布局,
 * fill 传不进去、也没人替它算高度(不写 hug 的话停在默认的 100 高,内容被裁掉——预演会报"主轴放不下")。
 * collapsed 画侧栏收起的样子;onToggleMenu 是顶栏那个按钮点了以后跳去的画板名。
 */
function Page(o) {
  const shell = { collapsed: !!o.collapsed, onToggle: o.onToggleMenu };
  const body = [].concat(o.body || []).filter(Boolean);
  // 没有右侧控件就不放这一行:空的画框会停在默认的 100 高,页头就被撑高 54(串口页上方那块留白是这么来的)
  const head = Row([
    Col([T(o.title, { style: 'title', name: '页标题' }), o.subtitle ? T(o.subtitle, { style: 'caption', color: C.sub }) : null], { name: '标题组', gap: 2 }),
    o.actions && o.actions.length ? Row(o.actions, { name: '页操作', gap: 8, crossAlign: 'center' }) : null,
  ], { name: '页头', w: 'fill', align: 'spaceBetween', crossAlign: 'center' });
  const inner = o.collapsed ? 1168 : 992;
  const content = o.fixedHead
    ? Col([head, { name: '内容视口', layout: 'none', w: 'fill', h: 'fill', children: [Col(body, { name: '滚动的内容', x: 0, y: -(o.scrollTop || 0), w: inner, h: 'hug', padding: [0, 0, 16, 0], gap: 16 })] }],
      { name: '内容', w: 'fill', h: 'fill', padding: [4, 24, 16, 24], gap: 16 })
    : Col([head].concat(body), { name: '内容', w: 'fill', h: 'fill', padding: [4, 24, 16, 24], gap: 16, scroll: true });
  return {
    name: o.name, note: o.note, w: 1280, h: 800, layout: 'none', fill: C.bg,
    children: [
      Row([Sidebar({ active: o.active, connected: o.connected, tags: o.tags, collapsed: shell.collapsed }), Col([
        TopBar(Object.assign({ connected: o.connected, hasPort: o.hasPort, baud: o.baud }, shell)),
        content,
      ], { name: '主区', w: 'fill', h: 'fill' })], { name: '页面', x: 0, y: 0, w: 1280, h: 800 }),
      ...[].concat(o.overlay || []).filter(Boolean),
    ],
  };
}

/**
 * 对话框(连同遮罩):盖在页面上的两层,加在 Page 的 overlay 里。
 * 在整扇窗口(含侧栏、顶栏)里水平、垂直都居中——用一个透明的大画框做居中层,对话框多高都自动居中(2026-12-12 用户定的;
 * 在此之前是在侧栏右边的主区里居中,比窗口中心偏右半个侧栏)。areaH 是画板的高度(默认 800;组件样张那一帧更高)。
 * w 是宽度(默认 520);footNote 是按钮行左边的一句小字(挑选类的对话框写"已勾选 n 条",2026-12-14 参数关联加的)。
 */
function Dialog(o) {
  const height = o.areaH || 800;
  const width = o.w || 520;
  const tone = o.tone ? TONE[o.tone] : null;
  const scrim = { type: 'rect', name: '遮罩', x: 0, y: 0, w: 1280, h: height, fill: C.scrim, opacity: 0.4 };
  const box = Col([
    Row([o.icon ? Icon(o.icon, 20, tone ? tone.color : C.primary) : null, T(o.title, { style: 'title', name: '标题' })], { name: '标题行', gap: 10, crossAlign: 'center' }),
    ...[].concat(o.body || []).filter(Boolean),
    // 按钮靠右、主操作在最右:这一行要撑满宽度,不写 w 就只有按钮那么宽,会贴在左边。
    // 有 footNote 时它占满左边的剩余宽度,按钮还是靠右
    Row(o.footNote ? [T(o.footNote, { style: 'caption', color: C.sub, grow: 1, name: '脚注' })].concat(o.buttons || []) : (o.buttons || []),
      { name: '按钮行', w: 'fill', gap: 12, align: 'end', crossAlign: 'center' }),
  ], { name: o.name || '对话框', w: width, h: 'hug', padding: 24, gap: 16, fill: C.surface, radius: 'radius/md', clip: false });
  return [scrim, { name: '居中层', layout: 'vertical', x: 0, y: 0, w: 1280, h: height, fill: null, align: 'center', crossAlign: 'center', children: [box] }];
}

/* ---------------- 假数据 ---------------- */

/** 一条会上下波动的曲线:确定性的伪随机,每次生成一样 */
function walk(seed, n, base, amp, drift = 0) {
  let x = seed * 2654435761 % 2147483647;
  let v = base;
  const out = [];
  for (let i = 0; i < n; i++) {
    x = (x * 16807) % 2147483647;
    v += ((x / 2147483647) - 0.5) * amp + drift;
    out.push(v);
  }
  return out;
}

/** 把一串数值变成画框里的点:值域 [lo, hi] 映射到画框的 [B, Tp] */
function toPoints(values, box, lo, hi) {
  const n = values.length;
  return values.map((v, i) => [Math.round(box.L + (i / (n - 1)) * (box.R - box.L)), box.B - ((v - lo) / (hi - lo)) * (box.B - box.Tp)]);
}

module.exports = {
  C, TONE, CHART, T, Icon, Row, Col, Tag, Button, IconButton, Select, Input, ValueLabel, ConnStatus, Switch, Checkbox, Segmented, Field, InfoRow, Log, Empty,
  Card, Table, Pagination, ResizeLines, Kpi, Metric, MetricGrid, Lamp, StatusTile, Chart, LegendItem, Menu, Tooltip, TrendCard, MENU, TAGS, TAGS_SAMPLING, PRODUCT_NAME, WORKSPACE_NAME, Sidebar, TopBar, Page, Dialog, walk, toPoints,
};
