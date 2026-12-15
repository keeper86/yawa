'use client';

import { Page } from '@/components/client/Page';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useDocuments } from '@/hooks/useDocuments';
import { APP_ROUTES } from '@/lib/appRoutes';
import { HISTORY_LIMIT, QUESTION_LIMIT } from '@/lib/chat';
import { useTRPC } from '@/lib/trpc';
import type { RetrievedChunk } from '@/server/retriever';
import { useMutation } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

type Turn = { query: string; answer: string; chunks: RetrievedChunk[] };

export default function ChatPage() {
    const t = useTranslations('Chat');
    const nav = useTranslations('Nav');
    const common = useTranslations('Common');
    const locale = useLocale();
    const trpc = useTRPC();
    const { documents } = useDocuments();
    const [turns, setTurns] = useState<Turn[]>([]);
    const [draft, setDraft] = useState('');
    const bottom = useRef<HTMLDivElement>(null);
    const send = useMutation(
        trpc.chat.send.mutationOptions({
            onSuccess: (result, { query }) => {
                setTurns((previous) => [...previous, { query, ...result }]);
                setDraft('');
            },
        }),
    );

    useEffect(() => {
        bottom.current?.scrollIntoView({ block: 'nearest' });
    }, [turns, send.status]);

    return (
        <Page
            title={nav('chat')}
            headerComponent={
                <Link className='text-sm underline' href={APP_ROUTES.sources.path}>
                    {t('sources')}
                </Link>
            }
        >
            <div className='mx-auto flex h-[calc(100dvh-12rem)] max-w-3xl flex-col gap-3'>
                <div
                    className='flex-1 space-y-4 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]'
                    role='log'
                >
                    {turns.map(({ query, answer, chunks }, index) => (
                        <div className='space-y-3' key={index}>
                            <div className='ml-auto w-fit max-w-[85%] rounded-lg bg-primary px-4 py-3 text-primary-foreground'>
                                {query}
                            </div>
                            <div className='rounded-lg border p-4'>
                                {answer}
                                {chunks.length > 0 && (
                                    <details className='mt-3 border-t pt-3 text-sm'>
                                        <summary className='cursor-pointer font-medium'>
                                            {t('chunks')} ({chunks.length})
                                        </summary>
                                        {chunks.map((chunk) => (
                                            <div key={chunk.chunkId} className='mt-3 rounded-md bg-muted p-3'>
                                                <p className='mb-2 font-semibold'>
                                                    {chunk.sourceFilename}{' '}
                                                    {chunk.pages?.length
                                                        ? t('pages', { pages: chunk.pages.join(', ') })
                                                        : null}
                                                </p>
                                                {chunk.text}
                                            </div>
                                        ))}
                                    </details>
                                )}
                            </div>
                        </div>
                    ))}
                    {send.isPending && (
                        <>
                            <div className='ml-auto w-fit max-w-[85%] rounded-lg bg-primary px-4 py-3 text-primary-foreground'>
                                {send.variables.query}
                            </div>
                            <p role='status'>{t('waiting')}</p>
                        </>
                    )}
                    <div ref={bottom} />
                </div>
                {documents.some((doc) => doc.status === 'indexing') && <p role='status'>{t('indexing')}</p>}
                {turns.length > HISTORY_LIMIT && (
                    <p className='text-sm text-muted-foreground'>{t('history', { count: HISTORY_LIMIT })}</p>
                )}
                {send.isError && (
                    <p role='alert' className='text-destructive'>
                        {t('error')}
                    </p>
                )}
                <form
                    className='flex gap-2'
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (send.isPending || !draft.trim()) {
                            return;
                        }
                        const history = turns.slice(-HISTORY_LIMIT).map(({ query, answer }) => ({ query, answer }));
                        send.mutate({ query: draft.trim(), history, locale });
                    }}
                >
                    <Input
                        aria-label={t('ask')}
                        placeholder={t('ask')}
                        value={draft}
                        maxLength={QUESTION_LIMIT}
                        readOnly={send.isPending}
                        onChange={(event) => {
                            setDraft(event.target.value);
                            if (send.isError) {
                                send.reset();
                            }
                        }}
                    />
                    <Button type='submit' disabled={!draft.trim() || send.isPending}>
                        {send.isError ? common('retry') : t('send')}
                    </Button>
                </form>
            </div>
        </Page>
    );
}
