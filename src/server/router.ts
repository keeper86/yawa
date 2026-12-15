import { send } from './controller/chat';
import {
    retryIndexing,
    deleteAllDocuments,
    deleteDocument,
    listDocuments,
    uploadDocument,
} from './controller/documents';
import { health } from './controller/health';
import { logs } from './controller/logs';
import {
    deleteMessage,
    deleteMessages,
    getMessage,
    getUnreadCount,
    listInbox,
    listRecipients,
    listSent,
    markAllRead,
    markRead,
    sendMessage,
} from './controller/message';
import { createPAT, deletePAT, listPATs, revokePAT } from './controller/pAccessToken';
import { getUser, getUserIdFromSession, getUsers, updateUser } from './controller/user';
import { trpcRoot } from './trpcRoot';

const messageRouter = trpcRoot.router({
    listRecipients: listRecipients(),
    listInbox: listInbox(),
    listSent: listSent(),
    getMessage: getMessage(),
    getUnreadCount: getUnreadCount(),
    sendMessage: sendMessage(),
    markRead: markRead(),
    markAllRead: markAllRead(),
    deleteMessage: deleteMessage(),
    deleteMessages: deleteMessages(),
});

const protectedAppRouter = trpcRoot.router({
    getUsers: getUsers(),
    getUser: getUser(),
    updateUser: updateUser(),
    message: messageRouter,
    createPAT: createPAT(),
    listPATs: listPATs(),
    revokePAT: revokePAT(),
    deletePAT: deletePAT(),
    chat: trpcRoot.router({ send: send() }),
    retryIndexing: retryIndexing(),
    uploadDocument: uploadDocument(),
    listDocuments: listDocuments(),
    deleteDocument: deleteDocument(),
    deleteAllDocuments: deleteAllDocuments(),
});

export const publicAccessibleRouter = trpcRoot.router({
    logs: logs(),
    health: health(),
    getUserIdFromSession: getUserIdFromSession(),
});

export const appRouter = trpcRoot.mergeRouters(publicAccessibleRouter, protectedAppRouter);
export type AppRouter = typeof appRouter;
