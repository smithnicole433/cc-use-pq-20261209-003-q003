import {
  beijingHM, canEnter, isFuture, machineOf, machinesOf, policy, protectionReleased,
  readDate, readSlot, releaseInstant, roomOf, rooms, studentOf,
} from '../campus/roster.js';
import { conflict, denied, invalid } from '../campus/roster.js';

function usedCounts(state, room, day) {
  const used = new Map();
  for (const ticket of state.tickets) {
    if (ticket.room !== room.id || ticket.day !== day || ticket.status !== 'booked') continue;
    used.set(ticket.start, (used.get(ticket.start) ?? 0) + 1);
  }
  return used;
}

function protectionView(units, day, start, released) {
  const protectedUnits = units.filter(unit => unit.accessible);
  if (!protectedUnits.length) return null;
  const releaseAt = releaseInstant(day, start);
  return {
    quota: protectedUnits.length,
    remaining: protectedUnits.filter(unit => unit.status === 'free').length,
    committed: protectedUnits.filter(unit => unit.status === 'booked').length,
    stopped: protectedUnits.filter(unit => unit.status === 'stopped').length,
    releaseMinutes: policy.protectedReleaseMinutes,
    releaseAt: new Date(releaseAt).toISOString(),
    releaseLabel: beijingHM(releaseAt),
    released,
    machineIds: protectedUnits.map(unit => unit.id),
    machineLabels: protectedUnits.map(unit => unit.label),
  };
}

// 中性机位台账：只描述每台机在该时段的客观状态，不随查看身份变化。
// 没有机台标记的历史/测试票按目录顺序落到空闲机位，保证聚合余位与机位台账相容。
function machineLedger(state, room, day, start, stop, expired, clock) {
  const tagged = new Map();
  const untagged = [];
  for (const ticket of state.tickets) {
    if (ticket.room !== room.id || ticket.day !== day || ticket.start !== start ||
        ticket.status !== 'booked') continue;
    if (ticket.machine) tagged.set(ticket.machine, ticket);
    else untagged.push(ticket);
  }
  const released = protectionReleased(day, start, clock);
  const machines = machinesOf(room.id).map(unit => {
    const ticket = tagged.get(unit.id);
    let status = 'free';
    if (stop) status = 'stopped';
    else if (expired) status = 'expired';
    else if (ticket) status = 'booked';
    return {
      id: unit.id, label: unit.label, accessible: unit.accessible, order: unit.order,
      status, ticket: ticket ? ticket.id : null, protected: unit.accessible,
    };
  });
  for (const ticket of untagged) {
    const target = machines.find(unit => unit.status === 'free');
    if (target) {
      target.status = 'booked';
      target.ticket = ticket.id;
      target.legacy = true;
    }
  }
  return { machines, released };
}

export function schedule(state, room, day, clock) {
  const activeStops = state.stops.filter(stop => stop.room === room.id && stop.day === day && !stop.ended);
  const used = usedCounts(state, room, day);
  return policy.slots.map(slot => {
    const stop = activeStops.find(item => item.starts.includes(slot.start));
    const expired = !isFuture(day, slot.start, clock);
    const occupied = used.get(slot.start) ?? 0;
    const ledger = machineLedger(state, room, day, slot.start, stop, expired, clock);
    return {
      ...slot,
      // 物理余位（含保护机），保持既有合同：容量减去所有有效票。
      free: stop || expired ? 0 : Math.max(0, room.machines - occupied),
      stopped: Boolean(stop),
      expired,
      capacity: room.machines,
      released: ledger.released,
      machines: ledger.machines,
      protection: protectionView(ledger.machines, day, slot.start, ledger.released),
    };
  });
}

// 某台机对某个身份此刻是否可领取。
export function machineOpenFor(unit, slot, person) {
  if (slot.stopped || slot.expired || unit.status !== 'free') return false;
  if (unit.accessible) {
    // 无障碍机：无障碍同学随时可领；普通学生仅在释放窗口后可使用未承诺名额。
    if (person.accessible) return true;
    return Boolean(slot.protection?.released);
  }
  // 普通机不能满足无障碍操作需求，不对无障碍身份开放。
  return !person.accessible;
}

