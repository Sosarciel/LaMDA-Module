import { DBManager } from "@sosraciel-lamda/postgresql-manager";
import { DialogStore } from "@sosraciel-lamda/dialog-store";
import { createTestConversation, createTestMessage, setupTestDb, teardownTestDb } from "./Util";

describe("Dialog-Store 查询工具测试", () => {
    let manager: DBManager;
    let convA: string;
    let convB: string;

    let firstMsgId = "";
    let rootA1 = "";
    let rootA2 = "";
    let childA1 = "";
    let childA2 = "";
    let grandA1 = "";
    let otherRoot = "";

    beforeAll(async () => {
        manager = await setupTestDb();

        convA = createTestConversation().data.conversation_id;
        convB = createTestConversation().data.conversation_id;
        await DialogStore.setConversation({ data: { conversation_id: convA } });
        await DialogStore.setConversation({ data: { conversation_id: convB } });

        const addMessage = async (convId: string, options: {
            message_id?: string;
            parent_message_id?: string | null;
            content: string;
        }) => {
            const msg = createTestMessage(convId, {
                message_id        : options.message_id,
                parent_message_id : options.parent_message_id,
                light_data        : { sender_type: "user" },
                heavy_data        : { content: options.content },
            });
            await DialogStore.setMessage(msg);
            return msg.data.message_id;
        };

        // 根层首条占位消息(根层兄弟统计应排除它)
        firstMsgId = await addMessage(convA, {
            message_id: `${convA}_first_message`,
            content   : "first placeholder",
        });
        rootA1 = await addMessage(convA, { content: "Needle root one" });
        rootA2 = await addMessage(convA, { content: "root two" });
        childA1 = await addMessage(convA, { parent_message_id: rootA1, content: "needle child" });
        childA2 = await addMessage(convA, { parent_message_id: rootA1, content: "child two" });
        grandA1 = await addMessage(convA, { parent_message_id: childA1, content: "grand needle" });
        otherRoot = await addMessage(convB, { content: "needle other conv" });
    }, 30000);

    afterAll(async () => {
        await teardownTestDb(manager);
    }, 30000);

    test("1. getPathMessageIdList 应返回由近及远的父链路径并支持 limit", async () => {
        const full = await DialogStore.getPathMessageIdList({
            conversationId: convA,
            messageId     : grandA1,
            limit         : 10,
        });
        expect(full).toEqual([grandA1, childA1, rootA1]);

        const limited = await DialogStore.getPathMessageIdList({
            conversationId: convA,
            messageId     : grandA1,
            limit         : 2,
        });
        expect(limited).toEqual([grandA1, childA1]);

        const onlySelf = await DialogStore.getPathMessageIdList({
            conversationId: convA,
            messageId     : grandA1,
            limit         : 1,
        });
        expect(onlySelf).toEqual([grandA1]);

        const zeroLimit = await DialogStore.getPathMessageIdList({
            conversationId: convA,
            messageId     : grandA1,
            limit         : 0,
        });
        expect(zeroLimit).toEqual([]);

        // 首条占位消息自身在路径上
        const firstPath = await DialogStore.getPathMessageIdList({
            conversationId: convA,
            messageId     : firstMsgId,
            limit         : 10,
        });
        expect(firstPath).toEqual([firstMsgId]);

        // 不存在的消息或对话不匹配时返回空数组
        const unknown = await DialogStore.getPathMessageIdList({
            conversationId: convA,
            messageId     : "not-exist",
            limit         : 10,
        });
        expect(unknown).toEqual([]);

        const wrongConv = await DialogStore.getPathMessageIdList({
            conversationId: convB,
            messageId     : grandA1,
            limit         : 10,
        });
        expect(wrongConv).toEqual([]);
    });

    test("2. findMessageIdList 应支持全对话与路径搜索并返回总数", async () => {
        const all = await DialogStore.findMessageIdList({
            conversationId: convA,
            keyword       : "needle",
            limit         : 10,
        });
        expect(all.total).toBe(3);
        expect(all.idList).toEqual([grandA1, childA1, rootA1]);

        // limit 只截断返回列表 不影响 total
        const limited = await DialogStore.findMessageIdList({
            conversationId: convA,
            keyword       : "needle",
            limit         : 2,
        });
        expect(limited.total).toBe(3);
        expect(limited.idList).toEqual([grandA1, childA1]);

        // 大小写不敏感
        const upper = await DialogStore.findMessageIdList({
            conversationId: convA,
            keyword       : "NEEDLE",
            limit         : 10,
        });
        expect(upper).toEqual(all);

        // 指定 anchorMessageId 时只搜索该消息向上回溯路径
        const pathFromGrand = await DialogStore.findMessageIdList({
            conversationId : convA,
            keyword        : "needle",
            anchorMessageId: grandA1,
            limit          : 10,
        });
        expect(pathFromGrand).toEqual(all);

        const pathFromChild = await DialogStore.findMessageIdList({
            conversationId : convA,
            keyword        : "needle",
            anchorMessageId: childA1,
            limit          : 10,
        });
        expect(pathFromChild.total).toBe(2);
        expect(pathFromChild.idList).toEqual([childA1, rootA1]);

        // 路径搜索不会命中兄弟分支
        const pathSibling = await DialogStore.findMessageIdList({
            conversationId : convA,
            keyword        : "root",
            anchorMessageId: rootA1,
            limit          : 10,
        });
        expect(pathSibling.total).toBe(1);
        expect(pathSibling.idList).toEqual([rootA1]);

        // 路径深度上限由调用方传入: 1 表示只回溯到父节点(含锚点共 2 层)
        const depthLimited = await DialogStore.findMessageIdList({
            conversationId : convA,
            keyword        : "needle",
            anchorMessageId: grandA1,
            limit          : 10,
            depthLimit     : 1,
        });
        expect(depthLimited.total).toBe(2);
        expect(depthLimited.idList).toEqual([grandA1, childA1]);

        // 锚点不存在或为空时不返回命中
        const unknownAnchor = await DialogStore.findMessageIdList({
            conversationId : convA,
            keyword        : "needle",
            anchorMessageId: "not-exist",
            limit          : 10,
        });
        expect(unknownAnchor).toEqual({ idList: [], total: 0 });

        const emptyAnchor = await DialogStore.findMessageIdList({
            conversationId : convA,
            keyword        : "needle",
            anchorMessageId: "",
            limit          : 10,
        });
        expect(emptyAnchor).toEqual({ idList: [], total: 0 });

        // 对话隔离
        const otherConv = await DialogStore.findMessageIdList({
            conversationId: convB,
            keyword       : "needle",
            limit         : 10,
        });
        expect(otherConv.total).toBe(1);
        expect(otherConv.idList).toEqual([otherRoot]);

        // 无命中
        const none = await DialogStore.findMessageIdList({
            conversationId: convA,
            keyword       : "no-such-keyword",
            limit         : 10,
        });
        expect(none).toEqual({ idList: [], total: 0 });
    });

    test("3. getMessageList 应按传入 id 顺序返回消息(改名后的 SQL 函数可用)", async () => {
        const rows = await DialogStore.getMessageList([grandA1, rootA1, childA1]);
        expect(rows.map((row) => row.data.message_id)).toEqual([grandA1, rootA1, childA1]);
        expect((rows[0].data as any).heavy_data?.content).toBe("grand needle");
    });

    test("4. findMessageIdList 应把关键词中的 % 与 _ 当作字面字符处理", async () => {
        const convC = createTestConversation().data.conversation_id;
        await DialogStore.setConversation({ data: { conversation_id: convC } });

        const addMessage = async (content: string) => {
            const msg = createTestMessage(convC, {
                light_data: { sender_type: "char" as const },
                heavy_data: { content },
            });
            await DialogStore.setMessage(msg);
            return msg.data.message_id;
        };

        const percentId = await addMessage("percent 100% sure");
        const underscoreId = await addMessage("score_100");
        await addMessage("scoreX100");
        await addMessage("scoreX100 other");

        const percentResult = await DialogStore.findMessageIdList({
            conversationId: convC,
            keyword        : "%",
            limit          : 10,
        });
        expect(percentResult.total).toBe(1);
        expect(percentResult.idList).toEqual([percentId]);

        const underscoreResult = await DialogStore.findMessageIdList({
            conversationId: convC,
            keyword        : "_",
            limit          : 10,
        });
        expect(underscoreResult.total).toBe(1);
        expect(underscoreResult.idList).toEqual([underscoreId]);
    });
});
