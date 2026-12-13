import { localData, extras } from './yue-bridge.mjs';
import { user_avatar } from '../../../personas.js';
import { newId, defaults, phase, status, rate, replay, rowFor, promptFor, extract, storyPrompt } from './yue-engine.mjs';

const KEY = 'taoYueJian';
const ctx = () => SillyTavern.getContext();
const uid = () => 'u:' + user_avatar;
const prefs = () => (ctx().extensionSettings[KEY] ??= { species: {} });
const basis = () => prefs().profiles?.[uid()] || {};
const bodySetting = () => prefs().bodies?.[uid()];
function bodyPatch(person) {
    const mode = bodySetting();
    if (!mode || (person.sex === mode.sex && person.cycle === mode.cycle)) return {};
    const patch = { sex: mode.sex, cycle: mode.cycle };
    if (!mode.cycle) Object.assign(patch, { pregnancy: null, parent: '', last: '', candidates: [], risk: 0 });
    return patch;
}
const species = () => prefs().species[uid()] || '人类';
const tell = (s, type = 'info') => window.toastr?.[type](s, '月笺');
function owner(c = ctx()) {
    const file = c.getCurrentChatId();
    if (!file) return '';
    return JSON.stringify([c.groupId ? 'group:' + c.groupId : c.characters[c.characterId]?.avatar, file]);
}
function book(create = false) {
    const c = ctx(), key = owner(c);
    if (!key) return;
    const old = c.chatMetadata[KEY];
    if (old?.owner === key) return old;
    if (create) return c.chatMetadata[KEY] = { owner: key, auto: false, inject: true, rows: [] };
}
function read(b = book()) {
    const s = replay(b?.rows ?? []);
    const p = s.people[uid()] ??= { ...defaults(), ...basis() };
    Object.assign(p, bodyPatch(p));
    p.traits = basis().traits || "";
    p.name = ctx().name1 || '我';
    p.species = species();
    return s;
}
function targets(s) {
    return [[uid(), s.people[uid()]], ...Object.entries(s.people).filter(([k]) => k.startsWith('n:'))];
}
function inject() {
    const b = book(), s = b?.inject && read(b);
    ctx().setExtensionPrompt(KEY, s ? storyPrompt(s, targets(s)) + extras(s, targets(s), b.patches) : '', 1, 1, false, 0);
}
let generation = 0, revision = 0, busy = false, timer, tab = 'home', who, notice = '';
function persist() {
    revision++;
    inject();
    Promise.resolve(ctx().saveMetadata()).catch(() => tell('聊天保存失败，请检查酒馆连接。', 'error'));
}
function ensureUser(b) {
    const p = replay(b.rows).people[uid()];
    const patch = p ? bodyPatch(p) : { ...basis(), ...bodyPatch(defaults()), name: ctx().name1 || '我' };
    if (Object.keys(patch).length) b.rows.push(rowFor(read(b), [{ type: 'profile', id: uid(), patch }]));

}
function add(events, source = null) {
    const b = book(true);
    ensureUser(b);
    if (events.length || source) b.rows.push(rowFor(read(b), events, source));
    persist();
}
function fingerprint(c, end) {
    const group = [];
    for (let i = end; i >= 0; i--) {
        const m = c.chat[i];
        if (i !== end && !m?.is_user && !m?.is_system) break;
        if (m && !m.is_system) group.unshift([m.name, m.mes, m.swipe_id ?? 0]);
    }
    let h = 2166136261;
    const raw = JSON.stringify(group);
    for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
}
// Only the changed turn and its dependent model results are removed. Manual fixes stay.
function reconcile() {
    const b = book(), c = ctx();
    if (!b) return;
    const bad = b.rows.find(r => r.source && (!c.chat[r.source.at] || fingerprint(c, r.source.at) !== r.source.hash));
    if (!bad) return;
    b.rows = b.rows.filter(r => !r.source || r.source.at < bad.source.at);
    notice = '原文有变，已撤回从楼层 #' + bad.source.at + ' 起的推演，手记保留。';
    persist();
}
function redraw() {
    if (sheet.open && ['home', 'log', 'npc'].includes(tab)) render();
}
async function judge(at, auto = false) {
    const c = ctx(), m = c.chat[at], key = owner(c), person = uid();
    if (!key || !user_avatar || !m || m.is_user || m.is_system || !m.mes?.trim() || m.mes === '...') {
        if (!auto) tell('等角色回复后再推演。');
        return;
    }
    if (busy) { if (!auto) tell('正在推演，请稍候。'); return; }
    reconcile();
    const b = book();
    if (auto && !b?.auto) return;
    const hash = fingerprint(c, at);
    if (b?.rows.some(r => r.source?.at === at)) {
        if (!auto) tell('这楼已经记过了。要重算可先在记录里撤回。');
        return;
    }
    const s = read(), people = targets(s), messages = [];
    for (let i = at; i >= 0; i--) {
        const x = c.chat[i];
        if (i !== at && !x.is_user && !x.is_system) break;
        if (!x.is_system) messages.unshift({ name: x.name, text: x.mes.slice(-10000) });
    }
    const guard = generation, rev = revision;
    busy = true;
    notice = '正在读取楼层 #' + at + '…';
    redraw();
    try {
        const raw = await c.generateRaw({
            prompt: promptFor(s, people, messages, b?.discover !== false), trimNames: false,
            systemPrompt: '你是剧情事件提取器，只返回合法 JSON。'
        });
        if (guard !== generation || key !== owner() || person !== uid()) return;
        if (rev !== revision || !ctx().chat[at] || hash !== fingerprint(ctx(), at)) {
            notice = '推演时档案或原文有变化，已丢弃旧结果。';
            tell(notice);
            return;
        }
        const events = extract(raw, people, { messages, discover: b?.discover, ignored: b?.ignored });
        add(events, { at, hash });
        notice = '#' + at + ' · ' + (read().log.at(-1).notes.join(' / ') || '本轮没有变化');
        if (!auto && !sheet.open) tell(notice);
    } catch (err) {
        if (guard === generation) {
            notice = '推演失败 · ' + (err.message || '请检查当前模型').slice(0, 100);
            tell(notice, 'error');
        }
    } finally {
        if (guard === generation) { busy = false; redraw(); }
    }
}
const pending = new Set();
function queue(at) {
    pending.add(at);
    const guard = generation;
    clearTimeout(timer);
    const run = () => {
        if (guard !== generation || !book()?.auto) { pending.clear(); return; }
        if (busy || (ctx().streamingProcessor && !ctx().streamingProcessor.isFinished)) {
            timer = setTimeout(run, 600);
            return;
        }
        const next = Math.min(...pending);
        pending.delete(next);
        judge(next, true).finally(() => {
            if (guard === generation && pending.size) {
                clearTimeout(timer);
                timer = setTimeout(run, 500);
            }
        });
    };
    timer = setTimeout(run, 700);
}
function reset() {
    generation++; pending.clear(); busy = false; clearTimeout(timer); notice = '';
    sheet.close();
    sheet.replaceChildren();
    reconcile(); inject(); mount();
}

