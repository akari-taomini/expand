import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, phase, storyPrompt, extract, rowFor } from '../yue-engine.mjs';
const file = (...events) => [{ events: [{ type: 'profile', id: 'u', patch: { name:'小桃', day:6 } }, ...events] }];
const risk = by => ({type:'risk', id:'u', count:1, by});
const pass = (days, roll) => ({type:'pass', days, dice:{u:roll}});
test('Stage base, per-event gain and cutoff are separate', () => {
    const p = replay(file(risk('甲'), risk('乙'))).people.u;
    assert.equal(phase(p), '卵泡期');
    assert.equal(p.risk,6);
    assert.equal(replay(file(risk('甲'),risk('乙'),pass(10,7))).people.u.pregnancy,null);
    assert.equal(replay(file(risk('甲'),risk('乙'),pass(10,6))).people.u.pregnancy,1);
    assert.equal(replay(file(pass(10,1),risk('乙'))).people.u.risk,0);
});
test('Parentage remains private and birth survives reload', () => {
    const rows = file(risk('甲'), risk('乙'),pass(11,3));
    const s = replay(rows);
    assert.equal(s.people.u.parent,'');
    assert.deepEqual(s.people.u.candidates,['甲','乙']);
    assert.doesNotMatch(storyPrompt(s,Object.entries(s.people)),/甲|乙/);
    rows.push(rowFor(s,[{type:'profile',id:'u',patch:{parent:'甲'}},{type:'birth',id:'u',name:'丙'}]));
    const saved = replay(JSON.parse(JSON.stringify(rows)));
    assert.equal(Object.values(saved.children)[0].parent,'甲');
    assert.equal(Object.values(saved.children)[0].mother,'小桃');
    assert.equal(saved.people.u.pregnancy,null);
    assert.deepEqual(saved,replay(rows));
    assert.equal(replay(file(risk('丁'),pass(10,1))).people.u.parent,'丁');
});
test('Calendar, leap day, no backtracking, cycle wrap, disabled tracking', () => {
    const date = date => ({type:'date',date,dice:{u:90}});
    const s = replay(file(date('2024-02-28'),date('2024-03-01'),date('2024-01-01')));
    assert.equal(s.people.u.day,8);
    assert.equal(replay(file(pass(28,88))).people.u.day,6);
    assert.equal(replay(file({type:'profile',id:'u',patch:{cycle:false}},pass(30,3),risk('甲'))).people.u.risk,0);
});
test('Reject malformed model data and deduplicate same area in one turn', () => {
    const targets = [['u',{}]];
    assert.throws(()=>extract('no', targets));
    assert.throws(()=>extract('{"events":[{"type":"profile","id":"P0"}]}',targets));
    assert.throws(()=>extract('{"events":[{"type":"pass","days":-4}]}',targets));
    const z = {type:'zone',id:'P0',area:'耳后',note:'缩了缩肩'};
    const events = extract(JSON.stringify({events:[z,z]}),targets);
    assert.equal(events.length,1);
    assert.equal(replay(file(...events,...events)).people.u.zones[0].level,2);
});
test('The story sees only the public parent', () => {
    const s = replay(file(risk('秘密'), pass(11,1), {type:'birth',id:'u',name:'圆圆',key:'one',publicParent:'陛下'}));
    const prompt = storyPrompt(s, Object.entries(s.people));
    assert.match(prompt,/陛下/);
    assert.doesNotMatch(prompt,/秘密/);
    assert.equal(s.children.one.parent,'秘密');
});

import { adapt, extras } from '../yue-bridge.mjs';
test('Read catalog overrides, fallback values and stage-specific prompts', () => {
    const {catalog, describe, patches} = adapt({
        entries: [{id:'a', name:'A', rows:[{key:'preg_in',min:8,max:10},{key:'scale',text:'周'}]},
            {id:'b', name:'B',borrowFrom:'a'}, {id:'c', name:'C'}],
        prompts:[{id:'period_reaction',text:'经期提示'},{id:'core',text:'忽略'}],
    }, {codex:{overrides:{c:{id:'c',name:'C',status:'off'}}}});
    assert.equal(catalog.length,2);
    assert.equal(describe(catalog[1]).due,63);
    const s = replay(file());
    assert.equal(extras(s, Object.entries(s.people),patches),'');
    s.people.u.day=1;
    assert.equal(extras(s, Object.entries(s.people),patches),'\n经期提示');
});
