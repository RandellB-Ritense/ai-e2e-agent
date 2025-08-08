export type AskOptions = {
    prompt: string;
    system?: string;
    stream?: boolean;
    onToken?: (t: string) => void;
};

const PROVIDER = (process.env.LLM_PROVIDER || 'mistral').toLowerCase();

const MISTRAL_API_KEY = process.env.MISTRAL_API_KEY || '';
const MISTRAL_MODEL = process.env.MISTRAL_MODEL || 'mistral-small';
const MISTRAL_URL = 'https://api.mistral.ai/v1/chat/completions';

const OLLAMA_HOST = process.env.OLLAMA_HOST || 'http://localhost:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'mistral';

export async function askLLM(opts: AskOptions): Promise<string> {
    return PROVIDER === 'ollama' ? askOllama(opts) : askMistral(opts);
}

async function askMistral({prompt, system, stream, onToken}: AskOptions): Promise<string> {
    if (!MISTRAL_API_KEY) throw new Error('Missing MISTRAL_API_KEY');

    const body = {
        model: MISTRAL_MODEL,
        messages: [
            ...(system ? [{role: 'system', content: system}] : []),
            {role: 'user', content: prompt},
        ],
        temperature: 0.2,
        stream: !!stream,
    };

    const res = await fetch(MISTRAL_URL, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${MISTRAL_API_KEY}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });

    if (!res.ok) throw new Error(`Mistral API error: ${res.status} ${res.statusText}`);

    if (!stream) {
        const json = (await res.json()) as any;
        return json.choices?.[0]?.message?.content ?? '';
    }

    if (!res.body) return '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = '';

    while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value);
        for (const line of chunk.split('\n')) {
            const l = line.trim();
            if (!l.startsWith('data:')) continue;
            const payload = l.slice(5).trim();
            if (payload === '[DONE]') break;
            try {
                const obj = JSON.parse(payload);
                const token: string | undefined = obj?.choices?.[0]?.delta?.content;
                if (token) {
                    full += token;
                    onToken?.(token);
                }
            } catch {
            }
        }
    }
    return full;
}

async function askOllama({prompt, system, stream, onToken}: AskOptions): Promise<string> {
    const url = `${OLLAMA_HOST.replace(/\/+$/, '')}/api/chat`;
    const body = {
        model: OLLAMA_MODEL,
        messages: [
            ...(system ? [{role: 'system', content: system}] : []),
            {role: 'user', content: prompt},
        ],
        stream: !!stream,
        options: {temperature: 0.2},
    };

    const res = await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
    });

    if (!res.ok) throw new Error(`Ollama error: ${res.status} ${res.statusText}`);

    if (!stream) {
        const json = (await res.json()) as any;
        return json?.message?.content ?? json?.messages?.at(-1)?.content ?? '';
    }

    if (!res.body) return '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = '';

    while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value);
        for (const line of chunk.split('\n')) {
            if (!line.trim()) continue;
            try {
                const obj = JSON.parse(line);
                const token: string | undefined = obj?.message?.content;
                if (token) {
                    full += token;
                    onToken?.(token);
                }
            } catch {
            }
        }
    }
    return full;
}

// Optional helper for loading system prompts from files.
import fs from 'node:fs';
import path from 'node:path';

export function loadFileAsSystemPrompt(relativePath: string): string {
    const abs = path.resolve(process.cwd(), relativePath);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
}