const sheet = document.createElement('dialog');
sheet.id = 'yue-jian';
document.body.append(sheet);
function el(tag, cls, ...nodes) {
    const x = document.createElement(tag);
    if (cls) x.className = cls;
    x.append(...nodes.filter(n => n !== null && n !== undefined));
    return x;
}
const txt = v => el('p', '', v);
const line = (...n) => el('div', 'y-line', ...n);
const card = (...n) => el('section', 'y-card', ...n);
const title = v => el('strong', '', v);
function btn(label, action, cls = '') {
    const b = el('button', cls, label);
    b.type = 'button';
    b.onclick = action;
    return b;
}
function input(val = '', placeholder = '', max = 40) {
    return Object.assign(el('input'), { value: val, placeholder, maxLength: max });
}
function num(val, min, max) {
    return Object.assign(el('input'), { type: 'number', value: val, min, max, required: true });
}
function check(v) { return Object.assign(el('input'), { type: 'checkbox', checked: v }); }
const field = (label, x) => el('label', 'y-field', label, x);
const toggle = (x, label) => el('label', 'y-toggle', x, label);
function choices(x, options) {
    const list = el('datalist');
    list.id = 'y-' + newId();
    for (const v of new Set(options.filter(Boolean))) list.append(new Option(v, v));
    x.setAttribute('list', list.id);
    return el('div', '', x, list);
}
const races = x => choices(x, ['人类', '狐族', '猫族', '狼族', '人鱼', '精灵', '魔族', '血族']);
function form(label, submit, ...parts) {
    const f = el('form', 'y-card', ...parts, el('button', 'y-main', label));
    f.onsubmit = e => { e.preventDefault(); submit(); };
    return f;
}
function go(next, id) {
    tab = next;
    if (id) who = id;
    render();
    if (!sheet.open) sheet.showModal();
    sheet.querySelector('.y-body').scrollTop = 0;
}
function saveAndGo(events, next = 'home') {
    add(events);
    notice = read().log.at(-1)?.notes.join(' / ') || '';
    go(next);
}
function picker(input, apply) {
    const results = el('div', 'y-options');
    const host = el('details', '', el('summary', '', '从本机 Bodycord 图鉴选择'), results);
    host.ontoggle = async () => {
        if (!host.open || results.children.length) return;
        results.replaceChildren(txt('正在读取本机图鉴…'));
        try {
            const data = await localData(ctx().extensionSettings.bodycord);
            const q = Object.assign(el('input'), { type: 'search', placeholder: '搜索 ' + data.catalog.length + ' 个种族或别名' });
            const list = el('div', 'y-options');
            function search() {
                const key = q.value.trim().toLowerCase();
                const found = data.catalog.filter(e => [e.name, ...(e.aliases || [])].some(t => t.toLowerCase().includes(key)));
                list.replaceChildren(...found.slice(0, 24).map(e => btn(e.name, () => {
                    const d = data.describe(e);
                    input.value = d.species;
                    apply(d); host.open = false;
                    info.textContent = [d.species, d.length ? '周期 ' + d.length + ' 天' : '沿用个人周期', d.due ? '孕期约 ' + d.due + ' 天' : '沿用个人孕期', d.traits].filter(Boolean).join(' · ');
                })));
                if (!found.length) list.append(txt('没有匹配项，可以直接手填种族。'));
            }
            q.oninput = search;
            results.replaceChildren(q, list);
            search();
        } catch (e) { results.replaceChildren(txt(e.message)); }
    };
    const info = txt('');
    return el('div', '', host, info);
}
function patchesPicker(root, selected) {
    const slots = el('div');
    const renderOptions = items => {
        slots.replaceChildren();
        for (const p of items) {
            const active = check(selected.has(p.id));
            active.onchange = () => {
                if (active.checked) {
                    if (p.id.startsWith('maternal_')) {
                        selected.delete('maternal_real'); selected.delete('maternal_anime');
                    }
                    selected.set(p.id, p);
                } else selected.delete(p.id);
                renderOptions(items);
            };
            slots.append(toggle(active, p.name), el('details', '', el('summary', '', '查看内容'), txt(p.text)));
        }
    };
    renderOptions([...selected.values()]);
    root.append(btn('读取本机 Bodycord 提示词', async () => {
        try {
            const { patches } = await localData(ctx().extensionSettings.bodycord);
            for (const p of patches) if (selected.has(p.id)) selected.set(p.id, p);
            renderOptions(patches);
        } catch (e) { tell(e.message, 'error'); }
    }), txt('按需勾选。经期和孕期提示词只在人设处于对应阶段时发送。'), slots);
}

