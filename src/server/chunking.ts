import { CharacterTextSplitter } from '@langchain/textsplitters';

export type MarkdownChunk = { content: string; pages: number[] };

type Span = { start: number; end: number };
type PageSpan = Span & { page: number };
type Section = Span & { headings: string[] };

const characterLength = (text: string) => Array.from(text).length;

// LangChain's default character splitting uses UTF-16 code units.
// Split by Unicode characters so fallback never breaks surrogate pairs.
class UnicodeSplitter extends CharacterTextSplitter {
    constructor(bodySize: number) {
        super({ chunkSize: bodySize, chunkOverlap: 0, separator: '', lengthFunction: characterLength });
    }

    protected splitOnSeparator(text: string, separator: string): string[] {
        return separator === '' ? Array.from(text) : super.splitOnSeparator(text, separator);
    }
}

function parsePages(markdown: string): { text: string; pages: PageSpan[] } {
    const markers = [...markdown.matchAll(/^[\t ]*--- Page (\d+) ---[\t ]*(?:\n|$)/gm)];
    if (!markers.length || markdown.slice(0, markers[0].index).trim()) {
        throw new Error('Markdown must start with a page marker (leading whitespace is allowed)');
    }

    const pages: PageSpan[] = [];
    let text = '';
    for (let index = 0; index < markers.length; index += 1) {
        const marker = markers[index];
        const page = Number(marker[1]);
        if (!Number.isSafeInteger(page) || page < 1) {
            throw new Error('Page numbers must be positive integers');
        }
        const start = text.length;
        text += markdown.slice(marker.index! + marker[0].length, markers[index + 1]?.index);
        pages.push({ start, end: text.length, page });
    }
    return { text, pages };
}

function parseSections(text: string): Section[] {
    const sections: Section[] = [];
    let headings: { level: number; text: string }[] = [];
    let start = 0;
    let fence: { character: string; length: number } | undefined;

    for (const line of text.matchAll(/[^\n]+\n?|\n/g)) {
        const value = line[0].replace(/\n$/, '');
        const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(value);
        if (fence) {
            if (
                delimiter &&
                delimiter[1][0] === fence.character &&
                delimiter[1].length >= fence.length &&
                !delimiter[2].trim()
            ) {
                fence = undefined;
            }
            continue;
        }
        if (delimiter) {
            fence = { character: delimiter[1][0], length: delimiter[1].length };
            continue;
        }

        const heading = /^ {0,3}(#{1,6})(?:[\t ]+.*|$)/.exec(value);
        if (heading) {
            sections.push({ start, end: line.index, headings: headings.map(({ text }) => text) });
            const level = heading[1].length;
            headings = headings.filter((entry) => entry.level < level);
            headings.push({ level, text: value.trim() });
            start = line.index + line[0].length;
        }
    }
    sections.push({ start, end: text.length, headings: headings.map(({ text }) => text) });
    return sections;
}

function trimSpan(text: string, span: Span): Span {
    const value = text.slice(span.start, span.end);
    return {
        start: span.start + value.length - value.trimStart().length,
        end: span.end - (value.length - value.trimEnd().length),
    };
}

function splitAt(text: string, span: Span, separator: RegExp): Span[] {
    const spans: Span[] = [];
    let start = span.start;
    for (const match of text.slice(span.start, span.end).matchAll(separator)) {
        const end = span.start + match.index;
        spans.push(trimSpan(text, { start, end }));
        start = end + match[0].length;
    }
    spans.push(trimSpan(text, { start, end: span.end }));
    return spans.filter(({ start, end }) => start < end);
}

async function splitBody(text: string, section: Span, bodySize: number, splitter: UnicodeSplitter): Promise<Span[]> {
    const length = (span: Span) => characterLength(text.slice(span.start, span.end));

    // Pack source spans so the actual separators count toward the budget.
    // An oversized unit is handled separately, never used to fill leftover room.
    async function pack(units: Span[], fallback: (span: Span) => Promise<Span[]>): Promise<Span[]> {
        const chunks: Span[] = [];
        let current: Span | undefined;
        for (const unit of units) {
            if (length(unit) > bodySize) {
                if (current) {
                    chunks.push(current);
                    current = undefined;
                }
                chunks.push(...(await fallback(unit)));
            } else if (current && length({ start: current.start, end: unit.end }) <= bodySize) {
                current = { start: current.start, end: unit.end };
            } else {
                if (current) {
                    chunks.push(current);
                }
                current = unit;
            }
        }
        if (current) {
            chunks.push(current);
        }
        return chunks;
    }

    const characters = async (span: Span): Promise<Span[]> => {
        let start = span.start;
        return (await splitter.splitText(text.slice(span.start, span.end)))
            .map((content) => {
                // LangChain trims chunk edges. Advance past only that whitespace,
                // never search for content that may occur on several pages.
                const remaining = text.slice(start, span.end);
                start += remaining.length - remaining.trimStart().length;
                const range = { start, end: start + content.length };
                start += content.length;
                return range;
            })
            .filter(({ start, end }) => start < end);
    };

    const sentences = async (paragraph: Span): Promise<Span[]> => {
        // Sentence boundaries require punctuation followed by whitespace; keep
        // punctuation (including closing quotes) as part of the sentence.
        const units = splitAt(text, paragraph, /(?<=[.!?。！？]["'”’)\]]*)\s+/gu);
        return pack(units, characters);
    };

    return pack(splitAt(text, section, /\n[\t ]*\n(?:[\t ]*\n)*/g), sentences);
}

/** Split page-marked Markdown without a database or ingestion side effects. */
export async function chunkMarkdown(markdown: string, bodySize = 2000): Promise<MarkdownChunk[]> {
    if (!Number.isSafeInteger(bodySize) || bodySize < 1) {
        throw new Error('Body size must be a positive integer');
    }
    const { text, pages } = parsePages(markdown.replace(/\r\n?/g, '\n'));
    const splitter = new UnicodeSplitter(bodySize);
    const chunks: MarkdownChunk[] = [];
    for (const section of parseSections(text)) {
        for (const span of await splitBody(text, section, bodySize, splitter)) {
            const body = text.slice(span.start, span.end);
            const contributingPages = pages
                .filter(
                    (page) =>
                        page.start < span.end &&
                        page.end > span.start &&
                        text.slice(Math.max(page.start, span.start), Math.min(page.end, span.end)).trim(),
                )
                .map(({ page }) => page);
            chunks.push({
                content: [...section.headings, '', body].join('\n').trimStart(),
                pages: [...new Set(contributingPages)],
            });
        }
    }
    return chunks;
}
