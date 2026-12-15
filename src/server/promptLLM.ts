import { ChatOpenAI } from '@langchain/openai';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

export async function promptLLM(prompt: string): Promise<string> {
    const baseURL = process.env.LLM_BASE_URL?.trim();
    const model = process.env.LLM_MODEL?.trim();
    const apiKey = process.env.LLM_API_KEY?.trim();

    if (!baseURL || !model || !apiKey) {
        throw new Error('Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL.');
    }

    const client = new ChatOpenAI({
        apiKey,
        configuration: { baseURL },
        model,
        modelKwargs: baseURL === DEEPSEEK_BASE_URL ? { thinking: { type: 'disabled' } } : undefined,
        maxRetries: 2,
        timeout: 30_000,
    });

    try {
        const response = await client.invoke(prompt);
        return response.text;
    } catch (error) {
        const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
        throw new Error(typeof status === 'number' ? `LLM request failed (HTTP ${status}).` : 'LLM request failed.');
    }
}
