// The current SillyTavern connection is intentionally never consulted.
function normalizeEndpoint({ url = '', key = '' } = {}) {
    if (!url.trim() || !key.trim()) throw Error('请先填写接口地址和密钥。');
    let u;
    try { u = new URL(url.trim()); } catch { throw Error('请填完整的接口地址。'); }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
        throw Error('请使用 HTTPS，或本机的 HTTP 接口。');
    if (u.username || u.password || u.search || u.hash) throw Error('接口地址不能含密钥、参数或锚点。');
    if (/[\r\n]/.test(key)) throw Error('模型或密钥中有多余换行。');
    const base = u.origin + (u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '') || '/v1');
    return { url: base, key: key.trim() };
}
export function normalizeConfig(input = {}) {
    const endpoint = normalizeEndpoint(input);
    const model = input.model || '';
    if (!model.trim() || /[\r\n]/.test(model)) throw Error('请选择或填写模型名。');
    return { ...endpoint, model:model.trim() };
}
export const JUDGE_SYSTEM = '你是剧情事件提取器，只返回合法 JSON。';
export async function requestJudge(config, prompt, headers, signal, system = JUDGE_SYSTEM) {
    const {url, model, key} = normalizeConfig(config);
    const payload = {
        chat_completion_source: 'custom', custom_url: url, model, stream: false,
        // Explicit non-default secret reference. Authorization comes from the separate key.
        secret_id: 'tao-yue-independent',
        custom_include_headers: JSON.stringify({Authorization: 'Bearer ' + key}),
        messages: [
            {role:'system', content:system},
            {role:'user', content:prompt},
        ],
    };
    let response;
    try {
        response = await fetch('/api/backends/chat-completions/generate', {
            method:'POST', headers, body:JSON.stringify(payload), signal, redirect:'error',
        });
    } catch {
        throw Error(signal?.aborted ? '请求已取消或超时。' : '无法连接推演接口，请检查酒馆和网络。');
    }
    if (!response.ok) throw Error('独立接口返回 HTTP ' + response.status + '，未重试。');
    const json = await response.json().catch(() => null);
    const answer = json?.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || !answer.trim()) throw Error('接口没有返回正文，请检查地址、模型、额度及密钥。');
    return answer.replaceAll(key, '[已隐藏]');
}

// Keep this connection under YueJian's own extension_settings entry. Never
// reuse the main connection or save credentials into per-chat metadata.
export function readConnection(settings) {
    const api = settings.api;
    if (!api) return null;
    try {
        return normalizeConfig({ url:api.baseUrl, model:api.model, key:api.apiKey });
    } catch { return null; }
}
export function saveConnection(settings, config, persist) {
    const old = settings.api;
    if (config === null) delete settings.api;
    else {
        const { url, model, key } = normalizeConfig(config);
        settings.api = { baseUrl:url, model, apiKey:key };
    }
    try { persist(); }
    catch {
        if (old) settings.api = old;
        else delete settings.api;
        throw Error('酒馆设置暂时无法保存，原配置已保留。');
    }
}

// Bodycord 2.8 accepts the unsaved channel draft in listModels(). Never call
// it without a draft, which would select its active channel instead.
export async function listModels(input, headers, provider = null) {
    const { url, key } = normalizeEndpoint(input);
    if (provider?.listModels) {
        const r = await provider.listModels({baseUrl:url, apiKey:key, apiMode:'auto', timeoutSec:30});
        if (!r?.ok) throw Error('没有拉到模型，请检查地址和密钥，也可以手填模型名。');
        return modelNames(r.models);
    }
    // Standalone path for users who have uninstalled Bodycord.
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 30000);
    try {
        let response;
        try {
            response = await fetch(url + '/models', {
                headers:{ Authorization:'Bearer ' + key }, credentials:'omit',
                referrerPolicy:'no-referrer', redirect:'error', signal:ctrl.signal,
            });
        } catch (e) {
            if (ctrl.signal.aborted || !(e instanceof TypeError)) throw e;
            response = await fetch('/api/backends/chat-completions/status', {
                method:'POST', headers, signal:ctrl.signal, redirect:'error',
                body:JSON.stringify({chat_completion_source:'openai', reverse_proxy:url, proxy_password:key}),
            });
        }
        if (!response.ok) throw Error('拉取失败（HTTP ' + response.status + '），请检查地址和密钥，或手填模型名。');
        return modelNames(await response.json().catch(() => null));
    } catch (e) {
        if (ctrl.signal.aborted) throw Error('拉取模型超时，可稍后重试或手填。');
        if (e instanceof TypeError) throw Error('无法连接模型列表接口，仍可手填模型名。');
        throw e;
    } finally { clearTimeout(timeout); }
}

function modelNames(data) {
    const items = Array.isArray(data) ? data : data?.data ?? data?.models;
    const unique = new Set();
    for (const row of Array.isArray(items) ? items : []) {
        const id = typeof row === 'string' ? row : row?.id || row?.name || row?.model;
        if (typeof id === 'string' && id.trim() && !/[\r\n]/.test(id)) unique.add(id.trim());
    }
    if (!unique.size) throw Error('接口未返回模型列表，可以直接手填模型名。');
    return [...unique].sort((a,b)=>a.localeCompare(b));
}
