import { describe, expect, it } from 'vitest';
import { chunkMarkdown } from './chunking';

const onPage = (body: string, page = 1) => `--- Page ${page} ---\n${body}`;

describe('chunkMarkdown', () => {
    it('packs whole paragraphs together when their separators also fit', async () => {
        expect(await chunkMarkdown(onPage('First.\n\nSecond.\n\nThird.'), 15)).toEqual([
            { content: 'First.\n\nSecond.', pages: [1] },
            { content: 'Third.', pages: [1] },
        ]);
    });

    it('finishes an underfilled chunk rather than splitting the next fitting paragraph', async () => {
        const first = 'a'.repeat(1800);
        const next = `${'b'.repeat(99)}. ${'c'.repeat(398)}.`;
        expect(next).toHaveLength(500);
        expect(await chunkMarkdown(onPage(`${first}\n\n${next}`))).toEqual([
            { content: first, pages: [1] },
            { content: next, pages: [1] },
        ]);
    });

    it('splits an oversized paragraph at sentences and packs complete sentences', async () => {
        expect(await chunkMarkdown(onPage('One. Two. Three. Four.'), 10)).toEqual([
            { content: 'One. Two.', pages: [1] },
            { content: 'Three.', pages: [1] },
            { content: 'Four.', pages: [1] },
        ]);
    });

    it('keeps closing quotation marks with their sentence', async () => {
        expect(await chunkMarkdown(onPage('“One!” Two? Three.'), 11)).toEqual([
            { content: '“One!” Two?', pages: [1] },
            { content: 'Three.', pages: [1] },
        ]);
    });

    it('uses character splitting only for sentences that exceed the body limit', async () => {
        expect(await chunkMarkdown(onPage('abcdefghijklmnop. Short.'), 10)).toEqual([
            { content: 'abcdefghij', pages: [1] },
            { content: 'klmnop.', pages: [1] },
            { content: 'Short.', pages: [1] },
        ]);
    });

    it.each([1999, 2000, 2001])('enforces the default body limit for %i characters', async (length) => {
        const body = 'a'.repeat(length);
        const chunks = await chunkMarkdown(onPage(body));
        expect(chunks.map(({ content }) => content).join('')).toBe(body);
        expect(chunks.map(({ content }) => content.length)).toEqual(length <= 2000 ? [length] : [2000, 1]);
    });

    it('counts paragraph separators toward the body limit', async () => {
        expect(await chunkMarkdown(onPage('aaaa\n\nbbbb'), 9)).toEqual([
            { content: 'aaaa', pages: [1] },
            { content: 'bbbb', pages: [1] },
        ]);
        expect(await chunkMarkdown(onPage('aaaa\n\nbbbb'), 10)).toEqual([{ content: 'aaaa\n\nbbbb', pages: [1] }]);
    });

    it('starts a new chunk for every section even when both bodies would fit', async () => {
        expect(await chunkMarkdown(onPage('# First\nOne.\n\n# Second\nTwo.'))).toEqual([
            { content: '# First\n\nOne.', pages: [1] },
            { content: '# Second\n\nTwo.', pages: [1] },
        ]);
    });

    it('repeats nested headings and clears descendants when a sibling replaces them', async () => {
        const body =
            '# Parent\nParent body.\n## Child\nChild body.\n### Detail\nDetail body.\n## Sibling\nSibling body.\n# New\nNew body.';
        expect(await chunkMarkdown(onPage(body))).toEqual([
            { content: '# Parent\n\nParent body.', pages: [1] },
            { content: '# Parent\n## Child\n\nChild body.', pages: [1] },
            { content: '# Parent\n## Child\n### Detail\n\nDetail body.', pages: [1] },
            { content: '# Parent\n## Sibling\n\nSibling body.', pages: [1] },
            { content: '# New\n\nNew body.', pages: [1] },
        ]);
    });

    it('repeats active headings for every fallback chunk', async () => {
        expect(await chunkMarkdown(onPage('# Parent\n## Child\nabcdefghijklmnop'), 8)).toEqual([
            { content: '# Parent\n## Child\n\nabcdefgh', pages: [1] },
            { content: '# Parent\n## Child\n\nijklmnop', pages: [1] },
        ]);
    });

    it.each(['```', '~~~'])('keeps heading-like text inside %s fences in the body', async (fence) => {
        const body = `Before.\n\n${fence}markdown\n# Not a section\n## Also content\n${fence}\n\nAfter.`;
        expect(await chunkMarkdown(onPage(`# Parent\n${body}`))).toEqual([
            { content: `# Parent\n\n${body}`, pages: [1] },
        ]);
    });

    it('does not close a code fence with a shorter delimiter', async () => {
        const code = '````markdown\n# Content\n```\n## Still content\n````';
        expect(await chunkMarkdown(onPage(`${code}\n# Section\nBody.`))).toEqual([
            { content: code, pages: [1] },
            { content: '# Section\n\nBody.', pages: [1] },
        ]);
    });

    it('does not count the heading prefix against the body budget', async () => {
        const body = 'a'.repeat(2000);
        expect(await chunkMarkdown(onPage(`# Heading\n${body}`))).toEqual([
            { content: `# Heading\n\n${body}`, pages: [1] },
        ]);
    });

    it('attributes one body to every page contributing text', async () => {
        expect(await chunkMarkdown(`${onPage('Start', 12)}\n--- Page 14 ---\nend`)).toEqual([
            { content: 'Start\nend', pages: [12, 14] },
        ]);
    });

    it('does not include empty intermediate pages in page metadata', async () => {
        const markdown = `${onPage('Start', 12)}\n--- Page 13 ---\n--- Page 14 ---\nend`;
        const chunks = await chunkMarkdown(markdown);
        expect(chunks).toHaveLength(1);
        expect(chunks[0].pages).toEqual([12, 14]);
    });

    it('excludes pages contributing only whitespace from page metadata', async () => {
        const markdown = `${onPage('First.', 1)}\n\n--- Page 2 ---\n \t\n--- Page 3 ---\nSecond.`;
        expect(await chunkMarkdown(markdown)).toEqual([{ content: 'First.\n\n \t\nSecond.', pages: [1, 3] }]);
    });

    it('excludes the source pages of inherited headings', async () => {
        const markdown = `${onPage('# Parent', 1)}\n--- Page 2 ---\n## Child\n--- Page 4 ---\nBody.`;
        expect(await chunkMarkdown(markdown)).toEqual([{ content: '# Parent\n## Child\n\nBody.', pages: [4] }]);
    });

    it('maps repeated identical text to its own source page after splitting', async () => {
        const markdown = `${onPage('Same text.', 2)}\n\n--- Page 7 ---\nSame text.\n\n--- Page 9 ---\nSame text.`;
        expect(await chunkMarkdown(markdown, 10)).toEqual([
            { content: 'Same text.', pages: [2] },
            { content: 'Same text.', pages: [7] },
            { content: 'Same text.', pages: [9] },
        ]);
    });

    it('removes a page marker without creating a paragraph boundary', async () => {
        const markdown = `${onPage('One.', 1)}\n--- Page 2 ---\nTwo. Three.`;
        expect(await chunkMarkdown(markdown, 10)).toEqual([
            { content: 'One.\nTwo.', pages: [1, 2] },
            { content: 'Three.', pages: [2] },
        ]);
    });

    it('tracks page changes accurately within character fallback', async () => {
        const chunks = await chunkMarkdown(`${onPage('aaaa', 3)}\n--- Page 5 ---\nbbbb`, 4);
        expect(
            chunks
                .map(({ content }) => content)
                .join('')
                .replace(/\s/g, ''),
        ).toBe('aaaabbbb');
        for (const { content, pages } of chunks) {
            expect(content.length).toBeLessThanOrEqual(4);
            expect(pages).toEqual(
                content.includes('a') && content.includes('b') ? [3, 5] : [content.includes('a') ? 3 : 5],
            );
        }
    });

    it.each(['', '  \n\t', '# Heading\nBody.', 'Body.'])('rejects input without page markers: %j', async (input) => {
        await expect(chunkMarkdown(input)).rejects.toThrow();
    });

    it('rejects body content before the first page marker', async () => {
        await expect(chunkMarkdown(`Unattributed.\n${onPage('Body.')}`)).rejects.toThrow();
    });

    it('accepts leading whitespace before the first page marker', async () => {
        expect(await chunkMarkdown(` \n\t\n${onPage('Body.', 8)}`)).toEqual([{ content: 'Body.', pages: [8] }]);
    });

    it('handles Windows line endings in page markers and body paragraphs', async () => {
        expect(await chunkMarkdown('--- Page 1 ---\r\nFirst.\r\n\r\n--- Page 2 ---\r\nSecond.')).toEqual([
            { content: 'First.\n\nSecond.', pages: [1, 2] },
        ]);
    });

    it.each([0, -1, 1.5, NaN, Infinity])('rejects an invalid body limit %s', async (limit) => {
        await expect(chunkMarkdown(onPage('Body.'), limit)).rejects.toThrow();
    });

    it('preserves all body text without overlap through fallback splitting', async () => {
        const body = 'First sentence. Second sentence is longer. abcdefghijklmnopqrstuvwxyz.';
        const chunks = await chunkMarkdown(onPage(body), 16);
        expect(chunks.every(({ content }) => Array.from(content).length <= 16)).toBe(true);
        expect(
            chunks
                .map(({ content }) => content)
                .join('')
                .replace(/\s/g, ''),
        ).toBe(body.replace(/\s/g, ''));
    });

    it('preserves valid Unicode when character splitting is needed', async () => {
        const body = '😀🧪é漢字'.repeat(7);
        const chunks = await chunkMarkdown(onPage(body), 3);
        expect(chunks.map(({ content }) => content).join('')).toBe(body);
        expect(chunks.every(({ content }) => Array.from(content).length <= 3)).toBe(true);
        for (const { content } of chunks) {
            expect(Buffer.from(content, 'utf8').toString('utf8')).toBe(content);
        }
    });
});