function forViewer(slot, person, eligible) {
  const machines = slot.machines.map(unit => ({
    ...unit,
    bookable: Boolean(eligible && machineOpenFor(unit, slot, person)),
  }));
  const bookableMachines = machines.filter(unit => unit.bookable).map(unit => unit.id);
  return { ...slot, machines, viewerFree: bookableMachines.length, bookableMachines };
}

// 接受学生对象（与既有调用一致），返回按身份裁剪后的余位目录。
export function inventory(state, person, day, clock) {
  return rooms.map(room => {
    const eligible = canEnter(person, room);
    const slots = schedule(state, room, day, clock)
      .map(slot => forViewer(slot, person, eligible));
    return { ...room, eligible, accessibleViewer: Boolean(person.accessible), slots };
  });
}

export function bookingInput(body) {
  const room = roomOf(body.room);
  const day = readDate(body.day);
  const start = readSlot(body.start);
  const choice = { room: room.id, day, start };
  if (body.machine !== undefined && body.machine !== null && body.machine !== '') {
    if (typeof body.machine !== 'string' || !/^[a-z0-9-]{1,40}$/.test(body.machine)) {
      throw invalid('machine', '请选择有效的机位');
    }
    const unit = machinesOf(room.id).find(item => item.id === body.machine);
    if (!unit) throw invalid('machine', '所选机位不属于该洗衣间');
    choice.machine = unit.id;
  }
  return choice;
}

export function findReservation(state, student, day, except) {
  return state.tickets.find(ticket => ticket.student === student && ticket.day === day &&
    ticket.id !== except && ['booked', 'displaced'].includes(ticket.status));
}

function machineBlockError(unit, slot, person) {
  if (slot.stopped) return conflict('stopped', '该时段正在停机');
  if (slot.expired) return conflict('past', '预约时段已经开始');
  if (unit.status === 'booked') {
    return conflict('machine-full', '该机位该时段已被预约', { machine: unit.id });
  }
  if (unit.accessible && !person.accessible && !slot.protection?.released) {
    return conflict('protected',
      '无障碍机位仍在保护窗口内，' + slot.protection.releaseLabel + ' 释放后普通学生才可预约',
      { machine: unit.id, releaseLabel: slot.protection.releaseLabel });
  }
  if (!unit.accessible && person.accessible) {
    return conflict('machine-inaccessible', '你需要无障碍机位，普通洗衣机无法满足操作需求',
      { machine: unit.id });
  }
  return null;
}

// 把选择落到一台具体机位；返回包含 machine 的规范选择。任何已确认票都不会在此被改动。
export function resolveMachine(slot, person, choice) {
  const units = slot.machines;
  if (choice.machine) {
    const unit = units.find(item => item.id === choice.machine);
    if (!unit) throw invalid('machine', '请选择该设施的有效机位');
    const error = machineBlockError(unit, slot, person);
    if (error) throw error;
    return unit.id;
  }
  const candidates = units.filter(unit => machineOpenFor(unit, slot, person));
  if (candidates.length) return candidates[0].id;

  const accessibleUnits = units.filter(unit => unit.accessible);
  if (person.accessible) {
    if (!accessibleUnits.length) throw denied('no-accessible-machine', '该洗衣间没有可无障碍操作的机位');
    if (slot.stopped) throw conflict('stopped', '无障碍机位所在时段正在停机',
      { machines: accessibleUnits.map(unit => ({ id: unit.id, status: unit.status })) });
    if (slot.expired) throw conflict('past', '预约时段已经开始');
    throw conflict('accessible-full', '活动中心的无障碍机位在该时段已被领取或不可用', {
      machines: accessibleUnits.map(unit => ({ id: unit.id, label: unit.label, status: unit.status })),
      protection: slot.protection,
    });
  }
  const protectedFree = accessibleUnits.filter(unit => unit.status === 'free');
  if (protectedFree.length && slot.protection && !slot.protection.released) {
    throw conflict('protected',
      '保护名额尚未释放，普通学生需在 ' + slot.protection.releaseLabel + ' 后预约无障碍机位',
      { machine: protectedFree[0].id, releaseLabel: slot.protection.releaseLabel });
  }
  throw conflict('full', '该时段已无余位');
}

