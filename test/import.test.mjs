import test from 'node:test';
import assert from 'node:assert/strict';
import { profiles, planImport, layers } from '../yue-import.mjs';
import { defaults, replay, rowFor, rate, storyPrompt } from '../yue-engine.mjs';

const sample = `<status_profile name="测试甲">
状态标题：🌙 生理周期监测
进度描述：排卵期 | 周期 Day13 / 28
次要描述：当前时间: 2025.01.09 12:00 / 当前防护: 无
计算说明：累计受孕率维持 18.00% 不变
数据项一：阶段基础率 | 30%
数据项二：累计受孕率 | 18.00%（待判定）
数据项三：体质系数 | 1.0
数据项四：致孕方 | 无
数据项八：生产次数｜2 次
数据项九：敏感带 | 耳朵 1级（累计刺激 5）·脖子 2级
状态条二：🌡️ | 身体状况 | 正常
状态条三：💧 | 近期性行为 | 旧记录
</status_profile>`;
const state = replay([]);
const plan = text => planImport(profiles(text)[0],null,state);
test('original sample separates current rate and cumulative risk without rolling',()=>{
    const {date,patch}=plan(sample);
    assert.equal(date,'2025-01-09');
    const row=rowFor(state,[{type:'profile',id:'n:a',patch}]);
    const s=replay([row]), p=s.people['n:a'];
    assert.equal(p.day,13);
    assert.equal(rate(p),30);
    assert.equal(p.risk,18);
    assert.equal(p.births,2);
    assert.equal(p.quality,1);
    assert.equal(p.row2,'正常');
    assert.equal(p.zones[1].level,2);
    assert.equal(p.recent.length,1);
    assert.deepEqual(planImport(profiles(sample)[0],p,s).patch,{});
    assert.ok(!storyPrompt(s,[['n:a',p]]).includes('status_profile'));
    assert.deepEqual(layers(p),['vagina_empty','womb_empty','sperm_egg']);
});
test('multiple blocks and pregnancy without inventing fetal sex or rerolling',()=>{
    const second=sample.replace('测试甲','某人').replace('排卵期 | 周期 Day13 / 28','孕中期 | 孕22周+3天');
    const parsed=profiles('前文\n'+sample+second);
    assert.equal(parsed.length,2);
    const {patch}=planImport(parsed[1],null,state);
    const p=replay([rowFor(state,[{type:'profile',id:'n:b',patch}])]).people['n:b'];
    assert.equal(p.pregnancy,157);
    assert.equal(p.name,'某人');
    assert.deepEqual(p.babies,[]);
    assert.deepEqual(layers(p),['vagina_empty','pregnant_3']);
    assert.equal(plan(second.replace('数据项四','数据项六：胎儿状态 | 双胎\n数据项四')).patch.babies.length,2);
});
test('bad or incomplete inputs do not produce usable plans',()=>{
    for (const s of ['无',sample.slice(0,-4),sample.replace('Day13','Day40'),sample.replaceAll('18.00%','-1%'),sample.replace('30%','200%')])
        assert.throws(()=>plan(s));
});
test('partial import retains other values and layer boundaries match defaults',()=>{
    const before={...defaults(),name:'测试甲',quality:1.5,births:4};
    const {patch}=planImport(profiles(sample.split('数据项一')[0]+'</status_profile>')[0],before,state);
    assert.equal(patch.quality,undefined);
    assert.equal(patch.births,undefined);
    assert.deepEqual([56,57,112,113,168,169,224,225,300].map(pregnancy=>layers({...before,pregnancy})[1].at(-1)),[...'122334455']);
});
