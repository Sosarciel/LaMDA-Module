import { DBManager } from "@sosraciel-lamda/postgresql-manager";
import { DialogStore } from "@sosraciel-lamda/dialog-store";
import { AnchorModel, MessageModel } from "@sosraciel-lamda/dialog-domain";
import { createTestConversation, createTestMessage, setupTestDb, teardownTestDb } from "./Util";

describe("Dialog-Domain 消息查询 测试", () => {
    let manager: DBManager;

    beforeAll(async () => {
        manager = await setupTestDb();
    }, 30000);

    afterAll(async () => {
        await teardownTestDb(manager);
    }, 30000);

    test("1. getPathMessageList 应按由近及远(Store 顺序)返回路径并支持 limit", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const root = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "root",
        });
        const child = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: root.getMessageId(),
            sender_id: "char",
            sender_type: "char",
            content: "child",
        });
        const soloRoot = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "solo root",
        });

        const all = await MessageModel.getPathMessageList({
            conversationId: convId,
            messageId: child.getMessageId(),
            limit: 10,
        });
        // 忠实透传 Store 顺序: 由近及远
        expect(all.map((m) => m.getMessageId())).toEqual([
            child.getMessageId(),
            root.getMessageId(),
        ]);

        const limited = await MessageModel.getPathMessageList({
            conversationId: convId,
            messageId: child.getMessageId(),
            limit: 1,
        });
        expect(limited.map((m) => m.getMessageId())).toEqual([child.getMessageId()]);

        // 独立的根消息路径只包含自身
        const soloPath = await MessageModel.getPathMessageList({
            conversationId: convId,
            messageId: soloRoot.getMessageId(),
            limit: 10,
        });
        expect(soloPath.map((m) => m.getMessageId())).toEqual([soloRoot.getMessageId()]);
    });

    test("2. getMessageChoiceIdList 应匹配树结构", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        await DialogStore.setMessage(createTestMessage(convId, {
            message_id: `${convId}_first_message`,
            sender_type: "char",
            heavy_data: { content: "first" },
        }));
        const rootA = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "rootA",
        });
        const rootB = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "rootB",
        });
        const childA1 = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: rootA.getMessageId(),
            sender_id: "char",
            sender_type: "char",
            content: "childA1",
        });
        const childA2 = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: rootA.getMessageId(),
            sender_id: "char",
            sender_type: "char",
            content: "childA2",
        });

        const rootChoices = await MessageModel.getMessageChoiceIdList(convId, null);
        expect(rootChoices).toEqual([rootA.getMessageId(), rootB.getMessageId()]);
        const aChoices = await MessageModel.getMessageChoiceIdList(convId, rootA.getMessageId());
        expect(aChoices).toEqual([childA1.getMessageId(), childA2.getMessageId()]);
    });

    test("3. search 应按范围返回命中模型与总数", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const root = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "needle root",
        });
        const child = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: root.getMessageId(),
            sender_id: "char",
            sender_type: "char",
            content: "child no hit",
        });
        const grandChild = await MessageModel.create({
            conversation_id: convId,
            parent_message_id: child.getMessageId(),
            sender_id: "user",
            sender_type: "user",
            content: "needle grand",
        });
        const otherRoot = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "needle other",
        });

        const all = await MessageModel.search({
            conversationId: convId,
            keyword: "needle",
            scope: "all",
            limit: 10,
        });
        expect(all.total).toBe(3);
        expect(all.messageList.map((m) => m.getMessageId())).toEqual([
            otherRoot.getMessageId(),
            grandChild.getMessageId(),
            root.getMessageId(),
        ]);

        const path = await MessageModel.search({
            conversationId: convId,
            keyword: "needle",
            scope: "path",
            anchorMessageId: grandChild.getMessageId(),
            limit: 10,
        });
        expect(path.total).toBe(2);
        expect(path.messageList.map((m) => m.getMessageId())).toEqual([
            grandChild.getMessageId(),
            root.getMessageId(),
        ]);
    });

    test("4. loadList / AnchorModel.loadByAnchorId / toJSON 应可用", async () => {
        const conv = createTestConversation();
        const convId = conv.data.conversation_id;
        await DialogStore.setConversation(conv);

        const root = await MessageModel.create({
            conversation_id: convId,
            sender_id: "user",
            sender_type: "user",
            content: "hello",
        });
        const loaded = await MessageModel.loadList([root.getMessageId()]);
        expect(loaded.length).toBe(1);
        expect(loaded[0].getContent()).toBe("hello");
        expect(loaded[0].toJSON().data.message_id).toBe(root.getMessageId());

        const anchorId = "anchor|thread_id:thread:query-test|char_id:Arknights";
        await DialogStore.setAnchor({
            data: {
                anchor_id: anchorId,
                conversation_id: convId,
                message_id: root.getMessageId(),
            },
        });
        const anchor = await AnchorModel.loadByAnchorId(anchorId);
        expect(anchor?.getAnchorId()).toBe(anchorId);
        expect(anchor?.getCharId()).toBe("Arknights");
        expect(anchor?.toJSON().data.conversation_id).toBe(convId);
    });
});
