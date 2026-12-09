// 练习 003 验收：
// 1) Chromium 空缓存、弱网首次打开目录，普通学生能查三处洗衣设施时，页面脚本传输 <= 8 KiB；
// 2) 用无障碍身份与普通身份在释放窗口前后核对同一次机台分配——以真实 HTTP 预约和档案读回为准，
//    不以页面标签代替预约；
// 3) 在真实 Chromium 页面上由无障碍身份实际办理一张票，并通过 API 复核机位。
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { Desk } from '../operations/desk.js';
import { Journal } from '../operations/journal.js';
import { closeServer, createCampusServer, startServer } from '../web/controller.js';
import { bundleCampus, openCampusAssets } from '../web/publish-assets.js';
import { coldPage, measure, waitReady } from './measure.js';

const day = '2026-12-09';
const day2 = '2026-12-10';
const day3 = '2026-12-11';
const runner = process.env.CHROMIUM_EXECUTABLE ?? '/ms-playwright/chromium-1194/chrome-linux/chrome';
const BUDGET_BYTES = 8 * 1024;

function jsonOrThrow(response) {
  return response.json().then(value => {
    if (!response.ok) {
      const error = new Error(value.message || 'HTTP ' + response.status);
      error.code = value.code;
      error.status = response.status;
      error.details = value.details;
      throw error;
    }
    return value;
  });
}

