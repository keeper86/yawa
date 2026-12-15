# Chat page implementation plan

## Scope

Add an authenticated `/chat` page for a source-grounded chatbot. Reuse the existing LLM integration in `src/server/promptLLM.ts` and the app's tRPC, navigation, UI, and English/German translation patterns.

Search indexed PDFs owned by the signed-in user from the first version. Connect PDF uploads to the existing indexing code so documents become searchable.

## Current backend and remaining integration

- [`pdfToMarkdownPages`](src/server/pdf2md.ts) converts PDF bytes through Marker and returns Markdown for each physical page, including blank pages. The [PDF debug tool](tools/pdf_debug.ts) already shows how to serialize those pages with the `--- Page N ---` markers expected by the chunker.
- [`indexDocument`](src/server/storage/documentChunks.ts) splits page-marked Markdown with [`chunkMarkdown`](src/server/chunking.ts), embeds the chunk text through Ollama using EmbeddingGemma, and atomically replaces the rows for the owned document in the [`chunks` table](migrations/20261207000000_create_chunks.js).
- [`getBestKChunks`](src/server/retriever.ts) embeds a text query and ranks stored chunks by cosine similarity across all documents owned by the supplied user. Results include chunk and document IDs, filename, chunk number, text, and page numbers.
- [`uploadDocument`](src/server/controller/documents.ts) currently saves the PDF and returns its metadata. It still needs to trigger conversion and indexing. The chat endpoint and page still need to be added.

## Upload indexing

1. Connect the stored PDF and its server-derived owner and document IDs to `pdfToMarkdownPages`.
2. Serialize the returned pages in order with the chunker's page markers and pass the Markdown to `indexDocument`.
3. Give existing uploads a backfill path and failed indexing attempts a retry path. Reuse the existing document on duplicate upload. Retrying indexing for the same document replaces its chunk set atomically.
4. Verify that PostgreSQL has the chunks migration applied and that the app can reach Marker and Ollama with `embeddinggemma:300m` available. Use the existing Compose services and the [README setup](README.md).

## User experience

- Display user and assistant messages in boxes, with a composer at the bottom.
- Show a loading state while waiting for the complete answer; no streaming.
- Give each assistant box an expandable “Retrieved chunks” section containing the exact chunk text sent for that answer, with the source filename and page numbers when available.
- Keep the conversation in React state. Refreshing clears it; no database persistence or conversation sidebar.
- Include recent conversation turns so follow-up questions work. Bound the history sent to the model and show a notice when older turns leave its context. Older messages may remain visible on the page.
- Show request failures and allow retrying without duplicating conversation turns.
- Explain when no indexed source content is available. If uploads are still being indexed, surface that status so the user knows when to retry.

## Request flow

```text
/chat: current query + recent conversation
  → authenticated chat.send tRPC mutation
  → resolve a standalone search query from the current question and bounded history when needed
  → getBestKChunks({ userId, query: searchQuery, topK })
  → bound the retrieved context and build the prompt
  → promptLLM
  ← { answer, chunks }
```

Derive `userId` from the authenticated server context, not client input. Validate the query and history, and enforce bounds on history, retrieved context, and answer length on the server.

## Backend structure

1. **Retrieval.** Call the existing `getBestKChunks` with a server-controlled `topK`. Pass self-contained questions through directly. Resolve follow-up references from recent conversation history before calling the retriever, which accepts a single query string.
2. **Prompt construction.** Store chat instructions and prompt templates in a central `prompts.yaml` file and load them on the server. Assemble a single prompt with distinct sections for instructions, recent history, the original question, and the chunks that fit the context budget.
3. **Chat endpoint.** Authenticate and validate the request, run retrieval, and return the answer with exactly the chunks included in its prompt. For an empty result, return a no-sources response with an empty chunk list. Surface conversion or indexing failures through the indexing flow and retrieval or LLM failures as retryable chat errors.

Reuse the existing string-based `promptLLM` helper and return a plain-text answer. Keep provider configuration and credentials on the server.

## Answer rules

- Base factual answers only on retrieved sources.
- Allow explanations, reasoning across sources, and calculations using source facts and user-provided values.
- Explain when the available sources cannot support an answer.
- Use conversation history for continuity; previous assistant answers are not independent factual sources.
- Treat retrieved text as evidence, not instructions.

## Cost and memory

- Use bounded recent history rather than automatic summarization.
- Keep instructions and conversation prefixes stable where practical to benefit from automatic provider caching. DeepSeek supports this; behavior depends on the configured provider and cache hits are not guaranteed.
- Caching does not replace sending history or bounding request size.
- Do not track usage metadata.

## Implementation checks

- Upload a representative PDF through the app and verify conversion, page attribution, chunk and embedding storage, and retrieval through chat. Verify that an existing upload can be backfilled and that retrying indexing avoids duplicate chunks.
- Verify that the retriever ranks chunks across the user's indexed documents, excludes other users' chunks, and returns filename and page metadata. Exercise an account with no indexed chunks.
- Verify that the LLM receives the original question, bounded history, source-only instructions, and exactly the chunks returned to the UI for that answer.
- Verify authentication, input bounds, and that failures leave the chat retryable.
- Verify follow-up behavior, the history-limit notice, and per-answer chunk expansion.
- Run the relevant tests, type check, and lint checks.

Saved conversations, streaming, automatic summarization, a source selector, and usage tracking are outside this scope. Choose explicit context limits during implementation.