export function allowBooking(state, student, choice, clock, except) {
  const room = roomOf(choice.room);
  const person = studentOf(student);
  if (!canEnter(person, room)) throw denied('access', '你的宿舍没有此洗衣间的预约资格');
  const slot = schedule(state, room, choice.day, clock).find(item => item.start === choice.start);
  if (!slot || slot.expired) throw conflict('past', '预约时段已经开始');
  if (slot.stopped) throw conflict('stopped', '该时段正在停机');
  if (findReservation(state, student, choice.day, except)) {
    throw conflict('daily-limit', '该服务日已有未办结的预约');
  }
  const machine = resolveMachine(slot, person, choice);
  return { ...choice, machine };
}

// 待安置票的同日替代：只返回该身份真正能用的机位组合（无障碍同学只会看到无障碍机）。
export function alternatives(state, ticket, clock) {
  if (ticket.status !== 'displaced') return [];
  const person = studentOf(ticket.student);
  return inventory(state, person, ticket.day, clock)
    .filter(room => room.eligible)
    .flatMap(room => room.slots.filter(slot => slot.viewerFree > 0).map(slot => ({
      room: room.id,
      name: room.name,
      day: ticket.day,
      start: slot.start,
      free: slot.viewerFree,
      sameRoom: room.id === ticket.room,
      machines: slot.bookableMachines.map(id => {
        const unit = slot.machines.find(item => item.id === id);
        return { id: unit.id, label: unit.label, accessible: unit.accessible };
      }),
      protection: slot.protection ? {
        remaining: slot.protection.remaining,
        released: slot.protection.released,
        releaseLabel: slot.protection.releaseLabel,
      } : null,
    })))
    .sort((left, right) => Number(right.sameRoom) - Number(left.sameRoom) ||
      left.start.localeCompare(right.start) || left.room.localeCompare(right.room));
}

// 页面“安置结果”：可使用机台、每个不能安置的时段及其原因、原票履约机位。
export function placementFor(state, ticket, clock) {
  const person = studentOf(ticket.student);
  const report = {
    student: person.id,
    accessible: Boolean(person.accessible),
    ticket: {
      id: ticket.id,
      status: ticket.status,
      machine: ticket.machine ?? null,
      machineLabel: ticket.machine ? machineOf(ticket.machine).label : null,
    },
    usable: [],
    blocked: [],
  };
  if (ticket.status === 'cancelled') {
    report.summary = '票据已取消，该服务日可重新预约';
    return report;
  }
  for (const room of inventory(state, person, ticket.day, clock)) {
    for (const slot of room.slots) {
      const isCurrent = ticket.status === 'booked' && room.id === ticket.room && slot.start === ticket.start;
      if (isCurrent) continue;
      const open = slot.machines.filter(unit => unit.bookable);
      if (room.eligible && open.length) {
        report.usable.push({
          room: room.id, roomName: room.name, day: ticket.day, start: slot.start,
          machines: open.map(unit => ({ id: unit.id, label: unit.label, accessible: unit.accessible })),
        });
        continue;
      }
      let code;
      let reason;
      if (!room.eligible) {
        code = 'access'; reason = '你的宿舍没有此洗衣间的预约资格';
      } else if (slot.expired) {
        code = 'past'; reason = '时段已经开始，停止办理';
      } else if (slot.stopped) {
        code = 'stopped'; reason = '该时段登记停机，容量已取消';
      } else if (person.accessible && !slot.machines.some(unit => unit.accessible)) {
        code = 'no-accessible-machine'; reason = '该设施没有可无障碍操作的机位';
      } else if (person.accessible) {
        code = 'accessible-full'; reason = '无障碍机位该时段已被领取或不可用';
      } else if (slot.protection && !slot.protection.released &&
          slot.machines.some(unit => unit.accessible && unit.status === 'free')) {
        code = 'protected'; reason = '保护名额 ' + slot.protection.releaseLabel + ' 才对普通学生释放';
      } else {
        code = 'full'; reason = '该时段机位已约满';
      }
      report.blocked.push({ room: room.id, roomName: room.name, day: ticket.day, start: slot.start, code, reason });
    }
  }
  return report;
}

export function stopInput(body) {
  const room = roomOf(body.room);
  const day = readDate(body.day);
  if (!Array.isArray(body.starts) || !body.starts.length || body.starts.length > policy.slots.length) {
    throw invalid('stop-range', '请至少选择一个停机时段');
  }
  const starts = [...new Set(body.starts.map(readSlot))].sort();
  if (starts.length !== body.starts.length) throw invalid('stop-range', '停机时段有重复');
  return { room: room.id, day, starts };
}
