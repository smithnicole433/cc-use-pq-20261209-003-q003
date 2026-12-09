import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Desk } from '../operations/desk.js';
import { Journal } from '../operations/journal.js';
import { bundleCampus } from '../web/publish-assets.js';
import {
  beijingHM, canEnter, machinesOf, policy, protectionReleased, releaseInstant,
  roomOf, rooms, studentOf,
} from '../campus/roster.js';

const day = '2026-12-09';
const code = expected => error => error.code === expected;
let serial = 0;

async function setup(t, start = '2026-12-09T08:00:00.000Z') {
  const dir = await mkdtemp(join(tmpdir(), 'laundry-access-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'journal.json');
  const journal = await Journal.open(path);
  let current = start;
  const clock = () => new Date(current);
  const desk = new Desk(journal, clock);
  const submit = (person, action, input = {}, target) => desk.submit(person,
    { request: 'acc-' + (++serial) + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...input },
    action, target);
  const setTime = iso => { current = iso; };
  return { dir, path, desk, clock, submit, setTime };
}

test('机位台账与房间容量一致，活动中心只有 A 机位无障碍', () => {
  for (const room of rooms) {
    assert.equal(machinesOf(room.id).length, room.machines, room.id + ' 机位数');
  }
  const commons = roomOf('commons');
  const units = machinesOf('commons');
  assert.deepEqual(units.map(unit => unit.id), ['commons-a', 'commons-b']);
  assert.deepEqual(units.filter(unit => unit.accessible).map(unit => unit.id), ['commons-a']);
  assert.equal(studentOf('can').accessible, true);
  assert.equal(studentOf('an').accessible, true);
  assert.equal(studentOf('lin').accessible, undefined);
  assert.equal(studentOf('accessible').id, 'can');
  assert.ok(canEnter(studentOf('can'), commons));
  assert.equal(policy.protectedReleaseMinutes, 30);
});

test('释放窗口是每场开场前 30 分钟，边界亚秒生效', () => {
  assert.equal(beijingHM(releaseInstant(day, '17:00')), '16:30');
  assert.equal(beijingHM(releaseInstant(day, '18:00')), '17:30');
  assert.equal(beijingHM(releaseInstant(day, '20:00')), '19:30');
  assert.equal(protectionReleased(day, '17:00', () => new Date('2026-12-09T08:29:59.999Z')), false);
  assert.equal(protectionReleased(day, '17:00', () => new Date('2026-12-09T08:30:00.000Z')), true);
});

test('释放前两个身份看到的承诺、保护剩余与可领机位来自同一台账且相容', async t => {
  const { desk, submit } = await setup(t);
  const canSlot = desk.browse('can', day).rooms.find(room => room.id === 'commons').slots[0];
  const linSlot = desk.browse('lin', day).rooms.find(room => room.id === 'commons').slots[0];
  assert.equal(canSlot.protection.released, false);
  assert.equal(canSlot.protection.remaining, 1);
  assert.deepEqual(canSlot.bookableMachines, ['commons-a']);
  assert.deepEqual(linSlot.bookableMachines, ['commons-b']);
  assert.equal(linSlot.protection.remaining, 1);
  assert.deepEqual(
    canSlot.machines.map(machine => [machine.id, machine.status]),
    linSlot.machines.map(machine => [machine.id, machine.status]),
  );

  const canTicket = await submit('can', 'book', { room: 'commons', day, start: '17:00' });
  const linTicket = await submit('lin', 'book', { room: 'commons', day, start: '17:00' });
  assert.equal(canTicket.ticket.id, 'T1');
  assert.equal(canTicket.ticket.machine, 'commons-a');
  assert.equal(linTicket.ticket.id, 'T2');
  assert.equal(linTicket.ticket.machine, 'commons-b');

  const afterLin = desk.browse('lin', day).rooms.find(room => room.id === 'commons').slots[0];
  const afterCan = desk.browse('can', day).rooms.find(room => room.id === 'commons').slots[0];
  assert.deepEqual(afterLin.machines.map(machine => [machine.id, machine.status, machine.ticket]),
    [['commons-a', 'booked', 'T1'], ['commons-b', 'booked', 'T2']]);
  assert.equal(afterLin.protection.remaining, 0);
  assert.equal(afterLin.protection.committed, 1);
  assert.equal(afterLin.free, 0);
  assert.equal(afterLin.viewerFree, 0);
  assert.equal(afterCan.viewerFree, 0);

  const read = desk.ticket('can', 'T1');
  assert.equal(read.ticket.machine, 'commons-a');
  assert.equal(read.ticket.history[0].at.machine, 'commons-a');
});

test('释放前普通学生显式领取保护机被拒，自动分配落到普通 B 机', async t => {
  const { desk, submit } = await setup(t);
  await assert.rejects(
    submit('lin', 'book', { room: 'commons', day, start: '17:00', machine: 'commons-a' }),
    error => error.code === 'protected' && /16:30/.test(error.message),
  );
  const booked = await submit('lin', 'book', { room: 'commons', day, start: '17:00' });
  assert.equal(booked.ticket.machine, 'commons-b');
  // B 机已确认；A 仍在保护中且空闲，后来的普通自动预约得到明确的保护拒绝而非挪票。
  await assert.rejects(
    submit('he', 'book', { room: 'commons', day, start: '17:00' }),
    code('protected'),
  );
  assert.equal(desk.ticket('lin', 'T1').ticket.machine, 'commons-b');
  assert.equal(desk.ticket('lin', 'T1').ticket.status, 'booked');
});

test('越过释放时刻后未承诺的 A 机位对普通学生开放，自动分配确定为 A', async t => {
  const { desk, submit } = await setup(t, '2026-12-09T08:30:00.000Z');
  const slot = desk.browse('lin', day).rooms.find(room => room.id === 'commons').slots[0];
  assert.equal(slot.protection.released, true);
  assert.deepEqual(slot.bookableMachines, ['commons-a', 'commons-b']);
  const booked = await submit('lin', 'book', { room: 'commons', day, start: '17:00' });
  assert.equal(booked.ticket.machine, 'commons-a');
});

test('两个身份在释放窗口前后核对同一次分配；后来的保护需求不能挪动已确认普通票', async t => {
  const { desk, path, submit, setTime } = await setup(t, '2026-12-09T07:50:00.000Z');
  const canBook = await submit('can', 'book', { room: 'commons', day, start: '17:00' });
  const linBook = await submit('lin', 'book', { room: 'commons', day, start: '17:00' });
  assert.equal(canBook.ticket.machine, 'commons-a');
  assert.equal(linBook.ticket.machine, 'commons-b');

  setTime('2026-12-09T08:31:00.000Z'); // 16:31 校园时间，已过 17:00 场次释放点
  const canAfter = desk.ticket('can', 'T1').ticket;
  const linAfter = desk.ticket('lin', 'T2').ticket;
  assert.equal(canAfter.machine, 'commons-a');
  assert.equal(canAfter.status, 'booked');
  assert.equal(canAfter.revision, 1);
  assert.equal(linAfter.machine, 'commons-b');
  assert.equal(linAfter.status, 'booked');
  assert.equal(linAfter.revision, 1);

  // 另一时段释放后，普通学生取得原本受保护且未承诺的 A 机位。
  setTime('2026-12-09T09:31:00.000Z'); // 17:31，已过 18:00 场次释放点
  const heBook = await submit('he', 'book', { room: 'commons', day, start: '18:00' });
  assert.equal(heBook.ticket.machine, 'commons-a');

  // 后来的无障碍需求只能得到“无机可用”，绝不能改走或挪走 he 已确认的票。
  await assert.rejects(
    submit('an', 'book', { room: 'commons', day, start: '18:00' }),
    code('accessible-full'),
  );
  const heAfter = desk.ticket('he', heBook.ticket.id).ticket;
  assert.equal(heAfter.id, heBook.ticket.id);
  assert.equal(heAfter.machine, 'commons-a');
  assert.equal(heAfter.status, 'booked');
  assert.equal(heAfter.revision, 1);
  assert.equal(desk.ticket('can', 'T1').ticket.machine, 'commons-a');
  assert.equal(desk.ticket('lin', 'T2').ticket.machine, 'commons-b');

  // 档案里就是真实预约记录，而不是页面标签。
  const raw = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(raw.tickets.map(ticket => [ticket.id, ticket.student, ticket.machine, ticket.status]), [
    ['T1', 'can', 'commons-a', 'booked'],
    ['T2', 'lin', 'commons-b', 'booked'],
    ['T3', 'he', 'commons-a', 'booked'],
  ]);
  const reopened = new Desk(await Journal.open(path), () => new Date('2026-12-09T09:31:00Z'));
  assert.equal(reopened.ticket('he', 'T3').ticket.machine, 'commons-a');
});

test('释放前后普通名额取消与重约只变化普通机，无障碍已确认票始终锁定 A', async t => {
  const { desk, submit, setTime } = await setup(t, '2026-12-09T07:50:00.000Z');
  const canBook = await submit('can', 'book', { room: 'commons', day, start: '17:00' });
  const linBook = await submit('lin', 'book', { room: 'commons', day, start: '17:00' });
  assert.equal(canBook.ticket.machine, 'commons-a');
  assert.equal(linBook.ticket.machine, 'commons-b');

  setTime('2026-12-09T08:31:00.000Z'); // 已过释放点但 17:00 尚未开场
  await submit('lin', 'cancel', { revision: 1 }, 'T2');
  const heBook = await submit('he', 'book', { room: 'commons', day, start: '17:00' });
  assert.equal(heBook.ticket.id, 'T3');
  assert.equal(heBook.ticket.machine, 'commons-b');

  const canTicket = desk.ticket('can', 'T1').ticket;
  assert.equal(canTicket.machine, 'commons-a');
  assert.equal(canTicket.status, 'booked');
  assert.equal(canTicket.revision, 1);

  const slot = desk.browse('can', day).rooms.find(room => room.id === 'commons').slots[0];
  assert.deepEqual(slot.machines.map(machine => [machine.id, machine.status, machine.ticket]),
    [['commons-a', 'booked', 'T1'], ['commons-b', 'booked', 'T3']]);
  assert.equal(slot.protection.remaining, 0);
  assert.equal(slot.free, 0);
});

test('两个无障碍身份并发争抢唯一 A 机位只成功一张', async t => {
  const { submit, desk } = await setup(t);
  const results = await Promise.allSettled([
    submit('can', 'book', { room: 'commons', day, start: '17:00' }),
    submit('an', 'book', { room: 'commons', day, start: '17:00' }),
  ]);
  const outcomes = results.map(result => result.status === 'fulfilled' ? 'ok' : result.reason.code).sort();
  assert.deepEqual(outcomes, ['accessible-full', 'ok']);
  const slot = desk.browse('can', day).rooms.find(room => room.id === 'commons').slots[0];
  assert.equal(slot.machines.find(machine => machine.id === 'commons-a').status, 'booked');
  assert.equal(slot.protection.remaining, 0);
});

test('无障碍票被停机转为待安置后，替代方案只含真正可用的无障碍机位', async t => {
  const { desk, submit } = await setup(t);
  await submit('can', 'book', { room: 'commons', day, start: '17:00' });
  const stop = await submit('staff', 'stop', {
    room: 'commons', day, starts: ['17:00'], reason: 'A 机位检修',
  });
  assert.deepEqual(stop.stop.affected, ['T1']);

  const detail = desk.ticket('can', 'T1');
  assert.equal(detail.ticket.status, 'displaced');
  assert.ok(detail.alternatives.length >= 3);
  assert.ok(detail.alternatives.every(option =>
    option.room === 'commons' && option.free === 1 &&
    option.machines.length === 1 && option.machines[0].id === 'commons-a'));
  assert.ok(detail.placement.usable.every(item =>
    item.machines.every(machine => machine.accessible)));
  assert.ok(detail.placement.blocked.filter(item => item.room === 'north')
    .every(item => item.code === 'no-accessible-machine'));
  assert.ok(detail.placement.blocked.filter(item => item.room === 'east')
    .every(item => item.code === 'access'));
  assert.equal(detail.placement.ticket.machineLabel, '活动中心 A 机位（无障碍）');

  const moved = await submit('can', 'move',
    { revision: 2, room: 'commons', day, start: '19:00' }, 'T1');
  assert.equal(moved.ticket.status, 'booked');
  assert.equal(moved.ticket.machine, 'commons-a');
  assert.equal(moved.ticket.revision, 3);
  assert.deepEqual(moved.ticket.history.map(event => event.type), ['book', 'stop', 'move']);
});

test('无障碍机位全天停机时展示不能安置原因，改约被拒且原票保持待安置', async t => {
  const { desk, submit } = await setup(t);
  await submit('can', 'book', { room: 'commons', day, start: '17:00' });
  await submit('staff', 'stop', {
    room: 'commons', day, starts: ['17:00', '18:00', '19:00', '20:00'], reason: '活动中心停水',
  });
  const detail = desk.ticket('can', 'T1');
  assert.equal(detail.alternatives.length, 0);
  const commonsBlocked = detail.placement.blocked.filter(item => item.room === 'commons');
  assert.equal(commonsBlocked.length, 4);
  assert.ok(commonsBlocked.every(item => item.code === 'stopped'));
  await assert.rejects(
    submit('can', 'move', { revision: 2, room: 'commons', day, start: '18:00' }, 'T1'),
    code('stopped'),
  );
  assert.equal(desk.ticket('can', 'T1').ticket.status, 'displaced');
  assert.equal(desk.ticket('can', 'T1').ticket.revision, 2);
});

test('无障碍身份不能把票改到没有无障碍条件的设施', async t => {
  const { desk, submit } = await setup(t);
  await submit('can', 'book', { room: 'commons', day, start: '17:00' });
  await submit('staff', 'stop', { room: 'commons', day, starts: ['17:00'], reason: '检修' });
  await assert.rejects(
    submit('can', 'move', { revision: 2, room: 'north', day, start: '18:00' }, 'T1'),
    code('no-accessible-machine'),
  );
  await assert.rejects(
    submit('can', 'move', { revision: 2, room: 'commons', day, start: '18:00', machine: 'commons-b' }, 'T1'),
    code('machine-inaccessible'),
  );
  assert.equal(desk.ticket('can', 'T1').ticket.machine, 'commons-a');
});

test('细分包入口脚本体积为 8 KiB 传输预算留出响应头余量', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'laundry-budget-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = await bundleCampus(join(dir, 'build'));
  const entry = manifest.builds.split.find(file => file.entry && file.name === 'campus.js');
  assert.ok(entry, '缺少 split 入口');
  assert.ok(entry.bytes + 320 <= 8192, `入口 ${entry.bytes} 字节，加上响应头可能超过 8 KiB`);
});
