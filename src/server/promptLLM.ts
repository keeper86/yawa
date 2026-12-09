import { ChatOpenAI } from '@langchain/openai';

export async function promptLLM(prompt: string): Promise<string> {
    const baseURL = process.env.LLM_BASE_URL?.trim();
    const model = process.env.LLM_MODEL?.trim() || (baseURL ? undefined : 'deepseek-flash');
    const apiKey = baseURL ? process.env.LLM_API_KEY?.trim() : process.env.DEEPSEEK_API_KEY?.trim();

    if (!apiKey || !model) {
        throw new Error(
            baseURL
                ? 'Set LLM_API_KEY and LLM_MODEL when using LLM_BASE_URL.'
                : 'Set DEEPSEEK_API_KEY to use the default LLM provider.',
        );
    }

    const client = new ChatOpenAI({
        apiKey,
        configuration: { baseURL: baseURL || 'https://api.deepseek.com' },
        model,
        modelKwargs: baseURL ? undefined : { thinking: { type: 'disabled' } },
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
