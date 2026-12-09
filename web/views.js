import { machinesOf, rooms, students } from '../campus/roster.js';

const htmlCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = text => String(text).replace(/[&<>"']/g, character => htmlCharacters[character]);

function option(value, label, selected) {
  return `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`;
}

function slotStatusText(slot, room) {
  if (!room.eligible) return '宿舍资格不符';
  if (slot.expired) return '已开始';
  if (slot.stopped) return '停机';
  if (slot.viewerFree > 0) return '余 ' + slot.viewerFree + ' 台';
  if (room.accessibleViewer) {
    return slot.machines.some(machine => machine.accessible) ? '无障碍机已约满' : '无无障碍机位';
  }
  return '已约满';
}

function machineStateText(machine, slot, room) {
  if (!room.eligible) return '当前宿舍不可用';
  if (machine.status === 'stopped') return '停机';
  if (machine.status === 'expired') return '时段已开始';
  if (machine.status === 'booked') return '已约';
  if (machine.bookable) return machine.accessible ? '无障碍同学可领取' : '可预约';
  if (machine.accessible && !slot.protection?.released) {
    return '保护中 · ' + slot.protection.releaseLabel + ' 起向普通学生释放';
  }
  if (machine.accessible) return '无障碍机位';
  return '当前身份不可用';
}

function machineRowHtml(machine, slot, room, day) {
  const classes = ['machine-row'];
  if (machine.accessible) classes.push('is-accessible');
  if (machine.bookable) classes.push('is-bookable');
  if (machine.status === 'booked') classes.push('is-booked');
  return `<li class="${classes.join(' ')}" data-machine-row="${escape(machine.id)}">
    <span class="machine-name">${escape(machine.label)}</span>
    <span class="machine-state" data-machine-state="${escape(machine.id)}">${escape(machineStateText(machine, slot, room))}</span>
  </li>`;
}

function slotHtml(slot, room, day) {
  const enabled = room.eligible && slot.viewerFree > 0;
  return `<li class="slot">
    <span>${escape(slot.start)}–${escape(slot.end)}</span>
    <span class="slot-status">${escape(slotStatusText(slot, room))}</span>
    <button type="button" data-book data-room="${escape(room.id)}" data-day="${escape(day)}" data-start="${escape(slot.start)}"
      aria-label="预约${escape(room.name)} ${escape(slot.start)}"${enabled ? '' : ' disabled'}>预约</button>
    <ul class="machine-list" aria-label="${escape(room.name)} ${escape(slot.start)} 机位状态">
      ${slot.machines.map(machine => machineRowHtml(machine, slot, room, day)).join('')}
    </ul>
  </li>`;
}

function roomHtml(room, day) {
  return `<article class="room" data-place="${escape(room.id)}">
    <header><h2>${escape(room.name)}</h2><p>${escape(room.access)} · ${room.machines} 台
    ${room.eligible ? '' : ' · 当前宿舍不可预约'}</p></header>
    ${room.id === 'commons' ? protectionNote(room) : ''}
    <ol class="slots">${room.slots.map(slot => slotHtml(slot, room, day)).join('')}</ol>
  </article>`;
}

function protectionNote(room) {
  const labels = room.slots
    .filter(slot => slot.protection)
    .map(slot => `${slot.start} 场 ${slot.protection.releaseLabel}`)
    .join('、');
  return `<p class="protection-note">两台洗衣机中仅 <strong>A 机位（无障碍）</strong> 可供需要无障碍操作的同学使用。
每场次开场前 30 分钟为无障碍同学保留保护名额（释放时刻：${escape(labels)}，校园时区）；
到点仍未被领取的保护名额自动开放给普通学生。已确认的票始终锁定具体机位，不会因后来的保护需求或名额释放被挪动。</p>`;
}

export function composeDirectory(data) {
  return data.rooms.map(room => roomHtml(room, data.day)).join('');
}

export function document({ data, dates, mode }) {
  const home = new URLSearchParams({ delivery: mode, person: data.student.id, day: data.day });
  const makeLink = id => '/?' + home + '#' + id;
  const workspaceRooms = rooms.map(room => ({
    id: room.id,
    label: room.name,
    machines: machinesOf(room.id).map(machine => ({
      id: machine.id, label: machine.label, accessible: machine.accessible,
    })),
  }));
  const identityNote = data.student.accessible
    ? `<p class="identity-note" role="note">当前演示身份「${escape(data.student.name)}」需要无障碍操作：可领取活动中心 A 无障碍机位；北苑、东苑没有无障碍机位。</p>`
    : `<p class="identity-note" role="note">当前演示身份「${escape(data.student.name)}」为普通学生：释放窗口前只能预约普通机位；${escape('活动中心 A 无障碍机位在各场次释放时刻之后也可预约')}。</p>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>宿舍洗衣预约台</title>
<link rel="stylesheet" href="/campus.css">
</head>
<body data-person="${escape(data.student.id)}" data-mode="${escape(mode)}">
<header class="top">
  <div class="top-inner">
    <a href="/?${escape(home)}" class="brand">宿舍洗衣预约台</a>
    <nav aria-label="服务">
      <a href="${escape(makeLink('availability'))}" data-section="availability" aria-current="page">查余位</a>
      <a href="${escape(makeLink('tickets'))}" data-section="tickets">预约票</a>
      <a href="${escape(makeLink('staff'))}" data-section="staff">运营</a>
    </nav>
  </div>
</header>
<main class="layout">
  <form method="get" action="/" id="parameters">
    <input name="delivery" type="hidden" value="${escape(mode)}">
    <label>演示身份 <select name="person" id="person">
      ${students.map(person => option(person.id, person.name + (person.accessible ? '（无障碍）' : ''), data.student.id)).join('')}
    </select></label>
    <label>服务日 <select name="day" id="day">${dates.map(day => option(day, day, data.day)).join('')}</select></label>
    <button type="submit">查看</button>
  </form>
  <p id="page-message" class="feedback" role="status"></p>
  <section id="directory" aria-labelledby="availability-title">
    <div class="intro">
      <h1 id="availability-title">查找可约时段</h1>
      <p>每日可保留一张待使用的预约票。停机后的改约可在预约票内办理。</p>
      ${identityNote}
    </div>
    <div class="room-grid">${composeDirectory(data)}</div>
  </section>
  <section id="task-panel" data-state="closed" hidden aria-label="办理区"></section>
</main>
<script type="application/json" id="campus-rooms">${JSON.stringify(workspaceRooms).replaceAll('<', '\\u003c')}</script>
<script type="module" src="/assets/${escape(mode)}/campus.js"></script>
</body>
</html>`;
}
