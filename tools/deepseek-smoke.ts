import { callLLM } from '../src/server/llm';

async function main() {
    const response = await callLLM('Reply with OK.');

    if (!response.trim()) {
        throw new Error('The LLM returned an empty response.');
    }

    console.log('LLM smoke test passed. The provider returned text.');
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'LLM smoke test failed.');
    process.exitCode = 1;
});
