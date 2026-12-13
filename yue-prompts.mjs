import { defaultRules, promptFor, storyPrompt, STORY_RULES } from './yue-engine.mjs';
import { JUDGE_SYSTEM } from './yue-api.mjs';
import { extraParts } from './yue-bridge.mjs';

export const PROMPT_DEFAULTS = {
    depth: 1, sceneOnly: true, traits: true, zones: true, family: true,
    judgeBudget: 8192, storyBudget: 4096, system: '', rules: '', story: '',
};

// Extract closed, top-level narrative sections before any filtering or trimming.
// Never send an untagged message as a fallback, including manual requests.
export function contentOf(message) {
    if (!message || message.is_user || message.is_system || typeof message.mes !== 'string') return '';
    const text = message.mes.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
        .replace(/<(think|thinking|reasoning|analysis|status|title|puppy_summary|script|style|details)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
    let start = -1;
    const sections = [];
    for (const m of text.matchAll(/<(\/?)content\s*>/gi)) {
        if (!m[1]) {
            if (start !== -1) return '';
            start = m.index + m[0].length;
        } else if (start !== -1) {
            const section = text.slice(start,m.index).trim();
            if (section) sections.push(section);
            start = -1;
        }
    }
    return start === -1 ? sections.join('\n\n') : '';
}
function narrative(chat, end, depth) {
    const rows = [];
    for (let i=end; i>=0 && rows.length<depth; i--) {
        const m = chat[i];
        if (!m || m.is_system || m.is_user) continue;
        // A missing tag still consumes a floor. Don't silently reach further back.
        rows.unshift(contentOf(m));
    }
    return rows.filter(Boolean);
}
// Local estimate only. No tokenizer endpoint or API request.
export function estimate(text) {
    const ascii = text.match(/[\x00-\x7f]/g)?.length || 0;
    return Math.ceil(text.length - ascii + ascii / 3);
}
function selectPeople(people, scene, cfg) {
    return people.filter(([,p],i)=>i === 0 || !cfg.sceneOnly || (p.name && scene.includes(p.name)));
}
export function judgePlan(chat, at, state, all, settings, discover, manualDate = '') {
    const cfg = {...PROMPT_DEFAULTS, ...settings};
    const current = contentOf(chat[at]);
    if (!current) return {error:'这楼没有完整的 <content> 正文，已跳过，没有发送请求。'};
    const messages = [{text:current}];
    const history = narrative(chat,at-1,Math.max(0,Math.min(19,cfg.depth-1)));
    const system = [cfg.system.trim(), JUDGE_SYSTEM,
        manualDate && '本楼日期已手填，时间由月笺处理。不要返回 date 或 pass 事件。'
    ].filter(Boolean).join('\n');
    const rules = cfg.rules.trim() || defaultRules(discover);
    let removed = 0;
    for (;;) {
        const people = selectPeople(all, [...history,current].join('\n'),cfg);
        const prompt = promptFor(manualDate ? {date:manualDate} : state,people,messages,discover,rules,history);
        const cost = estimate(system)+estimate(prompt);
        const result = {system,prompt,people,messages,cost,removed,depth:history.length+1};
        if (cost <= cfg.judgeBudget) return result;
        if (!history.length) return {...result,error:'预计 ' + cost + ' Token，超出推演上限。已跳过，未截断本楼或发送请求。'};
        history.shift();
        removed++;
    }
}
export function storyPlan(chat, state, all, book, settings) {
    if (!book?.inject) return {text:'',cost:0,removed:0};
    const cfg = {...PROMPT_DEFAULTS, ...settings};
    const scene = narrative(chat,chat.length-1,2).join('\n');
    const people = selectPeople(all,scene,cfg).map(([id,p])=>[id,{
        ...p,zones:cfg.zones ? p.zones : [],traits:cfg.traits ? p.traits : '',
    }]);
    const children = cfg.family ? Object.values(state.children).filter(x =>
        x.publicParent && (!cfg.sceneOnly || (x.name && scene.includes(x.name)))) : [];
    const view = {date:state.date,children};
    const rules = cfg.story.trim() || STORY_RULES;
    let text = storyPrompt(view,people,rules), removed = 0;
    // Drop complete optional units first. Don't break a prompt or a character record.
    while (children.length && estimate(text)>cfg.storyBudget) {
        children.pop(); removed++;
        text = storyPrompt(view,people,rules);
    }
    while (people.length>1 && estimate(text)>cfg.storyBudget) {
        people.pop(); removed++;
        text = storyPrompt(view,people,rules);
    }
    if (estimate(text)>cfg.storyBudget) return {text:'',cost:0,removed:removed+1};
    for (const part of extraParts(view,people,book.patches)) {
        if (estimate(text + '\n' + part) <= cfg.storyBudget) text += '\n' + part;
        else removed++;
    }
    return {text,cost:estimate(text),removed};
}
