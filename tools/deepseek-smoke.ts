import { promptLLM } from '../src/server/promptLLM';

async function main() {
    const args = process.argv.slice(2);
    const question = args.join(' ').trim();

    if (args.length && !question) {
        throw new Error('Provide a non-empty question.');
    }

    const response = await promptLLM(question || 'Reply with OK.');

    if (!response.trim()) {
        throw new Error('The LLM returned an empty response.');
    }

    console.log(question ? response : 'LLM smoke test passed. The provider returned text.');
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'LLM smoke test failed.');
    process.exitCode = 1;
});
