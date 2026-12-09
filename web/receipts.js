import { banner, button, choose, el, field, heading, listing, withButton } from './widgets.js';

const states = { booked: '预约有效', displaced: '待重新安置', cancelled: '已取消' };
const eventLabels = { book: '预约', stop: '停机影响', move: '重新安置', cancel: '取消' };
const roomName = (context, id) => context.rooms.find(room => room.id === id)?.label ?? id;
const machineLabel = (context, id) =>
  context.rooms.flatMap(room => room.machines ?? []).find(machine => machine.id === id)?.label ?? id;
const position = (context, item) => {
  const base = roomName(context, item.room) + ' · ' + item.day + ' ' + item.start;
  return item.machine ? base + ' · ' + machineLabel(context, item.machine) : base;
};

function historyPanel(context, ticket) {
  return listing(['票面', '操作', '时段', '说明'], ticket.history.map(event => [
    'v' + event.revision,
    eventLabels[event.type],
    event.from ? position(context, event.from) + ' → ' + position(context, event.to)
      : position(context, event.at),
    event.reason ?? '–',
  ]));
}

function placementPanel(context, placement) {
  if (!placement) return null;
  const nodes = [el('h2', null, '机台与安置结果')];
  if (placement.ticket.machineLabel) {
    nodes.push(banner('本票锁定机位：' + placement.ticket.machineLabel +
      (placement.ticket.status === 'booked' ? '（履约中）' : placement.ticket.status === 'displaced' ? '（原机位受停机影响）' : '（已取消）')));
  }
  if (placement.usable.length) {
    nodes.push(listing(['设施', '服务日', '时段', '可使用机台'],
      placement.usable.map(item => [
        item.roomName, item.day, item.start,
        item.machines.map(machine => machine.label).join('、'),
      ])));
  }
  if (placement.blocked.length) {
    nodes.push(listing(['设施', '时段', '不能安置的原因'],
      placement.blocked.map(item => [item.roomName, item.start, item.reason])));
  }
  if (!placement.usable.length && !placement.blocked.length && placement.summary) {
    nodes.push(banner(placement.summary));
  }
  return el('div', { class: 'placement-result' }, ...nodes);
}

function cancelPanel(context, item, output) {
  const token = crypto.randomUUID();
  const toggle = button('取消预约', () => {
    const leave = button('保留预约', () => {
      confirmation.hidden = true;
      toggle.disabled = false;
      toggle.focus();
    });
    const confirm = button('确认取消', () => withButton(confirm, async () => {
      try {
        await context.api.cancel(item.id, item.revision, token);
        if (!context.active()) return;
        context.changed();
        await showTicket(context, item.id, '预约已取消');
      } catch (error) {
        if (error.code !== 'stale-ticket') throw error;
        if (context.active()) await showTicket(context, item.id, error.message);
      }
    }, output));
    confirmation.replaceChildren(banner('取消后该服务日可重新预约。'), leave, confirm);
    confirmation.hidden = false;
    toggle.disabled = true;
    leave.focus();
  });
  const confirmation = el('div', { class: 'actions', hidden: true });
  return el('div', { class: 'cancel-area' }, toggle, confirmation);
}

function movePanel(context, item, options, output) {
  if (!options.length) return banner('同一服务日暂时没有可改约的时段；下方列出各机台不能安置的原因。');
  const optionsForUser = options.map((option, index) => ({
    id: String(index),
    label: position(context, option) + ' · 余 ' + option.free + ' 台',
  }));
  const select = choose('替代时段', optionsForUser);
  let token = crypto.randomUUID();
  select.addEventListener('change', () => { token = crypto.randomUUID(); });
  const save = button('确认改约', () => withButton(save, async () => {
    const selected = options[Number(select.value)];
    const { room, day, start } = selected;
    try {
      await context.api.move(item.id, item.revision, { room, day, start }, token);
      if (!context.active()) return;
      context.changed();
      await showTicket(context, item.id, '改约成功');
    } catch (error) {
      if (!['stale-ticket', 'full', 'past', 'stopped', 'protected', 'accessible-full',
        'machine-full', 'machine-inaccessible', 'no-accessible-machine'].includes(error.code)) throw error;
      if (context.active()) await showTicket(context, item.id, error.message);
    }
  }, output), 'primary');
  return el('div', { class: 'actions' }, field('替代时段', select), save);
}

async function showTicket(context, id, info = '') {
  const { ticket, alternatives, placement } = await context.api.ticket(id);
  if (!context.active()) return;
  const result = el('div', { 'aria-live': 'polite' }, info ? banner(info) : null);
  const tools = el('div', { class: 'actions' });
  if (ticket.status === 'displaced') tools.append(movePanel(context, ticket, alternatives, result));
  if (ticket.status !== 'cancelled') tools.append(cancelPanel(context, ticket, result));
  context.panel.replaceChildren(
    heading('预约票 ' + ticket.id, position(context, ticket)),
    banner(states[ticket.status] + ' · v' + ticket.revision),
    button('返回预约票列表', () => context.go('tickets')),
    tools, result,
    placementPanel(context, placement),
    el('h2', null, '办理记录'), historyPanel(context, ticket),
  );
}

async function showList(context) {
  const tickets = await context.api.tickets();
  if (!context.active()) return;
  const rows = tickets.map(ticket => [
    ticket.id,
    position(context, ticket),
    states[ticket.status],
    button('查看 ' + ticket.id, () => context.go('tickets', { ticket: ticket.id })),
  ]);
  context.panel.replaceChildren(
    heading('我的预约票', '按办理时间查看。'),
    rows.length ? listing(['票号', '时段与机位', '状态', '操作'], rows) : banner('还没有预约票'),
  );
}

export async function mount(context) {
  if (context.args.ticket) return showTicket(context, context.args.ticket);
  return showList(context);
}
