import { banner, button, choose, displayError, el, field, heading, withButton } from './widgets.js';

export async function mount(context) {
  const { panel, api, args, active } = context;
  const { room, day, start } = args;
  const results = el('div', { 'aria-live': 'polite' });
  const token = crypto.randomUUID();
  const availability = await api.slots();
  if (!active()) return;
  const place = availability.rooms.find(place => place.id === room);
  const slot = place?.slots.find(slot => slot.start === start);
  const title = heading('确认预约', place?.name + ' · ' + day + ' · ' + start);
  const back = button('返回余位', () => context.go('availability'));
  const confirm = button('确认此时段', () => withButton(confirm, reserve, results), 'primary');

  const bookable = slot?.machines?.filter(machine => machine.bookable) ?? [];
  let machineSelect = null;
  let lockedMachine = null;
  let machineFieldNode = null;
  if (bookable.length > 1) {
    machineSelect = choose('具体机位', bookable.map(machine => ({
      id: machine.id,
      label: machine.label + ' · ' + (machine.accessible ? '无障碍' : '普通'),
    })));
    machineFieldNode = field('具体机位', machineSelect);
  } else if (bookable.length === 1) {
    lockedMachine = bookable[0].id;
    machineFieldNode = el('p', { class: 'machine-pick' }, '将锁定具体机位：' + bookable[0].label);
  }

  async function reserve() {
    const machine = machineSelect ? machineSelect.value : lockedMachine;
    try {
      const result = await api.book({ room, day, start, ...(machine ? { machine } : {}) }, token);
      if (!active()) return;
      context.changed();
      confirm.remove();
      const assigned = result.ticket.machine
        ? (context.rooms.flatMap(place => place.machines ?? []).find(item => item.id === result.ticket.machine)?.label ?? result.ticket.machine)
        : '';
      results.replaceChildren(
        banner('已预约 ' + result.ticket.id),
        assigned ? el('p', { class: 'machine-pick' }, '已锁定具体机位：' + assigned) : null,
        button('查看预约票', () => context.go('tickets', { ticket: result.ticket.id }), 'primary'),
      );
    } catch (error) {
      if (!active()) return;
      if (['full', 'past', 'stopped', 'daily-limit', 'protected', 'accessible-full', 'machine-full',
        'machine-inaccessible', 'no-accessible-machine'].includes(error.code)) {
        context.changed();
        confirm.remove();
      }
      displayError(error, results);
    }
  }

  if (!slot || !place.eligible || !(slot.viewerFree > 0)) {
    context.changed();
    panel.replaceChildren(title, banner('当前时段无法预约'), back);
    return;
  }
  panel.replaceChildren(
    title,
    banner('当前可预约 ' + slot.viewerFree + ' 台（按你的身份）'),
    machineFieldNode,
    el('div', { class: 'actions' }, back, confirm),
    results,
  );
}
