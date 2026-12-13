// The current SillyTavern connection is intentionally never consulted.
export function normalizeConfig({ url = '', key = '', model = '' } = {}) {
    if (!url.trim() || !model.trim() || !key.trim()) throw Error('请先单独填写推演地址、模型和密钥。');
    let u;
    try { u = new URL(url.trim()); } catch { throw Error('请填完整的接口地址。'); }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
        throw Error('请使用 HTTPS，或本机的 HTTP 接口。');
    if (u.username || u.password || u.search || u.hash) throw Error('接口地址不能含密钥、参数或锚点。');
    if (/[\r\n]/.test(key + model)) throw Error('模型或密钥中有多余换行。');
    const base = u.origin + (u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '') || '/v1');
    return { url: base, model: model.trim(), key: key.trim() };
}
export async function requestJudge(config, prompt, headers, signal) {
    const {url, model, key} = normalizeConfig(config);
    const payload = {
        chat_completion_source: 'custom', custom_url: url, model, stream: false,
        // Explicit non-default secret reference. Authorization comes from the separate key.
        secret_id: 'tao-yue-independent',
        custom_include_headers: JSON.stringify({Authorization: 'Bearer ' + key}),
        messages: [
            {role:'system', content:'你是剧情事件提取器，只返回合法 JSON。'},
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