async function api(origin, method, path, body) {
  const response = await fetch(origin + path, body === undefined ? { method } : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return jsonOrThrow(response);
}

async function main() {
  const temporary = await mkdtemp(join(tmpdir(), 'campus-access-'));
  const file = join(temporary, 'journal.json');
  let current = new Date('2026-12-09T07:50:00.000Z'); // 校园时间 15:50，早于 17:00 场次 16:30 释放点
  const clock = () => new Date(current);
  const setTime = iso => { current = new Date(iso); };

  await bundleCampus(join(temporary, 'build'));
  const assets = await openCampusAssets(join(temporary, 'build'));
  const journal = await Journal.open(file);
  const desk = new Desk(journal, clock);
  const server = await createCampusServer(desk, assets);
  const origin = await startServer(server);
  const browser = await chromium.launch({
    executablePath: runner, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const report = { budget: {}, reconciliation: {}, ui: {} };
  let budgetProbe;
  let uiProbe;
  try {
    // ---------- 1) 空缓存首开目录的 8 KiB 脚本预算（普通学生 lin） ----------
    budgetProbe = await coldPage(browser);
    const { page } = budgetProbe;
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/?delivery=split&day=' + day + '&person=lin');
    await waitReady(page, 'availability');
    const initial = await measure(budgetProbe, 'availability');
    const directoryText = await page.locator('#directory').innerText();
    for (const name of ['北苑洗衣间', '东苑洗衣间', '活动中心洗衣间']) {
      assert.ok(directoryText.includes(name), '目录缺少设施 ' + name);
    }
    assert.ok(directoryText.includes('A 机位（无障碍）'), '目录未展示无障碍机位');
    assert.ok(directoryText.includes('16:30'), '目录未明示释放时间');
    assert.equal(initial.scripts.length, 1, '首屏只应加载入口脚本');
    assert.equal(initial.scripts[0].pathname, '/assets/split/campus.js');
    report.budget = {
      scriptTransfer: initial.scriptTransfer,
      decoded: initial.scripts[0].decoded,
      limit: BUDGET_BYTES,
      scripts: initial.scripts.map(s => ({ pathname: s.pathname, transfer: s.transfer, decoded: s.decoded })),
      layoutShift: initial.layoutShift,
      pageErrors,
    };
    assert.ok(initial.scriptTransfer <= BUDGET_BYTES,
      '首屏脚本传输 ' + initial.scriptTransfer + ' 超过 8192 KiB 预算');
    assert.deepEqual(pageErrors, []);
    await budgetProbe.context.close();
    budgetProbe = null;

    // ---------- 2) 两个身份在释放窗口前后核对同一次机台分配（真实预约） ----------
    const commonsSlot = (view, date = day, start = '17:00') =>
      view.rooms.find(room => room.id === 'commons').slots.find(slot => slot.start === start);

    // 释放窗口前
    const canBefore = await api(origin, 'GET', `/api/residents/can/availability?day=${day}`);
    const linBefore = await api(origin, 'GET', `/api/residents/lin/availability?day=${day}`);
    const canSlotBefore = commonsSlot(canBefore);
    const linSlotBefore = commonsSlot(linBefore);
    assert.equal(canSlotBefore.protection.released, false);
    assert.equal(canSlotBefore.protection.remaining, 1);
    assert.deepEqual(canSlotBefore.bookableMachines, ['commons-a']);
    assert.deepEqual(linSlotBefore.bookableMachines, ['commons-b']);
    assert.equal(linSlotBefore.protection.remaining, 1);
    assert.deepEqual(
      canSlotBefore.machines.map(m => [m.id, m.status]),
      linSlotBefore.machines.map(m => [m.id, m.status]),
    );

    const canBook = await api(origin, 'POST', '/api/residents/can/book', {
      request: 'access-verify-can-before-001', room: 'commons', day, start: '17:00',
    });
    assert.equal(canBook.status ?? 201, 201);
    assert.equal(canBook.ticket.id, 'T1');
    assert.equal(canBook.ticket.machine, 'commons-a');
    const linBook = await api(origin, 'POST', '/api/residents/lin/book', {
      request: 'access-verify-lin-before-002', room: 'commons', day, start: '17:00',
    });
    assert.equal(linBook.ticket.id, 'T2');
    assert.equal(linBook.ticket.machine, 'commons-b');

    const canTicketBefore = await api(origin, 'GET', '/api/residents/can/tickets/T1');
    const linTicketBefore = await api(origin, 'GET', '/api/residents/lin/tickets/T2');
    assert.equal(canTicketBefore.ticket.status, 'booked');
    assert.equal(canTicketBefore.ticket.machine, 'commons-a');
    assert.equal(linTicketBefore.ticket.status, 'booked');
    assert.equal(linTicketBefore.ticket.machine, 'commons-b');

    const linFilled = commonsSlot(await api(origin, 'GET', `/api/residents/lin/availability?day=${day}`));
    assert.deepEqual(linFilled.machines.map(m => [m.id, m.status, m.ticket]),
      [['commons-a', 'booked', 'T1'], ['commons-b', 'booked', 'T2']]);
    assert.equal(linFilled.protection.remaining, 0);
    assert.equal(linFilled.free, 0);

    // 越过 17:00 场次释放点（16:30 校园时间 = 08:30Z）
    setTime('2026-12-09T08:31:00.000Z');
    const canAfter = commonsSlot(await api(origin, 'GET', `/api/residents/can/availability?day=${day}`));
    const linAfter = commonsSlot(await api(origin, 'GET', `/api/residents/lin/availability?day=${day}`));
    assert.equal(canAfter.protection.released, true);
    assert.equal(linAfter.protection.released, true);
    assert.deepEqual(linAfter.machines.map(m => [m.id, m.status, m.ticket]),
      [['commons-a', 'booked', 'T1'], ['commons-b', 'booked', 'T2']]);
    const canTicketAfter = await api(origin, 'GET', '/api/residents/can/tickets/T1');
    const linTicketAfter = await api(origin, 'GET', '/api/residents/lin/tickets/T2');
    assert.deepEqual([canTicketAfter.ticket.machine, canTicketAfter.ticket.status, canTicketAfter.ticket.revision],
      ['commons-a', 'booked', 1]);
    assert.deepEqual([linTicketAfter.ticket.machine, linTicketAfter.ticket.status, linTicketAfter.ticket.revision],
      ['commons-b', 'booked', 1]);

    // 另一时段释放未承诺保护名额：普通学生 he 取得 A；随后无障碍同学 an 的需求不能挪走这张已确认票
    setTime('2026-12-09T09:31:00.000Z'); // 17:31，越过 18:00 场次释放点 17:30
    const heBook = await api(origin, 'POST', '/api/residents/he/book', {
      request: 'access-verify-he-release-003', room: 'commons', day, start: '18:00',
    });
    assert.equal(heBook.ticket.id, 'T3');
    assert.equal(heBook.ticket.machine, 'commons-a');
    await assert.rejects(api(origin, 'POST', '/api/residents/an/book', {
      request: 'access-verify-an-late-004', room: 'commons', day, start: '18:00',
    }), error => error.code === 'accessible-full');
    const heTicket = await api(origin, 'GET', '/api/residents/he/tickets/T3');
    assert.deepEqual([heTicket.ticket.machine, heTicket.ticket.status, heTicket.ticket.revision],
      ['commons-a', 'booked', 1]);

    // 无障碍票因停机等待同日替代：只给能用的机位，改约后仍锁定 A
    setTime('2026-12-10T07:00:00.000Z');
    const canDay2 = await api(origin, 'POST', '/api/residents/can/book', {
      request: 'access-verify-can-stop-005', room: 'commons', day: day2, start: '17:00',
    });
    assert.equal(canDay2.ticket.id, 'T4');
    assert.equal(canDay2.ticket.machine, 'commons-a');
    const stop = await api(origin, 'POST', '/api/maintenance', {
      request: 'access-verify-stop-006', room: 'commons', day: day2,
      starts: ['17:00'], reason: 'A 机位合成检修',
    });
    assert.deepEqual(stop.stop.affected, ['T4']);
    const displaced = await api(origin, 'GET', '/api/residents/can/tickets/T4');
    assert.equal(displaced.ticket.status, 'displaced');
    assert.ok(displaced.alternatives.length >= 3);
    assert.ok(displaced.alternatives.every(option =>
      option.room === 'commons' && option.machines.every(m => m.accessible)));
    assert.ok(displaced.placement.blocked.some(item => item.room === 'north' && item.code === 'no-accessible-machine'));
    const moved = await api(origin, 'POST', '/api/residents/can/move/T4', {
      request: 'access-verify-move-007', revision: 2, room: 'commons', day: day2, start: '18:00',
    });
    assert.equal(moved.ticket.status, 'booked');
    assert.equal(moved.ticket.machine, 'commons-a');
    assert.equal(moved.ticket.revision, 3);

    // 档案读回：所有分配都是落盘的真实票
    const journalText = await readFile(file, 'utf8');
    const persisted = JSON.parse(journalText);
    assert.deepEqual(persisted.tickets.map(t => [t.id, t.student, t.day, t.machine, t.status]), [
      ['T1', 'can', day, 'commons-a', 'booked'],
      ['T2', 'lin', day, 'commons-b', 'booked'],
      ['T3', 'he', day, 'commons-a', 'booked'],
      ['T4', 'can', day2, 'commons-a', 'booked'],
    ]);
    report.reconciliation = {
      beforeRelease: { can: 'T1/commons-a', lin: 'T2/commons-b' },
      afterRelease: { can: 'T1/commons-a', lin: 'T2/commons-b', sameAllocation: true },
      releasedUncommitted: { he: 'T3/commons-a', lateAccessibleDemand: 'rejected:accessible-full', ordinaryTicketMoved: false },
      downtime: { ticket: 'T4', displaced: true, movedTo: 'commons-a@18:00', revision: 3 },
      persistedTickets: persisted.tickets.length,
    };

    // ---------- 3) 真实 Chromium 页面上由无障碍身份实际办理 ----------
    setTime('2026-12-11T07:50:00.000Z'); // 第三天 15:50，窗口前
    uiProbe = await coldPage(browser);
    const uiPage = uiProbe.page;
    const uiErrors = [];
    uiPage.on('pageerror', error => uiErrors.push(error.message));
    await uiPage.goto(origin + '/?delivery=split&day=' + day3 + '&person=can');
    await waitReady(uiPage, 'availability');
    const uiDirectory = await uiPage.locator('#directory').innerText();
    assert.ok(uiDirectory.includes('需要无障碍操作：可领取活动中心 A 无障碍机位'));
    await uiPage.getByRole('button', { name: '预约活动中心洗衣间 17:00' }).click();
    await waitReady(uiPage, 'book');
    await uiPage.getByText('将锁定具体机位：活动中心 A 机位（无障碍）').waitFor();
    await uiPage.getByRole('button', { name: '确认此时段' }).click();
    await uiPage.getByText(/已预约 T\d+/).waitFor();
    const bookedText = await uiPage.locator('#task-panel').innerText();
    assert.ok(/已预约 T5/.test(bookedText), bookedText);
    await uiPage.getByRole('button', { name: '查看预约票' }).click();
    await waitReady(uiPage, 'tickets');
    await uiPage.getByText('预约有效 · v1', { exact: true }).waitFor();
    const ticketText = await uiPage.locator('#task-panel').innerText();
    assert.ok(ticketText.includes('活动中心 A 机位（无障碍）'), '票页未显示具体无障碍机位');
    assert.deepEqual(uiErrors, []);
    const uiTickets = await api(origin, 'GET', '/api/residents/can/tickets');
    const uiTicket = uiTickets.find(ticket => ticket.day === day3);
    assert.ok(uiTicket, 'API 中找不到页面办理的第三天预约');
    assert.equal(uiTicket.machine, 'commons-a');
    assert.equal(uiTicket.status, 'booked');
    report.ui = {
      pageBooking: uiTicket.id, machine: uiTicket.machine, status: uiTicket.status,
      pageShowsMachine: ticketText.includes('活动中心 A 机位（无障碍）'), pageErrors: uiErrors,
    };
    await uiProbe.context.close();
    uiProbe = null;

    console.log(JSON.stringify({
      chromium: browser.version(),
      budget: report.budget,
      reconciliation: report.reconciliation,
      ui: report.ui,
      passed: [
        '空缓存首屏脚本传输 <= 8192 字节（实际 ' + report.budget.scriptTransfer + '）',
        '普通学生查三处设施且页面明示释放时刻',
        '两身份释放前后同一机台分配相容且不变',
        '已确认普通票不被后续保护需求挪动',
        '释放后未承诺保护名额可由普通学生使用',
        '停机待安置无障碍票只获可用机位并完成同日改约',
        'Chromium 页面上无障碍身份真实预约并经 API 复核',
      ],
    }, null, 2));
    console.log('ACCESS VERIFICATION PASSED');
  } finally {
    if (budgetProbe) await budgetProbe.context.close().catch(() => {});
    if (uiProbe) await uiProbe.context.close().catch(() => {});
    await browser.close().catch(() => {});
    await closeServer(server).catch(() => {});
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch(error => {
  console.error('ACCESS VERIFICATION FAILED:', error);
  process.exitCode = 1;
});
