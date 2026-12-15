import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithIntl } from 'tests/vitest/renderWithIntl';
import { expect, it, vi } from 'vitest';
import { HISTORY_LIMIT } from '@/lib/chat';
import ChatPage from './page';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useDocuments', () => ({ useDocuments: () => ({ documents: [] }) }));
vi.mock('@/lib/trpc', () => ({
    useTRPC: () => ({
        chat: { send: { mutationOptions: (options: object) => ({ ...options, mutationFn: send }) } },
    }),
}));

it('retries once, keeps excerpts with their answer and bounds follow-up history', async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    send.mockRejectedValueOnce(new Error('Unavailable')).mockImplementation(({ query }) => ({
        answer: 'Answer ' + query,
        chunks: [{ chunkId: query, text: 'Excerpt ' + query, pages: [2], sourceFilename: 'Library.pdf' }],
    }));
    renderWithIntl(
        <QueryClientProvider client={new QueryClient()}>
            <ChatPage />
        </QueryClientProvider>,
    );
    const input = screen.getByRole('textbox');
    for (let i = 0; i < HISTORY_LIMIT + 2; i++) {
        fireEvent.change(input, { target: { value: 'Q' + i } });
        fireEvent.click(screen.getByText('Send'));
        if (i === 0) {
            fireEvent.click(await screen.findByText('Retry'));
        }
        await screen.findByText('Answer Q' + i);
    }
    expect(screen.getAllByText('Q0')).toHaveLength(1);
    expect(send.mock.lastCall?.[0].history).toHaveLength(HISTORY_LIMIT);
    expect(screen.getByText(/Only the last/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByText(/Retrieved chunks/)[0]);
    expect(screen.getByText('Excerpt Q0')).toBeVisible();
    expect(screen.getByText('Excerpt Q1')).not.toBeVisible();
});