function sexField(value, cycle) {
    const x = el('select');
    for (const [id, label] of [['', '未指定'], ['男', '男 / 雄性'], ['女', '女 / 雌性']]) x.add(new Option(label, id));
    x.value = value || '';
    x.onchange = () => {
        if (x.value) cycle.checked = x.value === '女';
        cycle.dispatchEvent(new Event('change'));
    };
    return x;
}
function bindPage(body) {
    const current = read().people[uid()];
    const track = check(current.cycle), sex = sexField(current.sex, track);
    let picked = basis();
    const x = input(species(), '默认人类', 24);
    body.append(form('绑定到这个人设', () => {
        if (!track.checked && current.pregnancy !== null && !confirm('关闭后会结束本聊天中这个人设的孕期，已出生的孩子保留。继续吗？')) return;
        if (sex.value || bodySetting() || track.checked !== current.cycle)
            (prefs().bodies ??= {})[uid()] = { sex: sex.value, cycle: track.checked };
        prefs().species[uid()] = x.value.trim() || '人类';
        const data = picked.species === species() ? picked : {};
        (prefs().profiles ??= {})[uid()] = data;
        const old = book();
        if (old && data.length && read(old).people[uid()].day <= data.length) {
            add([{type: 'profile', id: uid(), patch: {length:data.length, ovulation:data.ovulation, duration:data.duration, ...(data.due ? {due:data.due} : {})}}]);
        } else if (old && data.due) add([{type:'profile', id:uid(), patch:{ due:data.due }}]);
        else if (old) { ensureUser(old); persist(); }
        ctx().saveSettingsDebounced();
        revision++;
        inject(); mount(); sheet.close();
        tell((ctx().name1 || '当前人设') + ' 已绑定 · ' + species(), 'success');
    }, title(ctx().name1 || '当前人设'), field('选择或输入种族', races(x)),
    picker(x, v => { picked = v; }),
    field('生理性别', sex), toggle(track, '记录本人的月经和受孕'),
    txt('选男性默认关闭，可按设定另开。关闭后仍能记录敏感带，也能作为孩子的另一方。'),
    txt('种族和生理设定跟随人设，进度、孩子和 NPC 按聊天分开保存。')));
}
function home(body, s, b) {
    const list = targets(s);
    if (!list.some(([id]) => id === who)) who = uid();
    const p = s.people[who], first = who === uid();
    const tabs = el('div', 'y-scroll', ...list.map(([id, x]) => btn(x.name, () => go('home', id), id === who ? 'y-on' : '')));
    const hero = el('section', 'y-hero',
        line(el('span', '', [p.species, p.sex].filter(Boolean).join(' · ')), btn('调整档案', () => go('edit'))),
        el('h2', '', status(p)));
    if (p.pregnancy !== null || p.cycle) {
        const meter = el('progress');
        meter.max = p.pregnancy !== null ? p.due : p.length;
        meter.value = p.pregnancy ?? p.day;
        hero.append(meter);
    }
    if (p.pregnancy !== null) {
        hero.append(txt('另一方 · ' + (p.parent || '待确认')), p.candidates.length ? txt('本周期相关人物 · ' + p.candidates.join('、')) : '',
            line(btn('确认身世', () => go('edit')), btn('记录出生', () => go('birth'))));
    } else if (p.cycle) {
        hero.append(txt('距下次经期 ' + (p.length - p.day + 1) + ' 天 · 经期 ' + p.duration + ' 天'));
        if (phase(p) !== '黄体期') hero.append(line(title('累计 ' + p.risk + '%'), el('small', '', '本阶段每次 +' + rate(p) + '%')),
            txt('进入第 ' + (p.ovulation + 2) + ' 天时统一判定。'));
        else hero.append(txt('本周期判定已结束。'));
    }
    if (p.last) hero.append(txt(p.last));
    const clock = btn(s.date || '剧情第 ' + s.elapsed + ' 天', () => go('clock'));
    const action = btn(busy ? '推演中…' : '推演最新一楼', () => judge(ctx().chat.length - 1), 'y-main');
    action.disabled = busy;
    body.append(line(clock, btn('推进时间', () => go('clock'))), tabs, hero,
        line(action, btn('手动记录', () => go('manual'))),
        txt(notice || (b?.auto ? '自动推演已开 · 每次新回复后读取本轮剧情' : '手动推演 · 每次调用当前模型一次')),
        card(line(title('敏感带'), btn('＋ 记录', () => go('zone'))),
            ...p.zones.map(z => line(el('div', 'y-fill', title(z.area + ' · ' + z.level + '/5'), txt([z.note, z.when].filter(Boolean).join(' · '))),
                btn('编辑', () => zonePage(body, z)))),
            !p.zones.length ? txt('暂无记录。明确的触觉反应会在推演后记到这里。') : null),
        first ? btn('人设种族与性别 · ' + species(), () => go('bind')) : '');
}
function editor(body, s) {
    const fresh = who === 'new', id = fresh ? 'n:' + newId() : who;
    const p = fresh ? { ...defaults(), name: '', cycle: false } : s.people[id];
    const me = id === uid();
    const name = input(p.name, '输入 NPC 名字');
    const race = input(p.species, '人类', 24);
    let traits = { species: p.species, traits: p.traits };
    const ovu = num(p.ovulation, 3, 728);
    const on = check(p.cycle), len = num(p.length, 7, 730), dur = num(p.duration, 1, 14);
    const sex = sexField(p.sex, on);
    const day = num(p.day, 1, 730), due = num(p.due, 1, 2000);
    const preg = num(p.pregnancy || 0, 0, 9999), parent = input(p.parent, '留空即待确认');
    const rates = p.rates.slice(0, 3).map(v => num(v, 0, 100));
    const advanced = el('details', '', el('summary', '', '调整周期与概率'),
        line(field('周期天数', len), field('经期天数', dur)), line(field('排卵日', ovu), field('孕期天数', due)),
        txt('每次增加多少个百分点？以下是剧情游戏数值。'),
        line(...rates.map((x, i) => field(['经期', '卵泡期', '排卵窗口'][i], x))),
        txt('排卵窗口包括排卵日及其前后各一天，结束后掷一次 1–100。点数不超过累计值即受孕。'));
    advanced.open = fresh;
    const fields = el('div', 'y-cycle-fields',
        line(field('当前周期第几天', day), field('孕期第几天 · 未孕填 0', preg)),
        field('这一胎的另一方', choices(parent, [...p.candidates, ...targets(s).map(([, q]) => q.name).filter(n => n !== p.name)])),
        txt('这里用于校准。时间流逝请用「推进时间」。'), advanced);
    on.onchange = () => { fields.hidden = !on.checked; };
    on.onchange();
    body.append(form('保存档案', () => {
        if (!me && (!name.value.trim() || targets(s).some(([k, q]) => k !== id && q.name === name.value.trim()))) return tell('请填一个不重复的名字。');
        const length = +len.value, duration = +dur.value;
        if (on.checked && (duration >= +ovu.value - 1 || +ovu.value > length - 2 || +day.value > length)) return tell('经期要在排卵窗口之前结束，排卵日后至少留两天，当前天数不能超过周期。');
        const patch = { name: me ? p.name : name.value.trim() };
        if (!on.checked && p.pregnancy !== null && !confirm('关闭后会结束当前孕期，已出生的孩子保留。继续吗？')) return;
        if (!me) patch.sex = sex.value;
        if (me && on.checked !== p.cycle) {
            (prefs().bodies ??= {})[uid()] = { sex: p.sex, cycle: on.checked };
            ctx().saveSettingsDebounced();
        }
        if (!me) patch.species = race.value.trim() || '人类';
        if (!me) patch.traits = patch.species === traits.species ? traits.traits || '' : '';
        const changes = { ovulation:+ovu.value, cycle: on.checked, length, duration, day: +day.value, due: +due.value,
            pregnancy: on.checked && +preg.value || null, parent: on.checked && +preg.value ? parent.value.trim() : '', rates: [...rates.map(x => +x.value), 0] };
        for (const [k, v] of Object.entries(changes)) if (fresh || JSON.stringify(v) !== JSON.stringify(p[k])) patch[k] = v;
        if (changes.pregnancy !== p.pregnancy || !changes.cycle || (changes.day > changes.ovulation + 1 && p.risk))
            Object.assign(patch, { risk: 0, last: '', candidates: changes.pregnancy ? p.candidates : [] });
        who = id;
        saveAndGo([{ type: 'profile', id, patch }], me ? 'home' : 'npc');
    }, me ? title(p.name + ' · ' + p.species) : field('名字', name),
        !me ? field('种族 · 可直接输入', races(race)) : btn('人设种族与性别', () => go('bind')),
        !me ? picker(race, v => {
            traits = v;
            if (v.due) due.value = v.due;
            if (v.length) { len.value = v.length; ovu.value = v.ovulation; dur.value = v.duration; }
        }) : null,
        me ? txt('周期开关跟随这个人设。') : field('生理性别', sex),
        toggle(on, '记录月经和受孕'), fields));
}
function zonePage(body, z = {}) {
    tab = 'zone';
    const area = input(z.area, '例如耳后', 16), level = num(z.level || 1, 1, 5), note = input(z.note, '记录反应', 80);
    if (z.area) area.readOnly = true;
    body.replaceChildren(form('保存记录', () => {
        if (!area.value.trim()) return tell('请输入部位。');
        saveAndGo([{ type: 'zone', id: who, area: area.value.trim(), level: +level.value, note: note.value.trim() }]);
    }, title(read().people[who].name), field('部位', area), field('敏感度 · 1 到 5', level), field('备注', note),
    z.area ? btn('移除这条', () => saveAndGo([{ type: 'zone', id: who, area: z.area, level: 0 }])) : null));
}
function clockPage(body, s) {
    const date = Object.assign(el('input'), { type: 'date', value: s.date, required: true, max: '9999-12-31' });
    const days = num(1, 1, 3650);
    body.append(form('推进', () => saveAndGo([{ type: 'pass', days: +days.value }]),
        title(s.date || '剧情第 ' + s.elapsed + ' 天'), field('剧情过去几天', days),
        txt('所有已建档的人物一起推进，跨过判定日会自动结算。')),
        form('校准日期', () => saveAndGo([{ type: 'date', date: date.value, correct: true }]),
            field('剧情日历', date), txt('只改日期标签，不推进周期。第一次明确日期时也会自动对齐。')));
}
function manual(body, s) {
    const p = s.people[who], count = num(1, 1, 30), by = input('', '可留空，记为未注明', 24);
    if (p.cycle && p.pregnancy === null) {
        if (phase(p) !== '黄体期') body.append(form('记入累计值', () => saveAndGo([
            { type: 'risk', id: who, by: by.value.trim(), count: +count.value }
        ]), title(p.name + ' · 本次 +' + rate(p) + '% / 次'), field('相关人物', choices(by, targets(s).filter(([k]) => k !== who).map(([, q]) => q.name))),
        field('有受孕可能的次数', count), txt('手动补漏。已推演入账的事件无需再填。')));
        body.append(btn('月经今天开始', () => saveAndGo([{ type: 'period', id: who }])));
    }
    body.append(btn('记录敏感带', () => go('zone')), btn(p.cycle ? '调整孕期或周期' : '调整档案', () => go('edit')));
}
function npcPage(body, s) {
    body.append(btn('＋ 新增 NPC', () => go('edit', 'new'), 'y-main'),
        txt(book()?.discover === false ? '本聊天只手动建档。' : '推演时自动记录新出场的具名女性和明确可孕的角色。男性默认跳过。'));
    for (const [id, p] of targets(s).slice(1)) body.append(card(
        line(title(p.name), btn(p.species + ' · 编辑', () => go('edit', id))),
        txt(status(p)), line(btn('查看记录', () => go('home', id)), btn('删除档案', () => {
            if (!confirm('删除当前聊天里这个 NPC 的档案和个人记录？孩子档案会保留。')) return;
            const b = book();
            if (!(b.ignored ??= []).includes(p.name)) b.ignored.push(p.name);
            const births = b.rows.flatMap(r => r.events).filter(e => e.id === id && e.type === 'birth' && s.children[e.key]);
            for (const r of b.rows) r.events = r.events.filter(e => e.id !== id);
            for (const e of births) b.rows.push(rowFor(s, [{ type: 'child', key: e.key, child: s.children[e.key] }]));
            who = uid(); notice = ''; persist(); go('npc');
        }))));
}
function kids(body, s) {
    body.append(btn('＋ 补录孩子', () => go('child', 'new'), 'y-main'), txt('真实身世只记在本聊天。填了对外身份，正文才会收到公开的亲缘关系。'));
    for (const [id, p] of targets(s)) if (p.pregnancy !== null) body.append(card(title('孕期 · ' + p.name),
        txt('另一方 · ' + (p.parent || '待确认')), line(btn('确认身世', () => go('edit', id)), btn('记录出生', () => go('birth', id)))));
    for (const [id, child] of Object.entries(s.children)) body.append(card(
        line(title(child.name), btn('编辑', () => go('child', id))),
        txt('生育方 · ' + child.mother + '　另一方 · ' + (child.parent || '待确认')),
        !child.parent && child.candidates?.length ? txt('候选 · ' + child.candidates.join('、')) : null,
        child.publicParent ? txt('对外身份 · ' + child.publicParent + ' 的孩子') : null,
        txt('出生 · ' + (child.born || '未填写'))));
}
function childPage(body, s) {
    const birth = tab === 'birth', fresh = who === 'new', p = s.people[who];
    const child = birth ? { mother: p.name, parent: p.parent, candidates: p.candidates, born: s.date || '剧情第 ' + s.elapsed + ' 天' } : s.children[who] || {};
    const names = targets(s).map(([, q]) => q.name);
    const name = input(child.name, '名字或小名'), mother = input(child.mother, '生育方'), parent = input(child.parent, '待确认'), born = input(child.born, '剧情日期或时间');
    const publicParent = input(child.publicParent, '留空不告诉正文');
    if (birth) { mother.readOnly = true; born.readOnly = true; }
    body.append(form(birth ? '确认出生并结束孕期' : '保存孩子', () => {
        if (!mother.value.trim() || !name.value.trim()) return tell('请填写孩子名字和生育方。');
        const data = { name: name.value.trim(), mother: mother.value.trim(), parent: parent.value.trim(), publicParent: publicParent.value.trim(), born: born.value.trim(), candidates: child.candidates || [] };
        saveAndGo(birth ? [
            { type: 'profile', id: who, patch: { parent: data.parent } },
            { type: 'birth', id: who, name: data.name, publicParent: data.publicParent }
        ] : [{ type: 'child', key: fresh ? newId() : who, child: data }], 'kids');
    }, field('孩子名字', name), field('生育方', choices(mother, names)), field('另一方', choices(parent, [...(child.candidates || []), ...names])),
    child.candidates?.length ? txt('本周期相关人物 · ' + child.candidates.join('、')) : null,
    field('对外身份 · 名义上的另一方', choices(publicParent, names)),
    txt('填了这格，写正文的模型会收到孩子名字、生育方和名义上的另一方。真实的另一方和候选名单只留在这里。'),
    field('出生时间', born),
    !birth && !fresh ? btn('删除孩子档案', () => {
        if (confirm('移除这个孩子的档案？')) saveAndGo([{ type: 'removeChild', key: who }], 'kids');
    }) : null));
}
function logs(body, s) {
    const rows = s.log.slice().reverse();
    if (!rows.length) body.append(txt('记录还空着。推演和手动操作都会显示在这里。'));
    for (const { row, notes, when } of rows.slice(0, 80)) {
        const item = card(line(title(row.source ? '推演 · #' + row.source.at : '手记'), el('small', '', when)),
            ...notes.map(txt));
        if (!notes.length) item.append(txt('没有变化'));
        if (row === rows[0].row) item.append(btn('撤回这条', () => {
            const b = book();
            if (b?.rows.at(-1) !== row) return;
            b.rows.pop(); notice = '已撤回。'; persist(); go('log');
        }));
        body.append(item);
    }
}
function settingsPage(body, b) {
    const selected = new Map((b?.patches || []).map(m => [m.id,m]));
    const patches = el('div');
    patchesPicker(patches, selected);
    const discover = check(b?.discover !== false);
    const auto = check(!!b?.auto), feedback = check(b?.inject ?? true);
    body.append(form('保存本聊天设置', () => {
        const x = book(true);
        x.patches = [...selected.values()];
        x.auto = auto.checked;
        x.discover = discover.checked;
        if (!x.auto) { pending.clear(); clearTimeout(timer); }
        x.inject = feedback.checked;
        ensureUser(x);
        persist(); notice = ''; go('home', uid());
    }, toggle(auto, '每次角色回复后自动推演'),
    txt('每轮额外调用一次酒馆当前模型。只读本轮对话和跟踪名单，不用另填密钥。关闭后仍能手动推演。'),
    toggle(discover, '推演时自动新增 NPC'),
    txt('只为有名字、明确出场的女性或明确可孕者建档。没说周期日时，随机从第 6 至 28 天起算，可手动校准。删除后不会自动加回。'),
    toggle(feedback, '让正文跟随身体状态'),
    txt('从建档起，把种族、阶段和敏感部位发给写正文的模型。只发送手动公开的亲缘，不发概率或私人备注。'), patches),
    txt('种族默认人类，支持自定义。不同种族的周期参数可在个人档案里单独调整。'));
}
const navigation = { home: '当前', npc: 'NPC', kids: '孩子', log: '记录', settings: '设置' };
function render() {
    const b = book(), s = read();
    const head = line(el('div', 'y-brand', el('i', 'fa-solid fa-moon'), ' 月笺'), btn('关闭', () => sheet.close()));
    const body = el('div', 'y-body');
    const bar = tab in navigation ? el('nav', '', ...Object.entries(navigation).map(([k, v]) =>
        btn(v, () => go(k, k === 'home' ? uid() : null), tab === k ? 'y-on' : '')))
        : btn('‹ 返回', () => owner() ? go(['child', 'birth'].includes(tab) ? 'kids' : 'home') : sheet.close(), 'y-back');
    sheet.replaceChildren(head, bar, body);
    if (tab === 'bind') return bindPage(body);
    if (!owner() || !user_avatar) return body.append(txt('请先选择人设，打开一段聊天。'));
    switch (tab) {
        case 'home': home(body, s, b); break;
        case 'npc': npcPage(body, s); break;
        case 'kids': kids(body, s); break;
        case 'birth': case 'child': childPage(body, s); break;
        case 'log': logs(body, s); break;
        case 'settings': settingsPage(body, b); break;
        case 'edit': editor(body, s); break;
        case 'manual': manual(body, s); break;
        case 'clock': clockPage(body, s); break;
        case 'zone': zonePage(body); break;
    }
}
function mount() {
    const sel = document.querySelector('#persona-management-dropdown');
    if (sel) {
        let opt = sel.querySelector('#yue-bind');
        if (!opt) {
            opt = new Option('', KEY);
            opt.id = 'yue-bind';
            sel.append(opt);
            sel.addEventListener('change', () => {
                if (sel.value !== KEY) return;
                sel.selectedIndex = 0;
                if (!user_avatar) return tell('先选择一个人设。');
                go('bind', uid());
            }, true);
        }
        opt.textContent = '月笺 · 种族与性别（' + species() + '）';
    }
    for (const [selector, id] of [['#extensionsMenu', 'yue-wand'], ['#extensions_settings2', 'yue-settings']]) {
        const box = document.querySelector(selector);
        if (!box || box.querySelector('#' + id)) continue;
        const button = btn(' 月笺 · 剧情记录', () => go('home', uid()), id === 'yue-wand' ? 'list-group-item flex-container flexGap5' : 'menu_button menu_button_icon');
        button.id = id;
        button.prepend(el('i', 'fa-solid fa-moon'));
        box.append(button);
    }
}
const on = (key, fn) => {
    const event = ctx().eventTypes[key];
    if (event) ctx().eventSource.on(event, fn);
};
on('APP_READY', reset);
on('PERSONA_CHANGED', reset);
on('PERSONA_RENAMED', reset);
on('PERSONA_DELETED', ({ avatarId }) => { delete prefs().species['u:' + avatarId]; delete prefs().profiles?.['u:' + avatarId]; delete prefs().bodies?.['u:' + avatarId]; ctx().saveSettingsDebounced(); mount(); });
on('CHAT_CHANGED', reset);
on('CHAT_RENAMED', ({oldFileName, newFileName}) => {
    const b = ctx().chatMetadata[KEY];
    if (!b || !owner()) return;
    const [a, file] = JSON.parse(owner());
    if (file + '.jsonl' === newFileName && b.owner === JSON.stringify([a, oldFileName.replace(/\.jsonl$/, '')])) {
        b.owner = owner(); persist(); reset();
    }
});
for (const ev of ['MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPE_DELETED', 'MESSAGE_UPDATED']) on(ev, () => {
    reconcile(); redraw();
});
for (const ev of ['MESSAGE_RECEIVED', 'MESSAGE_SWIPED']) on(ev, (i, type) => {
    if (type === 'first_message' || !book()) return;
    reconcile(); redraw();
    if (book()?.auto) queue(Number(i));
});
mount();
inject();
