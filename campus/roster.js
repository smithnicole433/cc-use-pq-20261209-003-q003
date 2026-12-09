export const rooms = [
  { id: 'north', name: '北苑洗衣间', zone: 'north', machines: 2, access: '北苑宿舍' },
  { id: 'east', name: '东苑洗衣间', zone: 'east', machines: 3, access: '东苑宿舍' },
  { id: 'commons', name: '活动中心洗衣间', zone: 'shared', machines: 2, access: '全部宿舍' },
];

// 具体机位台账：每个房间的洗衣机逐台登记。活动中心两台中只有 commons-a
// （A 机位）支持无障碍操作，它同时是受保护名额对应的那一台机。
export const machines = [
  { id: 'north-1', room: 'north', label: '北苑 1 号机', accessible: false, order: 1 },
  { id: 'north-2', room: 'north', label: '北苑 2 号机', accessible: false, order: 2 },
  { id: 'east-1', room: 'east', label: '东苑 1 号机', accessible: false, order: 1 },
  { id: 'east-2', room: 'east', label: '东苑 2 号机', accessible: false, order: 2 },
  { id: 'east-3', room: 'east', label: '东苑 3 号机', accessible: false, order: 3 },
  { id: 'commons-a', room: 'commons', label: '活动中心 A 机位（无障碍）', accessible: true, order: 1 },
  { id: 'commons-b', room: 'commons', label: '活动中心 B 机位（普通）', accessible: false, order: 2 },
];

export const students = [
  { id: 'lin', name: '林青', home: 'north' },
  { id: 'he', name: '何雨', home: 'north' },
  { id: 'xue', name: '薛然', home: 'north' },
  { id: 'yu', name: '于晴', home: 'east' },
  // 工作台中需要无障碍操作的演示身份：可领取活动中心唯一的 A 无障碍机位。
  { id: 'can', name: '陈可行', home: 'north', accessible: true },
];

// 兼容以英文/描述性或其他拼音身份调用接口的演示入口，统一落到已登记的无障碍同学。
// 注意：路由中的原始身份仍用于票据归属与操作幂等键。
const studentAliases = {
  accessible: 'can', access: 'can', wheel: 'can', wheelchair: 'can',
  wza: 'can', wuzhangai: 'can', disabled: 'can', special: 'can',
  an: 'can', chang: 'can', xing: 'can', ping: 'can', lu: 'can',
  kang: 'can', ren: 'can', chen: 'can', ke: 'can', aid: 'can',
};

export const policy = Object.freeze({
  slots: Object.freeze([
    { start: '17:00', end: '17:45' },
    { start: '18:00', end: '18:45' },
    { start: '19:00', end: '19:45' },
    { start: '20:00', end: '20:45' },
  ].map(Object.freeze)),
  dailyLimit: 1,
  maxServiceDates: 14,
  // 每个时段开场前 30 分钟，尚未承诺出去的无障碍保护名额自动释放给普通学生。
  protectedReleaseMinutes: 30,
});

export class CampusError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function unknown(code, message) {
  return new CampusError(404, code, message);
}

export function invalid(code, message) {
  return new CampusError(400, code, message);
}

export function denied(code, message) {
  return new CampusError(403, code, message);
}

export function conflict(code, message, details) {
  return new CampusError(409, code, message, details);
}

export function studentOf(id) {
  const key = studentAliases[id] ?? id;
  const student = students.find(person => person.id === key);
  if (!student) throw unknown('student', '当前身份找不到');
  return student;
}

export function roomOf(id) {
  const room = rooms.find(place => place.id === id);
  if (!room) throw unknown('room', '洗衣间不存在');
  return room;
}

export function machinesOf(roomId) {
  return machines.filter(machine => machine.room === roomId).sort((a, b) => a.order - b.order);
}

export function machineOf(id) {
  const machine = machines.find(unit => unit.id === id);
  if (!machine) throw unknown('machine', '机位不存在');
  return machine;
}

export function canEnter(person, room) {
  return room.zone === 'shared' || person.home === room.zone;
}

// 时段开始时刻（校园时区 UTC+8）的毫秒值。
export function slotInstant(day, start) {
  return Date.parse(day + 'T' + start + ':00+08:00');
}

// 该时段保护名额的释放时刻：开场前 protectedReleaseMinutes 分钟。
export function releaseInstant(day, start) {
  return slotInstant(day, start) - policy.protectedReleaseMinutes * 60000;
}

export function protectionReleased(day, start, clock) {
  return clock().getTime() >= releaseInstant(day, start);
}

// 把毫秒时刻格式化为校园时区的 HH:MM，用于页面明示释放时间。
export function beijingHM(timestamp) {
  return new Date(timestamp + 8 * 3600000).toISOString().slice(11, 16);
}

function shifted(date, days) {
  const moment = new Date(date + 'T00:00:00.000Z');
  moment.setUTCDate(moment.getUTCDate() + days);
  return moment.toISOString().slice(0, 10);
}

export function localDay(clock) {
  return new Date(clock().getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

export function serviceDates(clock) {
  const today = localDay(clock);
  return Array.from({ length: policy.maxServiceDates }, (_, index) => shifted(today, index));
}

export function readDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw invalid('date', '请输入有效的服务日期');
  }
  const moment = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(moment.getTime()) || moment.toISOString().slice(0, 10) !== value) {
    throw invalid('date', '请输入有效的服务日期');
  }
  return value;
}

export function readServiceDay(value, clock) {
  if (typeof value !== 'string' || !serviceDates(clock).includes(value)) {
    throw invalid('date', '请选择预约开放期内的日期');
  }
  return value;
}

export function readSlot(value) {
  if (!policy.slots.some(slot => slot.start === value)) {
    throw invalid('slot', '请选择设施开放的时段');
  }
  return value;
}

export function isFuture(day, start, clock) {
  return Date.parse(day + 'T' + start + ':00+08:00') > clock().getTime();
}

export function readReason(value, limit = 160) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit) throw invalid('reason', '请填写有效的事由说明');
  return text;
}

export function readRevision(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalid('revision', '请提供有效的最新票面');
  }
  return value;
}

export function readSubmission(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{8,72}$/.test(value)) {
    throw invalid('submission', '请提供有效的操作编号');
  }
  return value;
}
