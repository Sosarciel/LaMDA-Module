import { DBManager } from "@sosraciel-lamda/postgresql-manager";
import { DialogStore } from "@sosraciel-lamda/dialog-store";
import { createTestConversation, createTestMessage, setupTestDb, teardownTestDb } from "./Util";

describe("Dialog-Store 查询工具测试", () => {
    let manager: DBManager;
    let convA: string;
    let convB: string;

    let firstMsgId = "";
    let rootA1 = "";
    let childA1 = "";
    let grandA1 = "";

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
        rootA1 = await addMessage(convA, { content: "root one" });
        childA1 = await addMessage(convA, { parent_message_id: rootA1, content: "child" });
        grandA1 = await addMessage(convA, { parent_message_id: childA1, content: "grand" });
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

    test("2. getMessageList 应按传入 id 顺序返回消息(改名后的 SQL 函数可用)", async () => {
        const rows = await DialogStore.getMessageList([grandA1, rootA1, childA1]);
        expect(rows.map((row) => row.data.message_id)).toEqual([grandA1, rootA1, childA1]);
        expect((rows[0].data as any).heavy_data?.content).toBe("grand");
    });

    test("3. deleteAnchor 应删除锚点并返回是否命中", async () => {
        const anchorId = "anchor|thread_id:thread:delete-test|char_id:Arknights";
        await DialogStore.setAnchor({
            data: {
                anchor_id: anchorId,
                conversation_id: convA,
                message_id: rootA1,
            },
        });
        expect(await DialogStore.getAnchor(anchorId)).toBeDefined();

        expect(await DialogStore.deleteAnchor(anchorId)).toBe(true);
        expect(await DialogStore.getAnchor(anchorId)).toBeUndefined();
        expect(await DialogStore.deleteAnchor(anchorId)).toBe(false);
    });
});
