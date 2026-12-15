import z from 'zod';

export interface PdfMarkdownPage {
    /** One-based physical page position, including blank pages. */
    pageNumber: number;
    markdown: string;
}

export function serializePages(pages: PdfMarkdownPage[]): string {
    return (
        pages.map(({ pageNumber, markdown }) => `--- Page ${pageNumber} ---\n\n${markdown}`.trimEnd()).join('\n\n') +
        '\n'
    );
}

export class PdfConversionError extends Error {
    constructor(
        message: string,
        public readonly cause: unknown = undefined,
    ) {
        super(message);
        this.name = 'PdfConversionError';
    }
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

const conversionResult = z.discriminatedUnion('success', [
    z.object({ success: z.literal(false), error: z.string() }),
    z.object({
        success: z.literal(true),
        format: z.literal('markdown'),
        output: z.string(),
        images: z.record(z.string(), z.string()),
        metadata: z.object({
            page_stats: z.array(z.object({ page_id: z.number().int().nonnegative() })).min(1),
        }),
    }),
]);

function resolveEndpoint(): URL {
    const configured = process.env.MARKER_BASE_URL;
    if (!configured && process.env.NODE_ENV === 'production') {
        throw new PdfConversionError('MARKER_BASE_URL is not configured.');
    }

    try {
        const endpoint = new URL('/marker/upload', configured || 'http://127.0.0.1:8001');
        if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') {
            throw new Error('Expected an HTTP or HTTPS URL.');
        }
        return endpoint;
    } catch (cause) {
        throw new PdfConversionError('MARKER_BASE_URL is invalid.', cause);
    }
}

function resolveTimeout(): number {
    const configured = process.env.MARKER_TIMEOUT_MS;
    const timeout = configured === undefined ? DEFAULT_TIMEOUT_MS : Number(configured);
    // AbortSignal.timeout accepts unsigned 32-bit millisecond values.
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 4_294_967_295) {
        throw new PdfConversionError('MARKER_TIMEOUT_MS must be an integer between 1 and 4294967295.');
    }
    return timeout;
}

function resolveMode(): string {
    const mode = process.env.MARKER_MODE ?? 'fast';
    if (!['fast', 'balanced', 'vllm'].includes(mode)) {
        throw new PdfConversionError('MARKER_MODE must be fast, balanced, or vllm.');
    }
    return mode;
}

function parsePages(output: string, pageIds: number[], imageNames: Set<string>): PdfMarkdownPage[] {
    const markdown = output.replace(/\r\n?/g, '\n');
    // Marker 2.2.1 prefixes every page with a zero-based ID and 48 hyphens.
    const markers = [...markdown.matchAll(/^\{(\d+)\}-{48}[\t ]*(?=\n|$)/gm)];
    if (
        markers.length !== pageIds.length ||
        markdown.slice(0, markers[0]?.index).trim() ||
        markers.some((marker, index) => pageIds[index] !== index || Number(marker[1]) !== index)
    ) {
        throw new PdfConversionError('Marker service returned missing, duplicate, or out-of-order page markers.');
    }

    return markers.map((marker, index) => ({
        pageNumber: index + 1,
        markdown: markdown
            .slice(marker.index! + marker[0].length, markers[index + 1]?.index)
            // Drop links to the image assets returned by Marker; captions remain text.
            .replace(/!\[\]\(([^)\n]+)\)/g, (image: string, filename: string) =>
                imageNames.has(filename) ? '' : image,
            )
            .trim(),
    }));
}

/**
 * Convert PDF bytes through Marker's built-in server (2.2.1 API). Node.js only.
 * Request paginated Markdown and validate its boundaries against page metadata.
 * Keep blank pages, tables, and LaTeX; discard extracted image assets and links.
 */
export async function pdfToMarkdownPages(pdf: Uint8Array): Promise<PdfMarkdownPage[]> {
    if (!(pdf instanceof Uint8Array)) {
        throw new TypeError('PDF input must be a Uint8Array or Buffer.');
    }
    if (pdf.byteLength === 0) {
        throw new PdfConversionError('PDF input is empty.');
    }

    const endpoint = resolveEndpoint();
    const timeout = resolveTimeout();
    const mode = resolveMode();
    const body = new FormData();
    // Marker creates a unique temporary path independently of the supplied filename.
    body.append('file', new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), 'document.pdf');
    body.append('paginate_output', 'true');
    body.append('output_format', 'markdown');
    body.append('mode', mode);
    body.append('ocr_backend', 'indra');
    body.append('use_llm', 'false');
    const signal = AbortSignal.timeout(timeout);

    try {
        const response = await fetch(endpoint, { method: 'POST', body, signal });
        if (!response.ok) {
            throw new PdfConversionError(`Marker service rejected PDF conversion (HTTP ${response.status}).`);
        }

        let result: unknown;
        try {
            result = await response.json();
        } catch (cause) {
            throw new PdfConversionError('Marker service returned invalid JSON.', cause);
        }

        const parsed = conversionResult.safeParse(result);
        if (!parsed.success) {
            throw new PdfConversionError('Marker service returned an invalid conversion result.', parsed.error);
        }
        // Marker reports conversion failures in JSON, including with HTTP 200.
        if (!parsed.data.success) {
            throw new PdfConversionError('Marker could not convert the PDF.', parsed.data.error);
        }
        const { output, metadata, images } = parsed.data;
        return parsePages(
            output,
            metadata.page_stats.map((page) => page.page_id),
            new Set(Object.keys(images)),
        );
    } catch (cause) {
        if (signal.aborted) {
            throw new PdfConversionError(`PDF conversion timed out after ${timeout} ms.`, cause);
        }
        if (cause instanceof PdfConversionError) {
            throw cause;
        }
        throw new PdfConversionError('Could not complete PDF conversion through the Marker service.', cause);
    }
}
